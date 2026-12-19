// Copyright 2026 Michal Planicka
// SPDX-License-Identifier: Apache-2.0
//
// edge-settle-core.mjs — the settle rule itself, with no input and no output.
//
// Two callers need ONE rule. `tools/trio-batch.mjs` measures the settle time while the uncut record is
// in memory, and writes it in the export. `tools/edge-settle.mjs` measures an export that holds an uncut
// series, and judges both numbers against the floors. The method is stated in the header of that file.

export const BIN_S = 10;
export const CLEAN_RUN_S = 60;
export const BEAT_MIN_PER_BIN = 4; // 24 bpm over 10 s — below that the bin holds no rhythm to judge
export const BEAT_CLEAN_SHARE = 0.8;
export const CONF_MIN = 0.5;
export const OXY_MIN_PER_BIN = 9;
export const LATE_WEAR_S = 600;

/** Beat series → one clean flag per BIN_S bin over durS. */
export function beatBins(s, durS) {
  const nb = Math.ceil(durS / BIN_S);
  const tot = new Array(nb).fill(0);
  const ok = new Array(nb).fill(0);
  for (let i = 0; i < s.tSec.length; i++) {
    const b = Math.floor(s.tSec[i] / BIN_S);
    if (b < 0 || b >= nb) continue;
    tot[b]++;
    if (!s.corrected[i] && s.conf[i] != null && s.conf[i] >= CONF_MIN) ok[b]++;
  }
  return tot.map((t, b) => t >= BEAT_MIN_PER_BIN && ok[b] / t >= BEAT_CLEAN_SHARE);
}

/** 1 Hz SpO₂ + HR → one clean flag per BIN_S bin. A partial last bin is dropped, not padded. */
export function oxyBins(spo2, hr) {
  const nb = Math.floor(Math.min(spo2.length, hr.length) / BIN_S);
  const out = [];
  for (let b = 0; b < nb; b++) {
    let ok = 0;
    for (let i = b * BIN_S; i < (b + 1) * BIN_S; i++) if (spo2[i] != null && hr[i] != null) ok++;
    out.push(ok >= OXY_MIN_PER_BIN);
  }
  return out;
}

/** Clean flags → { startS, endS } settle seconds, or null when no CLEAN_RUN_S run exists. */
export function settleEdges(clean) {
  const need = CLEAN_RUN_S / BIN_S;
  let run = 0;
  let first = null;
  let last = null;
  for (let i = 0; i < clean.length && first === null; i++) {
    run = clean[i] ? run + 1 : 0;
    if (run === need) first = i - need + 1;
  }
  run = 0;
  for (let i = clean.length - 1; i >= 0 && last === null; i--) {
    run = clean[i] ? run + 1 : 0;
    if (run === need) last = i + need - 1;
  }
  if (first === null) return null;
  return { startS: first * BIN_S, endS: (clean.length - 1 - last) * BIN_S, spanS: clean.length * BIN_S };
}

/** The settle of a record BEFORE a node cut it, in the shape the fold writes as `recording.edgeSettle.measured`.
    `clean` is null when the record has no series to bin: the block then names the reason and no second. */
export function measuredSettle(clean) {
  if (!clean) return { startS: null, endS: null, spanS: null, reason: 'no-series' };
  const e = settleEdges(clean);
  const spanS = clean.length * BIN_S;
  return e ? { startS: e.startS, endS: e.endS, spanS, reason: null } : { startS: null, endS: null, spanS, reason: 'never-clean' };
}

/** A beat node's analysis result over its UNCUT record → clean flags, or null without a full series.
    The two nodes name their flags apart, so `key` picks them. ECGDex flags an interpolated interval, and
    its first interval is a copy of the second, which its export flags too. PpgDex excludes an interval
    it refuses, so its flag is zero by construction. */
export function uncutBeatBins(key, r, durSec) {
  const nn = r && r.nn;
  const conf = r && (key === 'ecg' ? r.nnConf : r.ppiConf);
  const flag = key === 'ecg' ? r && r.nnCorrected : nn && new Array(nn.length).fill(0);
  if (!nn || !nn.length || !(durSec > 0)) return null;
  if (![r.tt, conf, flag].every((a) => a && a.length === nn.length)) return null;
  const corrected = Array.from(flag);
  if (key === 'ecg') corrected[0] = 1;
  return beatBins({ tSec: Array.from(r.tt, (v) => +v.toFixed(3)), corrected, conf }, durSec);
}
