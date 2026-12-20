#!/usr/bin/env node
/*
 * tools/timing-disruptors.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * WHAT DELAYS THE SENSOR PACKETS?
 *
 * The box stamps each radio packet when its program gets it. When the program, the radio or the disk is
 * busy, the packet waits, and the stamp is late. This tool asks which work of the box keeps company with
 * late packets (`briefs/FUSION-REPORTS-2026-10-11-BRIEF.md` §2c). It reads three things of one night folder:
 *   packets   `*_PMDARRIVAL.csv` of the chest strap, the armband and the ring: two clocks on each packet
 *   clock     `Tepna_*_CLOCK.csv`: the jitter of the box's own clock
 *   journal   the log of the capture service, as `journalctl -o short-unix` prints it
 *
 * THE RULES. Nobody tunes them to the archive.
 *   late      The delay of a packet is its host stamp less its device stamp, above the lowest such
 *             difference within about one minute. A packet is late when it is among the slowest 1 % of its
 *             stream in that folder. A late second holds one or more late packets.
 *   near      A second is near an event from 2 s before it to 5 s after it.
 *   chance    The tool turns all events of one kind together around the recorded time, 1,000 times. So the
 *             events keep their own rhythm and lose their link to the packets.
 *   answer    A kind stands out when at most 1 of 1,000 turns reaches its count of late seconds, and the
 *             count is 1.5 times the mean of the turns or more. It needs 30 events.
 *
 * COMPANY IS NOT CAUSE. A log line of the program waits behind a busy program too, so a harmless line can
 * follow a delay. The memory line of each minute is in the table as the control: it disturbs nothing.
 *
 * The headband has no part here: its packet files are ten times as large, and the other three answer.
 *
 *   node tools/timing-disruptors.mjs --captures <dir> --night <date> --journal <file|->   one folder, as JSON
 *   node tools/timing-disruptors.mjs --pool <dir of those files>                          the last 14, as JSON
 *   node tools/timing-disruptors.mjs --verdict-sample
 *   node tools/timing-disruptors.mjs --selftest
 * ═══════════════════════════════════════════════════════════════════════════════════════════════ */
import { createReadStream, existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { populationVerdict, snapshotEntries } from './corpus-scope-core.mjs';
import { makeVerdict } from './verdict-emit.mjs';

const TOOL = 'tools/timing-disruptors.mjs';
export const LATE_SHARE = 0.01;
export const BEFORE_S = 2;
export const AFTER_S = 5;
export const TURNS = 1000;
export const MIN_EVENTS = 30;
export const MIN_LIFT = 1.5;
export const POOL_NIGHTS = 14;
const MIN_PACKETS = 5000;
const BIN_S = 300;
const MINUTE = 60000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Two neighbour minutes whose lowest differences are this far apart hold a step of the device clock, not a delay. */
const STEP_MS = 1000;

/** The kinds of work, in the order that a line is tested. `control` marks the line that disturbs nothing. */
export const KINDS = [
  { key: 'disk', label: 'A slow disk write', re: /: SLOW fsync / },
  { key: 'hold-cpap', label: 'The live CPAP stream holds the program', re: /slow callback: .*LiveStreamController.* held the loop/ },
  { key: 'hold-bluetooth', label: 'Bluetooth messages hold the program', re: /slow callback: .*_message_reader.* held the loop/ },
  { key: 'hold-page', label: 'A page request holds the program', re: /slow callback: .*RequestHandler.* held the loop/ },
  { key: 'hold-other', label: 'Other work holds the program', re: /slow callback: .* held the loop/ },
  { key: 'cpap-link', label: 'The CPAP machine connects', re: /CPAP .*: link MTU/ },
  { key: 'night-check', label: 'The night check ends', re: /QC child peak/ },
  { key: 'archive', label: 'A copy to the archive ends', re: /archive: \S+ NOT confirmed|archive: pushed / },
  { key: 'sensor-fail', label: 'A sensor does not connect', re: /session ended: |link error: / },
  { key: 'sensor-on', label: 'A sensor connects', re: /INFO (Polar|Wellue|Muse) .* connected$/ },
  { key: 'stored-pull', label: 'A pull of stored data starts', re: /offline-recording op|pulling stored session/ },
  { key: 'wifi-card', label: 'The card Wi-Fi turns on or off', re: /COMMAND=\S*\/ip link set/ },
  { key: 'page', label: 'An open monitor page asks for data', re: /"GET \/api\/\S+ .*"Mozilla\// },
  { key: 'restart', label: 'The capture program starts', re: /INFO tepna-capture up:/ },
  { key: 'control', label: 'The memory line of each minute', re: /INFO mem: /, control: true }
];

const STREAMS = [
  { dev: 'h10', name: 'Chest strap', re: /^Polar_H10_.*_PMDARRIVAL\.csv$/ },
  { dev: 'verity', name: 'Armband', re: /^Polar_VeritySense_.*_PMDARRIVAL\.csv$/ },
  { dev: 'o2ring', name: 'Ring', re: /^Wellue_O2Ring.*_PMDARRIVAL\.csv$/ }
];

const round = (v, d) => (v === null ? null : +v.toFixed(d));
/** Nearest-rank percentile of a sorted array. An empty array has none. */
const at = (sorted, q) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] : null);

/** `YYYY-MM-DDTHH:MM:SS.mmm`, the box's own wall stamp, as floating ms. Anything else is null. */
export function wallMs(s) {
  const m = /^(\d{4})-(\d\d)-(\d\d)[T ](\d\d):(\d\d):(\d\d)(?:[.,](\d{1,3}))?/.exec(s);
  if (!m || m[2] < 1 || m[2] > 12 || m[3] < 1 || m[3] > 31 || m[4] > 23 || m[5] > 59 || m[6] > 59) return null;
  return Date.UTC(m[1], m[2] - 1, m[3], m[4], m[5], m[6], m[7] === undefined ? 0 : +m[7].padEnd(3, '0'));
}

/** One packet file → its streams, each with the host stamp and the delay of each packet. */
export function delaysOf(text) {
  const lines = text.split('\n'),
    head = lines[0].trim().split(';');
  const iT = head.indexOf('Phone timestamp'),
    iM = head.indexOf('meas'),
    iL = head.indexOf('last_sensor_ns');
  if (iT < 0 || iM < 0 || iL < 0) return { streams: {}, skipped: 0, reason: 'the packet file has no host, stream or device column' };
  const streams = {};
  let skipped = 0;
  for (const line of lines.slice(1)) {
    if (!line.trim()) continue;
    const c = line.split(';'),
      t = wallMs(c[iT] ?? '');
    const ns = /^\d+$/.test(c[iL] ?? '') ? c[iL] : null;
    if (t === null || ns === null || /^0+$/.test(ns)) {
      skipped++;
      continue;
    }
    /* The device stamp has up to 18 digits. The last 3 go before the number does, so a double holds the rest. */
    const diff = t - Number(ns.slice(0, -3)) / 1000;
    if (!streams[c[iM]]) streams[c[iM]] = { t: [], diff: [] };
    streams[c[iM]].t.push(t);
    streams[c[iM]].diff.push(diff);
  }
  for (const key of Object.keys(streams)) {
    const s = streams[key],
      low = new Map();
    s.t.forEach((t, i) => {
      const k = Math.floor(t / MINUTE);
      if (!low.has(k) || s.diff[i] < low.get(k)) low.set(k, s.diff[i]);
    });
    const floor = new Map();
    for (const k of low.keys()) {
      const near = [k - 1, k, k + 1].filter((j) => low.has(j)).map((j) => low.get(j));
      floor.set(k, Math.max(...near) - Math.min(...near) > STEP_MS ? null : Math.min(...near));
    }
    const keep = { t: [], delay: [], step: 0 };
    s.t.forEach((t, i) => {
      const f = floor.get(Math.floor(t / MINUTE));
      if (f === null) keep.step++;
      else {
        keep.t.push(t);
        keep.delay.push(s.diff[i] - f);
      }
    });
    streams[key] = keep;
  }
  return { streams, skipped, reason: null };
}

/** The journal lines → the stamps of each kind. A line with no wall stamp of its own takes the clock offset of the line before it. */
export function classify(lines) {
  const events = Object.fromEntries(KINDS.map((k) => [k.key, []]));
  let offset = null,
    read = 0;
  for (const line of lines) {
    const epoch = /^(\d{9,}(?:\.\d+)?) /.exec(line);
    if (!epoch) continue;
    read++;
    const ms = Number(epoch[1]) * 1000,
      own = /\]: (\d{4}-\d\d-\d\d \d\d:\d\d:\d\d,\d{3}) /.exec(line),
      wall = own ? wallMs(own[1]) : null;
    if (wall !== null) offset = Math.round((wall - ms) / 900000) * 900000;
    const kind = KINDS.find((k) => k.re.test(line));
    if (!kind) continue;
    if (wall !== null) events[kind.key].push(wall);
    else if (offset !== null) events[kind.key].push(Math.round(ms + offset));
  }
  return { events, read };
}

/** A small repeatable random source, so that one folder always gives one answer. */
function source(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Late seconds near the events, and the same count for each turn of the events around the recorded time. */
export function nearCount({ live, late, events, turns = TURNS, seed = 1 }) {
  const index = new Map(live.map((s, i) => [s, i])),
    n = live.length;
  const cover = new Uint8Array(n);
  let used = 0;
  for (const t of events) {
    const s = Math.floor(t / 1000);
    if (!index.has(s)) continue;
    used++;
    for (let k = s - BEFORE_S; k <= s + AFTER_S; k++) if (index.has(k)) cover[index.get(k)] = 1;
  }
  const bad = late.filter((s) => index.has(s)).map((s) => index.get(s));
  const count = (shift) => bad.reduce((sum, i) => sum + cover[(i + shift) % n], 0);
  const edge = Math.min(300, Math.floor(n / 4));
  const rnd = source(seed),
    draws = [];
  if (used && n > 1) for (let k = 0; k < turns; k++) draws.push(count(edge + Math.floor(rnd() * (n - 2 * edge))));
  return { events: used, nearLate: used ? count(0) : 0, covered: cover.reduce((a, b) => a + b, 0), draws };
}

/** One night folder, already in memory. `files` are packet files, `clocks` the rows of the box's clock. */
export function nightOf({ night, files, clocks, journal }) {
  const liveSet = new Set(),
    lateSet = new Set(),
    lanes = {},
    streams = [];
  const bins = new Map();
  for (const f of files) {
    const got = delaysOf(f.text);
    for (const [meas, s] of Object.entries(got.streams)) {
      if (s.t.length < MIN_PACKETS) continue;
      const sorted = Float64Array.from(s.delay).sort(),
        bar = at(sorted, 1 - LATE_SHARE);
      streams.push({
        dev: f.dev,
        name: f.name,
        stream: meas,
        packets: s.t.length,
        middleMs: round(at(sorted, 0.5), 0),
        slow5Ms: round(at(sorted, 0.95), 0),
        barMs: round(bar, 0),
        worstMs: round(sorted[sorted.length - 1], 0),
        stepPackets: s.step
      });
      s.t.forEach((t, i) => {
        const sec = Math.floor(t / 1000);
        liveSet.add(sec);
        if (s.delay[i] > bar) lateSet.add(sec);
        const b = Math.floor(sec / BIN_S),
          key = `${f.dev} ${b}`;
        if (!bins.has(key)) bins.set(key, []);
        bins.get(key).push(s.delay[i]);
      });
    }
  }
  for (const [key, list] of bins) {
    const [dev, b] = key.split(' ');
    if (!lanes[dev]) lanes[dev] = [];
    lanes[dev].push([
      b * BIN_S * 1000,
      round(
        at(
          list.sort((x, y) => x - y),
          0.95
        ),
        0
      )
    ]);
  }
  const jitter = new Map();
  for (const c of clocks) {
    if (c.jitterUs === null) continue;
    const b = Math.floor(c.t / 1000 / BIN_S);
    if (!jitter.has(b)) jitter.set(b, []);
    jitter.get(b).push(c.jitterUs);
  }
  if (jitter.size)
    lanes.host = [...jitter].map(([b, l]) => [
      b * BIN_S * 1000,
      round(
        at(
          l.sort((x, y) => x - y),
          0.5
        ),
        1
      )
    ]);
  for (const lane of Object.values(lanes)) lane.sort((x, y) => x[0] - y[0]);
  /* A second with no packet between two live ones stays in the recorded time: that is what a hold looks like. */
  const secs = [...liveSet].sort((a, b) => a - b),
    live = [];
  secs.forEach((s, i) => {
    if (i && s - secs[i - 1] <= 60) for (let k = secs[i - 1] + 1; k < s; k++) live.push(k);
    live.push(s);
  });
  const late = [...lateSet].sort((a, b) => a - b);
  const seen = classify(journal);
  const base = { schema: 'tepna.timing-night/1', night, streams, lanes, liveSeconds: live.length, lateSeconds: late.length, journalLines: seen.read };
  if (!streams.length) return { ...base, kinds: null, reason: `no stream of this folder holds ${MIN_PACKETS} packets` };
  if (!seen.read) return { ...base, kinds: null, reason: 'the journal gave no line for this folder' };
  const seed = [...night].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619), 2166136261);
  const kinds = KINDS.map((k, i) => ({ key: k.key, ...nearCount({ live, late, events: seen.events[k.key], seed: seed + i }) }));
  return { ...base, kinds, reason: null };
}

const HOST_LANE = { dev: 'host', name: 'Clock of the box', unit: 'µs' };
/** The four steps of a lane's scale: half of the places lie under the first, and 1 % above the last. */
const STEPS = [0.5, 0.8, 0.95, 0.99];

/**
 * What the page needs to draw the lanes. A row runs from noon to noon, so one night is one row. The folders
 * change at midnight, and the clock files change with them, so each place goes to the night of its own time.
 * The hours count from the midnight at the start of the first evening. They span the sensor data, and the
 * clock of the box takes no part outside them.
 */
export function scalesOf(folders) {
  const meta = [...STREAMS.map((s) => ({ dev: s.dev, name: s.name, unit: 'ms' })), HOST_LANE];
  const places = folders.flatMap((f) =>
    meta.flatMap((l) =>
      (f.lanes[l.dev] ?? []).map(([t, value]) => {
        const day = Math.floor((t - DAY / 2) / DAY) * DAY;
        return { dev: l.dev, day, hour: (t - day) / HOUR, value };
      })
    )
  );
  const felt = places.filter((p) => p.dev !== HOST_LANE.dev);
  if (!felt.length) return { lanes: [], hours: null, rows: [] };
  /* A spread over thousands of places would pass the argument limit of Math.min. */
  const ends = felt.reduce(([lo, hi], p) => [Math.min(lo, p.hour), Math.max(hi, p.hour)], [Infinity, -Infinity]);
  const hours = [Math.floor(ends[0]), Math.ceil(ends[1] + BIN_S / 3600)];
  const days = [...new Set(felt.map((p) => p.day))].sort((a, b) => a - b);
  const shown = places.filter((p) => days.includes(p.day) && p.hour >= hours[0] && p.hour < hours[1]);
  const lanes = meta
    .map((l) => ({
      ...l,
      values: shown
        .filter((p) => p.dev === l.dev)
        .map((p) => p.value)
        .sort((a, b) => a - b)
    }))
    .filter((l) => l.values.length)
    .map(({ values, ...l }) => ({ ...l, steps: STEPS.map((q) => Math.round(at(values, q))) }));
  const rows = days.map((day) => ({
    night: new Date(day).toISOString().slice(0, 10),
    lanes: Object.fromEntries(lanes.map((l) => [l.dev, shown.filter((p) => p.dev === l.dev && p.day === day).map((p) => [round(p.hour, 3), p.value])]))
  }));
  return { lanes, hours, rows };
}

/** The pooled answer of some nights. Turn number k of one night goes with turn number k of each other night. */
export function poolOf(nights, { producedAt = null } = {}) {
  const used = nights.filter((n) => n.kinds);
  const lateSeconds = used.reduce((s, n) => s + n.lateSeconds, 0),
    liveSeconds = used.reduce((s, n) => s + n.liveSeconds, 0);
  const kinds = KINDS.map((k) => {
    const rows = used.map((n) => n.kinds.find((x) => x.key === k.key)).filter((r) => r && r.draws.length);
    const events = rows.reduce((s, r) => s + r.events, 0),
      near = rows.reduce((s, r) => s + r.nearLate, 0);
    const row = { key: k.key, label: k.label, control: k.control === true, nights: rows.length, events, nearLate: near };
    if (events < MIN_EVENTS)
      return {
        ...row,
        chance: null,
        lift: null,
        p: null,
        extraShare: null,
        standsOut: null,
        reason: events ? `${events} event(s), and ${MIN_EVENTS} are the minimum` : 'none while a sensor sent data'
      };
    const draws = Array.from({ length: TURNS }, (_, i) => rows.reduce((s, r) => s + r.draws[i], 0));
    const chance = draws.reduce((s, v) => s + v, 0) / TURNS;
    if (!(chance > 0)) return { ...row, chance, lift: null, p: null, extraShare: null, standsOut: null, reason: 'no turn put a late second near an event' };
    const reach = draws.filter((v) => v >= near).length,
      lift = near / chance;
    return {
      ...row,
      chance: round(chance, 1),
      lift: round(lift, 2),
      p: round((reach + 1) / (TURNS + 1), 4),
      /* The part of ALL late seconds that these events hold above chance. */
      extraShare: round((near - chance) / lateSeconds, 4),
      standsOut: reach <= 1 && lift >= MIN_LIFT,
      reason: null
    };
  });
  const checked = kinds.filter((k) => k.standsOut !== null).length,
    control = kinds.find((k) => k.control);
  const out = kinds.filter((k) => k.standsOut);
  const status = !checked ? 'NOT_RUN' : control.standsOut ? 'UNKNOWN' : checked < kinds.length ? 'SHORTFALL' : 'PASS';
  const reason = {
    NOT_RUN: 'no kind of work has enough events over the nights on record',
    UNKNOWN: 'the control line stands out too, so this table cannot tell work from chance',
    SHORTFALL: `${kinds.length - checked} of ${kinds.length} kinds of work have too few events to judge`
  }[status];
  const verdict = makeVerdict({
    gate: 'timing-disruptors',
    tool: TOOL,
    status,
    scope: 'internal',
    population: { eligible: kinds.length, checked, excluded: kinds.length - checked, unit: 'kinds of work' },
    criterion: { name: 'events of one kind of work inside the recorded time', direction: 'gte', threshold: MIN_EVENTS, unit: 'events' },
    result: checked ? { value: Math.min(...kinds.filter((k) => k.standsOut !== null).map((k) => k.events)), unit: 'events' } : null,
    evidence: [`${used.length} night folder(s) with packets and a journal, of ${nights.length}`, out.length ? `stands out: ${out.map((k) => k.key).join(', ')}` : 'no kind of work stands out'],
    ...(reason ? { reason } : {}),
    ...(producedAt ? { at: producedAt } : {})
  });
  return {
    schema: 'tepna.timing/1',
    verdict,
    rules: { lateShare: LATE_SHARE, beforeS: BEFORE_S, afterS: AFTER_S, turns: TURNS, minEvents: MIN_EVENTS, minLift: MIN_LIFT },
    lateSeconds,
    liveSeconds,
    kinds,
    binSeconds: BIN_S,
    evidence: 'experimental',
    ...scalesOf(nights),
    nights: nights.map((n) => ({ night: n.night, streams: n.streams, liveSeconds: n.liveSeconds, lateSeconds: n.lateSeconds, reason: n.reason }))
  };
}

/** The rows of the box's clock files. An empty cell is null. */
export function clockRows(text) {
  const lines = text.split('\n'),
    head = lines[0].trim().split(';'),
    iJ = head.indexOf('jitter_us');
  if (iJ < 0) return [];
  return lines
    .slice(1)
    .map((l) => l.split(';'))
    .map((c) => ({ t: wallMs(c[0] ?? ''), jitterUs: /^\d+(\.\d+)?$/.test(c[iJ] ?? '') ? Number(c[iJ]) : null }))
    .filter((r) => r.t !== null);
}

async function linesOf(path) {
  const out = [];
  const input = path === '-' ? process.stdin : createReadStream(path);
  for await (const line of createInterface({ input })) out.push(line);
  return out;
}

/** The per-night files that the pool reads: the last of them by date. */
export function lastNightFiles(dir) {
  return readdirSync(dir)
    .filter((f) => /^\d{4}-\d\d-\d\d\.json$/.test(f))
    .sort()
    .slice(-POOL_NIGHTS);
}

export function readNight(captures, night) {
  const dir = join(captures, night),
    names = readdirSync(dir).sort();
  const files = [];
  for (const name of names) {
    const s = STREAMS.find((x) => x.re.test(name));
    if (s) files.push({ dev: s.dev, name: s.name, text: readFileSync(join(dir, name), 'latin1') });
  }
  const clocks = names.filter((n) => /^Tepna_\d+_CLOCK\.csv$/.test(n)).flatMap((n) => clockRows(readFileSync(join(dir, n), 'utf8')));
  return { files, clocks };
}

/* ── planted night ────────────────────────────────────────────────────────────────────────────── */

/** Three hours of one strap: two packets a second, and a hold of 0.6 s at each planted event. */
export function plantedNight({ night = '2026-01-05', seed = 7, hold = true, hours = 3, step = false } = {}) {
  const rnd = source(seed),
    t0 = wallMs(`${night}T22:00:00.000`),
    stamp = (t) => new Date(t).toISOString().slice(0, 23),
    seconds = hours * 3600;
  const holds = [],
    quiet = [],
    minutes = [];
  for (let s = 40; s < seconds; s += 150 + Math.floor(rnd() * 100)) holds.push(s);
  for (let s = 90; s < seconds; s += 120 + Math.floor(rnd() * 150)) quiet.push(s);
  for (let s = 7; s < seconds; s += 60) minutes.push(s);
  const rows = ['Phone timestamp;device;meas;first_sensor_ns;last_sensor_ns;n_samples;first_sample_idx'];
  for (let i = 0; i < seconds * 2; i++) {
    const dev = i * 500,
      s = dev / 1000,
      inHold = hold && holds.some((h) => s >= h && s < h + 0.6);
    const late = inHold ? 300 + 300 * rnd() : 40 * rnd() + (rnd() < 0.004 ? 90 : 0);
    const jump = step && s > seconds / 2 ? 5000 : 0;
    rows.push(`${stamp(t0 + dev + late)};a strap;ecg;;${Math.round(1e6 * (1e9 + dev + jump))};73;`);
  }
  const unix = (s) => ((t0 + s * 1000 + 5 * 3600000) / 1000).toFixed(6);
  const line = (s, text) =>
    `${unix(s)} python[1]: ${stamp(t0 + s * 1000)
      .replace('T', ' ')
      .replace('.', ',')} ${text}`;
  const journal = [
    ...holds.map((s) => [s + 0.6, 'WARNING slow callback: task:Task-9:LiveStreamController._release_when_done held the loop 600 ms — every live stream']),
    ...quiet.map((s) => [s, 'INFO CPAP machine: link MTU=247 (write step 244)']),
    ...minutes.map((s) => [s, 'INFO mem: VmRSS 1 kB'])
  ]
    .sort((a, b) => a[0] - b[0])
    .map(([s, text]) => line(s, text));
  const clocks = minutes.filter((_, i) => i % 2 === 0).map((s) => ({ t: t0 + s * 1000, jitterUs: 20 }));
  return { night, files: [{ dev: 'h10', name: 'Chest strap', text: rows.join('\n') }], clocks, journal, count: { holds: holds.length, quiet: quiet.length } };
}

function selftest() {
  let n = 0;
  const ok = (cond, what) => {
    if (!cond) {
      console.error(`✗ ${what}`);
      process.exit(1);
    }
    n++;
  };
  ok(wallMs('2026-01-05T22:00:00.5') === Date.UTC(2026, 0, 5, 22, 0, 0, 500) && wallMs('2026-01-05 22:00:00,050') === Date.UTC(2026, 0, 5, 22, 0, 0, 50), 'both stamp forms give floating ms');
  ok(wallMs('') === null && wallMs('2026-13-05T22:00:00') === null && wallMs('2026-01-05T25:00:00') === null, 'a stamp that is no time is null');

  const head = 'Phone timestamp;device;meas;first_sensor_ns;last_sensor_ns;n_samples;first_sample_idx';
  const few = delaysOf(
    [
      head,
      '2026-01-05T22:00:00.000;d;ecg;;1000000000000000;73;',
      '2026-01-05T22:00:00.800;d;ecg;;1000000500000000;73;',
      '2026-01-05T22:00:01.000;d;ecg;;;73;',
      '2026-01-05T22:00:01.500;d;ecg;;0;73;'
    ].join('\n')
  );
  ok(few.streams.ecg.delay.join() === '0,300' && few.skipped === 2, 'the delay stands above the lowest difference, and a row with no device stamp is out');
  ok(delaysOf('a;b;c\n1;2;3').reason !== null, 'a file with other columns says so');

  const lines = plantedNight().journal;
  const got = classify(lines);
  ok(got.read === lines.length && got.events.control.length === 180, 'each journal line counts once, and the memory line is the control');
  ok(got.events.control[0] === wallMs('2026-01-05T22:00:07.000'), 'an event takes the wall stamp of its own line');
  const borrowed = classify(['1767668400.000000 python[1]: 2026-01-05 22:00:00,000 INFO mem: x', '1767668410.500000 sudo[2]: vigil : COMMAND=/usr/sbin/ip link set w0 up']);
  ok(borrowed.events['wifi-card'][0] === wallMs('2026-01-05T22:00:10.500'), 'a line with no wall stamp takes the offset of the line before it');
  ok(classify(['1767668410.500000 sudo[2]: vigil : COMMAND=/usr/sbin/ip link set w0 up']).events['wifi-card'].length === 0, 'with no line before it there is no time to give');
  ok(classify(['1767668400.0 python[1]: 2026-01-05 22:00:00,000 WARNING /x/y_LINK.csv: SLOW fsync 1299 ms (off-loop worker)']).events.disk.length === 1, 'a slow disk write has its own kind');

  const flat = nearCount({ live: Array.from({ length: 1000 }, (_, i) => i), late: [100, 101, 500], events: [100000, 5000000], turns: 50 });
  ok(flat.events === 1 && flat.nearLate === 2 && flat.covered === 8 && flat.draws.length === 50, 'the near window runs from 2 s before to 5 s after, and an event outside the record is out');
  ok(nearCount({ live: [1, 2, 3], late: [2], events: [], turns: 5 }).draws.length === 0, 'no event gives no turn');

  const night = nightOf(plantedNight());
  ok(night.reason === null && night.streams.length === 1 && night.streams[0].packets === 21600 && night.streams[0].barMs < 600, 'the planted night reads as one stream');
  ok(night.lanes.h10.length === 36 && night.lanes.host.length === 36 && night.lanes.host[0][1] === 20, 'each lane holds one value for each 5 minutes');
  const pool = poolOf([night, nightOf(plantedNight({ night: '2026-01-06', seed: 8 }))]);
  const kind = (p, key) => p.kinds.find((k) => k.key === key);
  ok(kind(pool, 'hold-cpap').standsOut === true && kind(pool, 'hold-cpap').lift > 5, 'the planted hold stands out');
  ok(kind(pool, 'cpap-link').standsOut === false && kind(pool, 'control').standsOut === false, 'planted harmless events and the control do not');
  ok(kind(pool, 'hold-cpap').extraShare > 0.3 && kind(pool, 'hold-cpap').extraShare <= 1, 'the share of late seconds above chance lies between 0 and 1');
  ok(kind(pool, 'disk').lift === null && kind(pool, 'disk').standsOut === null && /none while/.test(kind(pool, 'disk').reason), 'a kind with no event gives no figure');
  ok(pool.verdict.status === 'SHORTFALL' && pool.verdict.population.checked === 3, 'kinds with too few events make the verdict fall short');

  const calm = poolOf([1, 2, 3, 4].map((i) => nightOf(plantedNight({ night: `2026-01-1${i}`, seed: 20 + i, hold: false }))));
  ok(
    calm.kinds.every((k) => k.standsOut !== true),
    'with no planted hold no kind stands out'
  );
  const jump = nightOf(plantedNight({ step: true }));
  ok(jump.streams[0].stepPackets > 0 && jump.streams[0].worstMs < 1000, 'a step of the device clock is no delay');
  ok(JSON.stringify(nightOf(plantedNight())) === JSON.stringify(night), 'the same folder gives the same answer');

  const dark = nightOf({ ...plantedNight(), journal: [] });
  ok(dark.kinds === null && /journal/.test(dark.reason) && dark.streams.length === 1, 'without a journal the folder keeps its lanes and gives no answer');
  const bare = nightOf({ night: '2026-01-05', files: [], clocks: [], journal: lines });
  ok(bare.kinds === null && /no stream/.test(bare.reason), 'without packets the folder says so');
  const none = poolOf([dark, bare]);
  ok(none.verdict.status === 'NOT_RUN' && none.verdict.result === null && none.nights.length === 2, 'nights without an answer are not run');
  ok(clockRows('Phone timestamp;trust;jitter_us\n2026-01-05T22:00:00.000;x;4.9\n2026-01-05T22:02:00.000;x;')[1].jitterUs === null, 'an empty jitter cell is null');
  /* Two folders of one night: the strap from 22:00, and the clock of the box cut at midnight. */
  const run = (first, count, from) => Array.from({ length: count }, (_, i) => [first + i * BIN_S * 1000, from + i]);
  const midnight = Date.UTC(2026, 0, 6);
  const scale = scalesOf([
    { lanes: { h10: run(midnight - 2 * HOUR, 60, 1), host: run(midnight - DAY, 288, 1000) } },
    { lanes: { h10: run(midnight + 3 * HOUR, 40, 61), host: run(midnight, 288, 0) } }
  ]);
  ok(scale.hours.join() === '22,31' && scale.rows.length === 1 && scale.rows[0].night === '2026-01-05', 'both folders of one night give one row, and the hours count from the first midnight');
  ok(
    scale.rows[0].lanes.h10.length === 100 && scale.rows[0].lanes.host.length === 108 && scale.rows[0].lanes.host[0].join() === '22,1264',
    'the clock of the box keeps the hours of the sensors alone'
  );
  ok(scale.lanes.length === 2 && scale.lanes[0].steps.join() === '51,81,96,100', 'a lane takes its scale from all its places, and a lane without places is out');
  ok(scalesOf([]).hours === null && scalesOf([{ lanes: { host: run(midnight, 9, 1) } }]).rows.length === 0, 'without sensor data there is no row');
  console.log(`timing-disruptors: all ${n} selftests passed`);
}

if (isCliEntry(import.meta.url)) {
  const argv = process.argv.slice(2);
  refuseUnknownArgvOrExit(argv, { boolean: ['--selftest', '--verdict-sample'], valued: ['--captures', '--night', '--journal', '--pool'], stdin: true }, { tool: 'timing-disruptors' });
  const arg = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : null);
  if (argv.includes('--selftest')) selftest();
  else if (argv.includes('--verdict-sample')) console.log(JSON.stringify(poolOf([nightOf(plantedNight())]).verdict));
  else if (arg('--pool')) {
    const dir = arg('--pool');
    const last = () => snapshotEntries(dir, { list: lastNightFiles, unit: 'nights' }),
      before = last();
    const nights = (before.members ?? []).map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')));
    const report = { ...poolOf(nights, { producedAt: new Date().toISOString().replace(/\.\d+Z$/, 'Z') }), population: populationVerdict(before, last(), { tool: TOOL, evidence: [TOOL] }) };
    console.error(`timing-disruptors: ${report.verdict.status}, ${nights.length} night folder(s)`);
    console.log(JSON.stringify(report));
  } else {
    const [captures, night, journal] = ['--captures', '--night', '--journal'].map(arg);
    if (!captures || !/^\d{4}-\d\d-\d\d$/.test(night ?? '') || !journal) {
      console.error('timing-disruptors: give --captures <dir>, --night <date> and --journal <file|->, or --pool <dir>');
      process.exit(2);
    }
    const out = nightOf({ night, ...readNight(captures, night), journal: await linesOf(journal) });
    console.error(`timing-disruptors: ${night}: ${out.reason ?? `${out.streams.length} stream(s), ${out.lateSeconds} late second(s)`}`);
    console.log(JSON.stringify(out));
  }
}
