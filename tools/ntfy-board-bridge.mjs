#!/usr/bin/env node
/*
 * ntfy-board-bridge.mjs — carry a push alert from its topic to the fleet board.
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * Licensed under the Apache License, Version 2.0 (the "License"); you may not
 * use this file except in compliance with the License. See the LICENSE and
 * NOTICE files at the project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ══════════════════════════════════════════════════════════════════════════════════════════
 * THE RIG RAN THIS BRIDGE FOR WEEKS AND NO TREE HELD IT. Every push alert a capture host or a
 * watchdog publishes reaches a bird through this one script (`briefs/NTFY-ALERT-WIRING-2026-11-03-BRIEF.md`
 * draws the whole path). It lived only as an installed copy under the fleet herder's `~/.local/bin`,
 * so no test read it, no gate saw a change to it, and each repair was a hand edit on the rig.
 *
 * ⚠️ WHAT THAT COST, measured 2026-11-02/03. The subscription went silent at 13:34Z on 11-02 with no
 * `end` event and no `error`, so the reconnect that both of those arms drive never fired. A disk alert
 * published at 01:45Z reached the board at 09:23Z, on a restart, 7 h 38 min late. ntfy sends a
 * keepalive about every 45 s, so a link that delivers no byte for `STALL_MS` is dead rather than quiet,
 * and `makeStallWatch` destroys it to force the reconnect. The rule it answers has a residue row:
 * `2026-11-03-the-alert-bridge-had-no-tracked-copy-and-no-stall-reconnect`.
 *
 * 🔒 THE CONFIG IS NOT IN THIS REPO AND MUST NOT ENTER IT. `BRIDGE_CONFIG` names a file outside the
 * tree that holds the topic names, the thread numbers and the bird mailboxes. A topic name is a
 * credential: anyone holding it can publish to the owner's phone. So no topic name belongs in this
 * file, in a test, in a fixture or in a post, and the start-up log says `(name withheld)`. The three
 * rule functions take the config as an argument for the same reason: the selftest fabricates one.
 *
 * BOARD TIER. A domain may name a second topic under the top-level `boardTopics` key: the messages
 * the tiering split publishes below the page bar. The bridge posts them to the domain's thread as
 * notes and nothing more — no episode, no tracked urgent, no ladder, no owner page. The key is
 * top-level for the same reason `ownerTopic` is: an entry under `topics` would subscribe as an
 * escalated domain of its own.
 *
 * USAGE
 *   node tools/ntfy-board-bridge.mjs             # run the bridge; needs the installed config
 *   BRIDGE_DRY_RUN=1 node tools/ntfy-board-bridge.mjs   # classify and log, post nothing
 *   node tools/ntfy-board-bridge.mjs --selftest  # the pure rules over fabricated input
 *
 * The installed copy on the rig stays the running one. A merge here does not deploy: the fleet herder
 * re-points the unit at the tracked path, which is the owner's step, not a session's.
 */
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { isCliEntry } from './argv-guard.mjs';

const HOME = os.homedir();
const DRY = process.env.BRIDGE_DRY_RUN === '1';
const CFG_PATH = process.env.BRIDGE_CONFIG || `${HOME}/.config/ntfy-board-bridge/config.json`;
const STATE_BASE = process.env.BRIDGE_STATE || `${HOME}/.local/state/ntfy-board-bridge/state.json`;
const STATE_PATH = DRY ? `${STATE_BASE}.dry` : STATE_BASE;
const AB = `${HOME}/.local/bin/agent-board`;

/* A STALLED STREAM RECONNECTS. 150 s is three missed keepalives, so it cannot fire on a quiet link. */
export const STALL_MS = 150000;
export const RE_CLOSE = /recovered|back under|serving again|resolved|cleared/i;
/** A title keys an episode whole up to this length; the old 40 joined two alerts that shared a prefix. */
export const EPISODE_TITLE_MAX = 200;

/**
 * THE EVENT TIME, NOT THE ARRIVAL TIME (Muse #4267, B-4). ntfy stamps `time` in epoch seconds when the
 * publisher sends. A stalled stream delivers late, and a clock started at arrival shortened both
 * escalation stages by the delay and misstated "First seen" on the owner page. An absent or implausible
 * stamp falls back to arrival, and the fallback is the only place `now` enters.
 */
export function eventMs(msg, now) {
  const t = Number(msg && msg.time);
  if (!Number.isFinite(t) || t <= 0) return now;
  const ms = t * 1000;
  return ms > now ? now : ms;
}

/**
 * WHICH TRACKED URGENTS THE ACK LIST RETIRES (Muse #4267, B-3). A successful `acks` run whose output
 * holds lines but no line in the known shape is a format shift, not an empty queue. The old sweep read
 * it as "nothing pending" and retired every tracked urgent with no page and no log. Now it refuses:
 * `{ refuse }` keeps every escalation armed. An empty output is a real empty queue, so it retires, and
 * the caller logs each retirement by id.
 */
export function planRetire(out, trackedIds, kAcked) {
  const lines = String(out || '')
    .split('\n')
    .filter((l) => l.trim());
  const shaped = lines.filter((l) => /^#\d+ \S+ by \S+/.test(l));
  if (lines.length && !shaped.length) return { refuse: `acks output unparseable (${lines.length} line(s), 0 in the known shape)`, retire: [] };
  const pending = new Set();
  for (const l of shaped) {
    const m = l.match(/^#(\d+) decision by ntfy-bridge\b/);
    if (m) pending.add(Number(m[1]));
  }
  return { refuse: null, retire: trackedIds.filter((id) => !pending.has(id) || kAcked.has(id)) };
}

/** Assigned by `main()`. The exported rules never read it — they take the config as an argument. */
let cfg = null;
let state = { lastId: {}, episodes: {}, closedAt: {}, tracked: {}, suppressed: 0, lastCycleAt: 0 };

const log = (...a) => console.log(new Date().toISOString(), ...a);

/** Delays before a new subscription: after a clean end, and after any other ending. */
export const RECONNECT_END_MS = 5000;
export const RECONNECT_ERROR_MS = 15000;
/** A repeated log line prints once in this window, then once more with its repeat count. */
export const REPEAT_LOG_MS = 60000;

/**
 * THE CAUSE OF A FAILED CONNECT (board #9659). A connect that tries several addresses fails with an
 * `AggregateError` whose `message` is empty, so the log line named no cause. Fall back to the code,
 * then to the codes of the inner errors, then to the class name.
 */
export function errText(e) {
  if (!e) return 'unknown';
  if (e.message) return e.message;
  if (e.code) return e.code;
  const inner = Array.isArray(e.errors) ? [...new Set(e.errors.map((x) => x?.code || x?.message).filter(Boolean))] : [];
  if (inner.length) return inner.join('|');
  return e.constructor?.name || 'unknown';
}

/**
 * ONE RECONNECT PER REQUEST (board #9659). The bridge ran about 565 reconnect chains for four
 * topics after 5 days, so some ending started more than one. The first call runs `start`; every
 * later call does nothing.
 */
export function makeReconnectOnce(start) {
  let done = false;
  return () => {
    if (done) return false;
    done = true;
    start();
    return true;
  };
}

/**
 * A REPEATED LINE PRINTS ONCE PER WINDOW (board #9659). The flood wrote about 129,000 lines per hour
 * and pushed every older user-journal entry out. A key prints at once, then stays quiet for
 * `windowMs`; the next print after the window carries the count it held back.
 */
export function makeRepeatLog({ windowMs = REPEAT_LOG_MS, now = Date.now, out = log } = {}) {
  const seen = new Map();
  return (key, ...msg) => {
    const t = now();
    const prev = seen.get(key);
    if (prev && t - prev.at < windowMs) {
      prev.held += 1;
      return false;
    }
    out(...msg, ...(prev && prev.held ? [`(${prev.held} repeat(s) held back)`] : []));
    seen.set(key, { at: t, held: 0 });
    return true;
  };
}
const repeatLog = makeRepeatLog();

/**
 * A DEAD LINK IS NOT A QUIET ONE. Re-arm on every byte; fire `onStall` once `stallMs` passes with
 * none. `timers` is injectable so the selftest can run the clock without waiting 150 s.
 */
export function makeStallWatch({ onStall, stallMs = STALL_MS, timers = globalThis }) {
  let t = null;
  return {
    arm() {
      if (t !== null) timers.clearTimeout(t);
      t = timers.setTimeout(onStall, stallMs);
    },
    clear() {
      if (t !== null) timers.clearTimeout(t);
      t = null;
    },
    get armed() {
      return t !== null;
    }
  };
}

/**
 * The device NAME only (Wren 2026-11-01): the old `Polar[^,.;]*` ran on into the verb, so one device
 * keyed two episodes and a recovery could never close the alert it answered.
 *
 * The WHOLE name keys the episode (row `2026-11-25-ntfy-bridge-device-key-cuts-at-40-characters`). A
 * 40-character cut gave two devices sharing that prefix ONE episode, so one device's recovery closed
 * the other device's alert. The bound is now `EPISODE_TITLE_MAX`, the same one the title path carries,
 * which keeps the state key bounded. Every printed surface cuts its own text already.
 */
export function deviceOf(s) {
  const first = (String(s || '').split('\n')[0] || '').replace(/:.*$/, '');
  const m =
    first.match(/^(.+?) (?:is|has|went|was|battery|delivered|connects)\b/) ||
    String(s || '').match(/(?:Polar (?:H10|Verity ?Sense|Sense)|Wellue O2Ring[-\w]*|O2Ring[-\w]*)(?: [0-9A-F]{8})?/i) ||
    String(s || '').match(/AirSense ?\d+/i) ||
    String(s || '').match(/WatchPAT[^,.;\s]*/i);
  return m ? (m[1] || m[0]).trim().slice(0, EPISODE_TITLE_MAX) : 'device';
}

/**
 * THE CHECK NAME, NOT THE STATUS WORD (2026-11-21, board #7660). lab-watch titles a DOWN
 * `DOWN · <check>` and the recovery `Recovered · <check>`. The alert keyed by its whole title
 * while the recovery keyed generically, so no recovery ever closed the episode its DOWN opened.
 * The 07:54 recovery of one DNS check was swallowed, and the episode paged the owner at 09:14.
 * Both key by the check name now. A title with no leading status word keys whole.
 * This hunk ran only in the deployed copy until board #9661; it lands here so that copy can retire.
 */
export function watchCheckOf(t) {
  const s = String(t || '').trim();
  const m = s.match(/^(?:DOWN|Recovered|UP|OK|Failed|FAILED)\s*[·:—-]\s*(.+)$/i);
  return (m ? m[1] : s).trim().slice(0, EPISODE_TITLE_MAX);
}

/**
 * A capture-host POSTs `{"title","message"}` to the topic URL, so the server stores the JSON as the
 * message and the title arrives empty. Read the title back out, or every one of those alerts
 * classifies as `vigil:info` — 29 of the 31 entries before 2026-11-01 did.
 */
export function unwrap(msg) {
  if (msg.title || typeof msg.message !== 'string' || !msg.message.trim().startsWith('{')) return msg;
  try {
    const j = JSON.parse(msg.message);
    if (j && typeof j.title === 'string') return { ...msg, title: j.title, message: typeof j.message === 'string' ? j.message : '' };
  } catch {}
  return msg;
}

/** One alert → one episode key, one thread, one owning bird. `conf` carries `threads` and `birds`. */
export function classify(domain, msg, conf) {
  const T = msg.title || '';
  const M = msg.message || '';
  const X = `${T}\n${M}`;
  const threads = conf.threads;
  const birds = conf.birds;
  if (domain === 'vigil') {
    const base = { thread: threads.vigil, bird: birds.vigil, publisher: 'vigil alerts.py' };
    /* A RECOVERY CLOSES ITS EPISODE (Muse #4267, B-1). The disk rule returned before any close test, so a
       recovery sat under the latched episode and the episode ate every later disk urgent until a restart. */
    if (/disk/i.test(T)) return { ...base, cls: RE_CLOSE.test(X) ? 'close' : /low|full|critical/i.test(X) ? 'urgent' : 'routine', key: 'vigil:disk', coTo: [birds.network], latch: true };
    if (/serves nothing/i.test(T)) return { ...base, cls: RE_CLOSE.test(T) ? 'close' : 'urgent', key: 'vigil:ring', latch: true };
    if (/sensor/i.test(T) || /offline|silent/i.test(T)) return { ...base, cls: RE_CLOSE.test(T) ? 'close' : 'latched', key: `vigil:sensor:${deviceOf(M)}`, latch: true };
    /* THE SOLID-NIGHT VERDICT SITS ABOVE THE `sidecar` RULE ON PURPOSE (owner 2026-11-03). The judge's
       reason often names a sidecar, and the rule below would page that as a crash. One episode per
       night and status, a note to the capture bird's mailbox. */
    const sn = T.match(/^Tepna: night (\d{4}-\d{2}-\d{2}) ([A-Z_]+)$/);
    if (sn) return { ...base, publisher: 'vigil solid-night judge', cls: 'routine', key: `vigil:solid:${sn[1]}:${sn[2]}`, latch: true };
    /* The WHOLE title keys the episode (B-6): a 40-character slice joined two alerts with one prefix. */
    if (/lost|sidecar|crashed|harvest failed/i.test(X)) return { ...base, cls: 'urgent', key: `vigil:crit:${T.slice(0, EPISODE_TITLE_MAX)}`, latch: true };
    return { ...base, cls: 'routine', key: 'vigil:info', latch: false };
  }
  if (/nebula-sync/i.test(X)) return { thread: threads.network, bird: birds.network, publisher: 'nebula-sync', cls: /FAILED/i.test(X) ? 'urgent' : 'routine', key: 'net:nebula', latch: true };
  if (domain === 'network') {
    const base = { thread: threads.network, bird: birds.network, publisher: 'watchdog' };
    /* B-1: a disk recovery closed nothing here and opened a fresh urgent with its own 30/90 min ladder. */
    if (/disk/i.test(T)) return { ...base, cls: RE_CLOSE.test(X) ? 'close' : 'urgent', key: 'net:disk', latch: true };
    /* The alert and its recovery key by the CHECK NAME (watchCheckOf), not the whole title: the
       old whole-title alert key could never match the generic recovery key, so a watch recovery
       closed nothing (2026-11-21, board #7660). */
    if (RE_CLOSE.test(X)) return { ...base, cls: 'close', key: `net:watch:${watchCheckOf(T)}`, latch: true };
    if (/fail|down|critical|error|offline/i.test(X)) return { ...base, cls: 'urgent', key: `net:watch:${watchCheckOf(T)}`, latch: true };
    return { ...base, cls: 'routine', key: 'net:info', latch: false };
  }
  const base = { thread: threads.rig, bird: birds.rig };
  if (/disk/i.test(T) || /disk-watch/i.test(M)) {
    const mount = /\/srv\/data/.test(X) ? 'data' : /\/boot/.test(X) ? 'boot' : 'root';
    return { ...base, publisher: 'disk-watch', cls: RE_CLOSE.test(X) ? 'close' : 'urgent', key: `rig:disk:${mount}`, coTo: [birds.network], latch: true };
  }
  return { ...base, cls: 'routine', key: 'rig:info', latch: false };
}

/**
 * THE BOARD TIER'S SEAM (pure, so the selftest can hold it). `boardTopics` is a TOP-LEVEL config
 * key, sibling to `ownerTopic`: a board topic listed under `topics` would subscribe as a domain of
 * its own, and its notes would enter the escalation ladder the tier exists to stay below.
 *
 * A board topic needs somewhere to land, and two shapes have nowhere. A domain the config never
 * names leaves `boardTarget` answering `{ thread: undefined, bird: undefined }`, so every note of
 * that domain posts into an empty target. A board topic that REPEATS an alert topic is worse: both
 * streams share `state.seen`, whichever handler reads the id first wins, and the board branch
 * returns ahead of `classify`. That path consumes a real alert as a note and drops its episode, its
 * ladder and its page. Both shapes refuse here, and `boardRefusals` names the reason so `main` can
 * log it. A thread may arrive as a number, a numeric string or a title (`threadNamed`), and the check
 * refuses only an absent or blank one.
 */
function boardEntries(conf) {
  return Object.entries((conf && conf.boardTopics) || {}).filter(([, topicName]) => topicName);
}

/* A THREAD IS A NUMBER OR A TITLE (board #9823). `agent-board post` takes a thread id, a topic slug
   or a title, and the deployed config names each thread by title (`alerts: vigil`). The numeric-only
   check refused vigil's board topic after the 2026-11-29 deploy, so its notes dropped. A finite
   number, or a string that is not blank, names a thread. */
export function threadNamed(thread) {
  if (typeof thread === 'number') return Number.isFinite(thread);
  return typeof thread === 'string' && thread.trim() !== '';
}

function boardRefusalOf(domain, topicName, conf) {
  const thread = conf && conf.threads ? conf.threads[domain] : undefined;
  if (!threadNamed(thread)) return 'the config names no thread for the domain';
  const bird = conf && conf.birds ? conf.birds[domain] : undefined;
  if (typeof bird !== 'string' || bird === '') return 'the config names no bird for the domain';
  const clash = Object.entries((conf && conf.topics) || {}).find(([, alertTopic]) => alertTopic && alertTopic === topicName);
  return clash ? `the board topic repeats the ${clash[0]} alert topic` : null;
}

export function boardSubscriptions(conf) {
  return boardEntries(conf).filter(([domain, topicName]) => boardRefusalOf(domain, topicName, conf) === null);
}

/** One row per refused board topic, by DOMAIN and reason. Never the topic name, which is a secret. */
export function boardRefusals(conf) {
  return boardEntries(conf)
    .map(([domain, topicName]) => ({ domain, reason: boardRefusalOf(domain, topicName, conf) }))
    .filter((row) => row.reason !== null);
}

/**
 * Pure so the selftest can hold it: undo the two dedupe markers after a post that threw. `handle`
 * pushes `msg.id` into `state.seen` and advances `state.lastId` BEFORE it posts, and `consume`
 * resumes the stream from `state.lastId`. So a post that throws drops the message for the session,
 * with one log line from `handle`'s caller and no retry. Rolling both markers back hands the
 * message to the next reconnect.
 */
export function releaseSeen(st, topicName, id, prevLastId) {
  const seen = st.seen || [];
  const at = seen.indexOf(id);
  if (at >= 0) seen.splice(at, 1);
  if (prevLastId === undefined) delete st.lastId[topicName];
  else st.lastId[topicName] = prevLastId;
  return st;
}

/**
 * Pure so the selftest can hold them: the close branch's rollback. That branch deletes the episode,
 * stamps `closedAt` and drops every tracked urgent under the key BEFORE it posts the RECOVERED note.
 * So a post that throws loses the note AND the episode, and no later message reopens it.
 * `episodeSnapshot` reads the three fields the branch is about to move, and `releaseEpisode` puts
 * them back. `releaseSeen` covers neither, because it knows only the two dedupe markers.
 */
export function episodeSnapshot(st, key) {
  const closed = st.closedAt || {};
  const tracked = st.tracked || {};
  return {
    episode: (st.episodes || {})[key],
    closedAt: Object.hasOwn(closed, key) ? closed[key] : undefined,
    tracked: Object.entries(tracked).filter(([, tr]) => tr && tr.key === key)
  };
}

export function releaseEpisode(st, key, snap) {
  st.episodes = st.episodes || {};
  st.closedAt = st.closedAt || {};
  st.tracked = st.tracked || {};
  if (snap.episode === undefined) delete st.episodes[key];
  else st.episodes[key] = snap.episode;
  if (snap.closedAt === undefined) delete st.closedAt[key];
  else st.closedAt[key] = snap.closedAt;
  for (const [id, tr] of snap.tracked) st.tracked[id] = tr;
  return st;
}

/** A board message goes where the domain's alerts go: its thread, its bird. */
export function boardTarget(domain, conf) {
  return { thread: conf.threads[domain], bird: conf.birds[domain] };
}

/* ── THE RUNNING HALF. Nothing below executes on import. ──────────────────────────────────────── */

function persist() {
  const tmp = `${STATE_PATH}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 1));
  fs.renameSync(tmp, STATE_PATH);
}

function run(args) {
  return new Promise((res, rej) => execFile(AB, args, { timeout: 30000 }, (e, so, se) => (e ? rej(new Error(se || e.message)) : res(so))));
}

function runFile(file, args) {
  return new Promise((res, rej) => execFile(file, args, { timeout: 30000 }, (e, so, se) => (e ? rej(new Error(se || e.message)) : res(so))));
}

/* An ack from the next rung up closes the escalation even while the board decision still waits on its
   addressee (the coordinator's #2485, defect 3). */
async function kestrelAcked(ids) {
  if (!ids.length) return new Set();
  const code =
    "import sqlite3,os,sys,json;db=sqlite3.connect(os.path.expanduser('~/.agent-board/board.db'));" +
    "ids=[int(x) for x in sys.argv[1:]];q='SELECT entry_id FROM acks WHERE agent=\"kestrel\" AND entry_id IN (%s)'%','.join('?'*len(ids));" +
    'print(json.dumps([r[0] for r in db.execute(q,ids)]))';
  try {
    return new Set(JSON.parse(await runFile('python3', ['-c', code, ...ids.map(String)])));
  } catch (e) {
    log('kestrelAcked failed', e.message);
    return new Set();
  }
}

async function post(thread, body, kind, to) {
  if (DRY) {
    log('[dry] post', thread, kind, `to=${to.join(',')}`, JSON.stringify(body.slice(0, 90)));
    return 0;
  }
  const args = ['--as', 'ntfy-bridge', 'post', thread, body, '--kind', kind, '--no-route', ...to.flatMap((t) => ['--to', t])];
  const out = await run(args);
  const m = out.match(/#(\d+)/);
  const id = m ? Number(m[1]) : 0;
  log('posted', thread, kind, 'id', id, 'to', to.join(','));
  return id;
}

/* JSON publish, not a Title header: a header is latin1 in Node, which mangled the middle dot. */
function ownerNtfy(title, body) {
  /* A DRY RUN PAGES NOBODY (board #9823). `post` and `ackSweep` honoured BRIDGE_DRY_RUN, but this
     path did not, so an owner-critical alert during a dry run paged the owner. */
  if (DRY) {
    log('[dry] owner page', JSON.stringify(String(title).slice(0, 90)));
    return;
  }
  const data = Buffer.from(JSON.stringify({ topic: cfg.ownerTopic, title, message: body, priority: 5, tags: ['rotating_light'] }));
  const req = https.request({ host: 'ntfy.sh', path: '/', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': data.length } }, (res) => res.resume());
  req.on('error', (e) => log('ownerNtfy error', e.message));
  req.end(data);
}

/* Owner 2026-11-01: birds first, the phone on escalation. The phone no longer follows the alert
   topics, so this page is the only copy the owner sees. It must say what broke and where. */
function ownerPage(id, tr, why) {
  const test = /test|drill/i.test(`${tr.key} ${tr.title || ''}`) ? 'TEST · ' : '';
  const title = `${test}${tr.title || tr.key} · ${tr.domain}`.slice(0, 200);
  const body = [
    why,
    `Owner bird: @${tr.bird} · Episode: ${tr.key} · Board: #${id} in alerts: ${tr.domain}`,
    `First seen: ${new Date(tr.at).toISOString().replace('T', ' ').slice(0, 16)}Z`,
    '',
    (tr.message || '(the publisher sent no message body)').slice(0, 3000)
  ].join('\n');
  return { title, body };
}

async function handle(domain, topicName, msg, opts = {}) {
  if (msg.event !== 'message') return;
  /* `since=<id>` can hand back a message already handled (measured 2026-11-01: a restart re-posted a
     7 h old alert twice), so skip a seen id. */
  state.seen = state.seen || [];
  if (state.seen.includes(msg.id)) return;
  state.seen.push(msg.id);
  if (state.seen.length > 500) state.seen.splice(0, state.seen.length - 500);
  const prevLastId = state.lastId[topicName];
  state.lastId[topicName] = msg.id;
  const m = unwrap(msg);
  if (opts.board) {
    /* BOARD TIER: post the note and stop. No classify, no episode, no tracked urgent — the ladder
       below must never see these, or a held page would page the owner at 90 minutes anyway. */
    const t = boardTarget(domain, cfg);
    const body =
      `## ${m.title || '(no title)'}\n\n- **State:** BOARD — for the record; no ack, no escalation\n- **Owner:** @${t.bird}\n` +
      `- **Domain:** ${domain} · **Tier:** board\n` +
      `- **Publisher:** ntfy ${domain} board stream — original message below, verbatim\n\n${m.message || ''}`;
    try {
      await post(t.thread, body, 'note', [t.bird]);
    } catch (e) {
      /* Release both dedupe markers, so the next reconnect hands this note back. */
      releaseSeen(state, topicName, msg.id, prevLastId);
      log('board post failed, note released for retry', domain, e.message);
      persist();
      return;
    }
    state.lastCycleAt = Date.now();
    persist();
    return;
  }
  const c = classify(domain, m, cfg);
  const at = eventMs(m, Date.now());
  const when = new Date(at).toISOString();
  const stateWord = c.cls === 'close' ? 'RECOVERED' : c.cls === 'urgent' ? 'OPEN · urgent' : 'OPEN';
  const body =
    `## ${m.title || '(no title)'}\n\n- **State:** ${stateWord}\n- **Owner:** @${c.bird}` +
    `${c.coTo && c.coTo.length ? ` · copy @${c.coTo.join(', @')}` : ''}\n` +
    `- **Domain:** ${domain} · **Episode:** ${c.key} · **First seen:** ${when}\n` +
    `- **Publisher:** ${c.publisher || `ntfy ${domain} stream`} — original message below, verbatim\n\n${m.message || ''}`;
  if (c.cls === 'close') {
    if (state.episodes[c.key]) {
      /* The latch drops FIRST, so two close messages under one key cannot both post. A throw then
         owes three rollbacks beside the dedupe markers, so read them before the first delete. */
      const snap = episodeSnapshot(state, c.key);
      delete state.episodes[c.key];
      state.closedAt[c.key] = Date.now();
      for (const [id, tr] of Object.entries(state.tracked)) if (tr.key === c.key) delete state.tracked[id];
      try {
        await post(c.thread, body, 'note', [c.bird, ...(c.coTo || [])]);
      } catch (e) {
        releaseEpisode(state, c.key, snap);
        releaseSeen(state, topicName, msg.id, prevLastId);
        log('close post failed, episode and note released for retry', c.key, e.message);
        persist();
        return;
      }
    }
    persist();
    return;
  }
  if (c.latch && state.episodes[c.key]) {
    state.suppressed += 1;
    log('suppressed repeat', c.key);
    persist();
    return;
  }
  if (c.latch && c.key.startsWith('vigil:sensor') && state.closedAt[c.key] && Date.now() - state.closedAt[c.key] < 2 * 3600e3) {
    /* B-5: the merge is deliberate (a flapping sensor posts once), but it is COUNTED, and the episode
       keeps the event time rather than restarting at arrival. */
    state.episodes[c.key] = { at, domain };
    state.suppressed += 1;
    state.reopenMerged = (state.reopenMerged || 0) + 1;
    log('sensor reopen <2h merged', c.key);
    persist();
    return;
  }
  if (c.cls === 'urgent') {
    let id;
    try {
      id = await post(c.thread, body, 'decision', [c.bird, ...(c.coTo || [])]);
    } catch (e) {
      releaseSeen(state, topicName, msg.id, prevLastId);
      log('urgent post failed, alert released for retry', c.key, e.message);
      persist();
      return;
    }
    if (id) state.tracked[id] = { key: c.key, bird: c.bird, domain, title: m.title || '', message: (m.message || '').slice(0, 3000), at, esc: 0 };
    /* A publisher that tags an alert `owner-critical` pages the owner at once, not after 90 min. */
    if (id && Array.isArray(m.tags) && m.tags.includes('owner-critical')) {
      const pg = ownerPage(id, state.tracked[id], 'The publisher marked this alert owner-critical. The bird has it too.');
      ownerNtfy(pg.title, pg.body);
      state.tracked[id].esc = 2;
    }
  } else {
    /* Every domain's notes go to that domain's bird, so the nudge pings each bird. */
    try {
      await post(c.thread, body, 'note', [c.bird]);
    } catch (e) {
      releaseSeen(state, topicName, msg.id, prevLastId);
      log('note post failed, alert released for retry', c.key, e.message);
      persist();
      return;
    }
  }
  if (c.latch) state.episodes[c.key] = { at, domain };
  state.lastCycleAt = Date.now();
  persist();
}

async function ackSweep() {
  state.lastCycleAt = Date.now();
  persist();
  if (DRY) return;
  let out = '';
  try {
    out = await run(['--as', 'ntfy-bridge', 'acks']);
  } catch (e) {
    log('acks failed', e.message);
    return;
  }
  const ids = Object.keys(state.tracked).map(Number);
  const kAcked = await kestrelAcked(ids);
  const plan = planRetire(out, ids, kAcked);
  if (plan.refuse) log('ackSweep refused to retire:', plan.refuse, `· ${ids.length} tracked kept armed`);
  for (const id of plan.retire) {
    log('retired tracked urgent', id, state.tracked[id] && state.tracked[id].key, kAcked.has(id) ? '(kestrel ack)' : '(acked on the board)');
    delete state.tracked[id];
  }
  for (const [idS, tr] of Object.entries(state.tracked)) {
    const id = Number(idS);
    const ageMin = (Date.now() - tr.at) / 60000;
    const isTest = /test|drill/i.test(`${tr.key} ${tr.title || ''}`);
    if (ageMin > 30 && tr.esc === 0) {
      tr.esc = 1;
      tr.escAt = Date.now();
      await post(
        cfg.threads[tr.domain],
        `${isTest ? 'TEST · ' : ''}Escalation: urgent alert #${id} (${tr.key}) routed to @${tr.bird} is un-acked after 30 min. @kestrel please pick up or reassign.`,
        'warning',
        ['kestrel']
      );
    } else if (ageMin > 90 && tr.esc === 1) {
      tr.esc = 2;
      const stage1 = tr.escAt
        ? `The 30-min escalation to @kestrel was posted ${Math.max(1, Math.round((Date.now() - tr.escAt) / 60000))} min ago; no ack is recorded.`
        : 'No 30-min escalation was posted for this alert.';
      const pg = ownerPage(id, tr, `ESCALATION: no bird acked this urgent alert in 90 min. ${stage1}`);
      ownerNtfy(pg.title, pg.body);
    }
  }
  persist();
}

function consume(domain, topicName, opts = {}) {
  const since = state.lastId[topicName] || String(Math.floor(Date.now() / 1000));
  const url = `https://ntfy.sh/${topicName}/json?since=${encodeURIComponent(since)}`;
  let req = null;
  /* ONE RECONNECT PER REQUEST (board #9659, #9661). The request's own `close` is the one event
     that fires exactly once on every ending: a clean end, a stall, a refused connect, and a reset
     in the middle of the body. That last one fires no `end` and no request `error`, so the old
     handlers left the topic dead. The handlers below only log and pick the delay. */
  let delayMs = RECONNECT_ERROR_MS;
  const reconnect = makeReconnectOnce(() => setTimeout(() => consume(domain, topicName, opts), delayMs));
  const watch = makeStallWatch({
    onStall: () => {
      log('stream stalled', domain);
      if (req) req.destroy(new Error('stalled'));
    }
  });
  req = https.get(url, (res) => {
    let buf = '';
    watch.arm();
    res.on('data', (d) => {
      watch.arm();
      buf += d;
      /* Split on the newline and keep the tail: the stream hands back partial lines, and a
         hand-advanced index in the loop condition is the shape the gates refuse. */
      const lines = buf.split('\n');
      buf = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        handle(domain, topicName, msg, opts).catch((e) => log('handle error', e.message));
      }
    });
    res.on('end', () => {
      delayMs = RECONNECT_END_MS;
      log('stream ended', domain);
    });
  });
  watch.arm();
  req.on('error', (e) => {
    repeatLog(`stream error ${domain} ${errText(e)}`, 'stream error', domain, errText(e));
  });
  req.on('close', () => {
    watch.clear();
    reconnect();
  });
}

function main() {
  cfg = JSON.parse(fs.readFileSync(CFG_PATH, 'utf8'));
  try {
    state = { ...state, ...JSON.parse(fs.readFileSync(STATE_PATH, 'utf8')) };
  } catch {}
  process.on('SIGTERM', () => {
    try {
      persist();
    } catch {}
    process.exit(0);
  });
  log('bridge starting', DRY ? '(dry-run)' : '(live)');
  for (const [domain, topicName] of Object.entries(cfg.topics)) {
    if (topicName) {
      log('subscribing', domain, 'topic (name withheld)');
      consume(domain, topicName);
    }
  }
  for (const row of boardRefusals(cfg)) log('board topic REFUSED', row.domain, row.reason);
  for (const [domain, topicName] of boardSubscriptions(cfg)) {
    log('subscribing', domain, 'board topic (name withheld)');
    consume(domain, topicName, { board: true });
  }
  setInterval(ackSweep, 5 * 60000);
  setTimeout(ackSweep, 10000);
}

/* ── SELFTEST — the rules only, over a fabricated config. No topic name, no network, no board. ──── */

function selftest() {
  let n = 0;
  let bad = 0;
  const ok = (name, cond, got) => {
    n += 1;
    if (cond) {
      console.log(`  ✓ ${name}`);
      return;
    }
    bad += 1;
    console.log(`  ✗ ${name}${got === undefined ? '' : ` — got ${JSON.stringify(got)}`}`);
  };
  /* The names are the fleet's; the numbers and the topics are invented here. A real config lives
     outside this tree and this function must never need one. */
  const conf = { threads: { vigil: 901, network: 902, rig: 903 }, birds: { vigil: 'wren', network: 'finch', rig: 'kestrel' } };

  /* 1 · THE SOLID-NIGHT RULE: one episode per night AND status, and a note rather than a page. */
  const solid = classify('vigil', { title: 'Tepna: night 2026-11-03 SOLID', message: 'the judge is content' }, conf);
  ok('the solid-night verdict keys one episode per night and status', solid.key === 'vigil:solid:2026-11-03:SOLID', solid.key);
  ok('the solid-night verdict is routine, so it notes and does not page', solid.cls === 'routine', solid.cls);
  ok('the solid-night verdict latches, so a repeat is suppressed', solid.latch === true, solid.latch);
  ok('the solid-night verdict names the judge as its publisher', solid.publisher === 'vigil solid-night judge', solid.publisher);
  ok('the solid-night verdict goes to the capture bird', solid.bird === 'wren' && solid.thread === 901, [solid.bird, solid.thread]);
  const notSolid = classify('vigil', { title: 'Tepna: night 2026-11-02 NOT_SOLID', message: '' }, conf);
  ok('a failing night keys its own status', notSolid.key === 'vigil:solid:2026-11-02:NOT_SOLID', notSolid.key);
  /* A title that only LOOKS like the judge's is not the judge's. */
  const nearMiss = classify('vigil', { title: 'Tepna: night 2026-11-03 solid', message: '' }, conf);
  ok('a lower-case status is not the judge line', !String(nearMiss.key).startsWith('vigil:solid:'), nearMiss.key);

  /* 2 · ITS PLACE ABOVE THE `sidecar` RULE. The judge's reason names a sidecar more often than not,
     and the rule below would page that as a crash. Order is the whole fix, so test it both ways. */
  const solidNamingSidecar = classify('vigil', { title: 'Tepna: night 2026-11-03 NOT_SOLID', message: 'the run sidecar covers 41 % of the night, so the judge refused' }, conf);
  ok('a judge line whose reason names a sidecar still reads as the judge', solidNamingSidecar.key === 'vigil:solid:2026-11-03:NOT_SOLID', solidNamingSidecar.key);
  ok('a judge line whose reason names a sidecar is not urgent', solidNamingSidecar.cls === 'routine', solidNamingSidecar.cls);
  /* THE CONTROL: the same word under any other title must still page, or the test above would pass
     over a rule that had simply stopped working. */
  const realCrash = classify('vigil', { title: 'Tepna: harvest failed', message: 'the sidecar writer crashed' }, conf);
  ok('the sidecar rule still pages under another title', realCrash.cls === 'urgent' && String(realCrash.key).startsWith('vigil:crit:'), [realCrash.cls, realCrash.key]);

  /* 3 · THE STALL RECONNECT. A fake clock, because the real one would take 150 s. */
  let fired = 0;
  let seq = 0;
  const live = new Map();
  const timers = {
    setTimeout(fn, ms) {
      seq += 1;
      live.set(seq, { fn, ms });
      return seq;
    },
    clearTimeout(id) {
      live.delete(id);
    }
  };
  const fire = () => {
    for (const [id, t] of [...live]) {
      live.delete(id);
      t.fn();
    }
  };
  const watch = makeStallWatch({ onStall: () => (fired += 1), timers });
  ok('a fresh watch is not armed', watch.armed === false, watch.armed);
  watch.arm();
  ok('arming schedules exactly one timer', live.size === 1, live.size);
  ok(
    'the stall deadline is three missed keepalives',
    [...live.values()][0].ms === STALL_MS && STALL_MS === 150000,
    [...live.values()].map((t) => t.ms)
  );
  watch.arm();
  ok('a byte re-arms rather than stacking a second timer', live.size === 1, live.size);
  fire();
  ok('a link with no byte for the deadline fires the reconnect', fired === 1, fired);
  watch.arm();
  watch.clear();
  fire();
  ok('a cleared watch cannot fire after the stream ended', fired === 1, fired);
  ok('a cleared watch reports itself unarmed', watch.armed === false, watch.armed);

  /* 4 · THE TWO PARSERS THE RULES STAND ON. */
  const wrapped = unwrap({ title: '', message: '{"title":"Tepna: disk low","message":"4 % free on the captures volume"}' });
  ok('a JSON body hands its title back', wrapped.title === 'Tepna: disk low', wrapped.title);
  ok('a JSON body hands its message back', wrapped.message === '4 % free on the captures volume', wrapped.message);
  const plain = { title: 'Tepna: disk low', message: 'not json' };
  ok('a message that already has a title is returned unchanged', unwrap(plain) === plain);
  ok('a body that is not JSON is returned unchanged', unwrap({ title: '', message: '{ not json' }).message === '{ not json');
  ok('the device name stops before the verb', deviceOf('Polar H10 has sent no data since 03:12') === 'Polar H10', deviceOf('Polar H10 has sent no data since 03:12'));
  ok('a recovery of the same device keys the same episode', deviceOf('Polar H10 is recording again') === deviceOf('Polar H10 has sent no data'), deviceOf('Polar H10 is recording again'));
  ok('an unreadable body keys a named fallback', deviceOf('') === 'device', deviceOf(''));
  /* THE WHOLE DEVICE NAME KEYS AN EPISODE (row `2026-11-25-ntfy-bridge-device-key-cuts-at-40-characters`).
     A 40-character cut gave these two devices one episode, so one device's recovery closed the other's. */
  const dpre = 'Polar Verity Sense on the left upper arm beside the strap ';
  const d1 = classify('vigil', { title: 'Tepna: sensor silent', message: `${dpre}A has sent no data since 03:12` }, conf);
  const d2 = classify('vigil', { title: 'Tepna: sensor silent', message: `${dpre}B has sent no data since 03:12` }, conf);
  ok('two device names sharing a 40-character prefix key two episodes', dpre.length > 40 && d1.key !== d2.key, [d1.key, d2.key]);
  ok('a long device name keys on the whole name', d1.key === `vigil:sensor:${dpre}A`, d1.key);
  const sensor = classify('vigil', { title: 'Tepna: sensor silent', message: 'Polar H10 has sent no data since 03:12' }, conf);
  ok('a sensor alert keys the device episode', sensor.key === 'vigil:sensor:Polar H10', sensor.key);
  const recovered = classify('vigil', { title: 'Tepna: sensor recovered', message: 'Polar H10 is recording again' }, conf);
  ok('the recovery closes the episode the silence opened', recovered.cls === 'close' && recovered.key === sensor.key, [recovered.cls, recovered.key]);

  /* 6 · A DISK RECOVERY CLOSES ITS EPISODE in every domain (Muse #4267, B-1). */
  const vDisk = classify('vigil', { title: 'Tepna: disk low', message: '4 % free on the captures volume' }, conf);
  const vDiskOk = classify('vigil', { title: 'Tepna: disk recovered', message: 'back under the threshold' }, conf);
  ok('the vigil disk alert still pages', vDisk.cls === 'urgent' && vDisk.key === 'vigil:disk', [vDisk.cls, vDisk.key]);
  ok('a vigil disk recovery closes the vigil disk episode', vDiskOk.cls === 'close' && vDiskOk.key === vDisk.key, [vDiskOk.cls, vDiskOk.key]);
  const nDisk = classify('network', { title: 'Disk full on nas', message: '95 %' }, conf);
  const nDiskOk = classify('network', { title: 'Disk recovered on nas', message: '70 %' }, conf);
  ok('the network disk alert still pages', nDisk.cls === 'urgent' && nDisk.key === 'net:disk', [nDisk.cls, nDisk.key]);
  ok('a network disk recovery closes, and opens no new urgent', nDiskOk.cls === 'close' && nDiskOk.key === nDisk.key, [nDiskOk.cls, nDiskOk.key]);
  const rDiskOk = classify('rig', { title: 'Disk recovered', message: '/srv/data back under 85 %' }, conf);
  ok('the control: the rig disk rule closed before this change and still closes', rDiskOk.cls === 'close', rDiskOk.cls);

  /* 7 · THE WHOLE TITLE KEYS AN EPISODE (B-6). Two titles with one 40-character prefix are two episodes. */
  const pre = 'Tepna: harvest failed on the capture box ';
  const c1 = classify('vigil', { title: `${pre}night A`, message: '' }, conf);
  const c2 = classify('vigil', { title: `${pre}night B`, message: '' }, conf);
  ok('two crit titles sharing a 40-character prefix key two episodes', pre.length > 40 && c1.key !== c2.key, [c1.key, c2.key]);
  const w1 = classify('network', { title: `${pre}down A`, message: '' }, conf);
  const w2 = classify('network', { title: `${pre}down B`, message: '' }, conf);
  ok('two watch titles sharing a 40-character prefix key two episodes', w1.key !== w2.key, [w1.key, w2.key]);

  /* 8 · THE EVENT TIME STARTS THE CLOCK (B-4). */
  const now = 1_800_000_000_000;
  ok('a stamped message keeps its publish time', eventMs({ time: 1_799_999_100 }, now) === 1_799_999_100_000, eventMs({ time: 1_799_999_100 }, now));
  ok('an absent stamp falls back to arrival', eventMs({}, now) === now, eventMs({}, now));
  ok('a stamp in the future is clamped to arrival', eventMs({ time: 1_900_000_000 }, now) === now, eventMs({ time: 1_900_000_000 }, now));
  ok('a junk stamp falls back to arrival', eventMs({ time: 'x' }, now) === now, eventMs({ time: 'x' }, now));

  /* 9 · AN UNPARSEABLE ACK LIST RETIRES NOTHING (B-3). */
  const none = new Set();
  const live1 = '#11 decision by ntfy-bridge in #13 (40 min) waits for @finch: Disk full\n#12 decision by kestrel in #7 (3 min) waits for @all: x';
  const pl = planRetire(live1, [11, 22], none);
  ok('a pending id stays tracked', !pl.retire.includes(11), pl.retire);
  ok('an id gone from the list retires', pl.retire.includes(22), pl.retire);
  ok('a kestrel ack retires a pending id', planRetire(live1, [11], new Set([11])).retire.includes(11));
  const shifted = planRetire('Pending acknowledgements:\n  11 · ntfy-bridge · Disk full', [11, 22], none);
  ok('a format-shifted list refuses', typeof shifted.refuse === 'string' && shifted.retire.length === 0, shifted);
  const empty = planRetire('', [11], none);
  ok('the control: an empty list is an empty queue and retires', empty.refuse === null && empty.retire.includes(11), empty);
  ok("another bird's decision with the same id shape does not count as the bridge's", planRetire('#11 decision by kestrel in #7 (1 min)', [11], none).retire.includes(11));

  /* 10 · THE BOARD TIER. handle() routes a board message away before classify() runs, so it can
     enter no episode, no tracked urgent and no ladder — a source-level property of that branch. The
     pure seam the branch stands on is what is tested here. */
  ok('a config with no boardTopics subscribes to no board topic', boardSubscriptions(conf).length === 0, boardSubscriptions(conf));
  const confB = { ...conf, boardTopics: { vigil: 'invented-board-topic', rig: '' } };
  ok(
    'board subscriptions read the top-level boardTopics key and skip an empty name',
    JSON.stringify(boardSubscriptions(confB)) === JSON.stringify([['vigil', 'invented-board-topic']]),
    boardSubscriptions(confB)
  );
  const bt = boardTarget('vigil', conf);
  ok('the board target is the domain thread and the domain bird', bt.thread === 901 && bt.bird === 'wren', bt);

  /* 10b · THE SEAM REFUSES WHAT IT CANNOT DELIVER. An unnamed domain, and a board topic repeating an
     alert topic, both had nowhere to land and both subscribed anyway. */
  const confU = { ...conf, boardTopics: { ghost: 'invented-board-topic' } };
  ok('a board topic for a domain the config never names refuses', boardSubscriptions(confU).length === 0, boardSubscriptions(confU));
  ok(
    'the refusal names the domain and the reason, never the topic',
    boardRefusals(confU).length === 1 && boardRefusals(confU)[0].domain === 'ghost' && /no thread/.test(boardRefusals(confU)[0].reason),
    boardRefusals(confU)
  );
  const confBird = { threads: { ...conf.threads, ghost: 904 }, birds: conf.birds, boardTopics: { ghost: 'invented-board-topic' } };
  ok('a domain with a thread and no bird refuses', /no bird/.test((boardRefusals(confBird)[0] || {}).reason || ''), boardRefusals(confBird));
  const confClash = { ...conf, topics: { vigil: 'invented-alert-topic' }, boardTopics: { vigil: 'invented-alert-topic' } };
  ok('a board topic that repeats an alert topic refuses', boardSubscriptions(confClash).length === 0, boardSubscriptions(confClash));
  ok('that refusal names the alert domain it collides with', /repeats the vigil alert topic/.test(boardRefusals(confClash)[0].reason), boardRefusals(confClash));
  /* 10c · A THREAD TITLE NAMES A THREAD (board #9823). The deployed config names threads by title. */
  const confTitle = { threads: { vigil: 'alerts: vigil' }, birds: conf.birds, boardTopics: { vigil: 'invented-board-topic' } };
  ok('a board topic whose domain thread is a title subscribes', JSON.stringify(boardSubscriptions(confTitle)) === JSON.stringify([['vigil', 'invented-board-topic']]), boardRefusals(confTitle));
  ok('a numeric-string thread still names a thread', threadNamed('901') === true);
  ok('a blank thread title names no thread', threadNamed('   ') === false && threadNamed('') === false);
  ok('an absent or non-finite thread names no thread', threadNamed(undefined) === false && threadNamed(null) === false && threadNamed(Number.NaN) === false);
  const confBlank = { threads: { vigil: '  ' }, birds: conf.birds, boardTopics: { vigil: 'invented-board-topic' } };
  ok('a board topic whose domain thread is blank still refuses', /no thread/.test((boardRefusals(confBlank)[0] || {}).reason || ''), boardRefusals(confBlank));
  const confOk = { ...conf, topics: { vigil: 'invented-alert-topic' }, boardTopics: { vigil: 'invented-board-topic' } };
  ok(
    'the control: a named domain with its own board topic still subscribes',
    JSON.stringify(boardSubscriptions(confOk)) === JSON.stringify([['vigil', 'invented-board-topic']]),
    boardSubscriptions(confOk)
  );
  ok('a thread id written as a numeric string still subscribes', boardSubscriptions({ ...confOk, threads: { vigil: '901' } }).length === 1);

  /* 10c · A FAILED BOARD POST RELEASES BOTH DEDUPE MARKERS, so the next reconnect retries the note. */
  const st = { seen: [7, 8, 9], lastId: { 'a-topic': 9 } };
  releaseSeen(st, 'a-topic', 9, 8);
  ok('the released id leaves seen and lastId rolls back', JSON.stringify(st.seen) === JSON.stringify([7, 8]) && st.lastId['a-topic'] === 8, st);
  const st2 = { seen: [5], lastId: { 'a-topic': 5 } };
  releaseSeen(st2, 'a-topic', 5, undefined);
  ok('a first message releases the lastId key itself', st2.seen.length === 0 && !('a-topic' in st2.lastId), st2);
  const st3 = { seen: [1], lastId: { 'a-topic': 1 } };
  releaseSeen(st3, 'a-topic', 42, 1);
  ok('the control: releasing an id that is not seen changes no entry', JSON.stringify(st3.seen) === JSON.stringify([1]), st3);

  /* 10d · A FAILED CLOSE POST RELEASES THE EPISODE TOO. Measured 2026-11-10 (residue
     2026-11-10-the-bridge-alert-tier-marks-a-message-seen-with-no-release): the close branch moved
     three fields before the post and `releaseSeen` rolls back neither. */
  const mkSt = () => ({
    seen: [4],
    lastId: { 'a-topic': 4 },
    episodes: { 'vigil:x': { at: 1000, domain: 'vigil' } },
    closedAt: {},
    tracked: { 71: { key: 'vigil:x', bird: 'wren', esc: 1 }, 72: { key: 'vigil:other', bird: 'wren', esc: 0 } }
  });
  const stE = mkSt();
  const snapE = episodeSnapshot(stE, 'vigil:x');
  ok('the snapshot takes only the tracked urgents under that key', snapE.tracked.length === 1 && snapE.tracked[0][0] === '71', snapE.tracked);
  delete stE.episodes['vigil:x'];
  stE.closedAt['vigil:x'] = 5000;
  delete stE.tracked[71];
  releaseEpisode(stE, 'vigil:x', snapE);
  releaseSeen(stE, 'a-topic', 4, 3);
  ok(
    'a failed close post restores the episode, drops the stamp and puts the tracked urgent back',
    stE.episodes['vigil:x'].at === 1000 && !Object.hasOwn(stE.closedAt, 'vigil:x') && stE.tracked[71].esc === 1,
    stE
  );
  ok('that rollback leaves the untouched urgent alone', stE.tracked[72].esc === 0, stE.tracked);
  ok('and it hands the message back to the next reconnect', stE.seen.length === 0 && stE.lastId['a-topic'] === 3, stE);
  const stD = mkSt();
  delete stD.episodes['vigil:x'];
  stD.closedAt['vigil:x'] = 5000;
  releaseSeen(stD, 'a-topic', 4, 3);
  ok('THE DEFECT: the dedupe rollback alone leaves the episode closed with no note', !stD.episodes['vigil:x'] && stD.closedAt['vigil:x'] === 5000, stD);
  const stR = mkSt();
  stR.closedAt['vigil:x'] = 1234;
  const snapR = episodeSnapshot(stR, 'vigil:x');
  delete stR.episodes['vigil:x'];
  stR.closedAt['vigil:x'] = 9999;
  releaseEpisode(stR, 'vigil:x', snapR);
  ok('a reopened episode rolls back to its earlier closedAt, never to no stamp', stR.closedAt['vigil:x'] === 1234, stR);
  const stC = mkSt();
  releaseEpisode(stC, 'vigil:ghost', episodeSnapshot(stC, 'vigil:ghost'));
  ok('the control: releasing a key the state never held adds no episode and no stamp', !Object.hasOwn(stC.episodes, 'vigil:ghost') && !Object.hasOwn(stC.closedAt, 'vigil:ghost'), stC);

  /* 11 · A NETWORK WATCH RECOVERY CLOSES ITS EPISODE (2026-11-21, board #7660). */
  const wDown = classify('network', { title: 'DOWN · VIP DNS', message: '**VIP DNS** has failed **2** consecutive checks.' }, conf);
  const wOk = classify('network', { title: 'Recovered · VIP DNS', message: '**VIP DNS** is answering again.' }, conf);
  ok('a network watch DOWN still pages under the check key', wDown.cls === 'urgent' && wDown.key === 'net:watch:VIP DNS', [wDown.cls, wDown.key]);
  ok('a network watch recovery closes the episode the DOWN opened', wOk.cls === 'close' && wOk.key === wDown.key, [wOk.cls, wOk.key]);
  const wOther = classify('network', { title: 'DOWN · storage', message: 'not answering' }, conf);
  ok('two different checks still key two episodes', wOther.key !== wDown.key, [wOther.key, wDown.key]);

  /* 12 · ONE RECONNECT PER REQUEST, AND A FLOOD PRINTS ONCE A MINUTE (board #9659, #9661). */
  let starts = 0;
  const rc = makeReconnectOnce(() => (starts += 1));
  const first = rc();
  const second = rc();
  ok('the first ending of a request starts one new subscription', first === true && starts === 1, [first, starts]);
  ok('a second ending of the same request starts none', second === false && starts === 1, [second, starts]);
  const agg = Object.assign(
    new AggregateError([Object.assign(new Error(''), { code: 'ETIMEDOUT' }), Object.assign(new Error(''), { code: 'ENETUNREACH' }), Object.assign(new Error(''), { code: 'ETIMEDOUT' })], ''),
    {}
  );
  ok('a connect over several addresses names the inner codes', errText(agg) === 'ETIMEDOUT|ENETUNREACH', errText(agg));
  ok('an error with a message names the message', errText(new Error('stalled')) === 'stalled', errText(new Error('stalled')));
  ok('an error with only a code names the code', errText({ message: '', code: 'ECONNRESET' }) === 'ECONNRESET');
  ok('an absent error names itself unknown', errText(null) === 'unknown');
  let clock = 0;
  const printed = [];
  const rl = makeRepeatLog({ windowMs: 60000, now: () => clock, out: (...m) => printed.push(m.join(' ')) });
  rl('k', 'stream error', 'vigil', 'ETIMEDOUT');
  for (let i = 0; i < 4; i += 1) {
    clock += 15000;
    rl('k', 'stream error', 'vigil', 'ETIMEDOUT');
  }
  ok('a repeated line prints once, then once after the window', printed.length === 2, printed);
  ok('the print after the window counts the lines it held back', printed[1] === 'stream error vigil ETIMEDOUT (3 repeat(s) held back)', printed[1]);
  rl('other', 'stream error', 'rig', 'ETIMEDOUT');
  ok('a different line prints at once', printed.length === 3, printed);

  /* 5 · THE CONFIG IS AN ARGUMENT, so a rule cannot reach the installed file. */
  ok('the rules read no module-level config', cfg === null, cfg);

  console.log(bad === 0 ? `all ${n} selftests passed` : `ntfy-board-bridge selftest: FAIL (${bad} of ${n})`);
  return bad === 0 ? 0 : 1;
}

/* The ONE allowed spelling is `isCliEntry` (tools/argv-guard.mjs). Comparing `process.argv[1]` with
   this module by hand answers wrong through a symlink and under `--preserve-symlinks-main`, and
   `tests/dex-tests.js` reds every tool that writes that comparison itself. */
if (isCliEntry(import.meta.url)) {
  if (process.argv.includes('--selftest')) process.exit(selftest());
  else main();
}
