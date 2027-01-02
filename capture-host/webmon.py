# tepna-capture — webmon.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# The box's on-device CONTROL + LIVE-MONITOR surface (Tepna Vigil hero live-view, HEALTH-BOX-VISION
# §4). This is a HOST surface, not a bundled Dex app — it is NOT gated by the bundler/provenance
# suite; it drives BLE (scan/bond/forget) and streams live samples the daemon is already decoding.
# Bind to the LAN/bedside box only (never WAN); reach it remotely via Tailscale (§8 / PHI statement).
#
# Endpoints:
#   GET  /                     -> monitor.html
#   GET  /workbench            -> workbench.html, the opening page of the workbench (+ its .css and .js)
#   GET  /workbench-scope      -> what each stream sends now, in the frame of the opening page
#   GET  /workbench-sessions   -> the nights and their recordings, in the frame of the opening page
#   GET  /workbench-analysis   -> what a night opens, and the trends, in the frame of the opening page
#   GET  /workbench-evidence   -> the grade of each metric, and the clocks, in the frame of the opening page
#   GET  /workbench-archive    -> the disk, the second copy and the seal of each night, in the frame of the opening page
#   GET  /api/summary          -> the fields of /api/state that the opening page draws
#   GET  /api/state            -> remembered devices (+ live status), stream metadata, adapter
#   POST /api/scan             -> discover advertising devices (bonding.scan)
#   POST /api/bond   {address} -> Just-Works bond (bonding.bond) — REQUIRED before H10 PMD holds
#   POST /api/forget {address} -> remove bond + drop from remembered
#   POST /api/remember {device}-> persist to config.yaml (auto-connect) + hot-start capture
#   GET  /api/stream/{key}     -> Server-Sent-Events live waveform (one stream)

from __future__ import annotations
import datetime as _dt
import asyncio, errno, hmac, json, logging, os, re, tempfile, time as _time
from collections.abc import Callable
from aiohttp import web
import copy
import yaml
import as11_link
import bonding
import daemon_control
import gattmap
import clockcfg
import cpap_spool_caller
import offline_lock
import loss_audit
import night_note as _note
import probe_night as _probe
import muse_athena
import polar_pmd as pmd  # for SDK_MODE — the feature bit, named once, not spelled "0x9" here
import polar_psftp
import nightarchive
import storage_targets
import stitch_31d as _stitch
import alerts
import archive_nights as _archive_nights
import battery_history
import timeline as _timeline
import nights_index as _nights
import nights_rows as _nights_rows
import nightqc as _nightqc
import ble_series as _ble
import mem_series as _mem
import heap_series as _heap
import metrics_text as _metrics
import build_id
import seal
import sealbox
import sealfmt
import settings_schema
import wifi_join
import wifi_uplink
import workbench as _workbench
from writers import canonical_address, missing_identity, StreamWriter

_HERE = os.path.dirname(os.path.abspath(__file__))
_log = logging.getLogger("tepna.webmon")

# The 31-day stitch tool names the monitor serves at /api/stitched/<tool>.
# Keys are the URL segment; values are the on-disk directory under
# /srv/tepna/stitched/. The handler looks the directory up in this table so
# the request string never reaches the path builder (CodeQL py/path-injection).
_STITCH_TOOL_DIRS = {
    "3corner": "3corner",
    "3corner_fused": "3corner_fused",
    "pat_h10_verity": "pat_h10_verity",
    "pat_h10_o2ring": "pat_h10_o2ring",
    "pat_verity_o2ring": "pat_verity_o2ring",
    "pat_fused": "pat_fused",
}

# A device address reaches bonding.* which f-string-interpolates it into a newline-delimited
# bluetoothctl stdin script (VIGIL-DEEP-ANALYSIS §2A) — so an address carrying a newline could inject
# control commands (power off / remove <other-sensor>). Validate the EXACT MAC shape at this boundary.
_MAC_RE = re.compile(r"^[0-9A-Fa-f]{2}(:[0-9A-Fa-f]{2}){5}$")

# Timeline cache bounds. MODULE level, not locals inside `make_app`, so the relationship between the
# TTL and monitor.html's poll interval is assertable — that relationship is the defect, not the value
# (see the block above `_tl_cache`), and a constant a test cannot import is a constant nothing guards.
_TL_CACHE_TTL_S = 300.0
_BH_CACHE_TTL_S = 300.0  # the Batteries card's history: levels move in 10 % steps over days


def _with_age(out: dict, built: float, now: float, ttl_s: float) -> dict:
    """A cached body with its age beside it (Shrike report 861 S1).

    A cache hit inside the TTL was byte-identical to the fresh build, so a page polling every minute
    could not tell a body built now from one built 290 s ago. The bound was real and invisible. The
    age and the window travel with every answer, fresh (age 0) or cached, on the monotonic clock the
    cache itself keys on."""
    return {**out, "cache": {"age_s": round(now - built, 6), "ttl_s": ttl_s}}


_TL_CACHE_MAX = 8
# The night-folder shape, for the probe endpoint's name check. `nights_index` keeps the same pattern
# for its own listing; this one guards a WRITE, so it lives beside the handler that performs it.
_NIGHT_NAME = re.compile(r"\d{4}-\d{2}-\d{2}")


def newest_night(captures: str) -> str:
    """The night folder being WRITTEN — the newest DATA WRITE, never the newest name, never the newest
    FOLDER, and `""` when nothing in the tree holds capture data.

    A directory's mtime records ENTRY CREATION and nothing else: creating the folder and its first file
    sets it, an append to that file leaves it unchanged, and creating a second entry moves it (measured
    2026-10-21 on tmpfs). Capture writers append all night, so a directory-mtime read cannot see a
    session at all — and at 00:00 the box creates tomorrow's folder and writes sidecars into it while
    every sensor keeps appending to the session's START-date folder. That decoy is lexically newer AND
    the only folder whose directory mtime just moved, so both the name read and the folder-mtime read
    land on the folder holding no data. `nightqc.newest_data_mtime` already pays for the right answer —
    per-FILE mtimes with the sidecars excluded — and the incident in its docstring is the price of
    getting this wrong: nine streams reported absent against 942 MB of healthy tri-device recording.
    ONE copy here: the timeline shows this folder, and the probe toggle starts from it (`written_night`).

    §∅: a tree whose folders hold no capture file has no folder being written, so the answer is `""`
    and both call sites report the absence. It is never the newest directory as a stand-in.

    The tie-break is the NAME, so an equal newest write resolves the same way on every box: `max` keeps
    the first maximal element, which is whichever name `os.listdir` happens to yield first, and that
    reds a test on one runner and passes it on another.

    `sorted(... or True)` stood in the timeline handler until 2026-08-01: an `or True` makes the whole
    condition constant, so the filter selected nothing and the sort was thrown away by the `max` on the
    next line."""
    try:
        names = os.listdir(captures)
    except OSError:
        return ""
    best: tuple[float, str] | None = None
    for n in names:
        path = os.path.join(captures, n)
        if not os.path.isdir(path):
            continue
        m = _nightqc.newest_data_mtime(path)
        if m is None:
            continue
        cand = (m, n)
        if best is None or cand > best:
            best = cand
    return "" if best is None else best[1]


def written_night(captures: str) -> str:
    """The NIGHT whose data is being written, or `""`: the evening date, which the folder may not carry.

    A session that starts after midnight goes into the folder of the new date, and the judge counts it in
    the night of the evening before (`nightqc.night_key_band`, noon to noon). A probe mark in the new folder
    declares the NEXT night. So the start stamp of the newest file decides, and not its folder. A file with no
    stamp keeps the night of its folder. The folder of that evening can be absent, and the caller looks."""
    folder = newest_night(captures)
    noon = _nightqc.floating_stamp_s(folder.replace("-", "") + "120000")
    if noon is None:
        return ""
    begin = _nightqc.night_key_band(noon)[0]

    def of_this_evening(name: str) -> bool:
        ts = _nightqc._session_of(name)
        return ts is None or ts >= begin

    path = os.path.join(captures, folder)
    # ALL FILES FIRST, AND `>=`. Capture writes while this reads. A write between the two reads then makes
    # the evening's time newer than the time of all files, and it keeps the right folder.
    newest = _nightqc.newest_data_mtime(path)
    evening = _nightqc.newest_data_mtime(path, keep=of_this_evening)
    if newest is None or (evening is not None and evening >= newest):
        return folder
    return (_dt.date.fromisoformat(folder) - _dt.timedelta(days=1)).isoformat()


def _adapter_now(status: dict, adapter_mac) -> tuple:
    """The radio capture is on NOW, and whether the box lists it: `(mac, present)`.

    `make_app` binds `adapter_mac` once, from the config pin at start-up. A failover moves the process
    pin, and `status_loop` republishes it as `status["adapter"]` each round, so that key wins once it
    exists (API sweep, 2026-12-14, webmon.py `/api/state`). `present` reads the watchdog's radio roster:
    `False` when the roster lists the pin with no controller, `True` when a controller holds it, and
    `None` when no roster exists yet or the roster has no row for it."""
    mac = status["adapter"] if "adapter" in status else adapter_mac
    roster = status.get("adapter_hci")
    row = roster.get(mac.upper()) if isinstance(mac, str) and isinstance(roster, dict) else None
    return mac, (bool(row.get("hci")) if isinstance(row, dict) else None)


def _adapter_listed(status: dict, mac) -> "bool | None":
    """Whether BlueZ lists the radio capture is on, from the same roster row as `_adapter_now`. `None`
    where nothing measured it. A radio can be present and not listed, and no sensor connects on it."""
    roster = status.get("adapter_hci")
    row = roster.get(mac.upper()) if isinstance(mac, str) and isinstance(roster, dict) else None
    said = row.get("bluez_lists") if isinstance(row, dict) else None
    return said if isinstance(said, bool) else None


def _valid_mac(a) -> bool:
    # fullmatch, NOT match: Python's `$` also matches just BEFORE a trailing newline, so
    # "AA:BB:CC:DD:EE:FF\n" passed the anchored pattern. Not a command injection — `$` permits only a
    # LONE trailing newline with nothing after it, so the worst it put into bonding's bluetoothctl
    # script was a blank line — but /api/remember persists the address to config.yaml, and an address
    # with a trailing newline never matches a real BLE address again. That is precisely the failure
    # writers.IDENTITY_FIELDS exists to stop: "remembered ✓", then silently never captured, for the
    # rest of the box's life (VIGIL-HARDENING-III §2).
    return isinstance(a, str) and bool(_MAC_RE.fullmatch(a))


def _address(a) -> str | None:
    """A BLE address in its one form (upper case), or None when `a` is no BLE address.

    `_MAC_RE` accepts both cases, and each endpoint compared the text as it came. A lower-case request
    thus bonded a device, and then `remember` stored a second entry for it."""
    return a.upper() if _valid_mac(a) else None


def _entry_of(devices, a) -> dict | None:
    """The config entry of the device with address `a`: the exact spelling first, then the same address.

    Two old entries can hold one device in two spellings. They stay as they are, and each one is
    reachable by its own spelling. A value that is no text finds nothing."""
    if not isinstance(a, str):
        return None
    exact = [d for d in devices or [] if d.get("address") == a]
    want = _address(a)
    same = [d for d in devices or [] if want is not None and _address(d.get("address")) == want]
    return next(iter(exact + same), None)


def _spelling(devices, a) -> str:
    """The address that the daemon knows this device by. The runners, the pause and the ring queues are
    keyed by the text in config.yaml, so a request in another spelling must not reach them as it came."""
    return (_entry_of(devices, a) or {"address": _address(a)})["address"]


def _token_bytes(raw) -> tuple[bytes | None, str | None]:
    """`(token, None)`, `(None, None)` for no token, or `(None, reason)` for a value that is no text.

    Only an absent key, `null` and an empty text mean "no token". A `0` or a `false` was "no token" too, so
    it left the control surface open. A number is never changed to text: YAML reads `0123` as 83, and the
    text "83" is not what the operator wrote. Bytes, because `hmac.compare_digest` refuses text that is not ASCII."""
    if raw is None or raw == "":
        return None, None
    if not isinstance(raw, str):
        return None, "web.token in config.yaml is not text, so each control request is refused: put it in quotes"
    return raw.encode("utf-8", "surrogatepass"), None


_HCI_RE = re.compile(r"^hci[0-9]{1,2}$")
_PAIR_ACTIONS = ("start", "passkey", "cancel", "status", "forget", "radios", "scan")
#: The members of a pairing reply that say what HAPPENED — and none that carry a secret.
_PAIR_LOG_KEYS = (
    "ok",
    "awaiting",
    "already",
    "unreachable",
    "verified",
    "stored",
    "session_ok",
    "forgotten",
    "cancelled",
    "ble_addr",
    "adapter",
    "error",
    "session_error",
)


def _pair_summary(res) -> str:
    """A pairing reply as one log phrase: its outcome members, and a scan as a count with addresses."""
    if not isinstance(res, dict):
        return repr(res)[:200]
    bits = [f"{k}={res[k]}" for k in _PAIR_LOG_KEYS if k in res]
    if isinstance(res.get("found"), list):
        addrs = [str(h.get("addr")) for h in res["found"] if isinstance(h, dict)]
        bits.append("found=" + (",".join(addrs) or "none"))
    if isinstance(res.get("radios"), list):
        bits.append(f"radios={len(res['radios'])}")
    return " ".join(bits)


# Every stream name the box can actually write. The floor under the per-device firmware check in
# settings_post: that check is skipped when the device has never connected since boot, and an
# allowlist that exists only while a sensor is up is not an allowlist (CAPTURE-HOST-DEEP-AUDIT §D4).
# Derived from the writer layouts so it cannot drift from what a runner can open, plus the two the
# non-PMD runners add (`spo2` from the ring, `eeg` from the Muse child tool).
KNOWN_STREAMS = frozenset(StreamWriter.HEADERS) | {"spo2", "eeg"}

# A body that is not a JSON OBJECT. Distinct from `{}` on purpose (CAPTURE-HOST-DEEP-AUDIT §D1/§D3):
# `{}` is a caller who sent an object and omitted the keys, which several endpoints treat as a
# deliberate instruction; this is a caller whose request never arrived intact, which is never an
# instruction to do anything.
BAD_BODY = object()


# ── A TIME SYNC PAUSES LIVE CAPTURE, AND THE PRESS NEVER PRICED IT ──────────────────────────────────
#
# RESIDUE `2026-09-25-manual-time-sync-pauses-live-capture`. Setting a Polar's clock is an OFFLINE
# RECORDING operation: the link is torn down, the device is paused, and the stream resumes on a new
# segment. `/api/timesync/all` does it to every Polar in sequence, so one press pays the price several
# times over. Measured on vigil 2026-09-24 from a single press at 22:00:54 — the Verity lost 44.0 s and
# then 13.0 s, the H10 21.0 s and then 11.0 s, and the H10 came back reading 2000-01-01: a 2.44e8 s
# device-clock step, logged by ECGSEAMS at 22:01:29.526, which FAILed that night's H10 timebase.
#
# The remedy is the ON-BODY GUARD this box already runs for the three self-killing daemon verbs: name
# what is on a body, quote the price, and let an explicit `force` through. It is deliberately NOT a
# refusal during a recording — the owner needed this button mid-night on 2026-09-24, with the H10
# reading 2000-01-01 and only a sync able to fix it. A control that cannot be used when it is needed
# is not a safer control.
TIMESYNC_COST = {
    "measured": "2026-09-24 22:00:54 on vigil, one press of sync host + devices",
    "gaps_sec": {"Polar Verity Sense": [44.0, 13.0], "Polar H10": [21.0, 11.0]},
    "device_clock_risk": (
        "the H10 resumed across a 2.44e8 s device-clock step (it came back reading 2000-01-01), "
        "which FAILed that night's H10 timebase"
    ),
}


async def _body(req):
    """The request's JSON object, `{}` when there is no body, or `BAD_BODY`.

    `BAD_BODY` covers two things that used to be collapsed into `{}` or to raise 500:

      * a body that does not decode as JSON (CAPTURE-HOST-DEEP-AUDIT §D1) — returning `{}` for it is
        what let `POST /api/storage` answer 200 and PERSIST the deletion of the configured offload
        target. The handler's own docstring promised the opposite ("a rejected target leaves the
        previous one running rather than half-applying"): an unparseable body was never *rejected*, it
        was applied as a clear;
      * valid JSON that is not an object — `null`, `[]`, `"x"`, `3` (§D3). `_body` guarded only a
        DECODE error, so these reached handlers as non-dicts and 500'd on `.get`.

    An ABSENT body still maps to `{}`: several endpoints legitimately mean "use the defaults" by
    posting nothing. A handler for which that is not true says so itself — see `storage_post`."""
    if not req.body_exists:
        return {}
    try:
        d = await req.json()
    except Exception:
        return BAD_BODY
    if not isinstance(d, dict):
        return BAD_BODY
    if "address" in d:  # one form for each handler, so a request finds the device that the config names
        d["address"] = canonical_address(d["address"])
    return d


def _bad_body_response():
    return web.json_response({"ok": False, "error": "request body must be a JSON object"}, status=400)


# Written at the top of every machine-emitted config.yaml. The file is UI-owned and `yaml.safe_dump`
# cannot round-trip comments (CAPTURE-HOST-DEEP-AUDIT §D5), so rather than let an operator discover
# that by losing 20 lines of their own notes, the file says what it is and where the prose lives.
_CFG_BANNER = (
    "# WRITTEN BY THE TEPNA MONITOR — comments in this file are NOT preserved.\n"
    "# Every save (settings / remember / forget / storage) re-emits it from the in-memory config, and\n"
    "# the YAML emitter has no comment round-trip. Keep notes in config.example.yaml, which is version\n"
    "# controlled and never written by the box.\n"
)

_comment_loss_warned = False

# The banner's own lines, derived FROM the banner rather than restated as substrings. The previous
# version listed three phrases to skip and missed the fourth line ("# controlled and never written by
# the box."), so a freshly machine-written config.yaml — one with no operator comments in it at all —
# was reported as carrying comments, and the box warned about losing notes nobody had written. Deriving
# the set means it cannot drift from the banner again.
_BANNER_LINES = frozenset(ln.strip() for ln in _CFG_BANNER.splitlines() if ln.strip())

# MODULE SCOPE, not inside `make_app`: this is a pure constant, and a constant defined inside a
# 2300-mutant function makes every edit to it — including a type annotation — pull that whole
# function into the diff-scoped mutation gate. Measured 2026-09-27: the four-line annotation below
# put `webmon.x_make_app` in scope and the leg had produced a 455 MB mutant file and no verdict
# after 87 minutes. A module-level line has no enclosing function, so the gate skips the file and
# says so. Nothing else changes: the two readers below are closures and still see it.
# Measured bytes/sec, PER DEVICE — the same stream name costs very different amounts on different
# hardware, so a single global table lies. H10 ACC runs at 200 Hz (11.4 kB/s) while the Verity's runs
# at 52 Hz (2.9 kB/s): quoting one number for "acc" overstated the Verity by ~4x. Measured on this
# host 2026-07-18 over real captures.
# (bytes/sec, at_rate_hz) measured on this host 2026-07-18. Cost scales with the CHOSEN rate — a
# fixed MB figure would start lying the moment a rate is changed, which is the whole point of the
# dropdown. Per device, because the same stream name costs very different amounts on different
# hardware (H10 ACC 200 Hz vs Verity ACC 52 Hz).
# ANNOTATED because the rows are NOT the same type by inference — H10/Verity carry int rates and
# the O2Ring a float one (125.738, the observed ROW rate), so the join is `object` and the two
# `.items()` readers below stop type-checking. The table is uniform in MEANING: (bytes/sec, rate).
_BPS_BY_MODEL: dict[str, dict[str, tuple[float, float]]] = {
    "H10": {"ecg": (7800, 130), "acc": (11400, 200), "hr": (35, 1)},
    "Verity": {"ppg": (3750, 55), "acc": (2950, 52), "gyro": (2800, 52), "mag": (2950, 50), "ppi": (30, 1)},
    # O2Ring ppg: 6200 B/s measured while the stream ran at its observed ROW rate (~125.7 = 125.000 ADC
    # samples + inserted `156` beat markers), NOT the 125.000 ADC clock — a throughput calibration is
    # bytes over the rate the wire actually carried. DEVICE-RATE-TRUTH §2; cf. capture.O2PPG_FS_DEFAULT.
    "O2Ring": {"spo2": (60, 1), "ppg": (6200, 125.738)},
}


def _has_comments(path: str) -> bool:
    """True when the file on disk carries operator comments this save is about to drop. Cheap, and
    deliberately ignores the banner we wrote ourselves.

    ADVISORY ONLY, SO IT MUST NOT BE ABLE TO FAIL A SAVE. `_save()` calls this inside its own
    try/except, so anything raised here is swallowed into `return False` and surfaces to the operator
    as "config write failed (disk?)" — a wrong reason for an unwritable disk that is fine. A
    non-UTF-8 byte anywhere in config.yaml (an accented device name typed in a Latin-1 editor) used to
    do exactly that and made the whole settings UI unusable until somebody found the byte."""
    try:
        with open(path, encoding="utf-8") as fh:
            for line in fh:
                t = line.strip()
                # `# WRITTEN BY THE TEPNA MONITOR` is matched by prefix as well, so a banner emitted by
                # an older build — whose wording differs from today's — is still not mistaken for prose.
                if t.startswith("#") and t not in _BANNER_LINES and not t.startswith("# WRITTEN BY THE TEPNA MONITOR"):
                    return True
    except (OSError, UnicodeDecodeError):
        return False
    return False


def _warn_comment_loss(path: str) -> None:
    global _comment_loss_warned
    _comment_loss_warned = True
    _log.warning(
        "config: %s carries comments that this save will DROP — the monitor owns this file "
        "and the YAML emitter cannot round-trip comments. Keep notes in config.example.yaml.",
        path,
    )


def from_another_site(headers) -> bool:
    """True when a browser says that a page of another site sent this request.

    A page cannot write `Sec-Fetch-Site` or `Origin`: the browser does. `Sec-Fetch-Site` answers first, and
    a browser sends it only to https and to localhost. On plain http, `Origin` must name the host that the
    request is for. The scheme is not compared, because a proxy can end TLS before this process. A request
    with neither header comes from a program, such as curl, and not from a page.

    LIMIT: this trusts the host name in the request. It holds no list of the names of the box."""
    site = headers.get("Sec-Fetch-Site")
    if site is not None:
        return site not in ("same-origin", "none")
    origin = headers.get("Origin")
    if origin is None:
        return False
    host = headers.get("Host")
    return host is None or origin.partition("://")[2].lower() != host.lower()


# The characters of vendor, model and device ID. All three go into the name of each capture file, where `_`
# separates the fields (`writers.capture_filename`), so `_` is not one of them and neither is a separator
# of a path. The first character is a letter or a digit, so no value is `..` and no file is hidden.
_FILE_NAME_TEXT = re.compile(r"[A-Za-z0-9][A-Za-z0-9 .-]{0,63}")


def refused_device_text(dev: dict) -> str:
    """Why a pairing request may not be stored: its file-name text or its streams. Empty when it may."""
    fields = [(k, dev[k]) for k in ("vendor", "model", "device_id") if k in dev]
    aliases = dev.get("device_id_aliases")
    if aliases is not None:
        if not isinstance(aliases, list):
            return "device_id_aliases must be a list"
        fields += [("device_id_aliases", a) for a in aliases]
    for key, value in fields:
        # An unquoted ID of digits in config.yaml is a number, and the page sends it back as one.
        text = str(value) if type(value) is int else value
        if not isinstance(text, str) or not _FILE_NAME_TEXT.fullmatch(text):
            return f"{key} can hold letters, digits, spaces, dots and hyphens, 64 at most"
    # The page sends a remembered device back whole, with null for a key that config.yaml does not hold.
    streams = dev.get("streams")
    if streams is not None:
        if not isinstance(streams, list) or not all(isinstance(x, str) for x in streams):
            return "streams must be a list of names"
        unknown = sorted(set(streams) - KNOWN_STREAMS)
        if unknown:
            return f"unknown stream(s): {', '.join(unknown)} (known: {', '.join(sorted(KNOWN_STREAMS))})"
    return ""


def make_app(
    bus,
    cfg: dict,
    cfg_path: str,
    adapter_mac,
    status: dict,
    spawn_device,
    pull_stored=None,
    polar_pause=None,
    sync_time=None,
    forget_device=None,
    on_tz_change=None,
    notifier=None,
    ring_config=None,
    ring_buzz=None,
    cpap_pair=None,
    cpap_stream=None,
    build=None,
) -> web.Application:
    # 🔴 PROBED ONCE, HERE, BECAUSE THIS IS DAEMON STARTUP.
    # Reading it per-request would report the sha on DISK, which after a deploy is the new code while
    # this process is still serving the old — the "is X deployed?" question answering itself wrongly.
    # Measured on vigil 2026-08-30: the checkout sat at 2618f8f9 while the running process had started
    # 30 minutes earlier on da2c55b6. Held in memory, this reports what is RUNNING.
    # …AND OFF THE EVENT LOOP WHEN THE CALLER CAN DO THAT. The probe spawns two `git` children, and
    # this factory runs inside the daemon's own `main()`, so the cost landed on the loop as a stall
    # (measured 567 ms on the box, 2026-12-11). The daemon awaits one `asyncio.to_thread` probe and
    # hands the dict in. A caller that passes nothing keeps probing here, which every direct test
    # and every other entry point relies on.
    _build = build if build is not None else build_id.probe(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    # Optional shared-secret gate on the CONTROL surface. When web.token is set, every POST (bond / forget
    # / remember / pull / settings / clock — all the state-changing verbs) needs the token; GET reads stay
    # open so the monitor can still display without it. Default OFF (no token → current wide-open behaviour;
    # fine while the port is open to this machine only). Accepts `Authorization: Bearer <t>` or `X-Tepna-Token: <t>`; compared in
    # constant time so the check leaks no timing signal about the secret.
    _token, _token_fault = _token_bytes((cfg.get("web") or {}).get("token"))
    if _token_fault:
        _log.error("%s", _token_fault)
    # ONE GET IS ON THE CONTROL SURFACE (Shrike report 861 S2): the card page renders the card key,
    # a credential. "GET reads stay open" is a rule for readings; the key is not one, and this file
    # already refuses to echo the webhook URL to the LAN for the same reason. With a token set the page
    # needs it, exactly as rotating the card does. With no token nothing changes.
    _gated_gets = frozenset({"/api/seal/card"})

    @web.middleware
    async def _own_pages(request, handler):
        # Every request that changes something or uses a device is a POST. The token does not replace this
        # check: it is off by default, and a proxy password travels with the request of any page.
        if request.method == "POST" and from_another_site(request.headers):
            return web.json_response({"ok": False, "error": "a page of another site sent this request"}, status=403)
        return await handler(request)

    @web.middleware
    async def _auth(request, handler):
        if (_token or _token_fault) and (request.method == "POST" or request.path in _gated_gets):
            if _token is None:
                return web.json_response({"ok": False, "error": _token_fault}, status=401)
            supplied = request.headers.get("X-Tepna-Token")
            auth = request.headers.get("Authorization", "")
            if not supplied and auth.startswith("Bearer "):
                supplied = auth[7:]
            # aiohttp gives a header byte that is no UTF-8 as a surrogate; `surrogatepass` keeps it a
            # mismatch and not an exception.
            if not (supplied and hmac.compare_digest(supplied.encode("utf-8", "surrogatepass"), _token)):
                return web.json_response({"ok": False, "error": "unauthorized"}, status=401)
        return await handler(request)

    app = web.Application(middlewares=[_own_pages, _auth])

    # SSE MUST NOT OUTLIVE THE DAEMON. The live-view stream below is a `while True` that ends only when
    # the CLIENT goes away — so `AppRunner.cleanup()`, which waits for in-flight requests, waits on a
    # browser tab. Measured 2026-07-20: SIGTERM left the daemon alive past 101 s with an open monitor,
    # which under systemd is a `systemctl restart` that hangs to TimeoutStopSec and is then SIGKILLed
    # mid-write. aiohttp fires `on_shutdown` BEFORE it waits, so that is where a live view has to end.
    # Setting the flag is not enough on its own: the handler is parked in `q.get()` and would not look
    # at it for a further keep-alive period, so push a sentinel to wake every open stream at once.
    _shutting_down = asyncio.Event()
    _live_queues: set = set()

    async def _on_shutdown(_app):
        _shutting_down.set()
        for lq in list(_live_queues):
            try:
                lq.put_nowait({"stream": "__shutdown__"})
            except Exception:  # pragma: no cover — an unbounded Queue's put_nowait cannot fail;
                pass  # the guard only ensures one bad subscriber cannot block the rest

    app.on_shutdown.append(_on_shutdown)

    def _remembered() -> list[dict]:
        out = []
        for d in cfg.get("devices", []):
            st = status.get("devices", {}).get(d["name"], {})
            out.append(
                {
                    **{
                        k: d.get(k)
                        for k in (
                            "name",
                            "vendor",
                            "model",
                            "device_id",
                            "device_id_aliases",
                            "name_aliases",
                            "address",
                            "streams",
                        )
                    },
                    "connected": bool(st.get("connected")),
                    # WHICH RADIO config asked for, and which one the device is on now
                    # (PER-DEVICE-ADAPTER-PINNING §3.5). The two differ under a failover and under a
                    # per-device pin, and one number for both hides the override. Null means config
                    # pins none; `adapter_pin_spec` carries a spec that resolved to nothing.
                    "adapter_pinned": st.get("adapter_pinned"),
                    "adapter_effective": st.get("adapter_effective"),
                    "adapter_pin_spec": st.get("adapter_pin_spec"),
                    "battery": st.get("battery"),
                    # The last low-battery alert this daemon DELIVERED ({pct, threshold, at}), or None.
                    "battery_alert": st.get("battery_alert"),
                    "rssi": st.get("rssi"),
                    "clock_synced": st.get("clock_synced"),
                    "device_time": st.get("device_time"),
                    "clock_skew_sec": st.get("clock_skew_sec"),
                    # THE NUMBER THE WATCHDOG ACTUALLY DECIDES ON, beside the one an operator sees.
                    # `clock_skew_sec` is a single frame's reading and carries that frame's delivery
                    # latency; `clock_skew_floor_sec` is the envelope over CLOCK_SKEW_WINDOW_S and is
                    # what `clock_watchdog` compares against tolerance. Surfacing only the first made
                    # a re-sync look unexplained whenever the two disagreed — which is exactly when
                    # the link was stalling. `_n` ships with it because the floor is None until the
                    # window has CLOCK_SKEW_MIN_N samples, and "not measured yet" must be legible as
                    # itself rather than as a clock that is fine.
                    "clock_skew_floor_sec": st.get("clock_skew_floor_sec"),
                    "clock_skew_n": st.get("clock_skew_n"),
                    # The rate pill reads these three. They stayed in the daemon, so the pill was never drawn.
                    "clock_rate_ppm": st.get("clock_rate_ppm"),
                    "clock_rate_span_s": st.get("clock_rate_span_s"),
                    "clock_rate_windows": st.get("clock_rate_windows"),
                    # THE WATCHDOG'S GIVE-UP VERDICT, which until now reached nobody. `capture.py`
                    # sets it when the clock write has failed its whole budget and retracts it on the
                    # next successful sync — a fact with 7 tests pinning it and, before this line, no
                    # consumer at all. That is the failure the `worn_why` comment below describes,
                    # one field over: a value that exists in STATUS but is not forwarded here is NOT
                    # published. For a suite whose Clock Contract rests on device time being
                    # trustworthy, a night captured under an uncorrectable clock was downstream
                    # indistinguishable from a good one.
                    "clock_uncorrectable": st.get("clock_uncorrectable"),
                    # A RATE THE DEVICE REFUSED. capture.py logs it with the words "the config
                    # still says %s; nothing else will tell you it did not happen" — and then
                    # published `rate_unmet` to STATUS, where nothing read it. The log line was
                    # more literally true than its author intended. It matters because the config
                    # keeps claiming the rate you asked for: a Verity negotiated down from 176 Hz
                    # is a different recording, and only this field says so after the fact.
                    "rate_unmet": st.get("rate_unmet"),
                    # WHEN THIS DEVICE LAST PRODUCED A SAMPLE. Published on every write and read by
                    # nothing until now. `nightqc` computes a per-night `silent_sec` and the frozen-
                    # sensor alert fires off it, but that is a NIGHT summary — an operator watching
                    # the card mid-session had no way to see a stream that stopped four minutes ago
                    # while the link stayed up. That is the same failure the frozen alert exists for,
                    # one time-scale down.
                    "last_sample": st.get("last_sample"),
                    "pull_progress": st.get("pull_progress"),
                    # §19/§20 — the O2Ring presence axis and its EXECUTION WITNESS. `presence` is
                    # an observation (advertising ≠ connected ≠ recording); `presence_witness` is
                    # the one field that says where the §19 chain STOPS, so a path that never
                    # armed cannot read as healthy. §20 is explicit that exposing only
                    # "enabled = true" is insufficient — and a field forwarded here but drawn by
                    # nobody is still not exposed, which is why monitor.html draws all three.
                    "presence": st.get("presence"),
                    "presence_reason": st.get("presence_reason"),
                    "presence_witness": st.get("presence_witness"),
                    # link_epoch (E5) is the reconnect count — the honest churn signal a green
                    # "connected" dot hides. A device that flaps all night reads "connected" at every
                    # sample yet has a climbing epoch; surfacing it is what makes that visible.
                    "link_epoch": st.get("link_epoch"),
                    # The two OxyII lifecycle axes (charter G4): the LINK state the runner journals to
                    # OXYLIFE.csv and the RECORDING state the duration_s engine derives. Both were
                    # written to STATUS from the first G4 night (2026-08-24) and forwarded by nobody —
                    # thirteen nights of journal on the box, and `/api/state` carried neither key,
                    # so "liveness states visible in STATUS" was true of the dict and false of every
                    # reader (verified against the live daemon 2026-09-05). Same class as `worn_why`
                    # below: a STATUS field this allowlist omits is not published.
                    "oxy_lifecycle": st.get("oxy_lifecycle"),
                    "oxy_recording": st.get("oxy_recording"),
                    # The restart-storm block (capture.oxy_storm_status). Forwarded because the hold
                    # is otherwise witnessed ONLY by a log line: the storm watch had to count
                    # "ring started a new recording session" out of the journal, and a hold that
                    # fires overnight left nothing a monitor could show. Note the comment above —
                    # this allowlist is exactly where such a field goes to die unpublished.
                    "oxy_storm": st.get("oxy_storm"),
                    "worn": st.get("worn"),
                    # WHICH SOURCE DECIDED, and what the other one thought. `worn` alone is a bare
                    # True/False/None with no provenance, and on 2026-08-13 that was the entire
                    # failure: an armband on a desk reported `worn: True` from its HR contact bit
                    # for ten hours while nothing said where that came from or that the optical
                    # detector disagreed. The daemon logs the conflict; a log line does not reach
                    # the person looking at the monitor. A field that exists in STATUS but is not
                    # forwarded here is NOT published — the same class as a DSP value that never
                    # reaches its export, and it fails silently in both directions.
                    "worn_why": st.get("worn_why"),
                    "worn_optical": st.get("worn_optical"),
                    "worn_optical_why": st.get("worn_optical_why"),
                    # THE RING'S OWN CLOCK vs the host (GET_INFO [24:31], readable since 2026-08-19).
                    # The 6-hourly 0xC0 push was previously trusted blind; this read-back says whether
                    # it landed and how far the free-running RTC has wandered since.
                    "ring_rtc_offset_s": st.get("ring_rtc_offset_s"),
                    "ring_rtc_read": st.get("ring_rtc_read"),
                    # The unacknowledged 0xC0 request, which `clock_synced` no longer stands in for.
                    # Without it the monitor cannot tell a pushed clock from one we never wrote.
                    "ring_rtc_push": st.get("ring_rtc_push"),
                    # WHO ANSWERED. The 0xE1 reply's wire serial + firmware (parsed since 2026-08-19,
                    # published since 2026-09-05), and the audit §6.2 Mitigation C verdict when the
                    # operator has configured `serial:` — a wrong ring streams SpO₂ exactly like the
                    # right one, so this is the only field that can say the link is the wrong device.
                    "ring_serial": st.get("ring_serial"),
                    # `ring_firmware` is the vendor's BRANCH CODE and is kept under that name for
                    # the card that already draws it; the correctly-named pair travels beside it so a
                    # reader can tell `2D010002` (branch) from `1.13.1.0` (firmware) — residue
                    # `2026-09-02-oxyii-branchcode-named-firmware`.
                    "ring_firmware": st.get("ring_firmware"),
                    "ring_branch_code": st.get("ring_branch_code"),
                    "ring_firmware_version": st.get("ring_firmware_version"),
                    "ring_identity_mismatch": st.get("ring_identity_mismatch"),
                    # Clause 2 of the same mitigation: the run of connects that ANSWERED identity
                    # and then delivered no frames, plus the alarm text once the run is long enough
                    # to mean something. The count ships even at 0 — an absent field and a zero are
                    # different facts, and this one is what the alarm beside it is counting.
                    "ring_barren_connects": st.get("ring_barren_connects"),
                    "ring_barren_alert": st.get("ring_barren_alert"),
                    # THE ENCRYPTION VERDICT for this link, from the OP_AUTH reply (wired
                    # 2026-09-07). `auth_mode` is "plaintext" / "encrypted" / "refuse" when the
                    # ring answered, and the string "unknown" when it stayed silent — which is
                    # every ring here, so the common case must be visible rather than absent.
                    # `auth_unknown_links` counts the links that went undetermined: one is normal,
                    # a night of them is the daemon never learning what it is talking to.
                    "auth_mode": st.get("auth_mode"),
                    "auth_reason": st.get("auth_reason"),
                    "auth_unknown_links": st.get("auth_unknown_links"),
                    # The ring's settings struct AS THE RING REPORTS IT (0x00 read-back), plus the
                    # verdict of the last monitor-queued write. The requested value is deliberately
                    # not echoed anywhere — only what the device confirmed.
                    "ring_config": st.get("ring_config"),
                    "ring_config_verdict": st.get("ring_config_verdict"),
                    "ring_buzz_at": st.get("ring_buzz_at"),
                    # A battery-event RTC reset, flagged the moment a readback sees the jump — the
                    # stored .dat timebase is suspect from this instant until the next verified push.
                    "ring_rtc_reset_suspect": st.get("ring_rtc_reset_suspect"),
                    # ∅ TRI-STATE, FORWARDED RAW. This read `bool(st.get("charging"))` until
                    # 2026-10-12, and the coercion was the last line of the flat-battery ruling that
                    # nobody had followed: the daemon publishes `charging: null` when only flatness
                    # says anything, and `bool(None)` turned that silence into the positive claim
                    # "this device is NOT on a charger" for every HTTP consumer. False and null are
                    # different facts here — false is a measured dock flag or a falling cell, null is
                    # no claim at all — and `worn` two fields up has travelled as a raw tri-state for
                    # the same reason since #1228.
                    "charging": st.get("charging"),
                    # WHY travels with the verdict, as `worn_why` does with `worn`: a null `charging`
                    # is no claim, and `charging_why == "flat-at-full"` is the only field that says
                    # which silence it is. In STATUS but not forwarded here is NOT published.
                    "charging_why": st.get("charging_why"),
                    # How many of this device's writes and disk syncs have FAILED. Distinct from `last_error`,
                    # which is about the LINK: a write failure means the samples arrived and may
                    # not have reached the disk, so the card can read perfectly live while the
                    # night is being lost. Zero on every healthy device.
                    "flush_failures": st.get("flush_failures"),
                    # Two sibling counters (RESOURCE-ORCHESTRATION-AUDIT S1/S2). `rows_lost` is
                    # the number of ROWS a write refused (ENOSPC, EIO, closed handle) — the raw
                    # data that did not land, counted per row, never folded into `rows`.
                    # `fsync_max_ms` is the slowest fsync of this stream. A worker runs it, so no host
                    # stamp waits for it. Absent until reported.
                    "rows_lost": st.get("rows_lost"),
                    "fsync_max_ms": st.get("fsync_max_ms"),
                    # The runner's CURRENT wait, while it waits: {attempt, why, wait_s, next_at_ms}.
                    # Null outside a wait. Before this a runner in its 180 s backoff was
                    # indistinguishable here from a dead one.
                    "retry": st.get("retry"),
                    "last_error": st.get("last_error"),
                }
            )
        return out

    async def index(_req):
        # NO-CACHE, deliberately. The page is the OPERATOR'S WINDOW ONTO A LIVE CAPTURE, and a stale copy
        # of it is not a cosmetic problem — it is a wrong answer about whether tonight is recording.
        # Measured 2026-08-25: after a box reboot the owner's tab showed an empty stream grid while 15
        # streams were live, and a soft refresh did not necessarily fetch the repaired script (Etag +
        # Last-Modified alone let mobile Chrome reuse the cached HTML heuristically). The page is ~190 KB
        # on a LAN, served by the same box that is capturing — re-fetching it costs nothing that matters,
        # and being able to trust what it shows costs everything.
        return web.FileResponse(
            os.path.join(_HERE, "monitor.html"), headers={"Cache-Control": "no-cache, must-revalidate"}
        )

    async def stitched_page(_req):
        # 31-day stitched results page. Same no-cache policy as the monitor:
        # the page shows precomputed values that refresh when a solid night lands.
        return web.FileResponse(
            os.path.join(_HERE, "stitched-31d.html"), headers={"Cache-Control": "no-cache, must-revalidate"}
        )

    # ── The workbench: the new pages, beside the monitor and not in its place ──────────────────────
    # The rules and the color tokens come out of monitor.html at the time of the request, so the two pages
    # cannot disagree. The cut reads 6,000 lines, so its result is held until the file changes.
    _wb_cache: dict = {}

    def _workbench_part(name: str, make: Callable[[str], str]) -> str:
        path = os.path.join(_HERE, "monitor.html")
        stamp = os.stat(path).st_mtime_ns
        hit = _wb_cache.get(name)
        if hit is None or hit[0] != stamp:
            with open(path, encoding="utf-8") as fh:
                hit = _wb_cache[name] = (stamp, make(fh.read()))
        return hit[1]

    async def workbench_file(req):
        name = req.path.rsplit("/", 1)[1]
        no_cache = {"Cache-Control": "no-cache, must-revalidate"}
        cuts = {
            "workbench-shared.js": _workbench.shared_script,
            "workbench-nights.js": _workbench.nights_script,
            "workbench-live.js": _workbench.scope_script,
            "workbench-fused.js": _workbench.analysis_script,
            "workbench-clocks.js": _workbench.evidence_script,
            "workbench-storage.js": _workbench.archive_script,
            "workbench-controls.js": _workbench.system_script,
            "workbench-note.js": _workbench.note_script,
        }
        if name in cuts:
            text = await asyncio.to_thread(_workbench_part, name, cuts[name])
            return web.Response(text=text, content_type="text/javascript", headers=no_cache)
        if name == "workbench-registries.js":
            text = await asyncio.to_thread(_workbench.registries_script, os.path.dirname(_HERE))
            # 200 kB of text. A thread compresses it, so the loop that records does not wait.
            res = web.Response(text=text, content_type="text/javascript", headers=no_cache, zlib_executor_size=1024)
            res.enable_compression()
            return res
        if name == "workbench.css":
            text = await asyncio.to_thread(_workbench_part, name, _workbench.shared_style)
            with open(os.path.join(_HERE, name), encoding="utf-8") as fh:
                text += fh.read()
            return web.Response(text=text, content_type="text/css", headers=no_cache)
        if name in _workbench.PAGES:
            files = []
            for file in ("workbench.html", f"{name}.html"):
                with open(os.path.join(_HERE, file), encoding="utf-8") as fh:
                    files.append(fh.read())
            return web.Response(text=_workbench.page(*files, name), content_type="text/html", headers=no_cache)
        file = name if "." in name else f"{name}.html"
        return web.FileResponse(os.path.join(_HERE, file), headers=no_cache)

    async def summary_get(_req):
        """The opening page asks for this each 5 s. It is a projection of `/api/state` (`workbench.summary`)."""
        now = _dt.datetime.now().isoformat(timespec="seconds")
        return web.json_response(_workbench.summary(_state_payload(), now))

    async def stitched_result(req):
        # Serve /srv/tepna/stitched/<tool>/RESULT.json. Tool names come from
        # the stitch_31d.py TOOLS map; anything else is a 404.
        tool = req.match_info.get("tool", "")
        tool_dir = _STITCH_TOOL_DIRS.get(tool)
        if tool_dir is None:
            return web.json_response({"ok": False, "error": "unknown tool"}, status=404)
        path = os.path.join(_stitch.stitch_dir_from_cfg(cfg, cfg.get("root", "/srv/tepna")), tool_dir, "RESULT.json")
        if not os.path.exists(path):
            return web.json_response({"ok": False, "error": "not yet computed"}, status=404)
        return web.FileResponse(path, headers={"Cache-Control": "no-cache, must-revalidate"})

    async def stitched_run(req):
        """Serve /srv/tepna/stitched/<tool>/RUN.json — what the LAST run did.

        ⚠️ A SEPARATE FACT FROM THE RESULT, and that separation is the point. The runner quiet-guard
        exits 3, the systemd unit lists 3 as a success (a refusal is a retry, not a fault), and the
        runner used to write nothing at all. So `RESULT.json` kept the `at` of whichever day last
        computed, `stitched_result` served that file unchanged, and a reader could not tell a refused
        day from a day that ran. §∅: the absence of today's run is reported, with its own named
        reason, rather than guessed from how old a result looks.

        404 "no run recorded" is the honest answer on a box whose runner has not written a marker
        yet. The page then says that, instead of presenting the result as current."""
        tool = req.match_info.get("tool", "")
        tool_dir = _STITCH_TOOL_DIRS.get(tool)
        if tool_dir is None:
            return web.json_response({"ok": False, "error": "unknown tool"}, status=404)
        path = os.path.join(_stitch.stitch_dir_from_cfg(cfg, cfg.get("root", "/srv/tepna")), tool_dir, "RUN.json")
        if not os.path.exists(path):
            return web.json_response({"ok": False, "error": "no run recorded"}, status=404)
        return web.FileResponse(path, headers={"Cache-Control": "no-cache, must-revalidate"})

    def _cpap_live_block(c):
        """The serve-time "is therapy running NOW" view, as its OWN top-level block.

        ⚠️ NOT merged into `cpap`, and a contract test enforces that. `test_webmon_state_contract`
        asserts every top-level block is projected VERBATIM, precisely so a lookup reading the wrong
        key gives a loud mismatch instead of a permanently-empty panel — enriching `cpap` in place
        broke it, and the right answer was the sibling key, not a relaxed contract. It is also the
        more honest shape: harvest state counts FILES on a daily timer, this reads a BLE detector
        seconds ago, and they are two facts that happen to concern one machine.

        Never raises: a diagnostic overlay must not be able to take the state endpoint down."""
        if not isinstance(c, dict):
            return None
        try:
            import cpap_live

            poll_s = float(((cfg.get("as11_detector") or {}).get("poll_interval_sec")) or 30.0)
            return cpap_live.live_view(c, _time.time() * 1000.0, poll_s)
        except Exception:  # noqa: BLE001
            _log.exception("cpap live-view failed; omitting the block")
            return None

    def _state_payload():
        adapter, adapter_present = _adapter_now(status, adapter_mac)
        # A call, not bare parentheses, so the dict keeps the indent it had under json_response.
        return dict(
            {
                "adapter": adapter,
                "adapter_present": adapter_present,
                "adapter_listed": _adapter_listed(status, adapter),
                "devices": _remembered(),
                "streams": bus.meta(),
                # What disciplined THIS BOX's clock. The devices inherit host time, so an undisciplined
                # host silently makes every stamp wrong-but-consistent — this is the evidence, not a guess.
                "host_clock": status.get("host_clock"),
                # THE BOX'S OWN CLOCK, as `status_loop` stamps it each round. The Tonight (QC) tile
                # differences it against `qc.night_window.end` to answer "between nights", and BOTH sides
                # must be this host's clock: a browser differencing its own clock against the band prints
                # the result as a verdict about the night. Published since the tile's guard landed
                # 2026-10-12 and forwarded by nothing until now, so `typeof heartbeatMs === 'number'` was
                # always false and the daytime "11 gaps" that guard exists to stop still read.
                #
                # ⚠️ `find_unwired.py` counts this key as CONSUMED because `monitor.html` names it, so the
                # scanner is blind to a gap in THIS layer by construction. The key-set assertion in
                # `tests/test_webmon_state_contract.py` is the guard that is not.
                "heartbeat_ms": status.get("heartbeat_ms"),
                # Box-health blocks the guardrail pollers publish: free disk + retention, and tonight's
                # capture-completeness QC. Present only once their poller has run (null before then).
                "storage": status.get("storage"),
                "qc": status.get("qc"),
                # Boot/adapter facts: uptime (a moved started_at = a spurious restart) + a mis-pin flag.
                "host": status.get("host"),
                # Alert-transport health. The monitor renders three states from it — ok / unproven /
                # FAILING — because "enabled and never delivered anything" is not the same as working.
                "alerts": status.get("alerts"),
                # Offload result, so the sidebar pill can say whether anything actually left the box.
                "archive": status.get("archive"),
                # CPAP harvest (CPAP-AUTOHARVEST-2026-07-26-BRIEF). Its OWN block, deliberately not a
                # pseudo-device under `devices`: the CPAP arrives as FILES on a daily timer with no BLE
                # link, so it has no connected/RSSI/worn state and would render as a permanently-dead
                # sensor if it sat in that list. Null until the poller has run once.
                #
                # `live` answers the DIFFERENT question "is therapy running NOW", which the harvest fields
                # cannot: they count files. It is computed HERE, at serve time, and not at publish time,
                # because the answer ages between the two — a value stamped 40 minutes ago and served as
                # `therapy: true` is a fabricated present tense. See `cpap_live.live_view`.
                #
                # ⚠️ THE AGEING MUST HAPPEN ON THIS SIDE. `detector_host_ms` is a BOX-local stamp; a
                # browser subtracting it from its own clock differences two clocks and prints the result
                # as a duration. Both operands here are this host's clock.
                "cpap": status.get("cpap"),
                # SEPARATE BLOCK, SEPARATE QUESTION. `cpap` above counts harvested FILES on a daily timer;
                # this answers "is therapy running right now", from the AS11 shadow detector, aged HERE at
                # serve time. Null when there is no cpap block at all.
                "cpap_live": _cpap_live_block(status.get("cpap")),
                # THIRD BLOCK, THIRD QUESTION — and it is a different ACTOR, not a different view of the
                # same one. `cpap` is the daily harvest poller; this is the stored-spool pull, a second
                # scheduled acquisition that defers on the same conditions. Forwarded because
                # OPERATIONAL-MATURITY-AUDIT §4(1) names "two actors reporting `waiting` continuously
                # across a whole window" as the falsification condition to watch, and that observation is
                # impossible while one of the two actors publishes nowhere. Null until the pull is armed
                # (default OFF) and has ticked once.
                "cpap_spool": status.get("cpap_spool"),
                # PER-DEVICE reconnect distress against that device's own per-adapter baseline. Forwarded
                # so it EXISTS for a human at all: it was published to STATUS and read by nothing — not
                # this projection, not the monitor, not the failover ladder — so a distressed radio was
                # computed nightly and seen by nobody (enumerated 2026-09-01).
                #
                # ⚠️ THE PER-DEVICE VERDICTS DO NOT DRIVE FAILOVER. The per-ADAPTER fold below is the
                # verdict at the granularity a switch actually moves (`link_distress.adapter_verdict`,
                # ≥2 rated links distressed together); it ships REPORT-ONLY behind
                # `watchdog.distress_failover` (default off — arming is the owner's, against the
                # criterion pre-stated in RADIO-FAILOVER-DISTRESS-SIGNAL §6).
                # THE ONLY RUNTIME EVIDENCE A DOFF OR PRESENCE PULL EVER FIRED. `trigger` names which
                # scheduler dispatched it and `drained` how many stranded fragments the follow-on sweep
                # recovered — neither is recoverable from the night tree afterwards, because a file that
                # arrives by presence and one that arrives by the hourly poller are byte-identical on
                # disk. Published since the auto-pull landed and forwarded by nothing until now, so the
                # doff trigger had no observable off the box at all.
                "autopull": status.get("autopull"),
                "radio_distress": status.get("radio_distress"),
                "radio_distress_adapter": status.get("radio_distress_adapter"),
                # Every switch as an EVENT with its cause — the brief's item 4. Was published to STATUS
                # and read by nothing (the find_unwired top-level-STATUS blind spot, sibling of the
                # radio_distress case this same file records above).
                "radio_switches": status.get("radio_switches"),
                # The O2Ring POWER axis (oxy_power) — per ring: power state, whether the radio is on and
                # for whom, the scan policy in force, the strike/cooldown cache and the §21 counters
                # (scan seconds, connection seconds, harvests, deferrals). Forwarded on the day it was
                # written so it never joins the published-and-read-by-nothing class above. Null until a
                # ring's capture task has started.
                "power": status.get("power"),
                # The daemon's own load and gate state (RESOURCE-ORCHESTRATION-AUDIT L1/L2/O2), forwarded
                # for the same reason as the two blocks above: published to STATUS and read by nothing is
                # not published. `loop` = event-loop lag {lag_last_ms, lag_max_ms, stalls, ticks};
                # `gates` = which recovery/pause gates are held right now; `tasks` = per-supervised-task
                # crash counts with the last error. Each null until its poller has ticked.
                "loop": status.get("loop"),
                "gates": status.get("gates"),
                "tasks": status.get("tasks"),
                # BLE TRANSPORT COUNTERS (BLE-TRANSPORT-REDESIGN §1.5/§1.6, residue
                # 2026-09-16-ble-counters-not-drawn). `ops` is attempts/successes/failure-classes per
                # (operation, device) with a §∅ `rate` that is null over zero attempts; `retries` counts
                # each backoff by cause; `backoff_rate` is the trailing-hour ERROR-backoff rate per
                # device against the 20/h budget of VIGIL-OVERNIGHT-FINDINGS P2.1, null with its own
                # reason while the window is not yet covered. Forwarded for the reason the blocks above
                # record, and this one carried it furthest: `find_unwired.py` allowlisted the key
                # BECAUSE nothing read it, and the §1.6 done-when — "a rising retry rate is itself the
                # alert" — needs a reader, not another counter. Null until the first status tick.
                "ble": status.get("ble"),
                # THE LIVE LOSS GUARD (residue 2026-09-20-no-loss-guard-during-live-capture): the files
                # the daemon holds open, stat'd each status round against the last look — `findings` is
                # THIS round, `last`/`last_at` the most recent event. Forwarded on the day it was written
                # for the reason every block above it records: a guard whose only channel is a log line
                # reaches nobody looking at the monitor, and this one exists precisely because a night was
                # lost while every visible surface read healthy.
                "live_loss": status.get("live_loss"),
                # TONIGHT'S SOLID-NIGHT VERDICT (`solid_night.compose` via the QC poller): the night, its
                # `tepna.verdict/1` status word, the reason that decided it, and the run statement. The
                # programme's exit condition is 14 consecutive solid nights, so the only question an
                # operator asks each morning is whether last night counted and, if not, which term failed —
                # and until this line existed the answer lived in a log line and a file on the box. Same
                # reason as every block above it: published to STATUS and forwarded by nothing is not
                # published. Null only until the poller's first pass: a night still being captured is
                # published as the composer's own UNKNOWN `not settled` — with `quiet_s` and
                # `settles_in_s` beside it — rather than leaving the PREVIOUS night's verdict standing
                # under the previous night's date, which is what an operator met every morning between
                # doff and the audit.
                # THE NIGHT SEAL (CAPTURE-NIGHT-SEAL §13): armed or refused, the card key the patient
                # holds, and each settled night's seal verdict. The seal ENDPOINTS read `status` here
                # directly, so re-display and rotate always worked server-side; the CARD read `STATE.seal`
                # and got null on every box, so an ARMED box printed "off" with an invented cause and both
                # §13 operator actions stayed disabled. Null while the poller never armed — `seal.enabled`
                # false, or the arming not yet done — and `{armed: false, error}` when sealbox refused.
                "seal": status.get("seal"),
                "solid": status.get("solid"),
                # THE GATT TABLE THIS BOX RECORDED, and which fact an empty one stands for. `gattmap`
                # holds the per-unit attribute table keyed on the peripheral's own Database Hash, and
                # this module held no reference to it at all, so an operator met nothing here: a unit
                # that publishes NO hash falls back to the UUID path invisibly, and a wrong handle is
                # silent (GATT-HANDLE-MAP §1.1).
                #
                # ∅ `store` NAMES WHAT AN EMPTY `units` MEANS. The loader clears the map on any
                # exception, by design, so a corrupt store answers `{}` exactly as a fresh box does.
                # A per-unit `db_hash` of `null` is the device's own silence, never a hash of zero.
                "gatt": {"store": gattmap.store_state(), "units": gattmap.snapshot()},
            }
        )

    async def state(_req):
        return web.json_response(_state_payload())

    async def metrics_get(_req):
        """GET /metrics — the `/api/state` payload as Prometheus text (format 0.0.4), for a scraper.

        A projection of the same dict, so the monitor and a dashboard read one source. An absent value
        writes no sample, never a 0 (§∅); `metrics_text` holds the mapping and the reason."""
        body = _metrics.render(_state_payload(), _build)
        return web.Response(body=body.encode("utf-8"), headers={"Content-Type": _metrics.CONTENT_TYPE})

    # ── CPAP manual pull ────────────────────────────────────────────────────────────────────────
    # The scheduled poller owns the 13:00 window; this is the operator's "do it now" for a night that
    # was missed or a card that was swapped. It enforces the SAME streaming interlock as the poller —
    # a manual button is not a reason to put a 2.4 GHz transmitter next to a recording sensor
    # (measured 2026-07-26: 5-7 dB and 17 reconnects across three sensors during a pull).
    #
    # ONE READER OF THE CARD, IN BOTH DIRECTIONS (`cpap_harvest.claim_card`). The two pulls share one
    # radio and each tears the association down when it ends. The scheduled harvest waits for this one;
    # this one answers 409 while the other holds the card.

    async def cpap_pull(req):
        import cpap_harvest

        ccfg = cfg.get("cpap") or {}
        if not ccfg.get("enabled"):
            return web.json_response({"ok": False, "error": "cpap harvest is disabled in config"}, status=400)
        body = await _body(req)
        if body is BAD_BODY:
            return _bad_body_response()
        scope = body.get("scope") or "missing"
        if scope not in ("last", "week", "missing"):
            return web.json_response({"ok": False, "error": f"unknown scope {scope!r}"}, status=400)
        busy = cpap_harvest.blocking_devices(status.get("devices"))
        if busy:
            # 409, not 500: the box is working exactly as intended and the operator can retry later.
            return web.json_response(
                {"ok": False, "busy": busy, "error": "sensors are streaming: " + ", ".join(busy)}, status=409
            )

        import datetime as _d

        nights = cpap_harvest.nights_for(scope, _d.datetime.now())
        dest = os.path.join(cfg.get("root", "/srv/tepna"), ccfg.get("dest_subdir", "captures/cpap"))
        # A destination off the box root is the mounted-share case, and there an unmounted mountpoint
        # is a present, empty, writable directory. `dest_requires_mount` states the same expectation
        # for a share mounted INSIDE the root, which no path comparison can see.
        require_mount = bool(ccfg.get("dest_requires_mount")) or cpap_harvest.escapes_root(
            str(cfg.get("root", "/srv/tepna")), dest
        )
        profile = str(ccfg.get("wifi_profile", "ezshare"))
        # `cpap.wifi_iface`, as the scheduled loop reads it. None lets `wifi_up` and `wifi_down` find
        # the interface. Before, this pull did not read the key and used the first `wl*` interface.
        wifi_iface = str(ccfg.get("wifi_iface") or "") or None
        # The reader that names a bad value, as at the scheduled read. A bare `float` was an error 500.
        limits, why = cpap_spool_caller.harvest_limits(ccfg)
        if limits is None:
            return web.json_response({"ok": False, "error": why}, status=400)

        root = cfg.get("root", "/srv/tepna")
        base = ccfg.get("base_url", cpap_harvest.DEFAULT_BASE)

        def _work(direct_hint):
            # SAME TWO RULES AS THE SCHEDULED LOOP, and they have to be stated here too because this is
            # a second caller of the same machinery — a manual pull that behaves differently from the
            # nightly one is a trap for whoever is debugging at 2am.
            #   1. already reachable ⇒ associate nothing (a station-mode card needs no Wi-Fi work);
            #   2. `root` MUST be passed, so the wpa control dir is probed against a path inside
            #      ReadWritePaths. Omitting it silently falls through to /tmp, which is READ-ONLY under
            #      ProtectSystem=strict — measured: the scheduled path worked and this one still failed
            #      with "Failed to initialize control interface '/tmp/tepna-wpa-1000'".
            # Probed by the CALLER and handed in, because the uplink handover below has to know the
            # answer BEFORE it decides whether to drop the box's Wi-Fi. Re-probing here would cost a
            # second 5 s round trip on a button press and could disagree with the decision already made.
            direct = direct_hint
            if not direct:
                guard = cpap_harvest.default_route_dev()
                if not cpap_harvest.wifi_up(profile, 45.0, guard, iface=wifi_iface, root=root):
                    return {"ok": False, "error": "could not associate to the card"}
            try:
                r = cpap_harvest.harvest(
                    dest,
                    base,
                    nights,
                    __import__("time").monotonic() + limits["max_run_sec"],
                    timeout=limits["timeout_sec"],
                    retries=limits["retries"],
                    require_mount=require_mount,
                )
            finally:
                if not direct:
                    cpap_harvest.wifi_down(profile, iface=wifi_iface, root=root)
            # The SAME reading as the nightly loop (F2, Tern batch 42): a walk that found nothing is
            # `barren`, and `barren` is no success. A partial walk is no error; the next pull resumes it.
            r["state"] = cpap_harvest.outcome(r)
            r["ok"] = r["state"] in ("ok", "partial")
            return r

        # CHECK AND CLAIM IN ONE STEP, after the last `await` of the checks: a flag that was read before
        # the body arrived let two requests pass together.
        held = cpap_harvest.claim_card(cpap_harvest.CARD_MANUAL)
        if held is not None:
            return web.json_response({"ok": False, "error": f"{held} already reads the card"}, status=409)
        # PUBLISHED, because `daemon_post` and the deploy script read this word before they end the daemon.
        # The other keys stay. The old word comes back in the `finally`, or the result replaces it.
        st = status.setdefault("cpap", {})
        state_before = st.get("state")
        st["state"] = "running"
        # ONE RADIO, ONE ASSOCIATION — same handover as the nightly loop in capture.py, INCLUDING the
        # "already reachable ⇒ associate nothing" rule. A card in station mode is reached over the
        # existing network, so the harvest never touches the radio and the uplink must not be dropped:
        # suspending here regardless would take the box off Wi-Fi on every manual pull, for nothing.
        # (That is the current vigil deployment — `reachable` is true and the association path is never
        # entered — so an unconditional suspend would be wrong on the only box this runs on.)
        uplink_suspended = None  # None: this pull never asked for the radio
        harvest_ok = False
        try:
            # INSIDE the try, deliberately. `reachable` does network I/O and can raise, and this
            # handler's contract is that a manual pull never 500s the monitor — moving the probe out
            # to inform the suspend decision moved it out of that guarantee too, and a ConnectionReset
            # from the probe came back as a text/plain 500 instead of the JSON error contract.
            direct = await asyncio.to_thread(cpap_harvest.reachable, base, 5.0)
            if not direct:
                uplink_suspended, why = await wifi_uplink.suspend_for_harvest(root)
                _log.info("cpap/pull: %s", why)
            res = await asyncio.to_thread(_work, direct)
            harvest_ok = bool(res.get("ok"))
        except Exception as e:  # noqa: BLE001 — a manual pull must never 500 the monitor
            return web.json_response({"ok": False, "error": f"{type(e).__name__}: {e}"}, status=500)
        finally:
            # In the `finally` so it runs on the exception path too — that early `return` is exactly
            # the door through which a suspended uplink would otherwise never be restored.
            try:
                if uplink_suspended is not None:
                    _, rwhy = await wifi_uplink.resume_after_harvest(root, uplink_suspended, harvest_ok)
                    _log.info("cpap/pull: %s", rwhy)
            finally:
                # LAST, because the resume uses the same radio. `st` is read again: a restart of the
                # poller replaces the block, and its new word must not be overwritten.
                st = status.setdefault("cpap", {})
                if st.get("state") == "running":
                    if state_before is None:
                        st.pop("state")
                    else:
                        st["state"] = state_before
                cpap_harvest.release_card(cpap_harvest.CARD_MANUAL)
        st.update(
            state=res.get("state") or "error",
            **{
                k: v
                for k, v in res.items()
                if k in ("files", "bytes", "nights", "skipped", "short", "errors", "nights_on_card")
            },
        )
        return web.json_response({"scope": scope, **res})

    async def cpap_pair_h(req):
        """POST /api/cpap/pair — ResMed AS11 SRP-6a pairing, in TWO requests, because the CPAP shows its
        passkey only AFTER the client's StartKeyExchange lands on an open link:

            {action:"start", ble_addr?}   connect + StartKeyExchange; the LCD now shows the code; the
                                          daemon HOLDS the link and answers {awaiting:"passkey", seconds_left}
            {action:"passkey", passkey}   prove the code (M1), VERIFY the device's M2, store as11_creds.json
            {action:"cancel"}             drop a pending exchange;  {action:"status"} what is pending
            {action:"forget"}             DELETE the stored key — the machine must be re-paired
            {action:"radios"}             the box's radios, marked configured / wearables / usable
            {action:"scan", adapter?}     ~6 s scan on ONE radio for advertising AirSense 11s
            `adapter` (a MAC or hciN) on start/scan pins the radio; absent → the configured one
            {passkey}                     (no action) is the passkey step — the pre-2026-09-05 single-shot shape

        ⚠️ `cancel` and `forget` are not the same and were not both available: cancel drops an exchange
        IN FLIGHT and stores nothing; forget removes a key already verified and written. Until
        2026-09-06 nothing on this box deleted `as11_creds.json`, so a stale key could only be displaced
        by a SUCCESSFUL re-pair — the one operation a stale key breaks (owner-reported).

        The exchange is PLAINTEXT SRP (no AES, no extra dependency); the BLE handshake itself runs on the
        daemon, which owns the radios — so a build without AS11 support answers 501, never a 200 that
        paired nothing. The passkey is validated HERE (4–10 digits, or 400 before any BLE work) and the
        response carries whatever the daemon's pairing session reports (verified/stored/live/
        restart_required), never a bare 'queued' — pairing either completed against the device or it did
        not, and nothing is stored until the device proved it holds the same key."""
        if cpap_pair is None:
            return web.json_response({"ok": False, "error": "CPAP BLE pairing is not wired on this daemon"}, status=501)
        body = await _body(req)
        if body is BAD_BODY:
            return _bad_body_response()
        action = str(body.get("action") or ("passkey" if "passkey" in body else "")).strip()
        if action not in _PAIR_ACTIONS:
            return web.json_response(
                {"ok": False, "error": "action must be one of " + ", ".join(repr(a) for a in _PAIR_ACTIONS)}, status=400
            )
        adapter = str(body.get("adapter") or "").strip()
        if adapter and not (_valid_mac(adapter) or _HCI_RE.fullmatch(adapter)):
            return web.json_response({"ok": False, "error": "adapter must be a radio MAC or an hciN name"}, status=400)
        ble_addr = str(body.get("ble_addr") or "").strip()
        if ble_addr and not _valid_mac(ble_addr):
            return web.json_response(
                {"ok": False, "error": "ble_addr must be a BLE MAC (AA:BB:CC:DD:EE:FF)"}, status=400
            )
        adapter, ble_addr = _address(adapter) or adapter, _address(ble_addr) or ""
        passkey = str(body.get("passkey", "")).strip()
        if action == "passkey" and not (passkey.isascii() and passkey.isdigit() and 4 <= len(passkey) <= 10):
            return web.json_response(
                {"ok": False, "error": "passkey must be the 4–10 digit code shown on the CPAP screen"}, status=400
            )
        try:
            res = await cpap_pair(action, passkey=passkey or None, ble_addr=ble_addr, adapter=adapter or None)
        except Exception as e:  # noqa: BLE001 — a pairing attempt must never 500 the monitor
            _log.warning("cpap pair %s: raised %s: %s", action, type(e).__name__, e)
            return web.json_response({"ok": False, "error": f"{type(e).__name__}: {e}"}, status=500)
        if action != "status":
            # ONE LINE PER STEP, because the body was the only record: on 2026-10-06 a start and a step
            # answered 200 and the access log said only "442 B / 280 B" — where the flow stopped could not
            # be recovered. Never the passkey, never the key; status polls are not steps.
            _log.info("cpap pair %s: %s", action, _pair_summary(res))
        return web.json_response(res)

    async def cpap_stream_h(req):
        """POST /api/cpap/stream {action:"start"|"stop", sample_interval_ms?} — start or stop the live
        CPAP waveform. The interval is for that start only; a value outside the device's range is a 400.

        On start the daemon opens the ResMed AS11 encrypted stream on the FREE radio and pushes flow +
        pressure onto the telemetry bus, so the samples appear in the monitor's Live-streams grid over
        the existing SSE — no separate feed. The daemon owns the radios and enforces the same interlock
        the CPAP pull does (it refuses while a wearable is delivering), so a build without AS11 support
        answers 501 and a contended box answers whatever the daemon reports (ok:false), never a 200 that
        streamed nothing. Read-only: StartStream is an `application` read, no therapy RPC is ever sent."""
        if cpap_stream is None:
            return web.json_response(
                {"ok": False, "error": "CPAP BLE streaming is not wired on this daemon"}, status=501
            )
        body = await _body(req)
        if body is BAD_BODY:
            return _bad_body_response()
        action = str(body.get("action", "")).strip()
        if action not in ("start", "stop"):
            return web.json_response({"ok": False, "error": "action must be 'start' or 'stop'"}, status=400)
        rate = {}
        if action == "start" and "sample_interval_ms" in body:
            ms, (lo, hi) = body["sample_interval_ms"], as11_link.STREAM_INTERVAL_MS
            if not isinstance(ms, int) or not lo <= ms <= hi:
                return web.json_response(
                    {"ok": False, "error": f"sample_interval_ms must be a whole number from {lo} to {hi}"}, status=400
                )
            rate["sample_interval_ms"] = ms
        try:
            res = await cpap_stream(action, **rate)
        except Exception as e:  # noqa: BLE001 — a stream toggle must never 500 the monitor
            return web.json_response({"ok": False, "error": f"{type(e).__name__}: {e}"}, status=500)
        return web.json_response(res)

    async def scan(req):
        """POST /api/scan {adapter?} — discover on the wearables radio, or on the radio the operator picked.
        The box has several and the list could only ever show what ONE of them heard; a device in range of
        another radio (the CPAP's, say) looked absent. A MAC only: bonding pins radios by address."""
        body = await _body(req)
        if body is BAD_BODY:
            return _bad_body_response()
        radio = str(body.get("adapter") or "").strip()
        if radio and not _valid_mac(radio):
            return web.json_response({"ok": False, "error": "adapter must be a radio MAC"}, status=400)
        found = await bonding.scan(_address(radio) or adapter_mac)
        if found is None:  # ∅ bluetoothctl did not answer: an empty list would say the radio heard nothing
            return web.json_response({"ok": False, "error": "bluetoothctl did not answer"}, status=504)
        return web.json_response([f.__dict__ for f in found])

    async def bond(req):
        body = await _body(req)
        if body is BAD_BODY:
            return _bad_body_response()
        if not _valid_mac(body.get("address")):
            return web.json_response({"ok": False, "error": "invalid device address"}, status=400)
        return web.json_response(await bonding.bond(_address(body["address"]), adapter_mac))

    async def forget(req):
        body = await _body(req)
        if body is BAD_BODY:
            return _bad_body_response()
        if not _valid_mac(body.get("address")):
            return web.json_response({"ok": False, "error": "invalid device address"}, status=400)
        # THE WRITE IS FIRST. The bond went first, so a failed write left a device that the config still
        # held and that had no bond. A failed write now changes nothing: no bond, no list, no runner.
        gone = _address(body["address"])
        held = cfg.get("devices") or []
        keep = [d for d in held if _address(d.get("address")) != gone]
        if not _save({**cfg, "devices": keep}):
            return web.json_response({"ok": False, "error": "config write failed (disk?)"}, status=500)
        cfg["devices"] = keep
        if forget_device:  # stop the runner too — else it reconnects a dropped device
            # Each spelling, because a runner is keyed by the text of its own entry.
            for addr in dict.fromkeys([d["address"] for d in held if _address(d.get("address")) == gone] or [gone]):
                forget_device(addr)
        return web.json_response(await bonding.forget(gone, adapter_mac))

    async def unbond(req):
        """POST /api/unbond {address} — remove BlueZ's bond for a device and KEEP it in config. The
        Devices list offered Bond but no way back short of Forget, which also deletes the device from
        config.yaml; a bond that has gone stale (the device was reset) needs only the first half."""
        body = await _body(req)
        if body is BAD_BODY:
            return _bad_body_response()
        if not _valid_mac(body.get("address")):
            return web.json_response({"ok": False, "error": "invalid device address"}, status=400)
        return web.json_response(await bonding.forget(_address(body["address"]), adapter_mac))

    async def ring_buzz_h(req):
        """POST /api/ring/buzz {address} — fire ONE commanded vibration on the ring's next poll.
        The buzz-fiducial marker: operator-commanded from the monitor while every device records, so
        one mechanical event lands in N streams on one box clock. The response reports queued, not
        fired — the daemon logs + publishes `ring_buzz_at` when the frame actually goes out."""
        if ring_buzz is None:
            return web.json_response({"ok": False, "error": "buzz not wired on this daemon"}, status=501)
        body = await _body(req)
        if body is BAD_BODY:
            return _bad_body_response()
        if not _valid_mac(body.get("address")):
            return web.json_response({"ok": False, "error": "invalid device address"}, status=400)
        ring_buzz(_spelling(cfg.get("devices"), body["address"]))
        return web.json_response(
            {
                "ok": True,
                "queued": True,
                "note": "fires on the ring's next poll; ring_buzz_at on /api/state stamps the command",
            }
        )

    async def ring_config_h(req):
        """POST /api/ring/config {address, field, value} — queue ONE whitelisted O2Ring settings write.
        Validation is capture.queue_ring_config's (it builds the frame via oxyii.set_config_frame, so an
        off-whitelist field or out-of-range value 400s HERE and nothing invalid ever waits on a link).
        The write itself lands on the ring's next live poll (~1 s when connected); the monitor then shows
        the ring's own read-back (`ring_config` + `ring_config_verdict` on /api/state), never the value
        that was merely requested."""
        if ring_config is None:
            return web.json_response({"ok": False, "error": "ring settings not wired on this daemon"}, status=501)
        body = await _body(req)
        if body is BAD_BODY:
            return _bad_body_response()
        if not _valid_mac(body.get("address")):
            return web.json_response({"ok": False, "error": "invalid device address"}, status=400)
        field = body.get("field")
        try:
            value = int(body.get("value"))
        except (TypeError, ValueError):
            return web.json_response({"ok": False, "error": "value must be an integer"}, status=400)
        try:
            ring_config(_spelling(cfg.get("devices"), body["address"]), field, value)
        except ValueError as e:
            return web.json_response({"ok": False, "error": str(e)}, status=400)
        return web.json_response(
            {
                "ok": True,
                "queued": {"field": field, "value": value},
                "note": "applied on the ring's next poll; verify via ring_config on /api/state",
            }
        )

    async def remember(req):
        dev = await _body(req)
        if dev is BAD_BODY:
            return _bad_body_response()
        if not _valid_mac(dev.get("address")):
            return web.json_response({"ok": False, "error": "invalid device address"}, status=400)
        # Refuse an unidentifiable device INSTEAD of persisting it. The browser's guessDevice() leaves
        # vendor/model blank for any sensor it does not recognise; without this the entry was written to
        # config.yaml and answered "remembered ✓", while the capture daemon quietly refused to ever open
        # a writer for it — a device that looked saved forever and never recorded a byte. Failing here
        # surfaces it while the user is still standing in front of the pairing screen. FOLLOWUPS-II §F1.
        missing = missing_identity(dev)
        if missing:
            return web.json_response(
                {"ok": False, "missing": missing, "error": "unidentified device — missing " + ", ".join(missing)},
                status=400,
            )
        refused = refused_device_text(dev)
        if refused:
            return web.json_response({"ok": False, "error": refused}, status=400)
        # MERGE ONTO THE EXISTING ENTRY — never "last write wins" (2026-07-26).
        #
        # This used to drop the stored device and rebuild it from the 6-key allowlist below, so
        # re-remembering an ALREADY-KNOWN sensor silently destroyed every tuned key that is not in that
        # list. Observed on the real box: one pass through the pairing screen erased `rates:` from the
        # H10 (acc 50) and the Verity (acc 52, mag 20) — the E4 decision that cut 71 % of the box's
        # bytes — leaving the daemon to negotiate defaults and nightqc to grade coverage against a
        # nominal the operator never chose (it reported acc 24 % / mag 39 % on a night where both
        # streams were complete). `optional: true` on a backup device would go the same way.
        #
        # A re-remember is how the UI handles an ordinary re-scan, so it must be IDEMPOTENT on
        # everything the caller did not explicitly send.
        held = cfg.get("devices") or []
        _KEYS = ("name", "vendor", "model", "device_id", "device_id_aliases", "name_aliases", "address", "streams")
        incoming = {k: dev[k] for k in _KEYS if k in dev}
        existing = _entry_of(held, dev["address"])
        # A known device keeps the spelling of its entry (the runner is keyed by it); a new one gets the
        # one form.
        incoming["address"] = existing["address"] if existing else _address(dev["address"])
        if existing:
            merged = {**existing, **incoming}
            # DEVICE_ID IS AN IDENTITY, NOT A FIELD TO REFRESH. It is interpolated into every capture
            # filename (`<Vendor>_<Model>_<DeviceId>_<stamp>_<STREAM>.txt`), so changing it renames the
            # sensor's whole future output and orphans it from its own history. The browser's
            # guessDevice() derives one from the MAC when it cannot read the real serial — on this box
            # that turned the Verity's Polar serial `0C301E3F` into `AC0C301E` (MAC bytes 2-5) and split
            # one night's files across two identities. An established id therefore wins over an
            # incoming guess; correcting it is a deliberate config edit, not a side effect of scanning.
            if existing.get("device_id"):
                if incoming.get("device_id") and incoming["device_id"] != existing["device_id"]:
                    _log.warning(
                        "remember: keeping established device_id %r for %s (ignoring incoming "
                        "%r — changing it would rename every future capture file)",
                        existing["device_id"],
                        existing["address"],
                        incoming["device_id"],
                    )
                merged["device_id"] = existing["device_id"]
            new = [merged if d is existing else d for d in held]
            saved = merged
        else:
            # A NEW MUSE IS AN ATHENA. The browser's guess cannot tell the models apart by name, and the
            # native recorder (`protocol: athena`, capture.run_muse_athena) is the only Muse path this box
            # has exercised; without the key the dispatcher hands the device to the child-tool supervisor,
            # whose tools are not installed. An existing entry keeps whatever protocol it already has.
            # AND A NEW MUSE IS OPTIONAL. The solid-night judge has no stream map for it, and a required
            # device the judge cannot read makes every night UNKNOWN: measured on vigil 2026-11-16, 32 of
            # 78 stored verdicts carried "no stream map for model 'S-Athena'". An optional device counts
            # only on a night it captured, and the judge skips one it has no map for.
            if incoming.get("vendor") == "Muse":
                incoming["protocol"] = "athena"
                incoming["optional"] = True
            new = [*held, incoming]
            saved = incoming
        # The write gets the new list, and the live cfg gets it only after the write: a failed one left a
        # device in memory that was not on the disk, and it was gone at the next restart.
        if not _save({**cfg, "devices": new}):
            return web.json_response({"ok": False, "error": "config write failed (disk?)"}, status=500)
        cfg["devices"] = new
        if spawn_device:  # hot-start capture without a restart
            # `saved`, not cfg["devices"][-1] — a MERGED device keeps its original position in the
            # list, so the old index-based lookup would hot-start whichever sensor happened to be last.
            spawn_device(saved)
        return web.json_response({"ok": True, "remembered": len(cfg["devices"])})

    async def stream(req):
        # key == "_all" multiplexes EVERY stream over ONE SSE connection — the monitor's Overview needs
        # all ~10 streams at once, and browsers cap ~6 HTTP/1.1 connections per host, so per-stream
        # connections would starve the rest. Each frame carries its own "stream" field for client demux.
        key = req.match_info["key"]
        allmode = key == "_all"
        resp = web.StreamResponse(
            headers={
                "Content-Type": "text/event-stream",
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no",
            }
        )
        await resp.prepare(req)
        q = bus.subscribe()
        _live_queues.add(q)
        try:
            snaps = [m["key"] for m in bus.meta()] if allmode else [key]
            for k in snaps:
                await resp.write(f"event: snapshot\ndata: {json.dumps(bus.snapshot(k))}\n\n".encode())
            while not _shutting_down.is_set():
                try:
                    msg = await asyncio.wait_for(q.get(), timeout=15)
                except asyncio.TimeoutError:  # pragma: no cover — the SSE keep-alive fires only on a
                    await resp.write(b": keep-alive\n\n")  # live long-lived connection idle >15 s; a
                    continue  # unit test of this infinite handler hangs teardown

                if _shutting_down.is_set():
                    break  # woken by the shutdown sentinel — let cleanup() finish
                if not allmode and msg["stream"] != key:
                    continue
                await resp.write(f"data: {json.dumps(msg)}\n\n".encode())
        except (asyncio.CancelledError, ConnectionResetError, ConnectionError):
            pass  # THE NORMAL END OF AN SSE STREAM: the operator closed the tab. All three
            # are the client going away, not a fault, and the `finally` below does the
            # only thing that matters — unsubscribe, so the bus stops filling a dead queue
        finally:
            _live_queues.discard(q)
            bus.unsubscribe(q)
        return resp

    async def pull_stored_h(req):
        # Download the O2Ring's onboard-recorded .dat over BLE. Pauses live SpO2 capture for the duration
        # (one BLE link). Synchronous: returns when the pull completes (a night file is small, ~a minute).
        if not pull_stored:
            return web.json_response({"ok": False, "detail": "stored-session pull not available"}, status=400)
        # DELIBERATELY TOLERANT, unlike the other POSTs. This body carries only the `which` DEFAULT —
        # there is no state to half-apply and nothing to destroy — and two tests pin the tolerance as
        # the intended behaviour. Contrast `storage_post`, where the same leniency deleted the
        # configured offload target (CAPTURE-HOST-DEEP-AUDIT §D1). Non-object bodies are folded to the
        # defaults here rather than 500'ing on `.get`, which is §D3's half of the fix.
        #
        # 🔴 `ftype` IS GONE, AND THIS ENDPOINT COULD NEVER WORK WHILE IT WAS FORWARDED. The callback
        # `capture.py` actually supplies is `async def _pull(which: str = "latest")` — ONE parameter —
        # so `pull_stored(which, ftype)` raised `TypeError: _pull() takes from 0 to 1 positional
        # arguments but 2 were given` on EVERY request, was caught by the broad handler below, and
        # returned 500. The button has never downloaded anything.
        #
        # Removing the argument rather than widening `_pull` is the right direction because the value
        # was never a file type: it is the type-0 START frame's trailing u32, a BYTE OFFSET
        # (`oxyii.file_start_frame`), and `capture.py` already warns that a non-zero `pull.ftype` asks
        # the oximetry store to begin reading mid-file. Accepting it here would keep a knob whose only
        # effect is corruption.
        body = await _body(req)
        if body is BAD_BODY:
            body = {}
        which = body.get("which", "latest")
        try:
            return web.json_response(await pull_stored(which))
        except offline_lock.OfflineBusy as e:
            # 409, not 500: another device owns the single download slot. Expected, retryable, not a fault.
            return web.json_response({"ok": False, "busy": e.holder, "detail": str(e)}, status=409)
        except Exception as e:
            return web.json_response({"ok": False, "detail": repr(e)}, status=500)

    def _save(doc: dict | None = None) -> bool:
        """Persist config.yaml ATOMICALLY — write a sibling temp, fsync, then os.replace.

        This used to be `open(cfg_path, "w")`, which TRUNCATES before it writes. A failure partway —
        a full disk (the box was at 13.2 % free on 2026-07-25), a power cut, a kill — left config.yaml
        truncated or empty, and the `except` below could not undo it: by the time it ran, the only copy
        was already destroyed. Returning ok:false does not restore a file.

        The blast radius is the whole appliance and it is SILENT: capture.py reads the config exactly
        once, at startup, so a corrupted file changes nothing until the next restart — and then the
        daemon either fails to parse it or comes up with an empty device list and records nothing, all
        night, with no error at the time of the damage.

        os.replace() is atomic on POSIX, so a reader sees either the whole old file or the whole new
        one. The directory fsync is what makes the rename itself survive a power loss (fsyncing the
        file alone leaves the directory entry unflushed). Failure at ANY step leaves the original
        untouched and reports false. (VIGIL-DEEP-ANALYSIS §2A kept the honest return value; this fixes
        the thing it was reporting on.)

        ⚠️ THE UI OWNS THIS FILE, AND WRITING IT DESTROYS THE OPERATOR'S COMMENTS
        (CAPTURE-HOST-DEEP-AUDIT §D5). `yaml.safe_dump` has no comment round-trip, so the emitted
        document is comment-free BY CONSTRUCTION — 20 comment lines in, 0 out, values identical. That
        is why four hand-made backups of one file were sitting in the working tree
        (`config.yaml.bak`, `.pre-acc52`, `.pre-coospo`, `.pre-ppi-1646`): the comment-free ones are
        machine-emitted and the human re-authored the comments by hand afterwards.

        Not silently accepted, and not fixed by adding `ruamel.yaml` either — a runtime dependency for
        comment preservation is a SOUP entry on a 62304-aligned appliance, which is a real cost for a
        cosmetic gain. The honest resolution is to say so: the loss is announced once per process, and
        `config.example.yaml` (version-controlled, never written by the box) is where the prose that
        explains each key actually lives.

        The 0664 -> 0600 permission change is NOT a defect and is left alone: narrowing a config the
        code itself calls world-readable is an improvement, and no consumer reads it as another user."""
        d = os.path.dirname(os.path.abspath(cfg_path)) or "."
        tmp = None
        try:
            if not _comment_loss_warned and _has_comments(cfg_path):
                _warn_comment_loss(cfg_path)
            fd, tmp = tempfile.mkstemp(prefix=".config.", suffix=".yaml.tmp", dir=d)
            with os.fdopen(fd, "w") as f:
                f.write(_CFG_BANNER)
                # `doc` is the checked copy of a settings request. The live `cfg` receives its
                # values only after this write succeeds.
                yaml.safe_dump(cfg if doc is None else doc, f, sort_keys=False, default_flow_style=False)
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp, cfg_path)  # atomic: readers see old-or-new, never a partial file
            tmp = None
            try:  # make the RENAME durable, not just the bytes
                dfd = os.open(d, os.O_RDONLY)
                try:
                    os.fsync(dfd)
                finally:
                    os.close(dfd)
            except OSError:  # some filesystems refuse a directory fsync; the replace
                pass  # already happened and is still atomic
            return True
        except Exception as e:  # a full/read-only disk must NOT report ok:true (VIGIL-DEEP-ANALYSIS §2A)
            _log.warning("config write failed: %r", e)
            return False
        finally:
            if tmp and os.path.exists(tmp):
                try:
                    os.unlink(tmp)  # never leave a stray .config.*.yaml.tmp behind
                except OSError:
                    pass  # already on the failure path, and the caller is being told the SAVE
                    # failed — a stray temp file must not displace that report

    # ── Clock / NTP / timezone (Clock Contract §🔒 — the box's wall clock stamps every capture) ──
    _clock_sudo = (cfg.get("clock") or {}).get("sudo", True)

    async def clock_get(_req):
        return web.json_response(await clockcfg.status())

    async def clock_set(req):
        body = await _body(req)
        if body is BAD_BODY:
            return _bad_body_response()
        servers = body.get("servers") or []
        if isinstance(servers, str):
            servers = servers.replace(",", " ").split()
        return web.json_response(await clockcfg.set_ntp(servers, body.get("poll_max_sec", 2048), sudo=_clock_sudo))

    async def clock_sync(_req):
        return web.json_response(await clockcfg.sync_now(sudo=_clock_sudo))

    async def clock_tz(req):
        body = await _body(req)
        if body is BAD_BODY:
            return _bad_body_response()
        r = await clockcfg.set_tz(body.get("timezone"), sudo=_clock_sudo)
        # A deliberate zone change must RE-ANCHOR the capture clock, not be absorbed by it
        # (CAPTURE-HOST-DEEP-AUDIT §A1). `_now()` sees a zone move as a DST relabelling — offset delta
        # equals apparent drift, by construction — and keeps counting in the OLD offset, so without this
        # the box answered ok, reported the new zone with `tz_set: true`, and silently stamped every
        # subsequent file an hour off. Only this handler knows the change was intended.
        if r.get("ok") and on_tz_change is not None:
            try:
                on_tz_change(f"timezone set to {r.get('timezone')}")
            except Exception:  # never fail the tz change over its own bookkeeping
                _log.exception("clock/tz: re-anchor hook failed")
        return web.json_response(r)

    # ── Polar onboard offline-recording pull (PS-FTP) — PR #153; /api/polar/* to avoid the O2Ring /api/pull ──
    # A Polar device holds ONE BLE link: if it's live-streaming, pause it first (Forget) or the pull fails.
    # Only remembered Polar addresses; bleak default controller.
    def _polar_dev(address):
        dev = _entry_of(cfg.get("devices"), address)
        return dev if dev and dev.get("vendor") == "Polar" else None

    async def _polar_run(address, op):
        # Pause the daemon's live capture of this Polar device (it holds the one BLE link) for the duration
        # of the PS-FTP op, then resume. Without this the pull races run_polar's reconnect loop and fails
        # with org.bluez.Error.InProgress. bonding + the op both run while capture is paused.
        async def _wrapped():
            await bonding.ensure_bonded(_address(address) or address, adapter_mac)
            return await op()

        if polar_pause:
            return await polar_pause(address, _wrapped)
        return await _wrapped()

    def _bps_table(dev: dict) -> dict:
        """The measured byte rates of this model. EMPTY for a model that nobody measured: the old default
        gave a Muse the storage cost of an O2Ring. The vendor counts too, because a ring that advertises
        as `S8-AW …` names itself in no other field."""
        model = _nightqc._recognised_model({**dev, "model": f"{dev.get('model', '')} {dev.get('vendor', '')}"})
        return _BPS_BY_MODEL.get(model, {})

    def _bps_for(dev: dict) -> dict:
        return {k: v[0] for k, v in _bps_table(dev).items()}

    def _bps_ref(dev: dict) -> dict:
        """{stream: [bytes_per_sec, at_rate]} so the UI can scale cost by the selected rate."""
        return {k: list(v) for k, v in _bps_table(dev).items()}

    def _schedule(delay, verb, minutes):
        """Fire the helper AFTER the response has flushed.

        A named seam, not an inline lambda, because a test must be able to observe that the daemon WAS
        scheduled without actually stopping the unit the test runner is inside. Monkeypatching this is
        how the ordering gets asserted at all."""
        asyncio.get_running_loop().call_later(delay, lambda: daemon_control.run(verb, minutes))

    async def daemon_post(req):
        """Stop or restart the capture daemon from the monitor, so recovery needs no terminal.

        ⚠️ THIS UNIT SERVES THIS RESPONSE. `restart` and `stop` end the process that is writing the
        reply, so firing synchronously drops the connection mid-write and the operator sees a failed
        request for an action that in fact succeeded — indistinguishable from a crash, and the reason
        people stop trusting the button. So: validate, ANSWER, then fire on a short delay.

        VALIDATION HAPPENS BEFORE THE ANSWER, not in the deferred half. An answer-then-fire design that
        validates late returns a cheerful 200 and then does nothing, which is worse than a 400 — it is
        the silent-success shape this suite keeps finding elsewhere."""
        body = await _body(req)
        if body is BAD_BODY:
            return _bad_body_response()
        verb, minutes = body.get("verb"), body.get("minutes")
        # ⚠️ THE USB PORT COMES FROM THIS SERVER'S CONFIG, NEVER FROM THE REQUEST BODY. `rebind` unbinds
        # and re-binds a device as root, and the helper's real allowlist is the device CLASS it reads off
        # the hardware — but an argument the caller chooses is still an argument the caller chooses, and
        # the whole fixed-surface pattern exists so that a request cannot name the target. So the body's
        # `minutes` is DISCARDED here and replaced, rather than defaulted from: a body that carries a
        # port must not be able to influence one.
        if verb == "rebind":
            minutes = (cfg.get("watchdog") or {}).get("usb_path")
            if not minutes:
                return web.json_response(
                    {
                        "ok": False,
                        "verb": verb,
                        "error": "no watchdog.usb_path in config — this box has no adapter port to re-bind",
                    },
                    status=400,
                )
        try:
            daemon_control.build_cmd(verb, minutes)  # raises on a bad verb or bad argument
        except daemon_control.VerbError as e:
            return web.json_response({"ok": False, "verb": verb, "error": str(e)}, status=400)
        # ⚠️ THE ON-BODY GUARD FOR THE SELF-KILLING VERBS, AND WHY IT IS HERE RATHER THAN IN THE HELPER.
        # restart/stop/reboot (daemon_control.KILLS_SELF) each END this daemon and drop every BLE link, so
        # firing one while a sensor is worn loses that night's live recording — measured 2026-08-23, a
        # `restart` mid-capture dropped 13 active streams. "Is a sensor recording right now?" is a question
        # only this process can answer; the helper would have to infer it from file mtimes, and status.json
        # plus the LINK log are written continuously whether or not any sensor is connected — so a helper-
        # side guard would refuse forever. A guard that is usually wrong is worse than one honestly placed.
        #
        # THE PREDICATE IS on_body, NOT `connected` — and that is the fix, not an incidental. Until now
        # only `reboot` was guarded and it gated on `connected`: a docked/charging sensor reports
        # connected=True while producing nothing, so that guard refused a reboot on an evening every sensor
        # was idle on its charger (2026-07-26) — the false positive that trains an operator to always pass
        # force. `blocking_devices` is single-sourced on telemetry.on_body (a charging device cannot be on
        # a body); it ignores charging/not-worn and blocks only on a radio actually carrying traffic near a
        # body, or an unknown — which is cheap to force past. DROPS_LINKS (radio/rebind) is deliberately
        # NOT guarded: those are the BLE-recovery rungs, run precisely when links are already stuck, so a
        # worn-gate there would block the fix.
        #
        # `force` is an explicit act, not a bypass: the caller is told exactly what is on-body and has to
        # say it anyway. Anyone who could route around this already has `sudo` and could reboot directly.
        if verb in daemon_control.KILLS_SELF and not body.get("force"):
            import cpap_harvest

            worn = cpap_harvest.blocking_devices(status.get("devices"))
            if worn:
                return web.json_response(
                    {
                        "ok": False,
                        "verb": verb,
                        "worn": worn,
                        "error": f"refusing to {verb} — a sensor is recording on-body: "
                        f"{', '.join(worn)}. Re-send with force:true if you mean it.",
                    },
                    status=409,
                )
            # A CPAP HARVEST IS WORK IN FLIGHT TOO — same refusal, same force hatch, for the same
            # reason. Measured on the box 2026-09-06: a deploy restart landed 108 s into a post-therapy
            # harvest and the card was not read for another 5.5 h. A harvest runs 16-23 s, so this waits
            # seconds and protects a night's therapy data. The deploy path — which is what actually fired
            # that day — has the sibling guard in `tepna-update.sh`'s `recording_state`.
            cpap_st = status.get("cpap")
            if isinstance(cpap_st, dict) and cpap_st.get("state") == "running":
                return web.json_response(
                    {
                        "ok": False,
                        "verb": verb,
                        "harvesting": True,
                        "error": f"refusing to {verb} — a CPAP harvest is running (it takes ~20 s). "
                        "Re-send with force:true if you mean it.",
                    },
                    status=409,
                )
        if verb not in daemon_control.KILLS_SELF:
            # ⚠️ OFF THE EVENT LOOP. `daemon_control.run` is a blocking subprocess call, and the inline
            # verbs are not all fast: the helper sleeps 5 s inside `radio` and up to 11 s inside
            # `rebind`, and `deploy` does a NETWORK fetch that has taken 300 s on this box. Called
            # directly, every one of those freezes the whole monitor — the live SSE feed, every other
            # request — for its full duration, and a recovery button that hangs the page it is served
            # from is the shape people stop trusting.
            return web.json_response(
                await asyncio.to_thread(daemon_control.run, verb, minutes, timeout=daemon_control.timeout_for(verb))
            )
        _schedule(daemon_control.RESTART_DELAY_S, verb, minutes)
        detail = {
            "stop": lambda: (
                "stopping capture for %s min — this page will disconnect and the daemon "
                "restarts itself afterwards" % daemon_control.coerce_minutes(minutes)
            ),
            "reboot": lambda: (
                "rebooting the host — this page will disconnect for a minute or so; capture resumes on boot"
            ),
        }.get(verb, lambda: "restarting — this page will disconnect for a few seconds")()
        return web.json_response(
            {"ok": True, "verb": verb, "scheduled_in_s": daemon_control.RESTART_DELAY_S, "detail": detail}
        )

    async def settings_get(_req):
        devs = []
        for d in cfg.get("devices", []):
            st = status.get("devices", {}).get(d.get("name"), {})
            # Only offer what the device ACTUALLY advertises (PMD feature bitmask read at connect).
            # Offering a stream the firmware lacks would just produce a START rejection and an idle card.
            # Filter to actual DATA streams. The PMD feature bitmask also reports capability flags —
            # the Verity advertises 0x9 SDK_MODE, 0xd OFFLINE_RECORDING, 0xe OFFLINE_HR — which are
            # modes, not measurements. polar_pmd names the ones it decodes and leaves the rest as hex,
            # so an unnamed (0x…) entry is exactly "not a stream we can capture"; offering it would be a
            # checkbox that can never work.
            supported = [x for x in (st.get("pmd_supported") or []) if not str(x).startswith("0x")] or None
            if d.get("vendor") in ("Wellue", "Viatom"):
                # The ring has no PMD feature bitmask; its capturable set is fixed and known. `ppg` is the
                # 125 Hz pleth we decode out of the same 0x04 frame as the 1 Hz summary — the second
                # largest stream on the box, and until now it had no toggle at all.
                #
                # ⚠️ `ppg2w` WAS MISSING HERE AND THAT DELETED IT FROM config.yaml. For a device with no
                # capability read this list IS the offer set, so a capturable stream absent from it is
                # not merely un-toggleable: `saveSettings` posts only the rendered checkboxes and the
                # server assigns the WHOLE list per address, so the first ordinary save after that
                # stream was enabled silently dropped it. Measured — the O2Ring wrote 110 MB of `_PPG2W`
                # on the night of 2026-08-09 and 0 rows on 2026-08-10, and the config backups bracket
                # the loss to a routine settings save (`bak-20260809-083246` has it,
                # `bak-2026-08-10-1806` does not). `write_ppg2w` was present the whole time; nothing was
                # broken except this list.
                #
                # The rule: anything `run_oxyii` can open a writer for MUST appear here, or enabling it
                # is unreachable and keeping it is impossible. Gate-backed below.
                supported = ["spo2", "ppg", "ppg2w", "acc", "pletha"]
            # SDK MODE IS OFFERED ONLY WHERE THE DEVICE ADVERTISES IT (feature bit 0x9), and the
            # capability is DERIVED, never inferred from vendor or model: a switch that cannot work is
            # worse than an absent one, because the operator sets it and the config then claims a mode
            # the hardware never had. `pmd_supported` is the live read, `pmd_supported_seen` what the
            # last connect saw — the same fallback pair `rate_options` uses, so the switch survives the
            # device being asleep. Note `supported` above deliberately STRIPS the `0x…` flags, which is
            # why this reads the unfiltered list instead.
            seen_flags = [str(x) for x in (st.get("pmd_supported") or d.get("pmd_supported_seen") or [])]
            devs.append(
                {
                    "name": d.get("name"),
                    "address": d.get("address"),
                    "vendor": d.get("vendor"),
                    "streams": d.get("streams") or [],
                    "supported": supported,
                    "bps": _bps_for(d),
                    "bps_ref": _bps_ref(d),
                    # the device's OWN menu of legal rates, read at connect — a dropdown built from
                    # this cannot offer an unsupported value
                    "rate_options": st.get("pmd_options") or {},
                    "rates": d.get("rates") or {},
                    "sdk_capable": hex(pmd.SDK_MODE) in seen_flags,
                    "sdk_mode": bool(d.get("sdk_mode")),
                    # WHAT THE DEVICE LAST SAID, which is not what the config asked for: True on,
                    # False off, None never reported. Kept separate and rendered as its own state —
                    # collapsing "unknown" into "off" is how a night runs at 55 Hz under a config
                    # that reads 176 with nothing to show for it (see capture._enter_sdk_mode).
                    "sdk_mode_actual": st.get("sdk_mode"),
                    # THE MUSE PRESET PICKER: offered only for the native recorder, from the presets the
                    # headband accepted (muse_athena.PRESETS). `muse_preset` is the request (the config,
                    # else the recorder's default); `muse_preset_actual` is what the headband last
                    # confirmed in its `ps` reply, None when it has not said.
                    **(
                        {
                            "muse_preset": d.get("preset") or muse_athena.DEFAULT_PRESET,
                            "muse_preset_options": muse_athena.PRESETS,
                            "muse_preset_actual": muse_athena.preset_name(st.get("preset_active")),
                        }
                        if d.get("vendor") == "Muse" and d.get("protocol") == "athena"
                        else {}
                    ),
                }
            )
        return web.json_response(
            {
                "settings": settings_schema.describe(cfg),
                "devices": devs,
                "bps_by_model": _BPS_BY_MODEL,
            }
        )

    def _adopt(live, new) -> None:
        """Give `live` the content of `new` and keep each object of `live`. `new` is a copy of `live`
        with keys set or added (no check removes one), so no key is deleted here. A dict is changed
        key by key. Two lists of dicts of one length are changed entry by entry: that is the
        device list, and a task that holds one entry must see the new streams. A value in a
        device entry is assigned when it is different, as the checks did before, and never changed
        in place. Each other value is assigned."""
        for k, v in new.items():
            cur = live.get(k)
            if isinstance(cur, dict) and isinstance(v, dict):
                _adopt(cur, v)
            elif (
                isinstance(cur, list)
                and isinstance(v, list)
                and len(cur) == len(v)
                and all(isinstance(x, dict) for x in cur + v)
            ):
                for a, b in zip(cur, v):
                    a.update({kk: vv for kk, vv in b.items() if kk not in a or a[kk] != vv})
            else:
                live[k] = v

    async def settings_post(req):
        """Apply allowlisted settings and/or per-device stream selections. Validates EVERYTHING before
        touching config.yaml, and backs the file up first — a corrupt config on a headless box means no
        capture and no web surface to fix it from.

        THE REQUEST IS APPLIED TO A COPY. Each check below reads and writes `work`, and `_save` writes
        `work` to the file. The live `cfg` gets the values only after a good write, and it gets them IN
        PLACE (`_adopt`): running tasks hold `cfg` and its device entries by reference, so a swap of the
        copy into `cfg` would cut that link. A refused request and a failed write thus leave the live
        configuration as it was, and a retry names its keys in `changed` again."""
        body = await _body(req)
        if body is BAD_BODY:
            return _bad_body_response()
        changed, restart_needed, warnings = [], False, []
        work = copy.deepcopy(cfg)
        try:
            # EACH PART, BEFORE THE FIRST CHANGE. A list in the place of an object raised at `.items()`, and
            # the caller read 500 for its own mistake.
            for part in ("settings", "streams", "rates", "sdk_mode", "muse_preset"):
                if body.get(part) is not None and not isinstance(body[part], dict):
                    raise settings_schema.SettingsError(f"{part} must be an object")
            for key, val in (body.get("settings") or {}).items():
                v = settings_schema.coerce(key, val)
                if settings_schema.get_nested(work, key) != v:
                    settings_schema.set_nested(work, key, v)
                    changed.append(key)
                    if settings_schema.SETTINGS[key][3]:
                        restart_needed = True
            for addr, streams in (body.get("streams") or {}).items():
                dev = _entry_of(work.get("devices"), addr)
                if not dev:
                    raise settings_schema.SettingsError(f"unknown device {addr}")
                if not isinstance(streams, list) or not all(isinstance(x, str) for x in streams):
                    raise settings_schema.SettingsError("streams must be a list of names")
                # A STATIC FLOOR FIRST, so an unknown stream NAME is refused whatever the device's
                # connection state (CAPTURE-HOST-DEEP-AUDIT §D4). The firmware check below is skipped
                # entirely when `pmd_supported` is absent — and it is absent for a device that has
                # never connected SINCE BOOT (not merely one that is disconnected: `pmd_supported` is
                # written once at connect and `_set` only ever `update`s, so it survives a drop). The
                # consequence was bounded — capture.py ignores an unrecognised stream name, so no
                # writer and no file — but "the guard is absent and nothing downstream happens to care"
                # is not a guard.
                bad = [x for x in streams if x not in KNOWN_STREAMS]
                if bad:
                    raise settings_schema.SettingsError(
                        f"unknown stream(s): {', '.join(sorted(bad))} (known: {', '.join(sorted(KNOWN_STREAMS))})"
                    )
                st = status.get("devices", {}).get(dev.get("name"), {})
                # REMEMBERED capabilities: what the device advertised the last time it connected,
                # persisted so a reboot does not disarm the check until the sensor next comes up.
                sup = st.get("pmd_supported")
                if sup:
                    dev["pmd_supported_seen"] = list(sup)
                else:
                    sup = dev.get("pmd_supported_seen")
                if sup:  # refuse a stream the firmware does not advertise
                    bad = [x for x in streams if x not in sup and x not in ("hr",)]
                    if bad:
                        raise settings_schema.SettingsError(f"{dev.get('name')} does not support: {', '.join(bad)}")
                if sorted(streams) != sorted(dev.get("streams") or []):
                    dev["streams"] = streams
                    changed.append(f"{dev.get('name')}.streams")
                    restart_needed = True  # PMD START is negotiated at connect
            for addr, rates in (body.get("rates") or {}).items():
                dev = _entry_of(work.get("devices"), addr)
                if not dev:
                    raise settings_schema.SettingsError(f"unknown device {addr}")
                if not isinstance(rates, dict):
                    raise settings_schema.SettingsError("the rates of a device must be an object")
                opts = status.get("devices", {}).get(dev.get("name"), {}).get("pmd_options") or {}
                if opts:
                    dev["pmd_options_seen"] = {k: list(v) for k, v in opts.items()}
                else:
                    opts = dev.get("pmd_options_seen") or {}
                clean = {}
                for stream, val in rates.items():
                    if stream not in KNOWN_STREAMS:
                        raise settings_schema.SettingsError(f"unknown stream {stream!r}")
                    try:
                        v = int(val)
                    except (TypeError, ValueError):
                        raise settings_schema.SettingsError(f"{stream} rate must be a number") from None
                    # A FLOOR, independent of the device menu (§D4): a never-connected device offered no
                    # menu, and `-1` or `0` Hz is not a rate under any firmware.
                    if not 1 <= v <= 10_000:
                        raise settings_schema.SettingsError(f"{stream}: {v} Hz is not a plausible sample rate")
                    allowed = opts.get(stream) or []
                    if allowed and v not in allowed:
                        # Refuse rather than let the device reject the START and leave an idle stream.
                        raise settings_schema.SettingsError(
                            f"{dev.get('name')} {stream}: {v} Hz not offered (choose {allowed})"
                        )
                    clean[stream] = v
                # MERGE, NEVER REPLACE. A whole-dict assignment silently DELETES every override the
                # submitted payload happens not to mention, and the UI does not mention all of them: it
                # only renders a control for a rate the device is currently OFFERING. So a stream whose
                # menu has shrunk — the Verity's PPG drops 28/44/135/176 the moment SDK mode is off, and
                # ACC/GYRO drop everything but 52 — has no control, is not submitted, and was being
                # erased by the next unrelated settings save.
                #
                # MEASURED: that is exactly how 176 Hz PPG was lost on 2026-08-03. `config.yaml.bak`
                # still holds `ppg: 176, acc: 26, gyro: 26`; the live config kept only `mag: 10`, and
                # the save that did it was someone toggling PPI on. Nothing logged, nothing failed.
                #
                # Keeping an override the device does not currently offer is SAFE and is the point:
                # `polar_pmd.chosen_rate` honours a configured rate only if the device offers it and
                # otherwise falls back, so a preserved 176 lies dormant and re-applies by itself when
                # SDK mode returns. To change a rate you set it; there is deliberately no way to clear
                # one by omission, because omission is indistinguishable from "the UI could not show it".
                merged = dict(dev.get("rates") or {})
                merged.update(clean)
                if merged != (dev.get("rates") or {}):
                    dev["rates"] = merged
                    changed.append(f"{dev.get('name')}.rates")
                    restart_needed = True  # rate is fixed at PMD START, i.e. at connect

            for addr, want in (body.get("sdk_mode") or {}).items():
                dev = _entry_of(work.get("devices"), addr)
                if not dev:
                    raise settings_schema.SettingsError(f"unknown device {addr}")
                if not isinstance(want, bool):
                    raise settings_schema.SettingsError("sdk_mode must be a boolean")
                # REFUSE IT ON HARDWARE THAT DOES NOT ADVERTISE IT, for the same reason a rate outside
                # the device's menu is refused: the alternative is a config asserting a mode the device
                # will reject at connect, leaving the streams on their normal rates while every surface
                # says otherwise. Enabling is gated; DISABLING is always allowed, so a flag set against
                # a device that has since been swapped can still be cleared.
                sup = [
                    str(x)
                    for x in (
                        (status.get("devices", {}).get(dev.get("name"), {}).get("pmd_supported"))
                        or dev.get("pmd_supported_seen")
                        or []
                    )
                ]
                if want and sup and hex(pmd.SDK_MODE) not in sup:
                    raise settings_schema.SettingsError(
                        f"{dev.get('name')} does not advertise SDK mode (feature {hex(pmd.SDK_MODE)})"
                    )
                if bool(dev.get("sdk_mode")) != want:
                    dev["sdk_mode"] = want
                    changed.append(f"{dev.get('name')}.sdk_mode")
                    restart_needed = True  # the mode is entered during PMD negotiation, i.e. at connect
                # ⚠️ SDK MODE COSTS PPI AND HR, AND NOTHING SAID SO (POLAR-ONBOARD-BACKUP-FOLLOWUPS §3).
                # The UI presented SDK mode and the stream checkboxes as independent, so the config could
                # express a state the hardware cannot hold and the only symptom was two streams quietly
                # absent. This WARNS rather than refusing, deliberately: the combination is legal to
                # write — a Verity swapped for a device without the exclusion would make it valid, and a
                # hard refusal would then block a correct config on a family fact. Warning is also what
                # the brief asked for; "silently winning" was the defect.
                #
                # It is evaluated on the FINAL state, not on `changed`, so it fires when SDK mode was
                # already on and PPI is being added — the same conflict arriving from the other side.
                # A check that only ran on the sdk_mode edge would miss exactly that.
                excl = [s for s in (dev.get("streams") or []) if s in ("ppi", "hr")]
                if want and excl:
                    warnings.append(
                        f"{dev.get('name')}: SDK mode disables {' + '.join(excl)} on a Verity — "
                        f"{'those streams' if len(excl) > 1 else 'that stream'} will be silently absent "
                        "while it is on"
                    )
            for addr, want in (body.get("muse_preset") or {}).items():
                dev = _entry_of(work.get("devices"), addr)
                if not dev:
                    raise settings_schema.SettingsError(f"unknown device {addr}")
                if dev.get("vendor") != "Muse" or dev.get("protocol") != "athena":
                    raise settings_schema.SettingsError(f"{dev.get('name')} is not a Muse on the native recorder")
                if want not in muse_athena.PRESETS:
                    raise settings_schema.SettingsError(
                        f"{dev.get('name')}: preset {want!r} is not one the headband accepted"
                    )
                if (dev.get("preset") or muse_athena.DEFAULT_PRESET) != want:
                    dev["preset"] = want
                    changed.append(f"{dev.get('name')}.preset")
                    restart_needed = True  # the preset is sent once, in the start sequence at connect
        except settings_schema.SettingsError as e:
            return web.json_response({"ok": False, "error": str(e)}, status=400)
        if changed:
            try:  # back up before writing — a bad write bricks the daemon
                import shutil

                shutil.copyfile(cfg_path, cfg_path + ".bak")
            except Exception:
                # THE SAFETY NET IS GONE, and the write proceeds anyway — the right call, since
                # refusing a settings change because a backup failed strands the operator. But it
                # must not be SILENT: without this line, the one moment the .bak is needed is the
                # one moment nobody knows it is missing.
                _log.warning(
                    "settings: could not back up %s — writing WITHOUT a rollback copy", cfg_path, exc_info=True
                )
            # A FAILED WRITE IS NOT A SUCCESS (CAPTURE-HOST-DEEP-AUDIT §D2, closing the last caller of
            # VIGIL-DEEP-ANALYSIS §2A). `_save()`'s return value was discarded here while its three
            # siblings — /api/remember, /api/forget, /api/storage — all report 500. The in-memory cfg
            # kept the change either way, so the UI showed the new value, the disk kept the old one,
            # and the setting silently reverted at the next restart. Now the write gets the copy, and
            # the live cfg changes only after it.
            if not _save(work):
                return web.json_response(
                    {"ok": False, "error": "config write failed (disk?)", "changed": changed}, status=500
                )
            _adopt(cfg, work)
        # `warnings` is ALWAYS present, even when empty. A key that appears only on trouble teaches a
        # client to read its absence as "no trouble", which is indistinguishable from "this server is
        # older than the check" — the same absence-is-not-evidence trap the streams/rates surfaces hit.
        return web.json_response(
            {"ok": True, "changed": changed, "restart_needed": restart_needed, "warnings": warnings}
        )

    # ── Storage / offload target (STORAGE-OFFLOAD-TARGETS) ──────────────────────────────────────
    # The box has a small SSD, so finished nights have to leave. This surface owns WHERE they go and
    # WHEN. It stores no secret: `storage_targets.validate` refuses a password field outright, so
    # nothing here can put one in config.yaml (world-readable) or echo one back over the LAN.

    async def _storage_cfg() -> dict:
        a = cfg.get("archive") or {}
        tgt = a.get("target") or None
        out = {
            "enabled": bool(a.get("enabled")),
            "target": tgt,
            "schedule": a.get("schedule") or {"mode": "after_settle"},
            "poll_sec": a.get("poll_sec", 3600),
            "protocols": storage_targets.describe(),
            "last": a.get("_last_result") or status.get("archive", {}).get("last"),
            "status": status.get("archive", {}),
        }
        if tgt:
            try:
                out["ready"] = await storage_targets.dest_status_in_time(tgt)
                if (tgt.get("kind") or "") == "mount" and tgt.get("protocol") != "local":
                    out["mount_unit"] = storage_targets.mount_unit(tgt)
            except storage_targets.StorageError as e:
                out["ready"] = {"ready": False, "path": None, "checked": None, "reason": str(e)}
        return out

    async def seal_card_get(_req):
        """GET /api/seal/card — RE-DISPLAY the patient card (CAPTURE-NIGHT-SEAL §13 (2), "lost card").
        The box already holds the plaintext, so a local console adds no exposure; the LAN is another
        matter, and with `web.token` set this page needs the token (`_gated_gets`). 404 until the seal
        poller is armed (no keys exist before then, and none are minted here)."""
        st = status.get("seal") or {}
        if not st.get("armed"):
            return web.json_response({"ok": False, "error": "night seal is not armed on this box"}, status=404)
        scfg = cfg.get("seal") or {}
        root = cfg.get("root", "/srv/tepna")
        key_dir = scfg.get("key_dir") or os.path.join(root, "keys")
        try:
            signing_key, _ = await asyncio.to_thread(sealbox.load_or_create_signing_key, key_dir)
            store, _ = await asyncio.to_thread(sealbox.load_or_create_card_store, key_dir)
        except sealbox.SealBoxError as e:
            return web.json_response({"ok": False, "error": str(e)}, status=500)
        kid, key = sealbox.current_card_key(store)
        page = sealbox.render_card_html(
            box_id=st.get("box_id") or sealbox.box_id_of(cfg),
            key_id=kid,
            card_key=key,
            fingerprint=sealfmt.fingerprint(seal.public_raw(signing_key)),
            qr=sealbox.qr_svg(sealfmt.card_code_encode(key)),
        )
        return web.Response(text=page, content_type="text/html")

    async def seal_rotate_h(_req):
        """POST /api/seal/rotate — STOLEN card: mint keyId+1 and write the new card to `<root>/card/`. Old
        keys stay in the store so old nights remain readable and re-issuable under their own keyId. The
        seal poller re-reads the store on its next tick, so nights sealed from then on use the new key."""
        st = status.get("seal") or {}
        if not st.get("armed"):
            return web.json_response({"ok": False, "error": "night seal is not armed on this box"}, status=404)
        scfg = cfg.get("seal") or {}
        root = cfg.get("root", "/srv/tepna")
        key_dir = scfg.get("key_dir") or os.path.join(root, "keys")
        try:
            signing_key, _ = await asyncio.to_thread(sealbox.load_or_create_signing_key, key_dir)
            store, _ = await asyncio.to_thread(sealbox.load_or_create_card_store, key_dir)
            store = await asyncio.to_thread(sealbox.rotate_card, key_dir, store)
            card = await asyncio.to_thread(
                sealbox.write_card,
                sealbox.card_dir(root),
                box_id=st.get("box_id") or sealbox.box_id_of(cfg),
                store=store,
                signing_key=signing_key,
            )
        except (sealbox.SealBoxError, OSError) as e:
            return web.json_response({"ok": False, "error": str(e)}, status=500)
        st["key_id"] = store["keyId"]
        st["card"] = card
        return web.json_response({"ok": True, "keyId": store["keyId"], "card": card})

    async def storage_get(_req):
        return web.json_response(await _storage_cfg())

    async def storage_post(req):
        """Persist the offload target + schedule. Validated BEFORE anything is written, so a rejected
        target leaves the previous one running rather than half-applying.

        A body that did not arrive as a JSON object is a 400, NOT a clear (CAPTURE-HOST-DEEP-AUDIT
        §D1). An empty POST is included: `{}` reaches this handler from a caller who deliberately sent
        an object with no `target` — the designed disable path, which monitor.html and four tests use —
        whereas no body at all is a client that failed to send its request. Treating the second as the
        first is how an empty POST returned 200 and persisted `{"enabled": false}` with the target gone,
        which at the next daemon start also un-gates retention's second-copy protection."""
        if not req.body_exists:
            return _bad_body_response()
        body = await _body(req)
        if body is BAD_BODY:
            return _bad_body_response()
        try:
            tgt = storage_targets.validate(body["target"]) if body.get("target") else None
            sched = storage_targets.validate_schedule(body.get("schedule"))
        except storage_targets.StorageError as e:
            return web.json_response({"ok": False, "error": str(e)}, status=400)
        except (KeyError, TypeError) as e:
            return web.json_response({"ok": False, "error": f"malformed body: {e}"}, status=400)
        if tgt is not None and tgt["kind"] == "mount":
            # A mirror into the captures folder is no second copy: a night copied onto itself moves no
            # file, and the retention gate would then count one copy as two. Refused before the write.
            captures = os.path.join(cfg.get("root", "/srv/tepna"), "captures")
            if await asyncio.to_thread(nightarchive.dest_in_captures, captures, tgt["mountpoint"]):
                return web.json_response(
                    {
                        "ok": False,
                        "error": f"mountpoint {tgt['mountpoint']!r} is the captures folder or is inside it — "
                        f"a copy there is no second copy. Give a folder on a different disk.",
                    },
                    status=400,
                )
        a = cfg.setdefault("archive", {})
        a["enabled"] = bool(body.get("enabled", True)) and tgt is not None
        a["schedule"] = sched
        if tgt is not None:
            a["target"] = tgt
            # `dest` stays the single path the mirror writes to, so nightarchive + the retention gate
            # are unchanged: a mount target IS its mountpoint; a transfer target stages nowhere and is
            # pushed from the captures dir directly.
            if tgt["kind"] == "mount":
                a["dest"] = tgt["mountpoint"]
            else:
                a.pop("dest", None)
        else:
            a.pop("target", None)
        if not _save():
            return web.json_response({"ok": False, "error": "config write failed (disk?)"}, status=500)
        return web.json_response({"ok": True, **await _storage_cfg()})

    async def storage_test(req):
        """Probe a target WITHOUT saving it, so the operator finds a wrong key or path here rather than
        at 03:00 when a night is waiting to leave."""
        body = await _body(req)
        if body is BAD_BODY:
            return _bad_body_response()
        try:
            tgt = storage_targets.validate(body.get("target") or (cfg.get("archive") or {}).get("target"))
        except storage_targets.StorageError as e:
            return web.json_response({"ok": False, "error": str(e)}, status=400)
        try:
            return web.json_response(await storage_targets.test_target(tgt))
        except Exception as e:  # a probe must never 500 the monitor
            return web.json_response({"ok": False, "detail": f"{type(e).__name__}: {e}"})

    # ── Push alerts / webhook destination (VIGIL-OBSERVED-ERRORS E6) ────────────────────────────
    # The low-disk and sensor-offline alerts fired to nobody because `alerts.webhook_url` could only be
    # set by hand-editing config.yaml on a headless box. This surface owns the destination.
    #
    # ⚠️ WRITE-ONLY BY DESIGN — the URL goes in and never comes back out. For ntfy / Discord / Slack /
    # Telegram / Home Assistant the URL *is* the bearer credential, and this page is LAN-reachable
    # through Caddy. So it follows the rule storage_targets states for passwords: settable, never
    # echoed. `hint` is scheme://host with the path (the token) stripped, which answers "where is this
    # pointed?" without publishing the secret. That is also why the key is absent from
    # settings_schema.SETTINGS — `/api/settings` returns every value it owns straight to the client.

    def _alerts_cfg() -> dict:
        a = cfg.get("alerts") or {}
        url = a.get("webhook_url") or ""
        return {
            "enabled": bool(a.get("enabled")) and bool(url),
            "configured": bool(url),
            "board_configured": bool(a.get("board_webhook_url")),
            "hint": alerts.webhook_hint(url),
            # The addresses are personal data: a first letter and a domain each, never an address.
            "emails": [alerts.email_hint(e) for e in alerts.configured_emails(a.get("emails"))],
            "emails_max": alerts.MAX_EMAILS,
        }

    async def alerts_get(_req):
        return web.json_response(_alerts_cfg())

    def _edit_emails(body: dict, emails: list[str]) -> tuple[list[str], tuple[int, str] | None]:
        """Apply one address edit. `email_add` appends one address. `email_remove` takes `{index, hint}`:
        the hint must still match, so a tab showing an old list cannot remove the wrong address.
        `emails: []` clears them all. An absent key keeps the list. Errors never quote an address."""
        if "emails" in body:
            if body["emails"] != []:
                return emails, (400, "emails accepts only [] (clear all); add addresses one at a time")
            return [], None
        if "email_add" in body:
            try:
                v = alerts.validate_email(body["email_add"])
            except alerts.AlertsError as e:
                return emails, (400, str(e))
            if not v:
                return emails, (400, "email_add is empty")
            if v in emails:
                return emails, None
            if len(emails) >= alerts.MAX_EMAILS:
                return emails, (400, f"at most {alerts.MAX_EMAILS} email addresses")
            return [*emails, v], None
        if "email_remove" in body:
            r = body["email_remove"]
            i = r.get("index") if isinstance(r, dict) else None
            if isinstance(i, bool) or not isinstance(i, int) or not 0 <= i < len(emails):
                return emails, (400, "email_remove needs the index of a stored address")
            if r.get("hint") != alerts.email_hint(emails[i]):
                return emails, (409, "the address list changed; reload the page")
            return emails[:i] + emails[i + 1 :], None
        return emails, None

    async def alerts_post(req):
        """Set / change / clear the webhook destination, applied to the LIVE notifier.

        Absent `webhook_url` KEEPS the stored one, so the operator can toggle `enabled` without
        re-typing a secret the UI never showed them. `""` is the explicit clear — the distinction
        matters precisely because the field renders empty even when one IS configured, so treating
        "the client didn't send it" as "delete it" would wipe the destination on every toggle."""
        if not req.body_exists:
            return _bad_body_response()
        body = await _body(req)
        if body is BAD_BODY:
            return _bad_body_response()
        a = cfg.setdefault("alerts", {})
        try:
            url = (
                alerts.validate_webhook_url(body["webhook_url"])
                if "webhook_url" in body
                else (a.get("webhook_url") or "")
            )
        except alerts.AlertsError as e:
            return web.json_response({"ok": False, "error": str(e)}, status=400)
        try:
            board_url = (
                alerts.validate_webhook_url(body["board_webhook_url"])
                if "board_webhook_url" in body
                else (a.get("board_webhook_url") or "")
            )
        except alerts.AlertsError as e:
            return web.json_response({"ok": False, "error": str(e)}, status=400)
        emails, err = _edit_emails(body, alerts.configured_emails(a.get("emails")))
        if err is not None:
            return web.json_response({"ok": False, "error": err[1]}, status=err[0])
        if emails:
            a["emails"] = emails
        else:
            a.pop("emails", None)
        enabled = bool(body.get("enabled", a.get("enabled", False)))
        if url:
            a["webhook_url"] = url
        else:
            a.pop("webhook_url", None)
        if board_url:
            a["board_webhook_url"] = board_url
        else:
            a.pop("board_webhook_url", None)
        # Cannot be enabled with nothing to fire at — the same rule Notifier applies, kept in the stored
        # config too so a restart reads back exactly what the UI is showing.
        a["enabled"] = enabled and bool(url)
        if not _save():
            return web.json_response({"ok": False, "error": "config write failed (disk?)"}, status=500)
        if notifier is not None:
            notifier.configure(
                url or None, a["enabled"], board_url=board_url or None
            )  # live — no restart, no dropped BLE links
            notifier.emails = list(emails)
        return web.json_response({"ok": True, **_alerts_cfg()})

    async def alerts_test(_req):
        """Fire one real alert to the CURRENT destination, so the operator learns it works now rather
        than discovering at 03:00 that the token was wrong. Deliberately sends through the LIVE
        notifier: a probe with its own transport would prove the URL reachable, not that alerting is
        wired up."""
        if notifier is None or not notifier.enabled:
            return web.json_response({"ok": False, "error": "alerts are not enabled"}, status=400)
        try:
            ok = await notifier.send("Tepna test", "Test alert from the Tepna monitor.")
        except Exception as e:  # a probe must never 500 the monitor
            return web.json_response({"ok": False, "error": f"{type(e).__name__}: {e}"})
        return web.json_response({"ok": bool(ok), "error": "" if ok else "the webhook did not accept the alert"})

    # ── Capture timeline (per-stream state strip + per-device dBm trace) ────────────────────────
    # Deliberately NOT folded into /api/state: state is polled every 5 s by every open tab, while this
    # walks the night's files. Cached per (night, buckets) — a night is ~1500 files and re-counting
    # rows on every poll is the stall #292 moved off the event loop.
    #
    # 🔴 THE TTL MUST EXCEED THE POLL INTERVAL, AND THE CACHE MUST HOLD MORE THAN ONE ENTRY. It did
    # neither, and the two faults compounded into a monitor that visibly froze. Measured on the box
    # 2026-09-07: a build costs 1.35 s for the night in progress and 2.05 s for a complete 1330 MB
    # one, and the cost GROWS with the night, so it is worst by morning.
    #   · `_tl_cache.clear()` ran before every insert, so the dict held exactly ONE entry despite the
    #     line above promising "cached per (night, buckets)". A second viewer, or the same viewer on a
    #     different `buckets`, evicted the other outright and both then rebuilt on every poll.
    #   · the TTL equalled monitor.html's `setInterval(loadTimeline, 60000)`, so even the surviving
    #     entry expired exactly as the next poll arrived — a coin flip, not a cache.
    # The visible cost is not server latency (/api/state stays at 3 ms throughout, the build is
    # already off the loop in a thread): it is that the page holds up to 4 permanent SSE connections
    # of a browser's ~6 per-host HTTP/1.1 budget, so a two-second request occupies one of the two
    # remaining slots and the 1 s `loadState` poll queues behind it.
    #
    # `_TL_CACHE_TTL_S` is chosen against the DISPLAY, not the poll: at the 600-bucket maximum over a
    # ~10 h night one bucket is ~60 s wide, so sub-minute freshness cannot be rendered and is not
    # worth a rebuild. Both bounds are module-level so a test can import them.
    _tl_cache: dict = {}

    async def nights_get(req):
        """The Ledger / Capture pages: every night on the box, per analyzer — bytes, hours covered, the
        files a click would load. The rows are the ones that the background job stored: this request computes
        no figure (`nights_rows.listing`). `pending` counts the closed nights that still wait for the job, and
        `rows_age_s` says how long ago it last wrote. `n` caps how many nights, newest, are listed. `lists=0`
        leaves the file lists out and puts `kinds` in their place (`nights_index.lean_row`). A page from before that parameter does not
        send it, so a tab that stays open over a deploy keeps the reply it can read."""
        try:
            n = max(1, min(400, int(req.query.get("n", 60))))
        except (TypeError, ValueError):
            n = 60
        root = cfg.get("root", "/srv/tepna")
        try:
            said = await asyncio.to_thread(_nights_rows.listing, root, n, _time.time())
        except Exception as e:  # noqa: BLE001 — a listing that fails must say so, not 500 the page
            return web.json_response({"error": f"{type(e).__name__}: {e}"}, status=500)
        rows = said["rows"]
        if req.query.get("lists") == "0":
            rows = [_nights.lean_row(r) for r in rows]
        return web.json_response(
            {
                "nights": rows,
                "columns": list(_nights.COLUMNS),
                "root": root,
                "pending": said["due"],
                "rows_age_s": said["age_s"],
            }
        )

    async def night_files_get(req):
        """The file lists of one night, for a click in the Nights view (`nights_index.night_lists`). The path
        is built from the PARSED date and never from the text of the request."""
        try:
            night = _dt.date.fromisoformat(req.query.get("night", "")).isoformat()
        except ValueError:
            return web.json_response({"error": "no night"}, status=400)
        try:
            lists = await asyncio.to_thread(_nights.night_lists, cfg.get("root", "/srv/tepna"), night)
        except Exception as e:  # noqa: BLE001 — the click names the cause, and an empty list would hide it
            return web.json_response({"error": f"{type(e).__name__}: {e}"}, status=500)
        return web.json_response({"night": night, "lists": lists})

    async def trends_get(_req):
        """The weekly trends across the nights. The daily fold writes the file (`deploy/tepna-fold.sh`), so
        a box that never folded has none, and this says so rather than an empty chart."""
        path = os.path.join(cfg.get("root", "/srv/tepna"), "trio", "TRENDS.json")
        if not os.path.isfile(path):
            return web.json_response({"error": "the daily fold has not written the trends yet"}, status=404)
        return web.FileResponse(path, headers={"Cache-Control": "no-cache, must-revalidate"})

    async def timing_get(_req):
        """What delays the sensor packets. The daily fold writes this file beside the folds."""
        path = os.path.join(cfg.get("root", "/srv/tepna"), "timing", "TIMING.json")
        if not os.path.isfile(path):
            return web.json_response({"error": "the daily fold has not written the timing yet"}, status=404)
        return web.FileResponse(path, headers={"Cache-Control": "no-cache, must-revalidate"})

    async def archive_nights_get(_req):
        """The size, the copy mark and the seal check of each night, for the Archive page."""
        try:
            out = await asyncio.to_thread(_archive_nights.listing, cfg, cfg.get("root", "/srv/tepna"))
        except Exception as e:  # noqa: BLE001 — the page names the cause, and an empty list would hide it
            return web.json_response({"error": f"{type(e).__name__}: {e}"}, status=500)
        return web.json_response(out)

    async def timeline_get(req):
        night = req.query.get("night") or ""
        try:
            buckets = max(20, min(600, int(req.query.get("buckets", _timeline.DEFAULT_BUCKETS))))
        except (TypeError, ValueError):
            buckets = _timeline.DEFAULT_BUCKETS
        captures = os.path.join(cfg.get("root", "/srv/tepna"), "captures")
        if not night:
            # Off the loop, as the build below: it lists the captures directory and stats its night folders.
            night = await asyncio.to_thread(newest_night, captures)  # the folder being written
        if not night or "/" in night or ".." in night:
            return web.json_response({"error": "no night"}, status=400)
        key = (night, buckets)
        now = asyncio.get_event_loop().time()
        hit = _tl_cache.get(key)
        if hit and now - hit[0] < _TL_CACHE_TTL_S:
            return web.json_response(_with_age(hit[1], hit[0], now, _TL_CACHE_TTL_S))
        try:
            out = await asyncio.to_thread(
                _timeline.build, os.path.join(captures, night), cfg.get("devices", []), buckets
            )
        except Exception as e:  # a display aid must never 500 the monitor
            return web.json_response({"error": f"{type(e).__name__}: {e}"}, status=500)
        _tl_cache[key] = (now, out)
        # Bounded by EVICTING THE OLDEST, never by clearing: dropping everything is what made this a
        # one-entry cache, and a second viewer must not be able to evict the first. The bound exists
        # only so a long-lived process cannot accumulate entries for every night it is ever asked for.
        if len(_tl_cache) > _TL_CACHE_MAX:
            del _tl_cache[min(_tl_cache, key=lambda k: _tl_cache[k][0])]
        return web.json_response(_with_age(out, now, now, _TL_CACHE_TTL_S))

    # ── Battery history (the monitor's Batteries card) ──────────────────────────────────────────
    # Seven days of LINK rows, reduced to one lowest-reading point per device per hour. Cached: the
    # card polls every 5 min, and the level moves in 10 % steps over days.
    _bh_cache: dict = {}

    async def battery_get(_req):
        captures = os.path.join(cfg.get("root", "/srv/tepna"), "captures")
        now = asyncio.get_event_loop().time()
        hit = _bh_cache.get("v")
        if hit and now - hit[0] < _BH_CACHE_TTL_S:
            return web.json_response(_with_age(hit[1], hit[0], now, _BH_CACHE_TTL_S))
        try:
            out = await asyncio.to_thread(battery_history.build, captures)
        except Exception as e:  # a display aid must never 500 the monitor
            return web.json_response({"error": f"{type(e).__name__}: {e}"}, status=500)
        _bh_cache["v"] = (now, out)
        return web.json_response(_with_age(out, now, now, _BH_CACHE_TTL_S))

    def _probe_night_dir(night: str) -> "tuple[str, str] | None":
        """`(night, path)` for a probe request, or `None` when the name is not a night folder here.

        A request may name a night; with none named it is the night being written (`written_night`).

        🔴 THE NAME THE PATH IS BUILT FROM COMES FROM `os.listdir`, NEVER FROM THE REQUEST. A rejected
        traversal and a request string that never reaches a path at all are different defences, and
        CodeQL read the first as path injection on this endpoint (py/path-injection HIGH, #3571,
        2026-10-13) because a `"/" in night` guard proves nothing about what `os.path.join` then
        produces. The request string is only ever COMPARED, so the value that reaches `open` and
        `write_marker` is a real entry of the captures directory — and the endpoint WRITES, which is
        why it gets the stronger form rather than the one `timeline_get` reads with."""
        captures = os.path.join(cfg.get("root", "/srv/tepna"), "captures")
        asked = str(night or "") or written_night(captures)
        try:
            names = os.listdir(captures)
        except OSError:
            return None
        # `fullmatch` over the night shape, on the LISTED name: an entry that is not a night folder
        # is not markable even when it is asked for by its exact name (`cpap`, `stored`, `sniffer`
        # all sit beside the nights). `fullmatch`, not `match`, for the reason `_valid_mac` gives.
        found = [n for n in names if n == asked and _NIGHT_NAME.fullmatch(n)]
        if not found:
            return None
        name = found[0]
        path = os.path.join(captures, name)
        return (name, path) if os.path.isdir(path) else None

    def _probe_state(night: str) -> dict:
        """The night's probe block, from the marker and the loss audit's journal records."""
        found = _probe_night_dir(night)
        if found is None:
            return {
                "night": None,
                "on": False,
                "source": None,
                "at": None,
                "reason": None,
                "marker_on": None,
                "journal_armed": None,
                "error": "no night folder",
            }
        _n, path = found
        audit = None
        try:
            with open(os.path.join(path, loss_audit.AUDIT_NAME), encoding="utf-8") as fh:
                audit = json.load(fh)
        except (OSError, ValueError):
            audit = None  # no audit yet: `journal_armed` stays null, which is not "no probe armed"
        block = _probe.state(path, audit if isinstance(audit, dict) else None)
        block["error"] = None
        return block

    # Residue row 2026-10-13-daemon-mem-block-not-drawn. The route and the docstring avoid the bare status
    # key as a word: find_unwired reads strings in webmon.py as consumers of STATUS keys, and this
    # handler reads the journal, not that key.
    async def memory_get(req):
        """GET /api/memory[?hours=N] — the daemon's memory series, read back from its own journal lines.

        `status.json` holds only the newest snapshot, so a climb over a night is visible only as the
        journal's series. Off the status round deliberately,
        like the timeline: a journal read on every 5 s poll of every tab is the stall #292 moved off the
        loop. 503 with `segments: null` when the journal cannot be read — never an empty series, which
        would say the daemon logged nothing (§∅)."""
        try:
            hours = max(1.0, min(72.0, float(req.query.get("hours", 12))))
        except (TypeError, ValueError):
            hours = 12.0
        out = await asyncio.to_thread(_mem.read_mem_series, hours)
        if out is None:
            return web.json_response({"error": "the journal could not be read", "segments": None}, status=503)
        # Row 2026-09-25-heap-growth-is-json-retention-not-a-buffer-leak. The two quantities the stall
        # was argued over — the journal's RssAnon and the probe's traced bytes — travel in ONE response
        # and each names its `axis`, because a drawer holding two responses still owes the join. The probe block
        # carries its own state and age, so an absent or stale probe can never read as tonight.
        root = cfg.get("root", "/srv/tepna")
        out["probe"] = await asyncio.to_thread(_heap.read_heap_series, _heap.probe_path(root))
        return web.json_response(out)

    # Residue row 2026-10-20-ble-backoff-rate-is-drawn-as-a-level-not-a-curve. Same mechanism as
    # /api/memory above, and off the status round for the same reason: a journal read on every 5 s poll
    # of every tab is the stall #292 moved off the loop.
    async def ble_rate_get(req):
        """GET /api/ble-rate[?hours=N] — the per-device error-backoff rate series from the journal.

        The status block carries the NEWEST rate only, so a climb that stays under the 20/h budget is
        visible nowhere else. 503 with `segments: null` when the journal cannot be read — never an
        empty series, which would say the daemon logged nothing (∅)."""
        try:
            hours = max(1.0, min(72.0, float(req.query.get("hours", 12))))
        except (TypeError, ValueError):
            hours = 12.0
        out = await asyncio.to_thread(_ble.read_ble_series, hours)
        if out is None:
            return web.json_response({"error": "the journal could not be read", "segments": None}, status=503)
        return web.json_response(out)

    async def probe_night_get(req):
        """GET /api/probe-night[?night=YYYY-MM-DD] — is this night declared a probe night, and by what.

        Off the status round deliberately: the monitor's Nights view asks for it beside the night's own
        SOLID-VERDICT.json, and the status path must not grow a directory listing per poll."""
        return web.json_response(await asyncio.to_thread(_probe_state, req.query.get("night") or ""))

    async def probe_night_post(req):
        """POST /api/probe-night {on: bool, night?: str} — the operator declares the night a probe night.

        The owner's words, 2026-10-13: *a manual button to turn night to probe on/off*. A declared probe
        night is NOT_APPLICABLE in the SOLID-NIGHT judge and skips the run — it is neither solid nor a
        reset, because the box was being tested rather than measured.

        OFF REWRITES THE MARKER, IT NEVER DELETES IT (`probe_night.write_marker`): the withdrawal is a
        statement about the night too. A journal-armed probe stays declared whatever this button says —
        a toggle cannot un-arm a probe that already traced — and the response shows which source
        decided, so the button never reads as though it had won."""
        body = await _body(req)
        if body is BAD_BODY:
            return _bad_body_response()
        on = body.get("on")
        if not isinstance(on, bool):
            return web.json_response({"ok": False, "error": "on must be true or false"}, status=400)
        found = await asyncio.to_thread(_probe_night_dir, str(body.get("night") or ""))
        if found is None:
            return web.json_response({"ok": False, "error": "no night folder to mark"}, status=404)
        night, path = found
        try:
            await asyncio.to_thread(_probe.write_marker, path, on=on, at=_probe.now_iso(), by=_probe.BY_MONITOR)
        except OSError as e:
            return web.json_response({"ok": False, "error": f"{type(e).__name__}: {e}"}, status=500)
        state_now = await asyncio.to_thread(_probe_state, night)
        return web.json_response(
            {
                "ok": True,
                "probe_night": state_now,
                "note": "the judge reads this on the next QC pass; a journal-armed probe stays declared",
            }
        )

    async def night_note_get(req):
        """GET /api/night-note — the night and the time that a note gets when the button is pressed now.

        The page shows both before the save. The answer never has the text of a note."""
        return web.json_response({"ok": True, **_note.place(_dt.datetime.fromtimestamp(_time.time()))})

    async def night_note_post(req):
        """POST /api/night-note {text: str, age_ms: int} — add one private note beside the night.

        `age_ms` is the time from the press of the button to the save, so the note keeps the time of the
        press. The answer has the night, the time and the count of notes. 🔴 The text goes into the note
        file only: no answer, no log line and no status key carries it (`night_note`)."""
        body = await _body(req)
        if body is BAD_BODY:
            return _bad_body_response()
        text = _note.clean_text(body.get("text"))
        if text is None:
            msg = f"text must be 1 to {_note.TEXT_MAX} characters, each a whole character"
            return web.json_response({"ok": False, "error": msg}, status=400)
        at = _note.press_time(_time.time(), body.get("age_ms"))
        if at is None:
            msg = f"age_ms must be a whole number from 0 to {_note.PRESS_AGE_MAX_MS}"
            return web.json_response({"ok": False, "error": msg}, status=400)
        captures = os.path.join(cfg.get("root", "/srv/tepna"), "captures")
        try:
            saved = await asyncio.to_thread(_note.add, captures, at=at, text=text)
        except OSError as e:
            why = errno.errorcode.get(e.errno or 0, type(e).__name__)
            return web.json_response({"ok": False, "error": f"the note is not saved: {why}"}, status=500)
        return web.json_response({"ok": True, **saved})

    def _timesync_refuse(worn, scope):
        """409 + the names + the measured price. `force:true` is an explicit act, not a bypass."""
        return web.json_response(
            {
                "ok": False,
                "worn": worn,
                "cost": TIMESYNC_COST,
                "error": f"refusing to sync {scope} — a sensor is recording on-body: "
                f"{', '.join(worn)}. Setting a Polar's clock pauses its recording. "
                "Re-send with force:true if you mean it.",
            },
            status=409,
        )

    def _worn_names(only_name=None):
        """On-body names, from SERVER state. The predicate is `telemetry.on_body` via
        `cpap_harvest.blocking_devices`, never `connected` — a docked sensor is connected and idle, and
        warning on that is the false positive that trains an operator to always force."""
        import cpap_harvest

        worn = cpap_harvest.blocking_devices(status.get("devices"))
        return [n for n in worn if only_name is None or n == only_name]

    async def timesync(req):
        """Set ONE device's internal clock from the host. Polar only — the O2Ring already re-syncs its
        RTC on every connect (oxyii 0xC0), so there is nothing manual to do there and we say so rather
        than shipping a button that silently no-ops."""
        body = await _body(req)
        if body is BAD_BODY:
            return _bad_body_response()
        address = body.get("address", "")
        dev = _entry_of(cfg.get("devices"), address)
        if not dev:
            return web.json_response({"ok": False, "error": "unknown address"}, status=400)
        address = dev["address"]
        if dev.get("vendor") != "Polar":
            return web.json_response(
                {
                    "ok": True,
                    "skipped": "auto",
                    "address": address,
                    "detail": "O2Ring re-syncs its RTC on every connect (no manual step)",
                }
            )
        if not sync_time:
            return web.json_response({"ok": False, "error": "time sync unavailable"}, status=400)
        if not body.get("force"):
            worn = _worn_names(only_name=dev.get("name"))
            if worn:
                return _timesync_refuse(worn, "this device")
        try:
            return web.json_response(await sync_time(address))
        except offline_lock.OfflineBusy as e:
            return web.json_response({"ok": False, "busy": e.holder, "error": str(e)}, status=409)
        except Exception as e:
            return web.json_response({"ok": False, "error": f"{type(e).__name__}: {e}"}, status=502)

    async def timesync_all(req):
        """Host clock first (so devices inherit a freshly disciplined time), then every capable device.
        Serialised by offline_lock — one radio, one device at a time.

        Refuses with 409 + `worn` + `cost` while a sensor is on a body, unless `force:true`. See
        `TIMESYNC_COST`: one press cost four separate stream gaps and reset the H10's clock."""
        body = await _body(req)
        if body is BAD_BODY:
            return _bad_body_response()
        if not body.get("force"):
            worn = _worn_names()
            if worn:
                return _timesync_refuse(worn, "host + devices")
        out = {"host": None, "devices": []}
        try:
            out["host"] = await clockcfg.sync_now(sudo=_clock_sudo)
        except Exception as e:
            out["host"] = {"ok": False, "detail": repr(e)}
        for d in cfg.get("devices", []):
            addr = d.get("address")
            if d.get("vendor") != "Polar":
                out["devices"].append(
                    {
                        "address": addr,
                        "name": d.get("name"),
                        "ok": True,
                        "skipped": "auto",
                        "detail": "re-syncs on every connect",
                    }
                )
                continue
            try:
                r = await sync_time(addr) if sync_time else {"ok": False, "error": "unavailable"}
            except Exception as e:
                r = {"ok": False, "address": addr, "error": f"{type(e).__name__}: {e}"}
            r["name"] = d.get("name")
            out["devices"].append(r)
        return web.json_response(out)

    def _polar_refuse(dev, body):
        """409 with the names while this Polar is on a body, or None when the request can go on.

        Each PS-FTP operation goes through `_polar_run`, which pauses the live capture of the device, so a
        look at its memory put a gap in the recording of a person who wore it. `force:true` is an explicit
        act, not a bypass: a start of the H10 memory on a worn strap is a normal use."""
        if body.get("force"):
            return None
        worn = _worn_names(only_name=dev.get("name"))
        if not worn:
            return None
        return web.json_response(
            {
                "ok": False,
                "worn": worn,
                "error": f"refusing to pause {', '.join(worn)} — it is recording on-body, and this request "
                "pauses its live capture. Re-send with force:true if you mean it.",
            },
            status=409,
        )

    async def polar_recordings(req):
        """POST /api/polar/recordings {address, force?} — list the device's onboard recordings.

        A POST, because it pauses the live capture: as a GET it passed the token check of `_auth`, and any
        page load or link preview could stop a recording."""
        body = await _body(req)
        if body is BAD_BODY:
            return _bad_body_response()
        address = body.get("address", "")
        dev = _polar_dev(address)
        if not dev:
            return web.json_response({"ok": False, "error": "unknown or non-Polar address"}, status=400)
        address = dev["address"]  # the runner to pause is keyed by the spelling of the config
        refused = _polar_refuse(dev, body)
        if refused is not None:
            return refused
        try:
            recs, listing = await _polar_run(address, lambda: polar_psftp.list_recordings_ex(address))
            # §∅ `ok` KEEPS ITS TRANSPORT MEANING and `complete` carries the population. A cut walk
            # still reached the device, so flipping `ok` would report a link failure that did not
            # happen — the same ruling the USB probe took, where `ok` stays true on a truncated
            # listing and the verdict line is what stops a reader citing the subset as the device's
            # filesystem. The counts travel beside it, so a caller can tell "that is all there is"
            # from "that is all we could see".
            return web.json_response(
                {"ok": True, "complete": listing["complete"], "listing": listing, "recordings": recs}
            )
        except offline_lock.OfflineBusy as e:
            return web.json_response({"ok": False, "busy": e.holder, "error": str(e)}, status=409)
        except Exception as e:
            return web.json_response({"ok": False, "error": f"{type(e).__name__}: {e}"}, status=502)

    async def polar_pull(req):
        body = await _body(req)
        if body is BAD_BODY:
            return _bad_body_response()
        address, session = body.get("address", ""), body.get("session", "")
        dev = _polar_dev(address)
        if not dev or not session.startswith("/"):
            return web.json_response({"ok": False, "error": "bad address or session path"}, status=400)
        address = dev["address"]
        refused = _polar_refuse(dev, body)
        if refused is not None:
            return refused
        dev_id = dev.get("device_id") or address.replace(":", "")[-8:]
        out_dir = os.path.join(
            cfg.get("root", "/srv/tepna"),
            "captures",
            "stored",
            f"Polar_{dev.get('model', 'Device')}_{dev_id}_offline_{session.strip('/').replace('/', '_')}",
        )
        try:

            def _prog(done, total):
                nm = (dev or {}).get("name") or address
                status.setdefault("devices", {}).setdefault(nm, {})["pull_progress"] = {
                    "device": nm,
                    "bytes": done,
                    "total": total,
                    # ∅ N3-2 (2026-11-15) — THREE STATES, NEVER TWO. `if total else 0` collapsed an
                    # UNKNOWN total and a KNOWN total of zero bytes onto `0 %`, which is also what a
                    # pull that has moved nothing reports — so no consumer of `/api/status` could tell
                    # the three apart. The monitor hid every falsy-total record, so the zero travelled
                    # unannounced. A null total is an absence and reports one; a zero total is a
                    # measured zero and a pull with nothing to move is complete.
                    "pct": None if total is None else (100 if total == 0 else 100 * done // total),
                }

            try:
                manifest = await _polar_run(
                    address,
                    lambda: polar_psftp.pull_recording(
                        # the LOGICAL identity, never `dev_id` above — that one falls back to the last
                        # eight hex digits of the address, which names a directory and not a device
                        address,
                        session,
                        out_dir,
                        on_progress=_prog,
                        device_id=dev.get("device_id"),
                    ),
                )
            finally:
                status.get("devices", {}).get((dev or {}).get("name") or address, {}).pop("pull_progress", None)
            # `ok` mirrors the MANIFEST's verdict, not merely "the request completed". A pull that came
            # back short must not render as a success in the monitor (audit F3).
            return web.json_response({"ok": bool((manifest or {}).get("ok", True)), "manifest": manifest})
        except offline_lock.OfflineBusy as e:
            return web.json_response({"ok": False, "busy": e.holder, "error": str(e)}, status=409)
        except Exception as e:
            return web.json_response({"ok": False, "error": f"{type(e).__name__}: {e}"}, status=502)

    async def polar_recording(req):
        """POST /api/polar/recording {address, action: status|start|stop, sample_type?: rr|hr, force?}.

        The H10 ONBOARD-recording control (POLAR-ONBOARD-BACKUP §6 Q1 / FOLLOWUPS §4) — through
        `_polar_run`, so the op owns the device's single BLE link instead of racing run_polar; the
        brief forbids a standalone script for exactly that reason. `start` defaults to RR because the
        RR-acceptance probe is this endpoint's reason to exist; the response carries the device's own
        READBACK (`recording_on` + identifier), never an echo of the request — see
        polar_psftp.recording_control. A device REFUSAL (the §6 Q1 'no') arrives as the 502 with the
        PS-FTP error text: a measurement, so it must reach the caller verbatim, not be flattened."""
        body = await _body(req)
        if body is BAD_BODY:
            return _bad_body_response()
        address, action = body.get("address", ""), body.get("action", "")
        dev = _polar_dev(address)
        if not dev:
            return web.json_response({"ok": False, "error": "unknown or non-Polar address"}, status=400)
        address = dev["address"]  # the runner to pause is keyed by the spelling of the config
        if action not in ("status", "start", "stop"):
            return web.json_response({"ok": False, "error": "action must be status|start|stop"}, status=400)
        st_word = body.get("sample_type", "rr")
        if st_word not in ("rr", "hr"):
            return web.json_response({"ok": False, "error": "sample_type must be rr|hr"}, status=400)
        refused = _polar_refuse(dev, body)
        if refused is not None:
            return refused
        st = polar_psftp.SAMPLE_TYPE_RR_INTERVAL if st_word == "rr" else polar_psftp.SAMPLE_TYPE_HEART_RATE
        try:
            out = await _polar_run(address, lambda: polar_psftp.recording_control(address, action, sample_type=st))
            return web.json_response({"ok": True, **out})
        except offline_lock.OfflineBusy as e:
            return web.json_response({"ok": False, "busy": e.holder, "error": str(e)}, status=409)
        except Exception as e:
            return web.json_response({"ok": False, "error": f"{type(e).__name__}: {e}"}, status=502)

    async def version_get(_req):
        """GET /api/version — what code is running, and since when.

        `dirty` is a TRISTATE: `null` means git could not tell us (a tarball deploy has no .git), and
        the page must render that as unknown rather than clean. `started` is what makes the sha mean
        "running" rather than "on disk" — a sha that moved without `started` moving means something
        re-read the tree, not that new code is serving."""
        return web.json_response(_build)

    # ── Wi-Fi uplink (hotspot / hotel) ───────────────────────────────────────────────────────────
    # 🔴 NO ENDPOINT HERE EVER RETURNS THE CREDENTIAL. `public_view` is the only shape that crosses
    # this boundary: ssid, security, and whether a key is held — never the key. The monitor is served
    # over the LAN, so a "show saved password" convenience would publish the owner's hotel and phone
    # passwords to anything that can reach port 8787.
    async def wifi_get(_req):
        root = cfg.get("root", "/srv/tepna")
        st = await wifi_uplink.status()
        return web.json_response({**st, "saved": wifi_uplink.public_view(wifi_uplink.load_saved(root))})

    async def wifi_scan_h(_req):
        return web.json_response(await wifi_uplink.scan())

    async def wifi_connect_h(req):
        body = await _body(req)
        if body is BAD_BODY:
            return _bad_body_response()
        root = cfg.get("root", "/srv/tepna")
        ssid = str(body.get("ssid") or "")
        ssid_hex = body.get("ssid_hex")  # the name itself, from a scan row; absent for a typed name
        security = body.get("security")
        if security not in (wifi_join.OPEN, wifi_join.COMPANY):
            security = wifi_join.SECURED
        passphrase = body.get("passphrase")
        if passphrase is None and security != wifi_join.COMPANY:  # that kind is refused below, by its name
            # No passphrase supplied ⇒ use the remembered one. This is the reconnect path, and it is
            # why the UI never needs the key back: the box already holds it.
            saved = wifi_uplink.saved_for(root, ssid, ssid_hex)
            if saved is None:
                return web.json_response(
                    {"ok": False, "error": f"no saved password for {ssid!r} — enter it once"}, status=400
                )
            passphrase, security = saved.get("psk") or "", saved.get("security", wifi_join.SECURED)
        r = await wifi_uplink.connect(ssid, passphrase, security, ssid_hex=ssid_hex)
        if r.get("ok") and not body.get("remember", True):
            wifi_uplink.set_autojoin(root, False)  # the box left the saved network for this one
        elif r.get("ok"):
            try:
                r["saved"] = wifi_uplink.save_network(root, ssid, passphrase, security, ssid_hex)
            except (ValueError, OSError) as e:
                # Joined but could not remember: report BOTH. Silently dropping the save is how the
                # uplink comes up now and cannot be restored after the next harvest.
                unsaved = f"connected, but could not save the network: {e}"
                r["warning"] = "; ".join(w for w in (r.get("warning"), unsaved) if w)
        return web.json_response(r, status=200 if r.get("ok") else 400)

    async def wifi_disconnect_h(_req):
        # The wish goes first, so a join of the start that waits for its next try finds it gone.
        wifi_uplink.set_autojoin(cfg.get("root", "/srv/tepna"), False)
        return web.json_response(await wifi_uplink.disconnect())

    async def wifi_forget_h(_req):
        root = cfg.get("root", "/srv/tepna")
        return web.json_response({"ok": True, "forgot": wifi_uplink.forget_network(root)})

    app.add_routes(
        [
            web.get("/", index),
            web.get("/stitched-31d.html", stitched_page),
            # The monitor links through /monitor, which Caddy strips. This alias serves the same link on a
            # direct webmon origin, where nothing strips the prefix.
            web.get("/monitor/stitched-31d.html", stitched_page),
            web.get("/api/stitched/{tool}", stitched_result),
            # The run marker sits on its OWN path, so the result endpoint keeps serving the
            # result file byte-for-byte and the page reads the two facts separately.
            web.get("/api/stitched/{tool}/run", stitched_run),
            *(
                # Caddy strips /monitor. The alias gives the same page on a direct origin.
                web.get(f"{prefix}/{name}", workbench_file)
                for prefix in ("", "/monitor")
                for name in _workbench.FILES
            ),
            web.get("/api/summary", summary_get),
            web.get("/api/state", state),
            web.get("/metrics", metrics_get),
            web.get("/api/version", version_get),
            web.get("/api/memory", memory_get),
            web.get("/api/ble-rate", ble_rate_get),
            web.get("/api/wifi", wifi_get),
            web.post("/api/wifi/scan", wifi_scan_h),
            web.post("/api/wifi/connect", wifi_connect_h),
            web.post("/api/wifi/disconnect", wifi_disconnect_h),
            web.post("/api/wifi/forget", wifi_forget_h),
            web.post("/api/scan", scan),
            web.post("/api/unbond", unbond),
            web.post("/api/cpap/pull", cpap_pull),
            web.post("/api/cpap/pair", cpap_pair_h),
            web.post("/api/cpap/stream", cpap_stream_h),
            web.post("/api/bond", bond),
            web.post("/api/forget", forget),
            web.post("/api/ring/config", ring_config_h),
            web.post("/api/ring/buzz", ring_buzz_h),
            web.post("/api/remember", remember),
            web.post("/api/pull", pull_stored_h),
            web.get("/api/settings", settings_get),
            web.post("/api/settings", settings_post),
            web.post("/api/daemon", daemon_post),
            web.get("/api/timeline", timeline_get),
            web.get("/api/battery", battery_get),
            web.get("/api/nights", nights_get),
            web.get("/api/night-files", night_files_get),
            web.get("/api/archive-nights", archive_nights_get),
            web.get("/api/trends", trends_get),
            web.get("/api/timing", timing_get),
            web.get("/api/probe-night", probe_night_get),
            web.post("/api/probe-night", probe_night_post),
            web.get("/api/night-note", night_note_get),
            web.post("/api/night-note", night_note_post),
            web.get("/api/seal/card", seal_card_get),
            web.post("/api/seal/rotate", seal_rotate_h),
            web.get("/api/storage", storage_get),
            web.get("/api/alerts", alerts_get),
            web.post("/api/alerts", alerts_post),
            web.post("/api/alerts/test", alerts_test),
            web.post("/api/storage", storage_post),
            web.post("/api/storage/test", storage_test),
            web.post("/api/timesync", timesync),
            web.post("/api/timesync/all", timesync_all),
            web.post("/api/polar/recordings", polar_recordings),  # it uses the device link, so it is a control
            web.post("/api/polar/pull", polar_pull),
            web.post("/api/polar/recording", polar_recording),
            web.get("/api/stream/{key}", stream),
            web.get("/api/clock", clock_get),
            web.post("/api/clock", clock_set),
            web.post("/api/clock/sync", clock_sync),
            web.post("/api/clock/tz", clock_tz),
        ]
    )
    return app


async def start(app: web.Application, host: str, port: int) -> web.AppRunner:
    runner = web.AppRunner(app)
    await runner.setup()
    site = web.TCPSite(runner, host, port)
    await site.start()
    return runner
