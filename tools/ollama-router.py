#!/usr/bin/env python3
# ollama-router.py — Tepna
# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
#
# One Ollama endpoint in front of two Ollama servers on the same 7900 XT: ROCm and Vulkan (RADV), plus optional CPU
# EMBED BOXES on the LAN. Owner 2026-11-09: "Prepare automatic switch based on what is running to have maximum performance."
# Written by Finch; moved into the repo 2026-11-22 (Kestrel, owner order). DEPLOY: the user unit runs ~/bin/ollama-router.py:
#     install -m 0755 tools/ollama-router.py ~/bin/ollama-router.py && systemctl --user restart ollama-router.service
# A restart drops every request in flight, so read GET /router/status first and restart while "inflight" is all 0.
# LAN addresses never live in this file: put ROUTER_EMBED_BOXES=name=host:port,... in ~/.config/tepna/ollama-router.env.
#
# MEASURED BASIS (2026-11-09, ollama 0.40.15, memory ollama-backend-verdict): Vulkan generates ~22 % faster, ROCm reads
# prompts 6–11 % faster, embeddings are identical; ONE backend switch costs 13–47 s (reloading a 16–18 GB model), so a
# per-request switch never pays. The policy therefore:
#   1. A model already resident stays where it is (sticky).
#   2. A model that is NOT resident (cold: first use, or after the 30-min idle unload) is loaded on the backend whose
#      predicted time for THIS request is lower — prompt tokens / prompt speed + expected output / generation speed.
#      A cold load costs the same either way, so this choice is free.
#   3. While resident, it moves only when the last WINDOW of traffic would have finished at least 2 × SWITCH_COST faster
#      on the other backend, after a minimum dwell, with nothing in flight.
#   4. Only one chat model is resident on the GPU: loading one unloads chat models on the other backend. Embedding models
#      (bge) are small and may sit beside it.
# Speeds per (model, backend) come from SPEEDS below; an unknown model falls back to DEFAULT (Vulkan). Every decision is logged.
# API: forwards /api/* and /v1/* unchanged (streaming relayed as it arrives); /api/ps and /api/tags merge both GPU servers;
# GET /router/status reports state. Python 3 stdlib only. The router itself binds 127.0.0.1 only.
import http.client, http.server, json, os, re, socketserver, sys, threading, time, collections, statistics

LISTEN = int(os.environ.get('ROUTER_PORT', '11434'))
BACKENDS = {'rocm': int(os.environ.get('ROCM_PORT', '11436')), 'vulkan': int(os.environ.get('VULKAN_PORT', '11435'))}
DEFAULT = os.environ.get('ROUTER_DEFAULT', 'vulkan')
LOG = os.path.expanduser(os.environ.get('ROUTER_LOG', '~/.local/state/finch/ollama-router.log'))
SWITCH_COST, WINDOW, DWELL = 40.0, 20 * 60, 20 * 60          # s; measured switch 13–47 s
SPEEDS = {  # (prompt tok/s, generation tok/s), measured 2026-11-09 (vk-probe.sh, uncached, median of 3)
    ('qwen3.8:27b', 'rocm'): (807, 57.7), ('qwen3.8:27b', 'vulkan'): (725, 70.7),
    ('qwen3-coder:30b', 'rocm'): (3229, 101.0), ('qwen3-coder:30b', 'vulkan'): (3032, 122.9),
}
EMBED_HINT = ('bge', 'embed', 'nomic', 'e5-', 'gte-')
EMBED_TIMEOUT = float(os.environ.get('ROUTER_EMBED_TIMEOUT', '12'))   # 2026-11-14: an embed gets this long from a backend, then the other one
# 2026-11-15 (board #6524): LANES. An embed with two or more inputs is BULK (the indexer): it goes to EMBED_BULK only, waits
# up to BULK_TIMEOUT and is never re-sent to the other backend. Before this, a batch slower than 12 s was sent again to the
# second backend while the first one went on computing it, so one index run filled both single-slot runners and every
# interactive query waited behind it. An embed with one input is INTERACTIVE: the other backend first, 12 s, then one retry.
EMBED_BULK = os.environ.get('ROUTER_EMBED_BULK', 'rocm')
BULK_TIMEOUT = float(os.environ.get('ROUTER_BULK_TIMEOUT', '900'))
# 2026-11-22 (owner order, Kestrel): EMBED BOXES. Two LXC containers on moxie and scale serve bge-m3 on the CPU (~55-70 ms
# a query from the rig). An INTERACTIVE embed of a BOX_MODELS model goes to the healthy boxes first, in turn, BOX_TIMEOUT s
# each, then to the local backends as before. Bulk embeds stay on EMBED_BULK. A box that times out, answers 404 or 5xx is
# sick for SICK_FOR s and is skipped until then (Finch review #7879: a sick box kept last still cost BOX_TIMEOUT each query).
# A box answer is read WHOLE before the client gets a byte, so a box that stalls mid-body still fails over (an embed is small).
# The boxes keep the model loaded (OLLAMA_KEEP_ALIVE=-1 on the box), so a cold load does not eat BOX_TIMEOUT.
ENV_FILE = os.path.expanduser(os.environ.get('ROUTER_ENV_FILE', '~/.config/tepna/ollama-router.env'))
if os.path.exists(ENV_FILE):   # KEY=VALUE lines; the process environment wins over the file
    for _line in open(ENV_FILE):
        _k, _, _v = _line.strip().partition('=')
        if _k and not _k.startswith('#') and _v: os.environ.setdefault(_k.strip(), _v.strip())
EMBED_BOXES = {}
for _item in os.environ.get('ROUTER_EMBED_BOXES', '').split(','):
    if '=' in _item:
        _n, _hp = _item.split('=', 1); _h, _, _pt = _hp.rpartition(':'); EMBED_BOXES[_n.strip()] = (_h, int(_pt))
BOX_MODELS = {m.strip() for m in os.environ.get('ROUTER_BOX_MODELS', 'bge-m3:latest').split(',') if m.strip()}
BOX_TIMEOUT = float(os.environ.get('ROUTER_BOX_TIMEOUT', '3'))
rr = [0]   # round-robin counter over EMBED_BOXES
SICK_FOR = 300; sick = {}   # backend -> time of its last embed timeout; for SICK_FOR seconds embeds try the other backend first
lock = threading.Lock()
inflight = collections.Counter()                      # backend -> requests in flight
history = collections.defaultdict(collections.deque)  # model -> deque of (t, prompt_tok, gen_tok)
placed = {}                                           # model -> (backend, since)

def log(msg):
    os.makedirs(os.path.dirname(LOG), exist_ok=True)
    with open(LOG, 'a') as f: f.write(time.strftime('%Y-%m-%dT%H:%M:%S ') + msg + '\n')

def addr(be): return EMBED_BOXES[be] if be in EMBED_BOXES else ('127.0.0.1', BACKENDS[be])

def box_order(now):
    """The HEALTHY embed boxes for one interactive query, next in turn first. A sick box is left out until SICK_FOR passes."""
    names = list(EMBED_BOXES)
    if not names: return []
    with lock: k = rr[0] % len(names); rr[0] += 1
    names = names[k:] + names[:k]
    return [b for b in names if b not in sick or now - sick[b] >= SICK_FOR]

def call(be, method, path, body=None, timeout=10):
    c = http.client.HTTPConnection('127.0.0.1', BACKENDS[be], timeout=timeout)
    c.request(method, path, body=body, headers={'Content-Type': 'application/json'} if body else {})
    r = c.getresponse(); data = r.read(); c.close(); return r.status, data

# 2026-11-30 (board #10312, Crane): /api/ps CACHE. resident() and in_vram() each read /api/ps on BOTH backends, several
# times per request: about 1,980 reads an hour per backend for 680 embeds (11-30), and each read logs on the backend. One
# read per backend now serves every caller for PS_TTL s. The router's own unload (keep_alive 0) and each finished forward
# drop the cache, so a load or unload the router caused is seen at once. A failed read is cached as None for PS_TTL too:
# a dead backend then costs one connect per window, not one per call. Callers still see a failed read as nothing loaded.
PS_TTL = float(os.environ.get('ROUTER_PS_TTL', '1.5'))
ps_lock = threading.Lock(); ps_cache = {}   # backend -> (time read, list of /api/ps model objects, or None when the read failed)

def ps(be, now=None):
    """The /api/ps model objects of `be`, at most PS_TTL s old; None when the read failed."""
    with ps_lock:
        now = time.time() if now is None else now
        hit = ps_cache.get(be)
        if hit and 0 <= now - hit[0] < PS_TTL: return hit[1]
        try: ms = json.loads(call(be, 'GET', '/api/ps')[1]).get('models', [])
        except Exception: ms = None
        ps_cache[be] = (now, ms); return ms

def ps_stale():
    with ps_lock: ps_cache.clear()

def resident():
    return {be: [m['name'] for m in ps(be) or []] for be in BACKENDS}

# 2026-11-26 (board #9061, decision #9062): an embed goes to a copy that sits WHOLLY IN VRAM when one exists. Ollama keeps ONE
# runner per model on each backend. `doc-search.mjs` asks for `num_gpu: 0` (+ `keep_alive: 1m`) when the card is short of free
# VRAM, and that option RELOADED the shared GPU runner on the CPU ("runner options changed" → "no usable GPU found", ROCm
# journal, 2 reloads since 11-20, both onto the CPU). Option-less requests then reused the CPU runner and reset its 30-min
# keep-alive, so it stayed on the CPU. A resident GPU copy needs no new VRAM, so the CPU request is dropped when one serves it.
def in_vram():
    """backend -> set of model names whose loaded copy sits wholly in VRAM (size_vram >= size > 0)."""
    return {be: {m['name'] for m in ps(be) or [] if m.get('size_vram', 0) >= m.get('size', 0) > 0} for be in BACKENDS}

def embed_pick(model, req, vram):
    """(backend, why) for an embed: its lane's backend when that copy is in VRAM, else a backend whose copy is, else the lane."""
    lane, bulk = embed_lane(req)
    what = f'embed lane: {"bulk" if bulk else "interactive"} ({n_inputs(req)} input)'
    if model in vram.get(lane, ()): return lane, what
    other = next((b for b in BACKENDS if model in vram.get(b, ())), None)
    if other: return other, f'{what}; {lane} holds no VRAM copy, {other} does'
    return lane, f'{what}; no VRAM copy loaded'

def cpu_ask(req):
    o = req.get('options')
    return isinstance(o, dict) and o.get('num_gpu') == 0

def drop_cpu_ask(req):
    """Remove a caller's CPU request (options.num_gpu 0 and the short keep_alive sent with it). True when it changed req.
    Other options stay. Only `num_gpu` is dropped: no embed caller sends `num_ctx` (2026-11-26, every sender targets a chat model)."""
    if not cpu_ask(req): return False
    o = req['options']; del o['num_gpu']
    if not o: del req['options']
    req.pop('keep_alive', None)
    return True

# Kestrel review #9064: a CPU request with NO VRAM copy anywhere still loads the lane backend's shared runner on the CPU, and
# option-less requests then keep it there. So an option-less embed that will reach a backend whose copy is loaded but NOT
# wholly in VRAM unloads that copy first; Ollama then reloads it on the card when the card has room (else on the CPU again).
# At most once per RELOAD_EVERY s per backend, so a full card costs one reload per window, not one per request.
RELOAD_EVERY = 300; reloaded = {}   # backend -> time of the last stale-copy unload

def stale_cpu_copy(model, be, req, res, vram, idle, now):
    """True when `be` holds `model` but not wholly in VRAM, the request asks for no CPU, nothing is in flight there and the
    last unload on `be` is RELOAD_EVERY s old."""
    return (model in res.get(be, ()) and model not in vram.get(be, ()) and not cpu_ask(req) and idle
            and now - reloaded.get(be, 0) >= RELOAD_EVERY)

def n_inputs(req):
    i = req.get('input')
    return len(i) if isinstance(i, list) else 1

def embed_lane(req):
    """(backend, bulk?) for an embed request."""
    bulk = n_inputs(req) >= 2
    return (EMBED_BULK if bulk else next(b for b in BACKENDS if b != EMBED_BULK)), bulk

def is_embed(model, path): return 'embed' in path or any(h in model.lower() for h in EMBED_HINT)

def norm(model): return model if ':' in model else model + ':latest'

def predict(model, be, ptok, gtok):
    pp, gen = SPEEDS.get((norm(model), be), (None, None))
    if pp is None: return 0.0 if be == DEFAULT else 1.0       # unknown model: prefer the default
    return ptok / pp + gtok / gen

def expected_gen(model, req):
    n = (req.get('options') or {}).get('num_predict') or req.get('max_tokens')
    if n and n > 0: return n
    h = [g for _, _, g in history[norm(model)]]
    return statistics.median(h) if h else 300

def prompt_tokens(req):
    txt = req.get('prompt') or ''
    for m in req.get('messages') or []:
        c = m.get('content'); txt += c if isinstance(c, str) else json.dumps(c)
    return len(txt) / 4.0   # ~4 chars per token for English text (test 2026-11-09: 3.5 overestimated 2x on repetitive text)

def choose(model, path, req, vram=None):
    model = norm(model); now = time.time()
    if is_embed(model, path):
        return embed_pick(model, req, in_vram() if vram is None else vram)
    res = resident()
    where = [be for be in BACKENDS if model in res[be]]
    if where:
        be = where[0]; other = 'vulkan' if be == 'rocm' else 'rocm'
        h = [x for x in history[model] if now - x[0] <= WINDOW]
        saving = sum(predict(model, be, p, g) - predict(model, other, p, g) for _, p, g in h)
        since = placed.get(model, (be, now))[1]
        if saving > 2 * SWITCH_COST and now - since >= DWELL and inflight[be] == 0:
            return other, f'switch: last {WINDOW // 60} min would have run {saving:.0f} s faster on {other} (> 2 × {SWITCH_COST:.0f} s)'
        return be, 'resident (sticky)'
    p, g = prompt_tokens(req), expected_gen(model, req)
    t = {be: predict(model, be, p, g) for be in BACKENDS}
    be = min(t, key=t.get)
    return be, f'cold load: predicted {t["rocm"]:.1f} s ROCm vs {t["vulkan"]:.1f} s Vulkan for ~{p:.0f} prompt / {g:.0f} output tokens'

def make_room(model, be):
    """Before a chat model loads on `be`, unload chat models on the other backend (one chat model on the GPU)."""
    if is_embed(model, ''): return
    res = resident()
    for other in BACKENDS:
        for m in res[other]:
            if other != be and not is_embed(m, '') and inflight[other] == 0:
                try: call(other, 'POST', '/api/generate', json.dumps({'model': m, 'keep_alive': 0}).encode(), timeout=60); ps_stale(); log(f'unloaded {m} from {other} to make room on {be}')
                except Exception as e: log(f'could not unload {m} from {other}: {e}')

# 2026-11-29 (board #9873, accepted #9874, Crane): VRAM ADMISSION. The card is shared by both Ollama servers, the reranker
# (tepna-rerank, Vulkan) and the desktop, and each schedules on its own view of free VRAM. On 2026-11-28 a qwen3.8:27b load
# on Vulkan put 64 of 66 layers on the card (22:09 EST); 5 of that day's 7 ring resets followed in 22:13-22:17. So a chat
# model that is not resident loads only when the card's free VRAM covers its weights plus VRAM_RESERVE_GIB (the KV cache,
# compute buffers and the other consumers' growth). Otherwise the request waits, polling every HOLD_POLL s, up to HOLD_FOR s,
# then gets a 503. Each hold is logged with the free VRAM it read. Embeds are exempt: bge stays functional as priority.
# A chat model that is resident but NOT wholly in VRAM is unloaded (keep_alive 0) when idle, so it reloads through the gate.
# Free VRAM that cannot be read is not a number: the load is admitted unchecked, and the log says so.
VRAM_RESERVE_GIB = float(os.environ.get('ROUTER_VRAM_RESERVE_GIB', '2'))
HOLD_FOR = float(os.environ.get('ROUTER_HOLD_FOR', '600')); HOLD_POLL = 5.0
DRM_ROOT = os.environ.get('ROUTER_DRM_ROOT', '/sys/class/drm')
GIB = 1024 ** 3

def card_vram(root=None):
    """(free, total) bytes of the card with the most VRAM, or None when no card reports both counters."""
    root = root or DRM_ROOT; best = None
    try: names = sorted(n for n in os.listdir(root) if re.fullmatch(r'card[0-9]+', n))
    except OSError: return None
    for n in names:
        d = os.path.join(root, n, 'device')
        try:
            with open(os.path.join(d, 'mem_info_vram_total')) as f: total = int(f.read())
            with open(os.path.join(d, 'mem_info_vram_used')) as f: used = int(f.read())
        except (OSError, ValueError): continue
        if best is None or total > best[1]: best = (total - used, total)
    return best

def model_size(model):
    """Bytes of the model's weights from /api/tags on any backend, or None when no backend lists it."""
    for be in BACKENDS:
        try:
            for m in json.loads(call(be, 'GET', '/api/tags')[1]).get('models', []):
                if m.get('name') == model and isinstance(m.get('size'), int) and m['size'] > 0: return m['size']
        except Exception: pass
    return None

def admit(size, vram, reserve=None):
    """(ok, why) for a cold load of `size` bytes against the card's (free, total). An unread figure admits unchecked."""
    reserve = VRAM_RESERVE_GIB if reserve is None else reserve
    if vram is None: return True, 'free VRAM unread: admitted unchecked'
    if size is None: return True, 'model size unknown: admitted unchecked'
    free, need = vram[0], size + reserve * GIB
    rel = '>=' if free >= need else '<'
    why = f'free {free / GIB:.1f} GiB {rel} need {need / GIB:.1f} GiB ({size / GIB:.1f} weights + {reserve:g} reserve)'
    return free >= need, why

def partial_on(model, res, vram):
    """The backends that hold `model` but not wholly in VRAM (some layers on the CPU)."""
    return [be for be in BACKENDS if model in res.get(be, ()) and model not in vram.get(be, ())]

def unload_partial(model, path):
    """Unload an idle chat model that sits partly off the card, at most once per RELOAD_EVERY s per backend."""
    if is_embed(model, path): return
    now = time.time()
    for be in partial_on(model, resident(), in_vram()):
        if inflight[be] == 0 and now - reloaded.get(be, 0) >= RELOAD_EVERY:
            reloaded[be] = now
            try: call(be, 'POST', '/api/generate', json.dumps({'model': model, 'keep_alive': 0}).encode(), timeout=60); ps_stale(); log(f'{path} {model}: unloaded from {be}, not wholly in VRAM; it reloads through the VRAM gate')
            except Exception as e: log(f'could not unload {model} from {be}: {e}')

def hold_for_room(model, path, req):
    """(ok, why) for a chat model: wait until the card has room for a cold load. A resident model or an embed passes."""
    if is_embed(model, path) or any(model in ms for ms in resident().values()): return True, None
    size, t0, held = model_size(model), time.time(), False
    while True:
        with lock: be, _ = choose(model, path, req); make_room(model, be)   # free the other backend's idle chat model first
        ok, why = admit(size, card_vram())
        if ok:
            if held: log(f'{path} {model}: VRAM HOLD released after {time.time() - t0:.0f} s: {why}')
            return True, why
        if not held: log(f'{path} {model}: VRAM HOLD: {why}'); held = True
        if time.time() - t0 >= HOLD_FOR:
            log(f'{path} {model}: VRAM HOLD gave up after {HOLD_FOR:g} s: {why}'); return False, why
        time.sleep(HOLD_POLL)

class H(http.server.BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    def log_message(self, *a): pass
    def send_json(self, code, obj):
        b = json.dumps(obj).encode(); self.send_response(code); self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(b))); self.end_headers(); self.wfile.write(b)
    def do_HEAD(self): self.send_response(200); self.send_header('Content-Length', '0'); self.end_headers()
    def do_GET(self):
        if self.path == '/router/status':
            now = time.time()
            return self.send_json(200, {'resident': resident(), 'placed': placed, 'inflight': dict(inflight),
                                        'boxes': {b: {'addr': f'{h}:{pt}', 'sick': now - sick.get(b, 0) < SICK_FOR} for b, (h, pt) in EMBED_BOXES.items()},
                                        'speeds': {f'{m}|{b}': v for (m, b), v in SPEEDS.items()},
                                        'vram': card_vram(), 'vramReserveGiB': VRAM_RESERVE_GIB})
        if self.path in ('/api/ps', '/api/tags'):
            models = []
            for be in BACKENDS:
                try:
                    for m in json.loads(call(be, 'GET', self.path)[1]).get('models', []):
                        if self.path == '/api/ps': m['backend'] = be; models.append(m)
                        elif not any(x['name'] == m['name'] for x in models): models.append(m)
                except Exception: pass
            return self.send_json(200, {'models': models})
        self.forward(DEFAULT, None)
    def do_DELETE(self): self.do_POST()
    def do_POST(self):
        n = int(self.headers.get('Content-Length') or 0); body = self.rfile.read(n) if n else b''
        try: req = json.loads(body) if body else {}
        except Exception: req = {}
        model = req.get('model') or req.get('name') or ''
        if not model: return self.forward(DEFAULT, body)
        if req.get('keep_alive') in (0, '0', '0s') and not (req.get('prompt') or req.get('messages')):   # an unload (ollama stop)
            for be, ms in resident().items():
                if norm(model) in ms: ps_stale(); return self.forward(be, body)
            return self.forward(DEFAULT, body)
        if not is_embed(model, self.path):
            unload_partial(norm(model), self.path)
            ok, why_hold = hold_for_room(norm(model), self.path, req)
            if not ok: return self.send_json(503, {'error': f'router: no room on the card after {HOLD_FOR:g} s: {why_hold}'})
        with lock:
            vram = in_vram() if is_embed(model, self.path) else None
            be, why = choose(model, self.path, req, vram)
            if vram is not None and norm(model) in vram.get(be, ()) and drop_cpu_ask(req):
                body = json.dumps(req).encode(); why += '; dropped num_gpu 0, a VRAM copy serves it'
            m = norm(model); local = vram is not None and (embed_lane(req)[1] or m not in BOX_MODELS or not EMBED_BOXES)
            if local and stale_cpu_copy(m, be, req, resident(), vram, inflight[be] == 0, time.time()):
                reloaded[be] = time.time()
                try: call(be, 'POST', '/api/generate', json.dumps({'model': m, 'keep_alive': 0}).encode(), timeout=60); ps_stale(); why += f'; unloaded the copy on {be} that was not in VRAM'
                except Exception as e: log(f'could not unload {m} from {be}: {e}')
            if norm(model) not in resident()[be]:
                make_room(model, be); placed[norm(model)] = (be, time.time())
            inflight[be] += 1
        log(f'{self.path} {model} -> {be}: {why}')
        try: self.forward(be, body, model, bulk=is_embed(model, self.path) and embed_lane(req)[1])
        finally:
            ps_stale()   # the forward may have loaded or unloaded a model
            with lock: inflight[be] -= 1
    def box_lane(self, body, model):
        """Serve one interactive embed from a healthy box. True when a box answered 200; False sends it to the GPU."""
        hdr = {k: v for k, v in self.headers.items() if k.lower() not in ('host', 'content-length', 'connection')}
        tried = []
        for b in box_order(time.time()):
            tried.append(b)
            try:
                c = http.client.HTTPConnection(*addr(b), timeout=BOX_TIMEOUT)
                c.request(self.command, self.path, body=body, headers=hdr); r = c.getresponse(); data = r.read(); c.close()
            except Exception as e:
                sick[b] = time.time(); log(f'{self.path} {model}: no whole answer from box {b} in {BOX_TIMEOUT:g} s ({type(e).__name__}); sick {SICK_FOR} s'); continue
            if r.status != 200:
                if r.status == 404 or r.status >= 500: sick[b] = time.time()   # model absent or box broken; a 400 is the request's fault
                log(f'{self.path} {model}: box {b} answered http {r.status}; trying the next'); continue
            self.send_response(200)
            for k, v in r.getheaders():
                if k.lower() not in ('content-length', 'transfer-encoding', 'connection'): self.send_header(k, v)
            self.send_header('Content-Length', str(len(data))); self.end_headers(); self.wfile.write(data); self.wfile.flush()
            return True
        if tried: log(f'{self.path} {model}: boxes {",".join(tried)} gave no answer; the local backends serve it')
        return False
    def forward(self, be, body, model=None, bulk=False):
        # 2026-11-14 (board #6315): an EMBED that gets no answer from its backend in EMBED_TIMEOUT s is retried ONCE on the
        # other backend, before any byte went to the client. A hung ROCm runner then costs one timeout, not the fleet's search.
        emb = bool(model) and is_embed(model, self.path)
        tries = [be] + ([b for b in BACKENDS if b != be] if emb and not bulk else [])
        if emb and not bulk and time.time() - sick.get(be, 0) < SICK_FOR: tries.reverse()
        if emb and not bulk and norm(model) in BOX_MODELS and self.box_lane(body, model): return
        r = None; err = None
        hdr = {k: v for k, v in self.headers.items() if k.lower() not in ('host', 'content-length', 'connection')}
        for b in tries:
            try:
                c = http.client.HTTPConnection('127.0.0.1', BACKENDS[b], timeout=BULK_TIMEOUT if bulk else EMBED_TIMEOUT if emb else 1800)
                c.request(self.command, self.path, body=body, headers=hdr); r = c.getresponse()
                if b != be: log(f'{self.path} {model}: embed served by {b} ({be} is marked sick or gave no answer in {EMBED_TIMEOUT:g} s)')
                break
            except Exception as e:
                err = e; r = None
                if emb and not bulk: sick[b] = time.time()
                if emb: log(f'{self.path} {model}: no answer from {b} in {BULK_TIMEOUT if bulk else EMBED_TIMEOUT:g} s ({type(e).__name__}{", bulk" if bulk else ""})')
        if r is None:
            return self.send_json(502, {'error': f'router: backend {be} unreachable: {err}'})
        self.send_response(r.status)
        for k, v in r.getheaders():
            if k.lower() not in ('content-length', 'transfer-encoding', 'connection'): self.send_header(k, v)
        self.send_header('Transfer-Encoding', 'chunked'); self.end_headers()
        last = b''
        while True:
            chunk = r.read1(65536) if hasattr(r, 'read1') else r.read(65536)
            if not chunk: break
            last = (last + chunk)[-8192:]
            self.wfile.write(b'%x\r\n' % len(chunk) + chunk + b'\r\n'); self.wfile.flush()
        self.wfile.write(b'0\r\n\r\n'); self.wfile.flush(); c.close()
        if model:   # learn the traffic shape from ollama's own counters in the final object
            try:
                fin = json.loads(last.strip().split(b'\n')[-1])
                p, g = fin.get('prompt_eval_count'), fin.get('eval_count')
                if p is None and 'usage' in fin: p, g = fin['usage'].get('prompt_tokens'), fin['usage'].get('completion_tokens')
                if p is not None:
                    h = history[norm(model)]; h.append((time.time(), p, g or 0))
                    while h and time.time() - h[0][0] > WINDOW: h.popleft()
            except Exception: pass

class S(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True; allow_reuse_address = True

if __name__ == '__main__':
    if '--selftest' in sys.argv:
        assert norm('bge-m3') == 'bge-m3:latest' and is_embed('bge-m3:latest', '/api/generate')
        assert predict('qwen3.8:27b', 'vulkan', 100, 500) < predict('qwen3.8:27b', 'rocm', 100, 500)        # chat → Vulkan
        assert predict('qwen3.8:27b', 'rocm', 60000, 20) < predict('qwen3.8:27b', 'vulkan', 60000, 20)       # long prompt, short answer → ROCm
        assert predict('unknown:1b', DEFAULT, 9, 9) < predict('unknown:1b', 'rocm' if DEFAULT == 'vulkan' else 'vulkan', 9, 9)
        other = next(b for b in BACKENDS if b != EMBED_BULK)
        assert embed_lane({'input': ['a', 'b']}) == (EMBED_BULK, True) and embed_lane({'input': ['a']}) == (other, False)
        assert embed_lane({'input': 'a'}) == (other, False) and embed_lane({}) == (other, False)
        EMBED_BOXES.clear(); EMBED_BOXES.update({'a': ('192.0.2.1', 1), 'b': ('192.0.2.2', 2)})   # TEST-NET-1, never routed
        o1, o2 = box_order(0), box_order(0)
        assert o1[0] != o2[0] and sorted(o1) == ['a', 'b']                                          # boxes alternate
        sick[o1[0]] = time.time(); assert box_order(time.time()) == [o2[0]]; sick.clear()         # a sick box is skipped
        sick['a'] = time.time() - SICK_FOR - 1; assert 'a' in box_order(time.time()); sick.clear()  # ...until SICK_FOR passes
        assert addr('a') == ('192.0.2.1', 1) and addr('rocm') == ('127.0.0.1', BACKENDS['rocm'])
        m, bulk2, one = 'bge-m3:latest', {'input': ['a', 'b']}, {'input': 'a'}
        assert embed_pick(m, bulk2, {EMBED_BULK: {m}, other: set()})[0] == EMBED_BULK                 # lane copy in VRAM: stay
        assert embed_pick(m, bulk2, {EMBED_BULK: set(), other: {m}})[0] == other                      # lane copy on CPU: the VRAM one
        assert embed_pick(m, one, {EMBED_BULK: {m}, other: set()})[0] == EMBED_BULK
        assert embed_pick(m, bulk2, {EMBED_BULK: set(), other: set()})[0] == EMBED_BULK               # no VRAM copy: lane as before
        r1 = {'input': 'a', 'options': {'num_gpu': 0}, 'keep_alive': '1m'}
        assert drop_cpu_ask(r1) and r1 == {'input': 'a'}
        r2 = {'input': 'a', 'options': {'num_gpu': 0, 'num_ctx': 512}, 'keep_alive': '1m'}
        assert drop_cpu_ask(r2) and r2 == {'input': 'a', 'options': {'num_ctx': 512}}
        for r in ({'input': 'a'}, {'input': 'a', 'options': {'num_gpu': 99}, 'keep_alive': '1m'}, {'options': None}):
            before = json.dumps(r); assert not drop_cpu_ask(r) and json.dumps(r) == before          # no CPU ask: untouched
        res, cold = {EMBED_BULK: [m], other: []}, {EMBED_BULK: set(), other: set()}
        assert stale_cpu_copy(m, EMBED_BULK, bulk2, res, cold, True, 1e9)                              # CPU copy, no CPU ask: unload
        assert not stale_cpu_copy(m, EMBED_BULK, bulk2, res, {EMBED_BULK: {m}}, True, 1e9)            # copy in VRAM: keep
        assert not stale_cpu_copy(m, EMBED_BULK, {'input': ['a', 'b'], 'options': {'num_gpu': 0}}, res, cold, True, 1e9)  # CPU asked
        assert not stale_cpu_copy(m, EMBED_BULK, bulk2, res, cold, False, 1e9)                         # in flight: keep
        assert not stale_cpu_copy(m, other, bulk2, res, cold, True, 1e9)                               # nothing loaded there
        reloaded[EMBED_BULK] = 1e9 - 10; assert not stale_cpu_copy(m, EMBED_BULK, bulk2, res, cold, True, 1e9); reloaded.clear()
        import tempfile
        G = GIB
        assert admit(16 * G, (17 * G, 20 * G), 2) == (False, 'free 17.0 GiB < need 18.0 GiB (16.0 weights + 2 reserve)')  # 22:09 shape: hold
        assert admit(16 * G, (18 * G, 20 * G), 2)[0] and admit(16 * G, (18 * G, 20 * G), 2)[1].startswith('free 18.0 GiB >= ')  # room: admit
        assert admit(16 * G, None, 2) == (True, 'free VRAM unread: admitted unchecked')                     # unread is not a zero
        assert admit(None, (1 * G, 20 * G), 2) == (True, 'model size unknown: admitted unchecked')
        assert not admit(1 * G, (2 * G, 20 * G), 2)[0]                                                    # the reserve binds alone
        with tempfile.TemporaryDirectory() as t:
            assert card_vram(t) is None                                                                   # no card: unread
            for n, tot, used in (('card0', 2 * G, 1 * G), ('card1', 20 * G, 3 * G), ('card1-DP-1', 99 * G, 0)):
                os.makedirs(os.path.join(t, n, 'device'))
                for k, v in (('total', tot), ('used', used)):
                    with open(os.path.join(t, n, 'device', f'mem_info_vram_{k}'), 'w') as f: f.write(str(v))
            assert card_vram(t) == (17 * G, 20 * G)                                     # the biggest card; a connector dir is no card
            with open(os.path.join(t, 'card1', 'device', 'mem_info_vram_used'), 'w') as f: f.write('x')
            assert card_vram(t) == (1 * G, 2 * G)                                       # an unreadable card is skipped, not zeroed
        q = 'qwen3.8:27b'
        assert partial_on(q, {'vulkan': [q], 'rocm': []}, {'vulkan': set()}) == ['vulkan']              # 64/66 layers: partial
        assert partial_on(q, {'vulkan': [q]}, {'vulkan': {q}}) == [] and partial_on(q, {}, {}) == []    # whole, or not loaded
        assert hold_for_room('bge-m3:latest', '/api/embed', {}) == (True, None)                          # embeds are exempt
        real, reads = call, []
        def fake(be, method, path, body=None, timeout=10):
            reads.append(be)
            if be == 'rocm': raise OSError('down')
            return 200, json.dumps({'models': [{'name': q, 'size': 9, 'size_vram': 9}]}).encode()
        call = fake; ps_stale()
        assert resident() == {'rocm': [], 'vulkan': [q]} and in_vram() == {'rocm': set(), 'vulkan': {q}}
        assert sorted(reads) == ['rocm', 'vulkan']                                       # 2 callers, 1 read per backend
        assert ps('vulkan', time.time() + PS_TTL + 1) == [{'name': q, 'size': 9, 'size_vram': 9}] and len(reads) == 3  # expired: re-read
        assert ps('rocm') is None and len(reads) == 3                                    # a failed read is cached, as None
        ps_stale(); resident(); assert len(reads) == 5                                   # an unload drops the cache
        call = real; ps_stale()
        print('ollama-router selftest ok'); sys.exit(0)
    log(f'start: listen {LISTEN}, backends {BACKENDS}, default {DEFAULT}')
    S(('127.0.0.1', LISTEN), H).serve_forever()
