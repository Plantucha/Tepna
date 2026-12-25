#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * sladit-agreement.mjs — study "Sladit": GlucoDex against iglu, card by card, on one open CGM set.
 * ----------------------------------------------------------------------------
 * THE QUESTION (pre-statement §1): does GlucoDex give the same number as iglu for each card that both
 * compute, on the same open record? A record is one calendar day of one person.
 *
 * THE RULES ARE THE PRE-STATEMENT'S, AND THEY ARE CONSTANTS HERE. The floor of 202 readings, the margin
 * of each card, the minimum of 100 checked records and the line of 99 % were written before any file of
 * the set was opened. No flag changes one of them. A margin that a run can move is a number, not a test.
 *
 * WHAT ONE RUN DOES
 *   1. Reads each `Dexcom_NNN.csv` of `--src`. The unit comes from the header; a file with no unit is
 *      refused. A row with no stamp, or with an event type other than EGV, is counted and not read.
 *   2. Writes each calendar day of each person as its own two-column file. Both tools read that file.
 *   3. A day with 202 or more value cells is eligible. A shorter day is counted and not read.
 *   4. GlucoDex (`GLUDSP.glucoComputeResult`, the session object behind `GlucoDex.compute`) reads the
 *      day file. The cells that it kept go into a second file, in mg/dL.
 *   5. One R process with iglu reads the kept cells of each record (the status leg) and the raw day file
 *      (a description, no status). iglu is a separate program. No line of it is in this file: the R
 *      text below calls its exported functions and nothing else.
 *   6. Class A: one `tepna.verdict/1` object for each card. Class B: bias, limits of agreement and rank
 *      correlation, no status. The study gives NO status for the set of cards, so the object that this
 *      tool emits is UNKNOWN by design and carries the card objects in `result.cards`.
 *
 * WHAT IT REFUSES
 *   · a file with no unit in its header, or with no stamp or glucose column;
 *   · a source file whose SHA-256 is absent from the list of the publisher, or different from it;
 *   · an `--out` inside the repository (no file of the set goes into the tree);
 *   · a run with no `--prestatement` (its hash goes into the report);
 *   · an `--out` that already holds a `report.json`: the study has one read;
 *   · an R leg that died: each card is then NOT_RUN. A dead reference is not a difference of 0.
 * It writes no number in place of a "Low" or "High" cell, and none in place of an absent card.
 *
 * WHAT THE NUMBER OF GlucoDex IS: the card as GlucoDex gives it, with its rounding. The margin of a card
 * thus includes that rounding. This is a choice of the study, because the card is what a reader sees.
 *
 * THE FIVE SHARES are the five bands of the GlucoDex card: under 54, 54 to under 70, 70 to 180, over
 * 180 to 250, over 250. iglu gives the two lower shares and the two upper shares as cumulative figures,
 * so the tool takes each middle band as the difference of two iglu outputs.
 *
 * THE AREA CARDS LEFT THE STUDY (pre-statement §5): iglu 4.2.2 exports `auc`, which is the mean hourly
 * area under the whole trace. It has no function for the area below 70 or above 180.
 *
 * THE FORMAT OF THE SOURCE WAS NOT SEEN when this tool was written: no file of the set is open before
 * the stamp. The reader thus finds each column by its header and refuses when it cannot, and the
 * report counts each row that it did not read, by cause.
 *
 * WRITE-ROOT AND JUDGE-ROOT READING (brief WRITE-ROOT-ADOPTION §3 and §6.4): THIS TOOL WRITES NOTHING
 * UNDER A CHECKOUT AND JUDGES NO TREE. Each write goes to `--out`, which is refused inside the
 * repository, or to a temporary folder of the selftest. The one git child asks `git rev-parse HEAD` at
 * the tool root for the commit of the verdict. The file under test loads from that same root, and the
 * stamp carries its SHA-256. `tools/write-root-adoption.json` has the two rows under `exempt`.
 *
 * USAGE
 *   node tools/sladit-agreement.mjs --selftest [--rscript <Rscript>]   made-up records only
 *   node tools/sladit-agreement.mjs --verdict-sample                   the object alone
 *   node tools/sladit-agreement.mjs --stamp [--rscript <Rscript>]      the hashes that the stamp names
 *   node tools/sladit-agreement.mjs --src <dir> --out <dir> --rscript <Rscript> --prestatement <file>
 *        [--sha256 <list>]      default: <src>/SHA256SUMS.txt
 * Exit: 0 the run is complete · 1 a selftest assertion failed · 2 the tool could not look.
 * ════════════════════════════════════════════════════════════════════════════ */
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';

const SELF = 'tools/sladit-agreement.mjs';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const require = createRequire(import.meta.url);
const V = require(path.join(ROOT, 'verdict.js'));

/* ── the pre-stated constants ─────────────────────────────────────────────────────────────────── */
export const FLOOR = 202; // readings in a day, 70 % of 288 (pre-statement §3)
export const MIN_CHECKED = 100; // checked records under which a card is UNDERPOWERED (§4)
export const PASS_SHARE = 99; // per cent of the checked records inside the margin (§4)
export const FILES_UNDER_TEST = ['glucodex-dsp.js'];
const EPS = 1e-9; // a margin of 0.1 must hold 6.4 − 6.3, which is 0.10000000000000053 in binary

/* `abs` is in the unit of the card. `rel` is a share of the iglu figure; the larger of the two is the margin. */
export const CARDS_A = [
  { key: 'mean', label: 'Mean', unit: 'mg/dL', abs: 1, gd: (r) => r.mean, ref: (m) => m.mean },
  { key: 'sd', label: 'SD', unit: 'mg/dL', abs: 1, gd: (r) => r.sd, ref: (m) => m.sd },
  { key: 'cv', label: 'CV', unit: 'points', abs: 0.5, gd: (r) => r.cv, ref: (m) => m.cv },
  { key: 'gmi', label: 'GMI', unit: '%', abs: 0.1, gd: (r) => r.gmi, ref: (m) => m.gmi },
  { key: 'below54', label: 'Share under 54', unit: 'points', abs: 1, censored: true, gd: (r) => r.tir && r.tir.tbr2, ref: (m) => m.below_54 },
  { key: 'below70', label: 'Share 54 to under 70', unit: 'points', abs: 1, censored: true, gd: (r) => r.tir && r.tir.tbr1, ref: (m) => diff(m.below_70, m.below_54) },
  { key: 'inRange', label: 'Share 70 to 180', unit: 'points', abs: 1, censored: true, gd: (r) => r.tir && r.tir.tir, ref: (m) => m.in_range_70_180 },
  { key: 'above180', label: 'Share over 180 to 250', unit: 'points', abs: 1, censored: true, gd: (r) => r.tir && r.tir.tar1, ref: (m) => diff(m.above_180, m.above_250) },
  { key: 'above250', label: 'Share over 250', unit: 'points', abs: 1, censored: true, gd: (r) => r.tir && r.tir.tar2, ref: (m) => m.above_250 },
  { key: 'lbgi', label: 'LBGI', unit: 'units', abs: 0.1, rel: 0.05, gd: (r) => r.lbgi, ref: (m) => m.lbgi },
  { key: 'hbgi', label: 'HBGI', unit: 'units', abs: 0.1, rel: 0.05, gd: (r) => r.hbgi, ref: (m) => m.hbgi },
  { key: 'jIndex', label: 'J-index', unit: 'units', abs: 0.1, rel: 0.05, gd: (r) => r.jIndex, ref: (m) => m.j_index },
  { key: 'gri', label: 'GRI', unit: 'points', abs: 1, censored: true, gd: (r) => r.gri, ref: (m) => m.gri }
];
/* Class B: more than one published definition. A difference is a finding about the definition. */
export const CARDS_B = [
  { key: 'mage', label: 'MAGE', gd: (r) => r.mage, ref: (m) => m.mage },
  { key: 'conga1', label: 'CONGA 1 h', gd: (r) => r.conga1, ref: (m) => m.conga1 },
  { key: 'conga2', label: 'CONGA 2 h', gd: (r) => r.conga2, ref: (m) => m.conga2 },
  { key: 'conga4', label: 'CONGA 4 h', gd: (r) => r.conga4, ref: (m) => m.conga4 },
  { key: 'adrr', label: 'ADRR', gd: (r) => r.adrr, ref: (m) => m.adrr },
  { key: 'gvp', label: 'GVP', gd: (r) => r.gvp, ref: (m) => m.gvp },
  { key: 'mag', label: 'MAG', gd: (r) => r.magRate, ref: (m) => m.mag }
];
export const CARD_PERSON = { key: 'modd', label: 'MODD', gd: (r) => r.modd, ref: (m) => m.modd };
export const LEFT_THE_STUDY = [
  { cards: ['aucBelow70', 'aucAbove180'], reason: 'iglu 4.2.2 has no function for the area below 70 or above 180; its `auc` is the mean hourly area under the whole trace (pre-statement §5)' }
];

const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
function diff(a, b) {
  return num(a) == null || num(b) == null ? null : a - b;
}

/* ── the source reader ────────────────────────────────────────────────────────────────────────── */
export function splitCsvLine(line) {
  const out = [];
  let cur = '';
  let q = false;
  for (const ch of line) {
    if (ch === '"') q = !q;
    else if (ch === ',' && !q) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

const STAMP_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/;
const CENSORED_RE = /^(low|high)$/i;
const NUM_RE = /^-?\d+(?:\.\d+)?$/;

/**
 * readSource(text) → { ok, reason, unit, rows:[{ stamp, day, cell }], skipped:{…} }
 * The unit is read from the glucose header, never from the values. Stamps are read by regex.
 */
export function readSource(text) {
  const lines = String(text).split(/\r?\n/);
  const skipped = { noStamp: 0, notEgv: 0, noValue: 0, badStamp: 0, badValue: 0 };
  const fail = (reason) => ({ ok: false, reason, unit: null, rows: [], skipped });
  let h = 0;
  while (h < lines.length && !lines[h].trim()) h++;
  if (h >= lines.length) return fail('empty-file');
  const head = splitCsvLine(lines[h].replace(/^\uFEFF/, ''));
  const tsCol = head.findIndex((c) => /timestamp/i.test(c));
  const gCol = head.findIndex((c) => /glucose value/i.test(c));
  if (tsCol < 0) return fail('no-stamp-column');
  if (gCol < 0) return fail('no-glucose-column');
  const um = /\((mg\/dL|mmol\/L)\)/i.exec(head[gCol]);
  if (!um) return fail('no-unit-in-header');
  const unit = /^mg/i.test(um[1]) ? 'mg/dL' : 'mmol/L';
  const evCol = head.findIndex((c) => /^event type$/i.test(c));
  const rows = [];
  for (let i = h + 1; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    const c = splitCsvLine(lines[i]);
    const stamp = c[tsCol] || '';
    if (!stamp) {
      skipped.noStamp++;
      continue;
    }
    if (evCol >= 0 && !/^EGV$/i.test(c[evCol] || '')) {
      skipped.notEgv++;
      continue;
    }
    const m = STAMP_RE.exec(stamp);
    if (!m || +m[2] < 1 || +m[2] > 12 || +m[3] < 1 || +m[3] > 31 || +m[4] > 23 || +m[5] > 59) {
      skipped.badStamp++;
      continue;
    }
    const cell = c[gCol] || '';
    if (!cell) {
      skipped.noValue++;
      continue;
    }
    if (!CENSORED_RE.test(cell) && !NUM_RE.test(cell)) {
      skipped.badValue++;
      continue;
    }
    rows.push({ stamp: stamp.replace('T', ' '), day: `${m[1]}-${m[2]}-${m[3]}`, cell });
  }
  return { ok: true, reason: null, unit, rows, skipped };
}

/** The rows of one file, by calendar day, in file order. */
export function splitDays(rows) {
  const days = new Map();
  for (const r of rows) {
    if (!days.has(r.day)) days.set(r.day, []);
    days.get(r.day).push(r);
  }
  return days;
}

/** The one file that both tools read: the stamp and the value cell as the source wrote them. */
export function recordFileText(unit, rows) {
  return `Timestamp,Glucose Value (${unit})\n` + rows.map((r) => `${r.stamp},${r.cell}`).join('\n') + '\n';
}

export const isEligible = (nCells) => nCells >= FLOOR;
export const censoredCells = (rows) => rows.filter((r) => CENSORED_RE.test(r.cell)).length;

/** The readings that sit on a cut. null with a reason for a file in mmol/L: a cut in mg/dL is no member of that scale. */
export function atTheCuts(unit, rows) {
  if (unit !== 'mg/dL') return { counts: null, reason: 'unit-is-mmol' };
  const counts = { 54: 0, 70: 0, 180: 0, 250: 0 };
  for (const r of rows) if (NUM_RE.test(r.cell) && Object.hasOwn(counts, String(+r.cell))) counts[+r.cell]++;
  return { counts, reason: null };
}

/* ── the GlucoDex leg ─────────────────────────────────────────────────────────────────────────── */
let _gludsp = null;
function gludsp() {
  if (_gludsp) return _gludsp;
  const DexBuild = require(path.join(ROOT, 'tools/build-core.js'));
  const ctx = {
    console,
    Math,
    Date,
    JSON,
    isFinite,
    isNaN,
    parseFloat,
    parseInt,
    Number,
    String,
    Array,
    Object,
    Set,
    Map,
    Symbol,
    Float64Array,
    Float32Array,
    Uint8Array,
    Int32Array,
    RegExp,
    Error,
    Promise,
    ArrayBuffer,
    DataView
  };
  ctx.globalThis = ctx;
  ctx.window = ctx;
  ctx.self = ctx;
  vm.createContext(ctx);
  for (const f of FILES_UNDER_TEST) vm.runInContext(DexBuild.classicify(readFileSync(path.join(ROOT, f), 'utf8'), f), ctx, { filename: f });
  if (!ctx.GLUDSP || typeof ctx.GLUDSP.glucoComputeResult !== 'function') throw new Error('GLUDSP.glucoComputeResult is absent: ' + FILES_UNDER_TEST.join(', ') + ' did not load');
  _gludsp = ctx.GLUDSP;
  return _gludsp;
}

const p2 = (n) => String(n).padStart(2, '0');
/** Clock Contract §5: a floating `tMs` is read back with `getUTC*` only. */
export function fmtStamp(tMs) {
  const d = new Date(tMs);
  return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}:${p2(d.getUTCSeconds())}`;
}

/**
 * gdRecord(text) → the GlucoDex side of one record.
 * `kept` is each cell that entered the cards of GlucoDex: a measured cell, or a short gap that
 * GlucoDex bridged. A warm-up, a compression low, a long gap and a Low/High cell are not in it.
 */
export function gdRecord(text) {
  let r;
  try {
    r = gludsp().glucoComputeResult(text, {});
  } catch (e) {
    return { ok: false, reason: String((e && (e.reason || e.message)) || e), cards: null, kept: [], removed: null };
  }
  const s = r.series;
  const F = s.FLAG;
  const removed = { warmup: 0, compression: 0, longGap: 0, censoredLow: 0, censoredHigh: 0 };
  const kept = [];
  let bridged = 0;
  for (let i = 0; i < s.N; i++) {
    const f = s.gF[i];
    if (f === F.WARMUP) removed.warmup++;
    else if (f === F.COMPRESSION) removed.compression++;
    else if (f === F.GAP_LONG) removed.longGap++;
    else if (f === F.BELOW) removed.censoredLow++;
    else if (f === F.ABOVE) removed.censoredHigh++;
    else {
      if (f === F.GAP) bridged++;
      kept.push({ tMs: s.gT[i], v: s.gV[i] });
    }
  }
  const cards = {};
  for (const c of [...CARDS_A, ...CARDS_B, CARD_PERSON]) cards[c.key] = num(c.gd(r));
  return {
    ok: true,
    reason: null,
    cards,
    kept,
    removed,
    nCells: s.N,
    nKept: kept.length,
    nBridged: bridged,
    cadence: r.cadence,
    unit: r.unit,
    warmupMin: r.warmupMin,
    suspectOpenings: Array.isArray(r.warmupSuspect) ? r.warmupSuspect.length : null,
    absentReasons: r.absentReasons || {}
  };
}

export function keptFileText(kept) {
  return 'Timestamp,Glucose Value (mg/dL)\n' + kept.map((k) => `${fmtStamp(k.tMs)},${k.v}`).join('\n') + '\n';
}

/* ── the iglu leg: R text that calls the exported functions of iglu, and nothing of iglu itself ── */
export const R_SRC = String.raw`
args <- commandArgs(trailingOnly = TRUE)
manifest <- read.csv(args[1], stringsAsFactors = FALSE, colClasses = "character")
factor <- as.numeric(args[3])
suppressMessages(library(iglu))
out <- data.frame(record = character(), leg = character(), metric = character(), value = character(), error = character(), stringsAsFactors = FALSE)
add <- function(rec, leg, metric, value, error = "") {
  out[nrow(out) + 1, ] <<- list(rec, leg, metric, ifelse(is.na(value), "NA", format(value, digits = 15)), error)
}
pick <- function(x, col = NULL) {
  if (is.null(col)) col <- setdiff(names(x), "id")[1]
  if (!(col %in% names(x))) stop(paste0("column absent: ", col, " (have ", paste(names(x), collapse = " "), ")"))
  as.numeric(x[[col]][1])
}
one <- function(rec, leg, metric, f) {
  r <- tryCatch(list(v = suppressWarnings(suppressMessages(f())), e = ""), error = function(e) list(v = NA_real_, e = gsub("[\r\n,]+", " ", conditionMessage(e))))
  if (length(r$v) != 1 || !is.finite(r$v)) { if (r$e == "") r$e <- "not a finite number"; r$v <- NA_real_ }
  add(rec, leg, metric, r$v, r$e)
}
for (i in seq_len(nrow(manifest))) {
  rec <- manifest$record[i]; leg <- manifest$leg[i]
  d <- tryCatch(read.csv(manifest$path[i], check.names = FALSE, stringsAsFactors = FALSE, colClasses = "character"), error = function(e) NULL)
  if (is.null(d) || ncol(d) < 2) { add(rec, leg, "_read", NA_real_, "file not read"); next }
  unit <- names(d)[2]
  gl <- suppressWarnings(as.numeric(d[[2]]))
  tm <- as.POSIXct(d[[1]], tz = "UTC", format = "%Y-%m-%d %H:%M:%S")
  keep <- !is.na(gl) & !is.na(tm)
  if (grepl("mmol", unit, fixed = TRUE)) gl <- gl * factor else if (!grepl("mg/dL", unit, fixed = TRUE)) { add(rec, leg, "_read", NA_real_, "no unit in header"); next }
  x <- data.frame(id = rec, time = tm[keep], gl = gl[keep], stringsAsFactors = FALSE)
  add(rec, leg, "_n", nrow(x))
  if (nrow(x) < 2) next
  one(rec, leg, "mean", function() pick(mean_glu(x)))
  one(rec, leg, "sd", function() pick(sd_glu(x)))
  one(rec, leg, "cv", function() pick(cv_glu(x)))
  one(rec, leg, "gmi", function() pick(gmi(x)))
  below <- tryCatch(below_percent(x, targets_below = c(54, 70)), error = function(e) e)
  above <- tryCatch(above_percent(x, targets_above = c(180, 250)), error = function(e) e)
  one(rec, leg, "below_54", function() if (inherits(below, "error")) stop(below) else pick(below, "below_54"))
  one(rec, leg, "below_70", function() if (inherits(below, "error")) stop(below) else pick(below, "below_70"))
  one(rec, leg, "above_180", function() if (inherits(above, "error")) stop(above) else pick(above, "above_180"))
  one(rec, leg, "above_250", function() if (inherits(above, "error")) stop(above) else pick(above, "above_250"))
  one(rec, leg, "in_range_70_180", function() pick(in_range_percent(x, target_ranges = list(c(70, 180))), "in_range_70_180"))
  one(rec, leg, "lbgi", function() pick(lbgi(x)))
  one(rec, leg, "hbgi", function() pick(hbgi(x)))
  one(rec, leg, "j_index", function() pick(j_index(x)))
  one(rec, leg, "gri", function() pick(gri(x, tz = "UTC"), "GRI"))
  one(rec, leg, "mage", function() pick(mage(x)))
  one(rec, leg, "conga1", function() pick(conga(x, n = 1, tz = "UTC")))
  one(rec, leg, "conga2", function() pick(conga(x, n = 2, tz = "UTC")))
  one(rec, leg, "conga4", function() pick(conga(x, n = 4, tz = "UTC")))
  one(rec, leg, "adrr", function() pick(adrr(x)))
  one(rec, leg, "gvp", function() pick(gvp(x)))
  one(rec, leg, "mag", function() pick(mag(x, tz = "UTC")))
  one(rec, leg, "modd", function() pick(modd(x, tz = "UTC")))
}
write.csv(out, args[2], row.names = FALSE, quote = FALSE)
cat("SLADIT-R iglu", as.character(packageVersion("iglu")), "R", paste(R.version$major, R.version$minor, sep = "."), "\n")
`;

/** The table that the R leg wrote → { `${leg}|${record}`: { metric: number|null }, … } with the errors beside it. */
export function parseRefTable(text) {
  const ref = {};
  const errors = [];
  const lines = String(text)
    .split(/\r?\n/)
    .filter((l) => l.trim());
  for (const l of lines.slice(1)) {
    const [record, leg, metric, value, ...err] = l.split(',');
    const k = `${leg}|${record}`;
    if (!ref[k]) ref[k] = {};
    const v = value === 'NA' || value === '' ? null : Number(value);
    ref[k][metric] = num(v);
    const e = err.join(',').trim();
    if (e) errors.push({ record, leg, metric, error: e });
  }
  return { ref, errors };
}

/**
 * runR(rscript, manifestRows, dir) → { ok, reason, ref, errors, versions }
 * One R process for the run. A dead process is `ok: false`; the caller then gives each card NOT_RUN.
 */
export function runR(rscript, manifestRows, dir, factor) {
  const rFile = path.join(dir, 'sladit-iglu.R');
  const mFile = path.join(dir, 'manifest.csv');
  const oFile = path.join(dir, 'iglu-out.csv');
  writeFileSync(rFile, R_SRC);
  writeFileSync(mFile, 'record,leg,path\n' + manifestRows.map((m) => `${m.record},${m.leg},${m.path}`).join('\n') + '\n');
  rmSync(oFile, { force: true });
  const res = spawnSync(rscript, ['--vanilla', rFile, mFile, oFile, String(factor)], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const ver = /SLADIT-R iglu (\S+) R (\S+)/.exec(res.stdout || '');
  if (res.error || res.status !== 0 || !ver || !existsSync(oFile)) {
    const why = res.error
      ? String(res.error.message)
      : `Rscript exited ${res.status}: ${
          String(res.stderr || '')
            .trim()
            .split('\n')
            .slice(-1)[0] || 'no stderr'
        }`;
    return { ok: false, reason: why, ref: {}, errors: [], versions: null };
  }
  return { ok: true, reason: null, ...parseRefTable(readFileSync(oFile, 'utf8')), versions: { iglu: ver[1], R: ver[2] } };
}

/* ── the comparison ───────────────────────────────────────────────────────────────────────────── */
/** The margin of one card at one iglu figure: the absolute margin, or the relative one when it is larger. */
export function marginOf(card, refValue) {
  return card.rel ? Math.max(card.abs, card.rel * Math.abs(refValue)) : card.abs;
}
export function insideMargin(card, gdValue, refValue) {
  return Math.abs(gdValue - refValue) <= marginOf(card, refValue) + EPS;
}

function headCommit() {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}
function producedBy(commit) {
  return commit ? { tool: SELF, commit } : { tool: SELF, commit: null, commitReason: 'not run inside a git checkout' };
}
function checkedOrThrow(v) {
  const r = V.validate(v);
  if (!r.ok) throw new Error('sladit-agreement built an invalid verdict for ' + v.gate + ': ' + r.errors.join(' | '));
  return v;
}

/**
 * cardVerdict(card, records, ctx) → one tepna.verdict/1 for one class A card.
 * records: [{ id, person, eligible:true, refused:null|reason, censored:n, gd:{…}|null, ref:{…}|null }]
 * The population is the eligible days. Each excluded day carries one named reason.
 */
/** §4 by COUNTS, never by a rounded share: 395 of 399 is 98.997 %, and two decimals make it 99. */
export const reachesPassShare = (inside, checked) => checked > 0 && inside * 100 >= PASS_SHARE * checked;
/* The plain words of each cause of exclusion, for a reason that a reader takes alone. */
const EXCLUSION_WORDS = {
  'gd-refused': 'GlucoDex refused the record',
  'censored-cell': 'the record has a Low or High cell',
  'ref-not-run': 'iglu did not run on the record',
  'gd-card-absent': 'GlucoDex gave no value for this card',
  'ref-card-absent': 'iglu gave no value for this card'
};
/** The largest cause of exclusion with its count, or the statement that no record was excluded. */
export function largestExclusion(excluded) {
  const top = Object.entries(excluded).sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1))[0];
  return top ? `the largest cause of exclusion is ${top[0]} (${EXCLUSION_WORDS[top[0]] || top[0]}) on ${top[1]} record(s)` : 'no record was excluded';
}
export function cardVerdict(card, records, ctx) {
  const c = ctx || {};
  const excluded = {};
  const ex = (why) => {
    excluded[why] = (excluded[why] || 0) + 1;
  };
  const people = { eligible: new Set(), checked: new Set(), outside: {} };
  const worst = [];
  let checked = 0;
  let inside = 0;
  for (const rec of records) {
    people.eligible.add(rec.person);
    if (rec.refused) {
      ex('gd-refused');
      continue;
    }
    if (card.censored && rec.censored > 0) {
      ex('censored-cell');
      continue;
    }
    if (!rec.ref) {
      ex('ref-not-run');
      continue;
    }
    const a = num(rec.gd && rec.gd[card.key]);
    const b = num(card.ref(rec.ref));
    if (a == null) {
      ex('gd-card-absent');
      continue;
    }
    if (b == null) {
      ex('ref-card-absent');
      continue;
    }
    checked++;
    people.checked.add(rec.person);
    if (insideMargin(card, a, b)) inside++;
    else {
      people.outside[rec.person] = (people.outside[rec.person] || 0) + 1;
      worst.push({ record: rec.id, gd: a, ref: +b.toFixed(4), d: +(a - b).toFixed(4) });
    }
  }
  const eligible = records.length;
  const share = checked ? +((inside / checked) * 100).toFixed(2) : null;
  worst.sort((x, y) => Math.abs(y.d) - Math.abs(x.d));
  const outsidePeople = Object.keys(people.outside);
  const result = {
    shareInsideMargin: share,
    insideMargin: inside,
    margin: card.rel ? `${card.rel * 100} % of the iglu figure or ${card.abs} ${card.unit}, the larger` : `${card.abs} ${card.unit}`,
    days: { eligible, checked, excluded: eligible - checked, inside },
    people: { eligible: people.eligible.size, checked: people.checked.size, withADayOutside: outsidePeople.length },
    daysOutsideByPerson: people.outside,
    outsideOnOnePersonOnly: outsidePeople.length === 1,
    excludedByReason: excluded,
    largestDifferences: worst.slice(0, 10),
    /* §8: a day with a Low or High cell is not in a range share or in GRI, so these cards have no test at the extremes. */
    limit: card.censored ? 'no test at the extremes: each day with a Low or High cell is excluded from this card (pre-statement §8)' : null
  };
  const status = c.refDead ? 'NOT_RUN' : checked < MIN_CHECKED ? 'UNDERPOWERED' : reachesPassShare(inside, checked) ? 'PASS' : 'FAIL';
  const reason =
    status === 'NOT_RUN'
      ? 'the iglu leg did not run: ' + c.refDead
      : status === 'UNDERPOWERED'
        ? `the pre-stated minimum is ${MIN_CHECKED} checked records and this card has ${checked} of ${eligible} eligible; ${largestExclusion(excluded)}`
        : status === 'FAIL'
          ? `${inside} of ${checked} checked records are inside the margin, and the line of ${PASS_SHARE} % needs ${Math.ceil((PASS_SHARE * checked) / 100)}`
          : null;
  return checkedOrThrow(
    V.make({
      gate: 'sladit-agreement:' + card.key,
      status,
      scope: 'internal',
      population: { checked: status === 'NOT_RUN' ? 0 : checked, eligible, excluded: status === 'NOT_RUN' ? eligible : eligible - checked },
      criterion: { name: 'shareInsideMargin', threshold: PASS_SHARE, unit: '%', direction: 'gte' },
      result: status === 'NOT_RUN' ? null : result,
      evidence: [SELF, ...(c.evidence || [])],
      reason,
      producedBy: producedBy(c.commit),
      at: c.at
    })
  );
}

export function spearman(xs, ys) {
  const n = xs.length;
  if (n < 3) return null;
  const rank = (a) => {
    const o = a.map((v, i) => [v, i]).sort((p, q) => p[0] - q[0]);
    const r = new Array(n);
    for (let i = 0; i < n; ) {
      let j = i;
      while (j + 1 < n && o[j + 1][0] === o[i][0]) j++;
      for (let k = i; k <= j; k++) r[o[k][1]] = (i + j) / 2 + 1; // a tie run shares its mean rank
      i = j + 1;
    }
    return r;
  };
  const rx = rank(xs);
  const ry = rank(ys);
  const mx = rx.reduce((s, v) => s + v, 0) / n;
  const my = ry.reduce((s, v) => s + v, 0) / n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    sxy += (rx[i] - mx) * (ry[i] - my);
    sxx += (rx[i] - mx) ** 2;
    syy += (ry[i] - my) ** 2;
  }
  return sxx > 0 && syy > 0 ? +(sxy / Math.sqrt(sxx * syy)).toFixed(4) : null; // one constant side has no rank order
}

/** Class B: bias, limits of agreement and rank correlation over the pairs that both tools gave. No status. */
export function describePairs(card, records) {
  const xs = [];
  const ys = [];
  const people = new Set();
  let absent = 0;
  for (const rec of records) {
    const a = rec.refused || !rec.ref ? null : num(rec.gd && rec.gd[card.key]);
    const b = rec.refused || !rec.ref ? null : num(card.ref(rec.ref));
    if (a == null || b == null) {
      absent++;
      continue;
    }
    xs.push(a);
    ys.push(b);
    people.add(rec.person);
  }
  const n = xs.length;
  if (n < 2) return { card: card.key, n, people: people.size, records: records.length, absent, bias: null, sd: null, loa: null, spearman: null, over10pct: null, reason: 'under-2-pairs' };
  const d = xs.map((x, i) => x - ys[i]);
  const bias = d.reduce((s, v) => s + v, 0) / n;
  const sd = Math.sqrt(d.reduce((s, v) => s + (v - bias) ** 2, 0) / (n - 1));
  const over10 = xs.filter((x, i) => ys[i] !== 0 && Math.abs(x - ys[i]) / Math.abs(ys[i]) > 0.1).length;
  return {
    card: card.key,
    n,
    people: people.size,
    records: records.length,
    absent,
    bias: +bias.toFixed(4),
    sd: +sd.toFixed(4),
    loa: [+(bias - 1.96 * sd).toFixed(4), +(bias + 1.96 * sd).toFixed(4)],
    spearman: spearman(xs, ys),
    over10pct: over10,
    reason: null
  };
}

/**
 * studyVerdict(parts) → the ONE object of the tool. The pre-statement gives no status for the set of
 * cards (§4), so this object decides nothing: UNKNOWN, with each card object in `result.cards`.
 */
export function studyVerdict(p) {
  const cards = p.cards || [];
  const pairsChecked = cards.reduce((s, c) => s + (c.result ? c.result.days.checked : 0), 0);
  const pairsInside = cards.reduce((s, c) => s + (c.result ? c.result.days.inside : 0), 0);
  const eligible = p.eligibleDays || 0;
  const read = p.refDead ? 0 : p.readDays || 0;
  const none = read === 0;
  return checkedOrThrow(
    V.make({
      gate: 'sladit-agreement',
      status: none ? 'NOT_RUN' : 'UNKNOWN',
      scope: 'internal',
      population: { checked: read, eligible, excluded: eligible - read },
      criterion: { name: 'undeclared', threshold: null, thresholdReason: 'the pre-statement gives one status for each card and no status for the set of cards (§4)', unit: '', direction: 'gte' },
      result: none
        ? null
        : {
            byCard: Object.fromEntries(cards.map((c) => [c.gate.split(':')[1], c.population.checked + ' checked, ' + (c.result ? c.result.shareInsideMargin : null) + ' % inside'])),
            cards,
            pooledPairs: { checked: pairsChecked, inside: pairsInside, sharePct: pairsChecked ? +((pairsInside / pairsChecked) * 100).toFixed(2) : null, note: 'a description, not a status' },
            classB: p.classB || [],
            modd: p.modd || null,
            leftTheStudy: LEFT_THE_STUDY,
            counts: p.counts || null,
            stamp: p.stamp || null
          },
      evidence: [SELF, ...(p.evidence || [])],
      reason: none
        ? p.refDead
          ? 'the iglu leg did not run: ' + p.refDead
          : `no eligible day was read (${read} of ${eligible})`
        : 'the study gives no status for the set of cards: each card has its own object in result.cards, and the pooled share of pairs is a description (pre-statement §4)',
      producedBy: producedBy(p.commit),
      at: p.at
    })
  );
}

/* ── made-up records ──────────────────────────────────────────────────────────────────────────── */
/** A made-up day: `n` cells, `stepMin` apart, from 00:00. `valueAt(i)` gives the cell text. */
export function madeUpRows(day, n, stepMin, valueAt) {
  const rows = [];
  for (let i = 0; i < n; i++) {
    const m = i * stepMin;
    rows.push({ stamp: `${day} ${p2(Math.floor(m / 60))}:${p2(m % 60)}:00`, day, cell: String(valueAt(i)) });
  }
  return rows;
}
/* A slow made-up wave: no step is steep, so no cleaning rule of GlucoDex has a reason to remove a cell. */
const wave = (i, n) => Math.round(120 + 30 * Math.sin((2 * Math.PI * i) / n));
/** The same statistics by a second road: plain arithmetic over the values, written here and not taken from GlucoDex. */
export function plainStats(vals) {
  const n = vals.length;
  const mean = vals.reduce((s, v) => s + v, 0) / n;
  const sd = Math.sqrt(vals.reduce((s, v) => s + (v - mean) ** 2, 0) / (n - 1));
  const pct = (f) => (vals.filter(f).length / n) * 100;
  return {
    mean,
    sd,
    cv: (sd / mean) * 100,
    gmi: 3.31 + 0.02392 * mean,
    below_54: pct((v) => v < 54),
    below_70: pct((v) => v < 70),
    in_range_70_180: pct((v) => v >= 70 && v <= 180),
    above_180: pct((v) => v > 180),
    above_250: pct((v) => v > 250),
    j_index: 0.001 * (mean + sd) ** 2
  };
}

function verdictSample() {
  const at = '2026-12-25T00:00:00Z';
  const recs = [];
  for (let i = 0; i < 120; i++) recs.push({ id: `p${i % 4}_d${i}`, person: 'p' + (i % 4), refused: null, censored: 0, gd: { mean: 120 }, ref: { mean: 120.2 } });
  const card = cardVerdict(CARDS_A[0], recs, { commit: null, at, evidence: ['<made-up>'] });
  return studyVerdict({ cards: [card], eligibleDays: 120, readDays: 120, commit: null, at, evidence: ['<made-up>'] });
}

/* ── selftest: made-up records only ───────────────────────────────────────────────────────────── */
function selftest(rscript) {
  let ran = 0;
  let bad = 0;
  const ok = (name, cond, detail) => {
    ran++;
    if (!cond) bad++;
    console.log(`${cond ? '✓' : '✗'} ${name}${!cond && detail !== undefined ? '  — ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : ''}`);
  };
  const near = (a, b, tol) => typeof a === 'number' && Math.abs(a - b) <= tol;

  /* 1 · the source reader, on a made-up file in the layout of a Dexcom export */
  const head = 'Index,Timestamp (YYYY-MM-DDThh:mm:ss),Event Type,Event Subtype,Patient Info,Device Info,Source Device ID,Glucose Value (mg/dL),Insulin Value (u)';
  const src = [
    head,
    '1,,FirstName,,Made,,,,',
    '2,,Device,,,G6,,,',
    '3,2031-01-05T23:50:00,EGV,,,,ab,101,',
    '4,2031-01-05T23:55:00,EGV,,,,ab,Low,',
    '5,2031-01-06T00:00:00,EGV,,,,ab,High,',
    '6,2031-01-06T00:05:00,Calibration,,,,ab,99,',
    '7,2031-01-06T00:10:00,EGV,,,,ab,,',
    '8,2031-13-06T00:15:00,EGV,,,,ab,100,',
    '9,2031-01-06T00:20:00,EGV,,,,ab,abc,',
    '10,2031-01-06T00:25:00,EGV,,,,ab,140,'
  ].join('\r\n');
  const s1 = readSource(src);
  ok('the reader finds the unit in the header', s1.ok && s1.unit === 'mg/dL', s1);
  ok('it keeps each EGV row with a stamp and a value cell', s1.rows.length === 4 && s1.rows[0].cell === '101' && s1.rows[0].stamp === '2031-01-05 23:50:00', s1.rows);
  ok(
    'it counts each row that it did not read, by cause',
    s1.skipped.noStamp === 2 && s1.skipped.notEgv === 1 && s1.skipped.noValue === 1 && s1.skipped.badStamp === 1 && s1.skipped.badValue === 1,
    s1.skipped
  );
  ok('a Low cell and a High cell stay as text, with no number in their place', s1.rows[1].cell === 'Low' && s1.rows[2].cell === 'High');
  ok('a file with no unit in its header is refused', readSource(head.replace(' (mg/dL)', '') + '\n3,2031-01-05T23:50:00,EGV,,,,ab,101,').reason === 'no-unit-in-header');
  ok('a file with no glucose column is refused', readSource('Timestamp,Value (mg/dL)\n2031-01-05T23:50:00,101').reason === 'no-glucose-column');
  ok('a file with no stamp column is refused', readSource('When,Glucose Value (mg/dL)\n2031-01-05T23:50:00,101').reason === 'no-stamp-column');
  ok('an empty file is refused', readSource('\n\n').reason === 'empty-file');
  ok('a header in mmol/L gives that unit', readSource('Timestamp,Glucose Value (mmol/L)\n2031-01-05 23:50:00,5.6').unit === 'mmol/L');
  const days = splitDays(s1.rows);
  ok('the day comes from the stamp of the file itself', days.size === 2 && days.get('2031-01-05').length === 2 && days.get('2031-01-06').length === 2, [...days.keys()]);
  ok(
    'the record file holds the stamp and the cell as the source wrote them',
    recordFileText('mg/dL', days.get('2031-01-05')) === 'Timestamp,Glucose Value (mg/dL)\n2031-01-05 23:50:00,101\n2031-01-05 23:55:00,Low\n'
  );
  ok('a day of 202 cells is eligible and a day of 201 is not', isEligible(FLOOR) && !isEligible(FLOOR - 1) && FLOOR === 202);
  ok('the floor is 70 % of 288, rounded up', Math.ceil(0.7 * 288) === FLOOR);
  ok('a censored cell counts as a reading of the day and as a censored cell', censoredCells(s1.rows) === 2);
  const cuts = atTheCuts(
    'mg/dL',
    madeUpRows('2031-01-07', 6, 5, (i) => [54, 70, 70, 180, 250, 100][i])
  );
  ok('the readings on a cut are counted', cuts.counts[54] === 1 && cuts.counts[70] === 2 && cuts.counts[180] === 1 && cuts.counts[250] === 1, cuts);
  ok('a file in mmol/L gives null for that count, with the reason', atTheCuts('mmol/L', []).counts === null && atTheCuts('mmol/L', []).reason === 'unit-is-mmol');

  /* 2 · GlucoDex on a made-up day of 5 min in mg/dL, against plain arithmetic by a second road */
  const N5 = 288;
  const rows5 = madeUpRows('2031-02-01', N5, 5, (i) => wave(i, N5));
  const g5 = gdRecord(recordFileText('mg/dL', rows5));
  const want5 = plainStats(rows5.map((r) => +r.cell));
  ok('GlucoDex reads the made-up day of 5 min', g5.ok && g5.cadence === 5 && g5.unit === 'mg/dL', g5.reason || { cadence: g5.cadence, unit: g5.unit });
  ok('it keeps each of the 288 cells, and bridges none', g5.nKept === N5 && g5.nBridged === 0 && g5.removed.warmup === 0 && g5.removed.compression === 0, { nKept: g5.nKept, removed: g5.removed });
  ok(
    'mean, SD, CV and GMI are the plain figures, inside the margin of each card',
    g5.ok &&
      ['mean', 'sd', 'cv', 'gmi'].every((k) =>
        insideMargin(
          CARDS_A.find((c) => c.key === k),
          g5.cards[k],
          want5[k]
        )
      ),
    { gd: g5.cards, want: want5 }
  );
  ok('the mean of the made-up wave is 120 mg/dL', g5.ok && g5.cards.mean === 120, g5.cards);
  ok(
    'each cell is in range: the five shares are 0, 0, 100, 0, 0',
    g5.ok && g5.cards.below54 === 0 && g5.cards.below70 === 0 && g5.cards.inRange === 100 && g5.cards.above180 === 0 && g5.cards.above250 === 0,
    g5.cards
  );
  ok('GRI is 0 on a day with each cell in range', g5.ok && g5.cards.gri === 0, g5.cards);
  ok(
    'the J-index is the plain figure inside its margin',
    g5.ok &&
      insideMargin(
        CARDS_A.find((c) => c.key === 'jIndex'),
        g5.cards.jIndex,
        want5.j_index
      ),
    [g5.cards.jIndex, want5.j_index]
  );
  const kf = keptFileText(g5.kept);
  ok(
    'the kept file gives each stamp and value back',
    kf.split('\n').length === N5 + 2 && kf.split('\n')[1] === '2031-02-01 00:00:00,120' && kf.split('\n')[N5] === '2031-02-01 23:55:00,' + wave(N5 - 1, N5),
    kf.split('\n').slice(0, 3)
  );
  ok('a stamp is read back with no zone shift', fmtStamp(Date.UTC(2031, 1, 1, 23, 55, 0)) === '2031-02-01 23:55:00');

  /* 3 · edges of the cuts (pre-statement §6): 70 and 180 are in range. Six flat blocks of four hours. */
  const EDGE = [50, 69, 70, 180, 181, 260];
  const gE = gdRecord(
    recordFileText(
      'mg/dL',
      madeUpRows('2031-02-02', 288, 5, (i) => EDGE[Math.floor(i / 48)])
    )
  );
  const sixth = 16.7;
  ok(
    'a reading of 70 or of 180 is in range; 69 is in the band under 70 and 181 in the band over 180',
    gE.ok && gE.nKept === 288 && gE.cards.inRange === 33.3 && gE.cards.below54 === sixth && gE.cards.below70 === sixth && gE.cards.above180 === sixth && gE.cards.above250 === sixth,
    gE.ok ? { nKept: gE.nKept, removed: gE.removed, cards: gE.cards } : gE.reason
  );
  const cB70 = CARDS_A.find((c) => c.key === 'below70');
  const cA180 = CARDS_A.find((c) => c.key === 'above180');
  ok(
    'a middle band is the difference of two cumulative iglu shares',
    near(cB70.ref({ below_70: 33.3, below_54: 16.7 }), 16.6, 1e-9) && near(cA180.ref({ above_180: 33.3, above_250: 16.7 }), 16.6, 1e-9)
  );
  ok('a band with one absent iglu share is null, never the other share', cB70.ref({ below_70: 33.3, below_54: null }) === null && cA180.ref({ above_180: null, above_250: 1 }) === null);

  /* 4 · a cadence of 15 min: no real file of the study tests it */
  const N15 = 96;
  const rows15 = madeUpRows('2031-02-03', N15, 15, (i) => wave(i, N15));
  const g15 = gdRecord(recordFileText('mg/dL', rows15));
  const want15 = plainStats(rows15.map((r) => +r.cell));
  ok('GlucoDex reads the cadence of 15 min from the made-up file', g15.ok && g15.cadence === 15, g15.reason || g15.cadence);
  ok('at 15 min it keeps each of the 96 cells', g15.ok && g15.nKept === N15, { nKept: g15.nKept, removed: g15.removed });
  ok(
    'at 15 min the mean is 120 and SD, CV, GMI are the plain figures',
    g15.ok &&
      g15.cards.mean === 120 &&
      ['sd', 'cv', 'gmi'].every((k) =>
        insideMargin(
          CARDS_A.find((c) => c.key === k),
          g15.cards[k],
          want15[k]
        )
      ),
    { gd: g15.cards, want: want15 }
  );
  ok('a full day of 15 min has 96 cells, so the floor of 202 does not admit it', !isEligible(rows15.length));

  /* 5 · a file in mmol/L: no real file of the study tests it */
  const G = gludsp();
  const mmol = (i) => (wave(i, N5) / 18).toFixed(1); // made-up cells, one decimal place
  const rowsM = madeUpRows('2031-02-04', N5, 5, mmol);
  const gM = gdRecord(recordFileText('mmol/L', rowsM));
  const wantM = plainStats(rowsM.map((r) => +r.cell * G.MGDL_PER_MMOL));
  ok('GlucoDex reads the unit mmol/L of the made-up file', gM.ok && gM.unit === 'mmol/L', gM.reason || gM.unit);
  ok('its kept cells are in mg/dL: the first is 6.7 mmol/L times the factor of GlucoDex', gM.ok && near(gM.kept[0].v, 6.7 * G.MGDL_PER_MMOL, 1e-6), gM.ok && gM.kept[0]);
  ok(
    'in mmol/L the mean, SD, CV and GMI are the plain figures in mg/dL',
    gM.ok &&
      ['mean', 'sd', 'cv', 'gmi'].every((k) =>
        insideMargin(
          CARDS_A.find((c) => c.key === k),
          gM.cards[k],
          wantM[k]
        )
      ),
    { gd: gM.cards, want: wantM }
  );
  ok('the factor of GlucoDex is 18.018', G.MGDL_PER_MMOL === 18.018);

  /* 6 · Low and High cells: no real file of the study tests them */
  const cens = (i) => (i >= 100 && i < 110 ? 'Low' : i >= 200 && i < 205 ? 'High' : wave(i, N5));
  const rowsC = madeUpRows('2031-02-05', N5, 5, cens);
  const gC = gdRecord(recordFileText('mg/dL', rowsC));
  ok('GlucoDex reads the made-up day with 10 Low and 5 High cells', gC.ok, gC.reason);
  ok(
    'the censored cells are not among the kept cells',
    gC.ok && gC.removed.censoredLow === 10 && gC.removed.censoredHigh === 5 && gC.nKept === N5 - 15,
    gC.ok && { removed: gC.removed, nKept: gC.nKept }
  );
  ok('GlucoDex counts them in the shares: 10 of 288 under 54 is 3.5 and 5 of 288 over 250 is 1.7', gC.ok && gC.cards.below54 === 3.5 && gC.cards.above250 === 1.7, gC.cards);
  ok('the tool counts 15 censored cells in that record', censoredCells(rowsC) === 15);

  /* 7 · the margin and the status of a card */
  const cMean = CARDS_A.find((c) => c.key === 'mean');
  const cL = CARDS_A.find((c) => c.key === 'lbgi');
  ok('a difference equal to the margin is inside it', insideMargin(cMean, 121, 120));
  ok(
    '6.4 against 6.3 is inside the margin of 0.1, though the binary difference is over 0.1',
    6.4 - 6.3 > 0.1 &&
      insideMargin(
        CARDS_A.find((c) => c.key === 'gmi'),
        6.4,
        6.3
      )
  );
  ok('a difference over the margin is outside it', !insideMargin(cMean, 121.01, 120));
  ok(
    'the larger of 5 % and 0.1 units is the margin',
    marginOf(cL, 1) === 0.1 && near(marginOf(cL, 10), 0.5, 1e-12) && insideMargin(cL, 10.5, 10) && !insideMargin(cL, 10.6, 10) && insideMargin(cL, 0.1, 0) && !insideMargin(cL, 0.2, 0)
  );
  ok('each class A card of the pre-statement is here, 13 in all', CARDS_A.length === 13 && CARDS_A.filter((c) => c.censored).length === 6);
  const AT = '2031-03-01T00:00:00Z';
  const mk = (n, nOut, extra) => {
    const a = [];
    for (let i = 0; i < n; i++)
      a.push({ id: `p${i % 16}_d${i}`, person: 'p' + (i % 16), refused: null, censored: 0, gd: { mean: 120, below54: 0 }, ref: { mean: i < nOut ? 125 : 120.4, below_54: 0 } });
    return a.concat(extra || []);
  };
  const ctx = { commit: null, at: AT, evidence: ['<made-up>'] };
  const vPass = cardVerdict(cMean, mk(100, 1), ctx);
  ok('99 of 100 checked records inside the margin is PASS', vPass.status === 'PASS' && vPass.result.shareInsideMargin === 99 && vPass.reason === null, vPass);
  const vFail = cardVerdict(cMean, mk(100, 2), ctx);
  ok('98 of 100 is FAIL, with the count in the reason', vFail.status === 'FAIL' && /98 of 100/.test(vFail.reason), vFail.reason);
  const vUnder = cardVerdict(cMean, mk(99, 0), ctx);
  ok('99 checked records is UNDERPOWERED, with no PASS', vUnder.status === 'UNDERPOWERED' && /100 checked records and this card has 99/.test(vUnder.reason), vUnder.reason);
  const vRound = cardVerdict(cMean, mk(399, 4), ctx);
  ok(
    '395 of 399 is 98.997 %: FAIL by the counts, where two decimals read 99',
    vRound.status === 'FAIL' && vRound.result.shareInsideMargin === 99 && /395 of 399/.test(vRound.reason) && /needs 396/.test(vRound.reason),
    vRound.reason
  );
  ok('296 of 299 is FAIL and 297 of 300 is PASS', cardVerdict(cMean, mk(299, 3), ctx).status === 'FAIL' && cardVerdict(cMean, mk(300, 3), ctx).status === 'PASS');
  ok(
    'the line by counts: 99 of 100 and 396 of 400 reach it, 395 of 399 and 0 of 0 do not',
    reachesPassShare(99, 100) && reachesPassShare(396, 400) && !reachesPassShare(395, 399) && !reachesPassShare(0, 0)
  );
  const noRef = [];
  for (let i = 0; i < 140; i++) noRef.push({ id: 'n' + i, person: 'p' + (i % 16), refused: null, censored: 0, gd: { mean: 120 }, ref: { mean: null } });
  const vNoRef = cardVerdict(cMean, mk(60, 0, noRef), ctx);
  ok(
    'iglu gives no value on 140 days: UNDERPOWERED, and the reason names iglu and the count',
    vNoRef.status === 'UNDERPOWERED' && vNoRef.population.checked === 60 && /ref-card-absent \(iglu gave no value for this card\) on 140 record/.test(vNoRef.reason),
    vNoRef.reason
  );
  ok('with no excluded record the UNDERPOWERED reason says so', /no record was excluded/.test(vUnder.reason), vUnder.reason);
  ok(
    'the largest cause wins, and a tie goes to the first name',
    /^the largest cause of exclusion is censored-cell .* on 3 record/.test(largestExclusion({ 'gd-refused': 2, 'censored-cell': 3 })) &&
      /is censored-cell /.test(largestExclusion({ 'gd-refused': 2, 'censored-cell': 2 }))
  );
  {
    const dir = mkdtempSync(path.join(tmpdir(), 'sladit-oneread-'));
    try {
      const before = holdsAReport(dir);
      writeFileSync(path.join(dir, 'report.json'), '{}');
      ok('a folder with a report.json is known, and an empty folder is not', before === false && holdsAReport(dir) === true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  /* The eight days of the cuts (Tern, board 25565): 252 cells of 100 mg/dL and 36 cells of one value. The share of
     36 cells is small on purpose: with half of the cells under 54 the GRI is 100 on both sides and hides the sign. */
  const CUT_DAYS = [
    [53, 'below54', 37.5],
    [54, 'below70', 30],
    [69, 'below70', 30],
    [70, 'inRange', 0],
    [180, 'inRange', 0],
    [181, 'above180', 10],
    [250, 'above180', 10],
    [251, 'above250', 20]
  ].map(([value, band, gri]) => {
    const rows = madeUpRows('2031-02-09', 288, 5, (i) => (i >= 126 && i < 162 ? value : 100));
    return { value, band, gri, rows, g: gdRecord(recordFileText('mg/dL', rows)) };
  });
  const SHARE_KEYS = ['below54', 'below70', 'inRange', 'above180', 'above250'];
  const wantShare = (d, k) => (d.band === 'inRange' ? (k === 'inRange' ? 100 : 0) : k === d.band ? 12.5 : k === 'inRange' ? 87.5 : 0);
  ok(
    'on each of the eight days of the cuts GlucoDex keeps 288 cells',
    CUT_DAYS.every((d) => !d.g.refused && d.g.kept.length === 288),
    CUT_DAYS.map((d) => [d.value, d.g.refused, d.g.kept && d.g.kept.length])
  );
  ok(
    'GlucoDex puts 53 under 54, 54 and 69 in the low band, 70 and 180 in range, 181 and 250 in the high band, 251 over 250',
    CUT_DAYS.every((d) => SHARE_KEYS.every((k) => d.g.cards[k] === wantShare(d, k))),
    CUT_DAYS.map((d) => [d.value, SHARE_KEYS.map((k) => d.g.cards[k])])
  );
  ok(
    'the GRI of GlucoDex on the eight days is 37.5, 30, 30, 0, 0, 10, 10, 20',
    CUT_DAYS.every((d) => d.g.cards.gri === d.gri),
    CUT_DAYS.map((d) => [d.value, d.g.cards.gri])
  );
  const extra = [
    { id: 'x_refused', person: 'p0', refused: 'Too few analyzable readings', censored: 0, gd: null, ref: null },
    { id: 'x_censored', person: 'p1', refused: null, censored: 3, gd: { mean: 120, below54: 1 }, ref: { mean: 120, below_54: 0 } },
    { id: 'x_gdnull', person: 'p2', refused: null, censored: 0, gd: { mean: null, below54: null }, ref: { mean: 120, below_54: 0 } },
    { id: 'x_refnull', person: 'p3', refused: null, censored: 0, gd: { mean: 120, below54: 0 }, ref: { mean: null, below_54: null } },
    { id: 'x_noref', person: 'p4', refused: null, censored: 0, gd: { mean: 120, below54: 0 }, ref: null }
  ];
  const vMix = cardVerdict(cMean, mk(100, 0, extra), ctx);
  ok(
    'checked plus excluded is eligible, and each excluded day has one named reason',
    vMix.population.checked === 101 &&
      vMix.population.excluded === 4 &&
      vMix.population.eligible === 105 &&
      vMix.result.excludedByReason['gd-refused'] === 1 &&
      vMix.result.excludedByReason['gd-card-absent'] === 1 &&
      vMix.result.excludedByReason['ref-card-absent'] === 1 &&
      vMix.result.excludedByReason['ref-not-run'] === 1,
    vMix.result.excludedByReason
  );
  ok('a censored record stays in the mean card', !('censored-cell' in vMix.result.excludedByReason));
  const vShare = cardVerdict(
    CARDS_A.find((c) => c.key === 'below54'),
    mk(100, 0, extra),
    ctx
  );
  ok(
    'a censored record leaves a range share with the reason censored-cell',
    vShare.result.excludedByReason['censored-cell'] === 1 && vShare.population.checked === 100 && /no test at the extremes/.test(vShare.result.limit),
    vShare.result.excludedByReason
  );
  ok(
    'the card object gives days and people side by side',
    vPass.result.days.checked === 100 && vPass.result.people.checked === 16 && vPass.result.people.withADayOutside === 1 && vPass.result.outsideOnOnePersonOnly === true,
    vPass.result.people
  );
  ok('two days outside on two people is not a one-person failure', vFail.result.outsideOnOnePersonOnly === false && vFail.result.people.withADayOutside === 2);
  ok(
    'each card object is valid under verdict.js',
    [vPass, vFail, vUnder, vMix, vShare].every((v) => V.validate(v).ok)
  );
  const vDead = cardVerdict(cMean, mk(100, 0), { ...ctx, refDead: 'Rscript exited 1: made-up' });
  ok('a dead iglu leg gives NOT_RUN, never a PASS', vDead.status === 'NOT_RUN' && vDead.result === null && vDead.population.checked === 0 && V.validate(vDead).ok, vDead);
  let threw = null;
  try {
    checkedOrThrow({ ...vPass, status: 'PASS', population: { checked: 0, eligible: 0, excluded: 0 } });
  } catch (e) {
    threw = e.message;
  }
  ok('an invalid object stops the tool', /invalid verdict/.test(String(threw)), threw);

  /* 8 · class B: a description */
  const pairs = [1, 2, 3, 4, 5].map((x, i) => ({ id: 'r' + i, person: 'p' + (i % 2), refused: null, censored: 0, gd: { mage: x + 1 }, ref: { mage: x } }));
  const dB = describePairs(CARDS_B[0], pairs);
  ok('a constant offset of 1 gives bias 1, SD 0 and rank correlation 1', dB.bias === 1 && dB.sd === 0 && dB.loa[0] === 1 && dB.loa[1] === 1 && dB.spearman === 1 && dB.n === 5 && dB.people === 2, dB);
  ok('it counts the records over 10 %: 1 to 5 against 2 to 6 has 5', dB.over10pct === 5);
  ok('a reversed order gives rank correlation −1', spearman([1, 2, 3, 4], [9, 7, 5, 1]) === -1);
  ok('a tie run shares its mean rank', spearman([1, 2, 2, 3], [1, 2, 2, 3]) === 1 && spearman([1, 1, 2, 2], [1, 2, 1, 2]) === 0);
  ok('one constant side has no rank order: null', spearman([1, 1, 1], [1, 2, 3]) === null);
  ok('a class B card has no status field', !('status' in dB));
  const dNone = describePairs(CARDS_B[0], [{ id: 'a', person: 'p', refused: 'x', censored: 0, gd: null, ref: null }]);
  ok('under two pairs the figures are null, with the reason', dNone.bias === null && dNone.reason === 'under-2-pairs' && dNone.absent === 1);

  /* 9 · the reference table and the study object */
  const tab = parseRefTable('record,leg,metric,value,error\nA,kept,mean,120.5,\nA,kept,gri,NA,column absent: GRI (have id x)\nA,raw,mean,119,\n');
  ok('the table of the R leg is read by leg and record', tab.ref['kept|A'].mean === 120.5 && tab.ref['raw|A'].mean === 119);
  ok('an NA is null, and its error rides beside it', tab.ref['kept|A'].gri === null && tab.errors.length === 1 && /column absent/.test(tab.errors[0].error), tab.errors);
  const sv = studyVerdict({ cards: [vPass, vFail], eligibleDays: 100, readDays: 100, commit: null, at: AT });
  ok(
    'the study object decides nothing: UNKNOWN, with each card object inside',
    sv.status === 'UNKNOWN' && sv.result.cards.length === 2 && sv.criterion.threshold === null && V.validate(sv).ok,
    sv.status
  );
  ok('the pooled share of pairs is a description: 197 of 200', sv.result.pooledPairs.checked === 200 && sv.result.pooledPairs.inside === 197 && sv.result.pooledPairs.sharePct === 98.5);
  ok('the area cards are named as cards that left the study', sv.result.leftTheStudy[0].cards.join() === 'aucBelow70,aucAbove180');
  const svDead = studyVerdict({ cards: [vDead], eligibleDays: 100, readDays: 100, refDead: 'made-up', commit: null, at: AT });
  ok('with a dead iglu leg the study object is NOT_RUN', svDead.status === 'NOT_RUN' && svDead.result === null && V.validate(svDead).ok);
  ok('the sample object is valid and UNKNOWN', V.validate(verdictSample()).ok && verdictSample().status === 'UNKNOWN');
  ok('an out folder inside the repository is refused', outsideRepo(path.join(ROOT, 'uploads', 'x')) === false && outsideRepo(tmpdir()) === true);
  ok(
    'the R text names no cut other than the four of the pre-statement',
    /targets_below = c\(54, 70\)/.test(R_SRC) && /targets_above = c\(180, 250\)/.test(R_SRC) && /list\(c\(70, 180\)\)/.test(R_SRC)
  );
  const sums = parseSha256List('ab12  001/Dexcom_001.csv\ncd34 *./002/Dexcom_002.csv\n');
  ok('the list of the publisher is read by file name', sums.get('Dexcom_001.csv') === 'ab12' && sums.get('Dexcom_002.csv') === 'cd34');

  /* 10 · the iglu leg on the made-up records, when an Rscript is given */
  let rNote = 'the iglu leg was NOT examined: no --rscript was given';
  if (rscript) {
    const dir = mkdtempSync(path.join(tmpdir(), 'sladit-selftest-'));
    try {
      const put = (name, text) => {
        const f = path.join(dir, name);
        writeFileSync(f, text);
        return f;
      };
      const manifest = [
        { record: 'd5', leg: 'kept', path: put('d5.kept.csv', keptFileText(g5.kept)) },
        { record: 'd5', leg: 'raw', path: put('d5.raw.csv', recordFileText('mg/dL', rows5)) },
        { record: 'edge', leg: 'kept', path: put('edge.kept.csv', keptFileText(gE.kept)) },
        { record: 'd15', leg: 'kept', path: put('d15.kept.csv', keptFileText(g15.kept)) },
        { record: 'mmol', leg: 'kept', path: put('mmol.kept.csv', keptFileText(gM.kept)) },
        { record: 'mmol', leg: 'raw', path: put('mmol.raw.csv', recordFileText('mmol/L', rowsM)) },
        { record: 'cens', leg: 'kept', path: put('cens.kept.csv', keptFileText(gC.kept)) },
        { record: 'cens', leg: 'raw', path: put('cens.raw.csv', recordFileText('mg/dL', rowsC)) },
        ...CUT_DAYS.map((d) => ({ record: 'cut' + d.value, leg: 'kept', path: put(`cut${d.value}.kept.csv`, keptFileText(d.g.kept)) }))
      ];
      const rr = runR(rscript, manifest, dir, G.MGDL_PER_MMOL);
      ok('the R leg runs and names its versions', rr.ok && !!rr.versions, rr.reason);
      if (rr.ok) {
        const k5 = rr.ref['kept|d5'];
        const metrics = ['mean', 'sd', 'cv', 'gmi', 'below_54', 'below_70', 'above_180', 'above_250', 'in_range_70_180', 'lbgi', 'hbgi', 'j_index', 'gri'];
        ok(
          'iglu gives a number for each class A quantity on the made-up day',
          metrics.every((m) => num(k5[m]) != null),
          { k5, errors: rr.errors.filter((e) => e.record === 'd5') }
        );
        ok('iglu read 288 cells of the kept file and of the raw file', k5._n === 288 && rr.ref['raw|d5']._n === 288);
        ok('iglu gives the plain mean and SD', near(k5.mean, want5.mean, 1e-6) && near(k5.sd, want5.sd, 1e-6), [k5.mean, want5.mean, k5.sd, want5.sd]);
        ok(
          'each class A card of GlucoDex is inside its margin of iglu on the made-up day',
          CARDS_A.every((c) => num(c.ref(k5)) != null && insideMargin(c, g5.cards[c.key], c.ref(k5))),
          CARDS_A.map((c) => [c.key, g5.cards[c.key], c.ref(k5)])
        );
        const kE = rr.ref['kept|edge'];
        ok(
          'iglu puts 70 and 180 in range, and gives the two outer shares as cumulative figures',
          near(kE.in_range_70_180, 100 / 3, 1e-6) && near(kE.below_70, 100 / 3, 1e-6) && near(kE.below_54, 100 / 6, 1e-6) && near(kE.above_180, 100 / 3, 1e-6) && near(kE.above_250, 100 / 6, 1e-6),
          kE
        );
        ok(
          'on the day of the edges each class A card is inside its margin',
          CARDS_A.every((c) => num(c.ref(kE)) != null && insideMargin(c, gE.cards[c.key], c.ref(kE))),
          CARDS_A.map((c) => [c.key, gE.cards[c.key], c.ref(kE)])
        );
        ok(
          'at 15 min each class A card is inside its margin',
          CARDS_A.every((c) => insideMargin(c, g15.cards[c.key], c.ref(rr.ref['kept|d15']))),
          CARDS_A.map((c) => [c.key, g15.cards[c.key], c.ref(rr.ref['kept|d15'])])
        );
        ok(
          'in mmol/L the raw leg of iglu, with the factor, gives the mean of the kept leg',
          near(rr.ref['raw|mmol'].mean, rr.ref['kept|mmol'].mean, 1e-6) && near(rr.ref['kept|mmol'].mean, wantM.mean, 1e-6),
          [rr.ref['raw|mmol'].mean, rr.ref['kept|mmol'].mean, wantM.mean]
        );
        ok('iglu omits a Low or High cell: it reads 273 cells of the raw day', rr.ref['raw|cens']._n === 273 && rr.ref['kept|cens']._n === 273, [rr.ref['raw|cens']._n, rr.ref['kept|cens']._n]);
        ok('so iglu gives 0 under 54 where GlucoDex gives 3.5: the reason for the censored-cell rule', rr.ref['kept|cens'].below_54 === 0 && gC.cards.below54 === 3.5);
        ok('on the censored day the mean card still agrees', insideMargin(cMean, gC.cards.mean, rr.ref['kept|cens'].mean), [gC.cards.mean, rr.ref['kept|cens'].mean]);
        const cutRef = (d) => rr.ref['kept|cut' + d.value];
        const shareCards = SHARE_KEYS.map((k) => CARDS_A.find((c) => c.key === k));
        ok(
          'iglu puts each of the eight values in the band of the pre-statement: the sign at each cut',
          CUT_DAYS.every((d) => cutRef(d) && shareCards.every((c) => near(c.ref(cutRef(d)), wantShare(d, c.key), 1e-6))),
          CUT_DAYS.map((d) => [d.value, cutRef(d) && shareCards.map((c) => c.ref(cutRef(d)))])
        );
        ok(
          'the GRI of iglu on the eight days is the GRI of GlucoDex',
          CUT_DAYS.every((d) => cutRef(d) && near(cutRef(d).gri, d.gri, 1e-6)),
          CUT_DAYS.map((d) => [d.value, cutRef(d) && cutRef(d).gri, d.gri])
        );
        const bGiven = CARDS_B.filter((c) => num(c.ref(k5)) != null).map((c) => c.key);
        ok('iglu gives a number for each class B quantity of one day', bGiven.length === CARDS_B.length, { given: bGiven, errors: rr.errors.filter((e) => e.record === 'd5' && e.leg === 'kept') });
        rNote = `the iglu leg ran on made-up records: iglu ${rr.versions.iglu}, R ${rr.versions.R}`;
      }
      const dead = runR(path.join(dir, 'no-such-Rscript'), manifest, dir, G.MGDL_PER_MMOL);
      ok('an absent Rscript is a dead leg with a reason, not an empty table', dead.ok === false && !!dead.reason, dead);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  console.log(`  note: ${rNote}`);
  console.log(`${bad ? '✗' : '✓'} sladit-agreement selftest: ${ran - bad}/${ran} assertions passed`);
  return bad ? 1 : 0;
}

/* ── the run ──────────────────────────────────────────────────────────────────────────────────── */
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
/** The study has one read: a folder that holds a report is never written a second time. */
export const holdsAReport = (dir) => existsSync(path.join(dir, 'report.json'));
export function outsideRepo(dir) {
  const real = (p) => {
    let cur = path.resolve(p);
    const tail = [];
    while (!existsSync(cur) && path.dirname(cur) !== cur) {
      tail.unshift(path.basename(cur));
      cur = path.dirname(cur);
    }
    return path.join(realpathSync(cur), ...tail);
  };
  const rel = path.relative(real(ROOT), real(dir));
  return rel.startsWith('..') || path.isAbsolute(rel);
}
export function parseSha256List(text) {
  const m = new Map();
  for (const l of String(text).split(/\r?\n/)) {
    const x = /^([0-9a-fA-F]+)\s+\*?(.+)$/.exec(l.trim());
    if (x) m.set(path.basename(x[2]), x[1].toLowerCase());
  }
  return m;
}
function findSources(src) {
  const out = [];
  const walk = (d, depth) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory() && depth < 2) walk(path.join(d, e.name), depth + 1);
      else if (/^Dexcom_(\d+)\.csv$/.test(e.name)) out.push({ person: /^Dexcom_(\d+)\.csv$/.exec(e.name)[1], file: path.join(d, e.name) });
    }
  };
  walk(src, 0);
  return out.sort((a, b) => a.person.localeCompare(b.person));
}
function stampBlock(rscript) {
  const b = { tool: SELF, toolSha256: sha256(readFileSync(fileURLToPath(import.meta.url))), commit: headCommit(), filesUnderTest: {}, rSha256: sha256(R_SRC), versions: null, versionsReason: null };
  for (const f of FILES_UNDER_TEST) b.filesUnderTest[f] = sha256(readFileSync(path.join(ROOT, f)));
  if (!rscript) b.versionsReason = 'no --rscript was given';
  else {
    const r = spawnSync(rscript, ['--vanilla', '-e', 'cat("SLADIT-R iglu", as.character(packageVersion("iglu")), "R", paste(R.version$major, R.version$minor, sep = "."), "\\n")'], {
      encoding: 'utf8'
    });
    const ver = /SLADIT-R iglu (\S+) R (\S+)/.exec(r.stdout || '');
    if (ver) b.versions = { iglu: ver[1], R: ver[2] };
    else b.versionsReason = 'Rscript did not give its versions';
  }
  return b;
}
function die(msg) {
  console.error('✗ ' + msg);
  process.exit(2);
}

function run(o) {
  if (!o.src || !existsSync(o.src)) die(`input path does not exist: ${o.src}\n  Pass --src <dir>.`);
  if (!o.out) die('--out <dir> is required');
  if (!outsideRepo(o.out)) die(`--out is inside the repository: ${o.out}\n  No file of the set goes into the tree.`);
  if (holdsAReport(o.out)) die(`--out already holds a report.json: ${o.out}\n  The study has one read. Nothing was written.`);
  if (!o.rscript || !existsSync(o.rscript)) die(`--rscript does not exist: ${o.rscript}`);
  if (!o.prestatement || !existsSync(o.prestatement)) die('--prestatement <file> is required: the report carries its hash');
  const sumsFile = o.sha256 || path.join(o.src, 'SHA256SUMS.txt');
  if (!existsSync(sumsFile)) die(`the SHA-256 list of the publisher is absent: ${sumsFile}`);
  const sums = parseSha256List(readFileSync(sumsFile, 'utf8'));
  const sources = findSources(o.src);
  if (!sources.length) die(`no Dexcom_NNN.csv under ${o.src}`);
  for (const d of ['days', 'kept', 'person']) mkdirSync(path.join(o.out, d), { recursive: true });
  const G = gludsp();
  const stamp = {
    ...stampBlock(o.rscript),
    prestatementSha256: sha256(readFileSync(o.prestatement)),
    set: 'BIG IDEAs, PhysioNet big-ideas-glycemic-wearable 1.1.3, doi:10.13026/aw6y-fc44, Open Data Commons Attribution License v1.0'
  };

  const counts = {
    people: sources.length,
    peopleRefused: [],
    days: 0,
    eligibleDays: 0,
    shortDays: 0,
    rowsNotRead: {},
    gdRefused: [],
    keptUnderFloor: 0,
    daysWithWarmupRemoved: 0,
    daysWithSuspectOpening: 0,
    censoredRecords: 0,
    bridgedCells: 0
  };
  const records = [];
  const persons = [];
  const manifest = [];
  const perRecord = [];
  for (const s of sources) {
    const buf = readFileSync(s.file);
    const want = sums.get(path.basename(s.file));
    if (!want) die(`${path.basename(s.file)} is absent from the SHA-256 list of the publisher`);
    if (sha256(buf) !== want) die(`${path.basename(s.file)} differs from the SHA-256 list of the publisher`);
    const src = readSource(buf.toString('utf8'));
    if (!src.ok) {
      counts.peopleRefused.push({ person: s.person, reason: src.reason });
      continue;
    }
    for (const [k, v] of Object.entries(src.skipped)) counts.rowsNotRead[k] = (counts.rowsNotRead[k] || 0) + v;
    /* the file of one person, for MODD: its record is the person (pre-statement §5) */
    const pText = recordFileText(src.unit, src.rows);
    const pg = gdRecord(pText);
    const pRec = { id: s.person, person: s.person, refused: pg.ok ? null : pg.reason, censored: censoredCells(src.rows), gd: pg.cards, ref: null };
    if (pg.ok) {
      const pf = path.join(o.out, 'person', `${s.person}.kept.csv`);
      writeFileSync(pf, keptFileText(pg.kept));
      manifest.push({ record: 'P' + s.person, leg: 'person', path: pf });
    }
    persons.push(pRec);
    for (const [day, rows] of splitDays(src.rows)) {
      counts.days++;
      const id = `${s.person}_${day}`;
      const row = { id, person: s.person, day, unit: src.unit, nCells: rows.length, eligible: isEligible(rows.length), censoredCells: censoredCells(rows), atTheCuts: atTheCuts(src.unit, rows) };
      perRecord.push(row);
      if (!row.eligible) {
        counts.shortDays++;
        continue;
      }
      counts.eligibleDays++;
      const dayFile = path.join(o.out, 'days', `${id}.csv`);
      const text = recordFileText(src.unit, rows);
      writeFileSync(dayFile, text);
      manifest.push({ record: id, leg: 'raw', path: dayFile });
      const g = gdRecord(text);
      const rec = { id, person: s.person, refused: g.ok ? null : g.reason, censored: row.censoredCells, gd: g.cards, ref: null };
      records.push(rec);
      if (row.censoredCells > 0) counts.censoredRecords++;
      if (!g.ok) {
        counts.gdRefused.push({ record: id, reason: g.reason });
        row.gdRefused = g.reason;
        continue;
      }
      Object.assign(row, {
        gd: g.cards,
        nKept: g.nKept,
        nBridged: g.nBridged,
        removed: g.removed,
        removedSharePct: +(((g.nCells - g.nKept) / g.nCells) * 100).toFixed(2),
        cadence: g.cadence,
        warmupMin: g.warmupMin,
        suspectOpenings: g.suspectOpenings,
        gdAbsentReasons: g.absentReasons
      });
      if (g.nKept < FLOOR) counts.keptUnderFloor++;
      if (g.removed.warmup > 0) counts.daysWithWarmupRemoved++;
      if (g.suspectOpenings) counts.daysWithSuspectOpening++;
      counts.bridgedCells += g.nBridged;
      const kf = path.join(o.out, 'kept', `${id}.csv`);
      writeFileSync(kf, keptFileText(g.kept));
      manifest.push({ record: id, leg: 'kept', path: kf });
    }
  }

  const rr = runR(o.rscript, manifest, o.out, G.MGDL_PER_MMOL);
  const refDead = rr.ok ? null : rr.reason;
  if (rr.ok) {
    for (const rec of records) rec.ref = rr.ref[`kept|${rec.id}`] || null;
    for (const p of persons) p.ref = rr.ref[`person|P${p.id}`] || null;
    for (const row of perRecord) {
      if (rr.ref[`kept|${row.id}`]) row.igluKept = rr.ref[`kept|${row.id}`];
      if (rr.ref[`raw|${row.id}`]) row.igluRaw = rr.ref[`raw|${row.id}`]; // each card of iglu on the raw record: a description (§7)
    }
    if (stamp.versions && (stamp.versions.iglu !== rr.versions.iglu || stamp.versions.R !== rr.versions.R)) die('the versions of the R leg changed inside one run');
  }
  const at = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const reportFile = path.join(o.out, 'report.json');
  const ctx = { commit: stamp.commit, at, evidence: [reportFile], refDead };
  const cards = CARDS_A.map((c) => cardVerdict(c, records, ctx));
  const classB = CARDS_B.map((c) => describePairs(c, records));
  const modd = { ...describePairs(CARD_PERSON, persons), note: 'the record is the file of one person: a description only (pre-statement §5)' };
  const readDays = records.filter((r) => !r.refused && r.ref).length;
  const verdict = studyVerdict({ cards, classB, modd, counts, stamp, eligibleDays: counts.eligibleDays, readDays, refDead, commit: stamp.commit, at, evidence: [reportFile] });
  writeFileSync(reportFile, JSON.stringify({ schema: 'tepna.sladit-agreement/1', verdict, igluErrors: rr.errors, records: perRecord }, null, 1));

  console.log(`sladit-agreement · ${counts.people} people · ${counts.days} days · ${counts.eligibleDays} eligible (≥ ${FLOOR} cells) · ${counts.shortDays} short, counted and not read`);
  console.log(`  GlucoDex refused ${counts.gdRefused.length} eligible days · kept fewer than ${FLOOR} cells on ${counts.keptUnderFloor} · ${counts.censoredRecords} days hold a Low or High cell`);
  if (refDead) console.log(`  ⏱ UNEXAMINED iglu: ${refDead}`);
  console.log('\n  class A — card · status · inside/checked days · people checked · excluded');
  for (const c of cards) {
    const r = c.result;
    console.log(
      `    ${c.gate.split(':')[1].padEnd(9)} ${c.status.padEnd(12)} ${r ? `${r.days.inside}/${r.days.checked} (${r.shareInsideMargin} %)` : '—'} · ${r ? r.people.checked : '—'} · ${c.population.excluded}`
    );
  }
  console.log('\n  class B — card · n · bias · limits of agreement · rank correlation (no status)');
  for (const b of [...classB, modd]) console.log(`    ${b.card.padEnd(9)} n=${b.n} · ${b.bias} · ${b.loa ? b.loa.join(' .. ') : null} · ${b.spearman}`);
  console.log(`\n  report: ${reportFile}`);
  console.log('VERDICT (tepna.verdict/1): ' + JSON.stringify(verdict));
  return refDead ? 2 : 0;
}

if (isCliEntry(import.meta.url)) {
  const argv = process.argv.slice(2);
  refuseUnknownArgvOrExit(argv, { valued: ['--src', '--out', '--rscript', '--prestatement', '--sha256'], boolean: ['--selftest', '--verdict-sample', '--stamp'] }, { tool: SELF });
  const opt = (n) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : null);
  if (argv.includes('--selftest')) process.exit(selftest(opt('--rscript')));
  if (argv.includes('--verdict-sample')) {
    console.log(JSON.stringify(verdictSample(), null, 1));
    process.exit(0);
  }
  if (argv.includes('--stamp')) {
    console.log(JSON.stringify(stampBlock(opt('--rscript')), null, 1));
    process.exit(0);
  }
  process.exit(run({ src: opt('--src'), out: opt('--out'), rscript: opt('--rscript'), prestatement: opt('--prestatement'), sha256: opt('--sha256') }));
}
