#!/usr/bin/env node
/*
 * tools/derive-open-ahi.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═════════════════════════════════════════════════════════════════════════════
 * DERIVE AN AHI PER RECORDING OVER THE TWO ANNOTATED OPEN SETS — ISRUC and iSleeps.
 *
 * Brief: `briefs/OPEN-DATASET-AHI-DERIVATION-2026-10-12-BRIEF.md` (§5 the requirements, §6 the
 * pre-stated criterion, §7 acceptance). Residue: `2026-10-12-isruc-second-scorer-zero-reads-as-an-
 * ahi-of-zero`.
 *
 * ── WHY A TOOL AND NOT A QUERY ───────────────────────────────────────────────────────────────
 * The ISRUC mirror ships TWO scorings per recording as `<id>_1.xlsx` and `<id>_2.xlsx`. Only scorer 1
 * scored respiration: 120 of 126 scorer-1 workbooks carry a respiratory token, against 5 of 126 for
 * scorer 2. A consumer that pools or averages the two scorings therefore halves every derived index,
 * and reads an unscored column as zero events. That is §∅ at the parser layer — the second scorer's
 * silence is ABSENCE, never a zero — so this tool names one scorer in every row it emits.
 *
 * ── THE TWO SHAPES ───────────────────────────────────────────────────────────────────────────
 * ISRUC (`<root>/isruc/subgroup{I,II,III}/…/<id>_1.xlsx`): one row per 30 s epoch, no header row.
 * Column A the epoch number, B the stage, E the event cell, F the body position. The `.txt` beside
 * each workbook holds the stage column ALONE, so the events live only in the `.xlsx`.
 * Two traps, both measured on 2026-10-12: an event cell may carry an epoch prefix (`66 AR`), and it
 * may carry several events at once, separated by a comma OR a semicolon.
 *
 * iSleeps (`<root>/isleeps/SN<n>.xlsx`): a multi-sheet export. `Sleep profile` holds the hypnogram
 * under a `Rate [s]` header, and `Flow Events` holds one row per event with `Time start`, `Time end`,
 * `Value`, `Event name` and `Sleep stage`. The stage column is what makes an event placeable, and
 * `SN28` has no column E at all — 26 scored events that no stage can place, which is a `null`.
 *
 * ── REFUSALS, NEVER DEFAULTS (§∅) ────────────────────────────────────────────────────────────
 * Four named reasons, in this precedence:
 *   1 `no-scorer-1-workbook`   — the recording ships no scorer-1 workbook, so no scorer can be named.
 *   2 `no-respiratory-scoring` — the workbook carries no respiratory token anywhere.
 *   3 `no-event-stage-column`  — events exist and no column places them in sleep.
 *   4 `no-sleep-epoch`         — a hypnogram with no sleep epoch gives no denominator.
 * The precedence is deliberate: the token test runs FIRST, because an unscored column is the defect
 * this tool exists for, and a workbook that is unscored AND stage-less must read as unscored.
 *
 * ── PRIVACY, AND WHAT THIS TOOL REFUSES TO PRINT ─────────────────────────────────────────────
 * One ISRUC directory holds a workbook whose filename is a person's name. This tool identifies a
 * recording by its directory and the scorer suffix, and NEVER by a basename it did not derive, so a
 * name-bearing file reports as `<dir>#unsuffixed`. The clinical indices themselves stay out of the
 * repository: §0 of the brief withholds them until the owner rules, so the tool prints them to the
 * operator and the committed expectation holds COUNTS alone.
 *
 * ── NO XLSX DEPENDENCY ───────────────────────────────────────────────────────────────────────
 * No xlsx reader exists in this repository or in `node_modules`, and a bundle may carry no network
 * asset. So this file carries a reader over Node's own `zlib`: a zip central-directory walk with a
 * CRC check, then a cell walk over the sheet XML. The selftest builds synthetic workbooks of both
 * shapes IN MEMORY through the same reader, which is why no corpus byte is committed as a fixture.
 *
 * Usage:
 *   node tools/derive-open-ahi.mjs                      # both sets, the operator view
 *   node tools/derive-open-ahi.mjs --set isruc --json    # the verdict plus every row
 *   node tools/derive-open-ahi.mjs --expect <file.json>  # add the private distribution comparison
 *   node tools/derive-open-ahi.mjs --selftest
 *   node tools/derive-open-ahi.mjs --verdict-sample
 */
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { basename, join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { isCliEntry } from './argv-guard.mjs';
import { exitFor } from './verdict-exit.mjs';

const Verdict = createRequire(import.meta.url)('../verdict.js');

export const DEFAULT_ROOT = '/mnt/nas/nsrr/open-datasets';
export const EPOCH_SEC = 30;

/* ISRUC's respiratory vocabulary, measured over both scorings on 2026-10-12. */
export const ISRUC_APNEA = ['OA', 'CA', 'MA'];
export const ISRUC_HYPOPNEA = ['OH', 'CH', 'MH'];
export const ISRUC_RESP = [...ISRUC_APNEA, ...ISRUC_HYPOPNEA];
export const ISRUC_SLEEP = new Set(['N1', 'N2', 'N3', 'N', 'R']);
/* The stage an ISRUC scorer writes for an epoch left unscored. Not sleep, not wake: reduced coverage. */
export const ISRUC_UNSCORED = 'U';
/* RESPIRATORY CONTEXT the numerator declines BY NAME. Measured over all 126 scorer-1 workbooks on
   2026-10-20: `CSBr` (Cheyne-Stokes breathing) 9 cells in 4 records, `Desat` 169 cells in 25, `SN`
   (snore) 132 cells in 10. An AHI counts apneas and hypopneas, so a breathing PATTERN, a
   desaturation and a snore are not numerator events — AASM counts the apneas and hypopneas inside a
   Cheyne-Stokes run one by one, and each of those carries its own OA/CA/MA/OH/CH/MH token. The list
   exists so the refusal is NAMED rather than silent: a record scored in this vocabulary alone has
   respiratory scoring, and calling it `no-respiratory-scoring` would be a borrowed reason. */
export const ISRUC_RESP_CONTEXT = ['CSBr', 'Desat', 'SN'];
/* Names this tool KNOWS and IGNORES: scoring that is not respiratory at all. They stay out of the
   unnamed tally because a blind-spot report drowned in arousals is a report nobody reads. Measured
   over the same 126 workbooks: AR 11706 cells, PLM 4220, Awake 2072, LM 822, MChg 763, REM Aw 146,
   L Out 104, Per Slp 77, L On 72. */
export const ISRUC_NON_RESP = new Set(['AR', 'PLM', 'LM', 'MChg', 'Awake', 'REM Aw', 'Per Slp', 'L On', 'L Out']);
/* THE BODY-POSITION COLUMN, AND THE ONE SHAPE IN WHICH IT LEAKS INTO THE EVENT COLUMN. Column F of
   an ISRUC scorer-1 workbook is `BPOS`, and its whole vocabulary over the 126 workbooks is `B` 46458
   cells, `L` 30135, `R` 26662, `N` 6954, `P` 2494, plus `0` in 108 cells. Those 108 are the leak:
   row `2026-10-20-forty-seven-isruc-event-names-stay-unplaced` reported `B` 46 cells, `L` 42, `R` 12
   and `N` 8 as event names the tool could not place, and all 108 of them sit in a row whose own
   position column reads `0` — the two counts are equal in both directions, which is the
   discriminator. Measured 2026-10-21: the shifted rows are the TRAILING rows of 8 records
   (10, 11, 12, 8, 2, 27, 16 and 22 of them, each run reaching the last staged row), and in those
   rows column H is empty too. The row shifted ONE CELL LEFT from column E, so the position landed in
   the event column, `Txln` in the position column, and the EVENT CELL IS GONE: those epochs have no
   event column at all. `P` has never been seen leaking, and it is here because the list is column
   F's own vocabulary rather than the four names that happened to leak. */
export const ISRUC_POSITION = new Set(['B', 'L', 'R', 'N', 'P']);

/* BOTH HALVES OR NOTHING. A position code in the event column is only the measured shift when the
   position column reads `0` AND every token in the cell is a position code. A cell holding `B, OH`
   would be a shape nobody has measured, so it stays an ordinary event cell and the hypopnea is still
   counted — the alternative drops a scored event on the strength of a neighbouring token. */
export function isPositionShiftRow(positionCell, eventTokens) {
  if (String(positionCell ?? '').trim() !== '0') return false;
  return eventTokens.length > 0 && eventTokens.every((t) => ISRUC_POSITION.has(t));
}

/* iSleeps names its events in full, and `RERA` is NOT an apnea or a hypopnea (§5.5).
   THE UNPLACED NAMES, MEASURED OVER ALL 40 WORKBOOKS ON 2026-10-21: `Body event`, 1 cell in 1
   record, and nothing else. Row `2026-10-20-the-isleeps-event-vocabulary-is-uninstrumented` asked
   whether any name sits outside this list plus `RERA`, and the tool could not answer while it dropped
   such a name silently. A body-position event is not an apnea or a hypopnea, so the numerator is
   unchanged and the tally stays OPEN rather than gaining a declining list — one cell drowns no
   report, and a list would hide the next name the way the `continue` hid this one. */
export const ISLEEPS_APNEA = ['Obstructive Apnea', 'Central Apnea', 'Mixed Apnea'];
export const ISLEEPS_HYPOPNEA = ['Hypopnea'];
export const ISLEEPS_AHI_EVENTS = [...ISLEEPS_APNEA, ...ISLEEPS_HYPOPNEA];
export const ISLEEPS_RERA = 'RERA';
export const ISLEEPS_SLEEP = new Set(['N1', 'N2', 'N3', 'N4', 'REM']);

export const NULL_REASONS = ['no-scorer-1-workbook', 'no-respiratory-scoring', 'respiratory-context-only', 'no-event-stage-column', 'no-sleep-epoch'];

/* ── THE COMMITTED EXPECTATION — COUNTS ONLY ───────────────────────────────────────────────────
   §6 pre-stated the criterion on 2026-10-12, before this tool existed: the derivation must land on
   the counts the survey measured by hand. These are the publishable half. The per-record indices and
   the derived distributions live in the private note §0 names, and `--expect` compares against them. */
/* ⚠️ These are the HAND survey's figures, and three of the ISRUC four do not survive the instrument.
   §6a of the brief carries the reconciliation, record by record. They stay here unedited, because a
   pre-stated criterion that moves to meet its data decides nothing. */
export const SURVEY = {
  isruc: { eligible: 127, derived: 115, nullsByReason: { 'no-respiratory-scoring': 11, 'no-scorer-1-workbook': 1 } },
  isleeps: { eligible: 40, derived: 39, nullsByReason: { 'no-event-stage-column': 1 } }
};

/* ── zip ──────────────────────────────────────────────────────────────────────────────────────── */

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

export function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = (c >>> 8) ^ CRC_TABLE[(c ^ buf[i]) & 0xff];
  return (c ^ -1) >>> 0;
}

/* Reads a zip into a Map of name → Buffer. It REFUSES rather than guesses: an unknown compression
   method, an encrypted entry, a zip64 directory and a CRC mismatch each throw by name, because a
   silently truncated sheet reads exactly like a recording with fewer events. */
export function readZip(buf) {
  let p = buf.length - 22;
  for (; p >= 0; p--) if (buf.readUInt32LE(p) === 0x06054b50) break;
  if (p < 0) throw new Error('zip: no end-of-central-directory record');
  const count = buf.readUInt16LE(p + 10);
  const cdOff = buf.readUInt32LE(p + 16);
  if (cdOff === 0xffffffff || count === 0xffff) throw new Error('zip: a zip64 directory is not supported');
  const out = new Map();
  let q = cdOff;
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(q) !== 0x02014b50) throw new Error('zip: bad central-directory signature');
    const flags = buf.readUInt16LE(q + 8);
    const method = buf.readUInt16LE(q + 10);
    const crc = buf.readUInt32LE(q + 16);
    const csize = buf.readUInt32LE(q + 20);
    const nlen = buf.readUInt16LE(q + 28);
    const elen = buf.readUInt16LE(q + 30);
    const clen = buf.readUInt16LE(q + 32);
    const lho = buf.readUInt32LE(q + 42);
    const name = buf.toString('utf8', q + 46, q + 46 + nlen);
    if (flags & 0x1) throw new Error(`zip: ${name} is encrypted`);
    if (buf.readUInt32LE(lho) !== 0x04034b50) throw new Error(`zip: ${name} has a bad local header`);
    const dstart = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
    const raw = buf.subarray(dstart, dstart + csize);
    let data;
    if (method === 0) data = Buffer.from(raw);
    else if (method === 8) data = inflateRawSync(raw);
    else throw new Error(`zip: ${name} uses compression method ${method}`);
    if (crc32(data) !== crc) throw new Error(`zip: ${name} fails its CRC`);
    out.set(name, data);
    q += 46 + nlen + elen + clen;
  }
  return out;
}

/* The writer the selftest uses, stored (method 0), so the fixtures travel through readZip. */
export function buildZip(entries) {
  const body = [];
  const dir = [];
  let off = 0;
  for (const [name, dataIn] of entries) {
    const data = Buffer.isBuffer(dataIn) ? dataIn : Buffer.from(String(dataIn), 'utf8');
    const n = Buffer.from(name, 'utf8');
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt32LE(crc32(data), 14);
    lh.writeUInt32LE(data.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(n.length, 26);
    body.push(lh, n, data);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt32LE(crc32(data), 16);
    ch.writeUInt32LE(data.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(n.length, 28);
    ch.writeUInt32LE(off, 42);
    dir.push(ch, n);
    off += lh.length + n.length + data.length;
  }
  const cd = Buffer.concat(dir);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(off, 16);
  return Buffer.concat([Buffer.concat(body), cd, eocd]);
}

/* ── xlsx ─────────────────────────────────────────────────────────────────────────────────────── */

function unesc(s) {
  return String(s)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/g, '&');
}

function sharedStrings(xml) {
  const out = [];
  for (const m of xml.matchAll(/<si>([\s\S]*?)<\/si>/g)) {
    let s = '';
    for (const t of m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)) s += unesc(t[1]);
    out.push(s);
  }
  return out;
}

/* A sheet's cells as an array of { <column letter>: <string> } objects, one per row that carries a
   cell. The row's spreadsheet number rides along as `__row`, because an ISRUC epoch IS a row index. */
export function sheetRows(xml, sst) {
  const rows = [];
  let seq = 0;
  for (const rm of xml.matchAll(/<row\b([^>]*)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const rattr = rm[1] || '';
    const rn = /\br="(\d+)"/.exec(rattr);
    seq = rn ? Number(rn[1]) : seq + 1;
    const cells = { __row: seq };
    for (const cm of (rm[2] || '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1] || '';
      const body = cm[2] || '';
      const ref = /\br="([A-Z]+)\d+"/.exec(attrs);
      if (!ref) continue;
      const type = /\bt="([^"]+)"/.exec(attrs);
      let val = '';
      if (type && type[1] === 'inlineStr') {
        let s = '';
        for (const t of body.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)) s += unesc(t[1]);
        val = s;
      } else {
        const v = /<v>([\s\S]*?)<\/v>/.exec(body);
        val = v ? unesc(v[1]) : '';
        if (type && type[1] === 's' && val !== '') val = sst[Number(val)] ?? '';
      }
      cells[ref[1]] = val;
    }
    rows.push(cells);
  }
  return rows;
}

/* A workbook reader over the zip: sheet NAMES resolved through the relationship ids, never through
   the sheet filename. iSleeps names `Flow Events` sheetId 5 and stores it as `sheet21.xml`, so a
   reader that trusts the filename reads the wrong sheet without erring. */
export function openWorkbook(buf) {
  const zip = readZip(buf);
  const get = (n) => (zip.has(n) ? zip.get(n).toString('utf8') : null);
  const wbXml = get('xl/workbook.xml');
  if (!wbXml) throw new Error('xlsx: no xl/workbook.xml');
  const relsXml = get('xl/_rels/workbook.xml.rels') || '';
  const rels = new Map();
  for (const m of relsXml.matchAll(/<Relationship\b[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g)) rels.set(m[1], m[2].replace(/^\/?xl\//, ''));
  for (const m of relsXml.matchAll(/<Relationship\b[^>]*Target="([^"]+)"[^>]*Id="([^"]+)"/g)) if (!rels.has(m[2])) rels.set(m[2], m[1].replace(/^\/?xl\//, ''));
  const sst = sharedStrings(get('xl/sharedStrings.xml') || '');
  const sheets = [];
  for (const m of wbXml.matchAll(/<sheet\b([^>]*)\/?>/g)) {
    const a = m[1];
    const name = /\bname="([^"]*)"/.exec(a);
    const rid = /\br:id="([^"]+)"/.exec(a);
    if (!name) continue;
    const target = rid && rels.has(rid[1]) ? rels.get(rid[1]) : null;
    sheets.push({ name: unesc(name[1]), path: target ? `xl/${target}` : null });
  }
  const cache = new Map();
  return {
    sheetNames: sheets.map((s) => s.name),
    /* `null` when the workbook has no such sheet — the caller turns that into a named reason. */
    rows(name) {
      if (cache.has(name)) return cache.get(name);
      const s = sheets.find((x) => x.name === name) || (typeof name === 'number' ? sheets[name] : null);
      const xml = s && s.path ? get(s.path) : null;
      const r = xml === null ? null : sheetRows(xml, sst);
      cache.set(name, r);
      return r;
    }
  };
}

/* ── the two traps (§2 of the brief) ──────────────────────────────────────────────────────────── */

/* `66 AR` is one event carrying a leading number. Strip the prefix, never the digits inside a token,
   and never a bare number — a cell that is only a number carries no event name.
   WHAT THAT NUMBER IS, measured over the 126 scorer-1 workbooks on 2026-10-21: of the 641 event
   cells carrying one, 557 sit beside an EMPTY HR cell, 76 beside an HR cell holding the identical
   text, 8 beside the bare number — and 3 beside an epoch number equal to it. So the prefix is the
   HEART RATE glued into the event cell in 638 of 641 cells, not the epoch number this function is
   named for. The behaviour is right either way, which is why the name stays: a rename is invisible to
   every index that keys on it, and nothing here reads the number. */
export function stripEpochPrefix(cell) {
  return String(cell ?? '').replace(/^\s*\d+\s+/, '');
}

/* An event cell may hold several events, separated by a comma OR a semicolon. */
export function splitEventCell(cell) {
  const s = stripEpochPrefix(cell);
  if (!s.trim()) return [];
  return s
    .split(/[,;]/)
    .map((x) => x.trim())
    .filter((x) => x !== '');
}

function ahiOf(events, sleepEpochs, epochSec) {
  const hours = (sleepEpochs * epochSec) / 3600;
  if (!(hours > 0)) return null;
  return Math.round((events / hours) * 10) / 10;
}

/* An Excel owner file (`~$SN1.xlsx`) is a lock, not a recording. It is 165 bytes of OLE and has no
   zip directory, so a glob over `*.xlsx` adds two UNREADABLE records to iSleeps and reports 42 of a
   population of 40. Measured 2026-10-20. */
export function isLockFile(name) {
  return /^~\$/.test(String(name));
}

/* ── ISRUC ────────────────────────────────────────────────────────────────────────────────────── */

/* 65 of the 126 scorer-1 workbooks open on a HEADER row — `Stage` in the stage column beside
   `Events` in the event column — and the other 61 open on epoch 1. The literal word is not a stage,
   so `epochsWithStage` counted that header as an epoch in exactly half the population. TST and the
   AHI never saw it, because `Stage` is not in `ISRUC_SLEEP`. Measured 2026-10-20. */
export function isIsrucHeaderStage(cell) {
  return (
    String(cell ?? '')
      .trim()
      .toLowerCase() === 'stage'
  );
}

/* THE EVENT VOCABULARY AS A PREDICATE, because one column is not the only place an event lands.
   The HR column (D) of an ISRUC scorer-1 workbook carries events glued behind the rate: measured
   2026-10-21 over the 126 workbooks, 961 respiratory tokens in 50 records, 1920 non-respiratory in
   93, and 40 respiratory-context in 6. Only a KNOWN token may be taken from a cell that is not the
   event column: columns G through X hold technician free text (`02:41:08 - Respira pela boca.`) and
   the sheet preamble (`ID:`, `DATE:`, `HEIGHT:`), so the vocabulary is what separates an event from
   a note. Over the corpus column D holds nothing but numbers and these names, and 0 preamble rows
   contribute one — the filter is the guard, the counts beside the index are the tripwire. */
export function isIsrucEventToken(tok) {
  return ISRUC_RESP.includes(tok) || ISRUC_RESP_CONTEXT.includes(tok) || ISRUC_NON_RESP.has(tok);
}

export function deriveIsrucWorkbook(wb, recordId) {
  const rows = wb.rows(0) || [];
  const counts = Object.fromEntries(ISRUC_RESP.map((t) => [t, 0]));
  const context = Object.fromEntries(ISRUC_RESP_CONTEXT.map((t) => [t, 0]));
  /* EVERY TOKEN THE VOCABULARY CANNOT NAME, kept rather than dropped. The old loop ran `continue` on
     an unknown token, so the tool could not tell a record scored in an unknown vocabulary from a
     record nobody scored — and it was the second of those two that it reported. */
  const other = new Map();
  /* ∅ OCCURRENCES AND ROWS ARE TWO MEASUREMENTS AND THE REPORT USED TO CARRY ONE UNDER THE OTHER'S
     NAME. `other` counts TOKENS: a cell reading `PAC,PAC,PAC` adds three, which is right for a
     numerator because a scorer who writes a name twice scored two events. The blind-spot report then
     called that total `unnamedCells`, and a reader cannot tell one epoch scored three times from
     three epochs. Measured over the 126 scorer-1 workbooks on 2026-10-21: `PAC` 46 occurrences over
     36 rows, `SN` 132 over 91, `PLM` 4220 over 3440 — so the two differ wherever a scorer repeats a
     name inside one epoch, which 13 of the 25 named tokens do. Both numbers ride now. */
  const otherRows = new Map();
  let otherRowCount = 0;
  let epochsWithStage = 0;
  let sleepEpochs = 0;
  let respAnywhere = 0;
  let respInSleep = 0;
  let contextCells = 0;
  let nonRespCells = 0;
  let positionShiftRows = 0;
  let positionCodeUnexplained = 0;
  let hrGlueRows = 0;
  let hrGlueTokens = 0;
  let hrGlueDuplicates = 0;
  let hrGlueShiftRows = 0;
  /* ∅ AN UNSCORED EPOCH INSIDE THE NIGHT IS REDUCED COVERAGE, AND THE COUNT RIDES BESIDE THE INDEX
     (Shrike 383 D1; the owner's 2026-09-17 ruling annotates coverage). Its events leave the numerator
     with the epoch, as a wake epoch's do, and until 2026-12-07 no field said how many epochs that was.
     Two shapes read as unscored: stage `U`, and an EMPTY stage with a scored row after it. Measured
     over the 126 scorer-1 workbooks on 2026-12-06: 258 `U` rows, every one mid-night, in 22 workbooks,
     carrying 4 respiratory tokens; and 446 empty-stage rows, every one AFTER the last scored row (the
     sheet's padding, not the night), carrying none. So the trailing blanks stay out of this count. */
  let lastStaged = -1;
  rows.forEach((r, i) => {
    const st = String(r.B ?? '').trim();
    if (st && !isIsrucHeaderStage(st)) lastStaged = i;
  });
  let unscoredEpochs = 0;
  let respUnscored = 0;
  for (const [ri, r] of rows.entries()) {
    const stage = String(r.B ?? '').trim();
    if (isIsrucHeaderStage(stage)) continue;
    const inSleep = ISRUC_SLEEP.has(stage);
    const unscored = stage === ISRUC_UNSCORED || (!stage && ri < lastStaged);
    if (unscored) unscoredEpochs++;
    if (stage) epochsWithStage++;
    if (inSleep) sleepEpochs++;
    const eventToks = splitEventCell(r.E);
    /* ∅ AN EVENT GLUED INTO THE HR CELL IS PRESENT DATA THIS TOOL USED TO DROP. The epoch is not in
       doubt — the glue sits in the same ROW — so reading it recovers an event rather than inferring
       one. A token the event cell already holds is a DUPLICATE, not a second event: 6 respiratory
       and 101 non-respiratory tokens over the corpus, and no glued token ever disagrees with what
       the event cell holds. */
    const eSeen = new Set(eventToks);
    const hrToks = splitEventCell(r.D).filter(isIsrucEventToken);
    const glued = hrToks.filter((t) => !eSeen.has(t));
    hrGlueDuplicates += hrToks.length - glued.length;
    if (glued.length > 0) {
      hrGlueRows++;
      hrGlueTokens += glued.length;
    }
    /* ∅ A SHIFTED ROW HAS NO EVENT CELL, so its tokens are not events and must not be reported as
       event names the vocabulary cannot place. The epoch keeps its place in the denominator and the
       count rides beside the index: this is reduced COVERAGE, not a discontinuity, and the owner's
       2026-09-17 ruling annotates coverage rather than refusing. 108 epochs of 113729.
       THE SHIFT STARTS AT COLUMN E, so columns A through D are intact and the HR cell of a shifted
       row may still carry a glued event — 11 of the 108 do, 13 tokens. Dropping the row wholesale,
       as this loop did until 2026-10-21, dropped those with it. */
    const shifted = isPositionShiftRow(r.F, eventToks);
    if (shifted) {
      positionShiftRows++;
      if (glued.length > 0) hrGlueShiftRows++;
    } else if (eventToks.some((t) => ISRUC_POSITION.has(t))) {
      /* THE TRIPWIRE FOR THE SHAPE THAT WAS NOT MEASURED: a position code in the event column while
         the position column holds a real position. Zero rows over the 126 workbooks on 2026-10-21,
         and the token stays in `otherTokens` so a first one surfaces by name, not by this count. */
      positionCodeUnexplained++;
    }
    const unplacedHere = new Set();
    for (const tok of shifted ? glued : [...eventToks, ...glued]) {
      if (tok in counts) {
        respAnywhere++;
        if (unscored) respUnscored++;
        if (inSleep) {
          counts[tok]++;
          respInSleep++;
        }
      } else if (tok in context) {
        context[tok]++;
        contextCells++;
      } else if (ISRUC_NON_RESP.has(tok)) {
        nonRespCells++;
      } else {
        other.set(tok, (other.get(tok) || 0) + 1);
        unplacedHere.add(tok);
      }
    }
    if (unplacedHere.size > 0) otherRowCount++;
    for (const tok of unplacedHere) otherRows.set(tok, (otherRows.get(tok) || 0) + 1);
  }
  const row = {
    set: 'isruc',
    recordId,
    scorer: 1,
    epochSec: EPOCH_SEC,
    epochsWithStage,
    sleepEpochs,
    tstHours: Math.round(((sleepEpochs * EPOCH_SEC) / 3600) * 100) / 100,
    counts,
    apneas: ISRUC_APNEA.reduce((a, t) => a + counts[t], 0),
    hypopneas: ISRUC_HYPOPNEA.reduce((a, t) => a + counts[t], 0),
    rera: null,
    respAnywhere,
    unscoredEpochs,
    respUnscored,
    context,
    contextCells,
    nonRespCells,
    otherTokens: Object.fromEntries([...other.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))),
    otherRowTokens: Object.fromEntries([...otherRows.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))),
    otherRowCount,
    positionShiftRows,
    positionCodeUnexplained,
    hrGlueRows,
    hrGlueTokens,
    hrGlueDuplicates,
    hrGlueShiftRows,
    ahi: null,
    nullReason: null
  };
  if (respAnywhere === 0 && contextCells > 0) row.nullReason = 'respiratory-context-only';
  else if (respAnywhere === 0) row.nullReason = 'no-respiratory-scoring';
  else if (epochsWithStage === 0) row.nullReason = 'no-event-stage-column';
  else if (sleepEpochs === 0) row.nullReason = 'no-sleep-epoch';
  else row.ahi = ahiOf(respInSleep, sleepEpochs, EPOCH_SEC);
  return row;
}

/* Every ISRUC recording directory, plus every workbook that carries NO scorer suffix. The second
   kind is a recording this tool cannot attribute to a scorer, and one of them is name-bearing, so it
   reports as `<dir>#unsuffixed` and its basename never leaves this process. */
export function enumerateIsruc(root) {
  const base = join(root, 'isruc');
  const out = [];
  const walk = (dir, rel) => {
    let names;
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    const xlsx = names.filter((n) => n.toLowerCase().endsWith('.xlsx') && !isLockFile(n));
    const scorer1 = xlsx.filter((n) => /_1\.xlsx$/i.test(n));
    const unsuffixed = xlsx.filter((n) => !/_[12]\.xlsx$/i.test(n));
    for (const n of scorer1) out.push({ recordId: `${rel}/${basename(n, '.xlsx').replace(/_1$/, '')}`, file: join(dir, n), kind: 'scorer1' });
    for (const _ of unsuffixed) out.push({ recordId: `${rel}#unsuffixed`, file: null, kind: 'unsuffixed' });
    for (const n of names) {
      const p = join(dir, n);
      let st;
      try {
        st = statSync(p);
      } catch {
        continue;
      }
      if (st.isDirectory()) walk(p, rel ? `${rel}/${n}` : n);
    }
  };
  walk(base, '');
  return out.sort((a, b) => a.recordId.localeCompare(b.recordId));
}

/* ── iSleeps ──────────────────────────────────────────────────────────────────────────────────── */

function headerIndex(rows, label) {
  for (const r of rows) {
    for (const [col, v] of Object.entries(r)) {
      if (col !== '__row' && String(v).trim() === label) return { row: r.__row, col };
    }
  }
  return null;
}

export function deriveIsleepsWorkbook(wb, recordId) {
  const profile = wb.rows('Sleep profile');
  const flow = wb.rows('Flow Events');
  const counts = Object.fromEntries([...ISLEEPS_AHI_EVENTS, ISLEEPS_RERA].map((t) => [t, 0]));
  const row = {
    set: 'isleeps',
    recordId,
    scorer: 1,
    epochSec: EPOCH_SEC,
    epochsWithStage: 0,
    sleepEpochs: 0,
    tstHours: 0,
    counts,
    apneas: 0,
    hypopneas: 0,
    rera: 0,
    respAnywhere: 0,
    /* ∅ THE BLIND-SPOT FIELDS THIS SET USED TO OMIT. `otherTokens` starts as a measured EMPTY tally,
       because a workbook with no `Flow Events` sheet carries no event name to miss — that record is
       zero rather than unexamined, and `nullReason` already states why the sheet is absent. The one
       unexamined shape sets it to null below: a sheet whose header row carries no `Event name` cell.
       `context` is null and stays null, because iSleeps declines nothing BY NAME — ISRUC's three
       context tokens have no iSleeps counterpart, so an empty object here would report a tally for a
       class this set does not have. */
    otherTokens: {},
    context: null,
    /* iSleeps has NO body-position column, so the shift class does not exist here. `null`, never 0:
       a zero would read as a measured absence of a leak in a set that cannot leak. */
    positionShiftRows: null,
    positionCodeUnexplained: null,
    /* nor an HR column beside the event name, so the glue class does not exist here either */
    hrGlueRows: null,
    hrGlueTokens: null,
    hrGlueDuplicates: null,
    hrGlueShiftRows: null,
    ahi: null,
    nullReason: null
  };
  /* the hypnogram: `Rate [s]` is the epoch length this export used, never an assumed 30 */
  let rate = EPOCH_SEC;
  if (profile) {
    const rateCell = headerIndex(profile, 'Rate [s]');
    if (rateCell) {
      const r = profile.find((x) => x.__row === rateCell.row);
      const n = Number(String(r.B ?? '').trim());
      if (Number.isFinite(n) && n > 0) rate = n;
    }
    const hdr = headerIndex(profile, 'Value');
    const from = hdr ? hdr.row : 0;
    for (const r of profile) {
      if (r.__row <= from) continue;
      const stage = String(r.B ?? '').trim();
      if (stage) row.epochsWithStage++;
      if (ISLEEPS_SLEEP.has(stage)) row.sleepEpochs++;
    }
  }
  row.epochSec = rate;
  row.tstHours = Math.round(((row.sleepEpochs * rate) / 3600) * 100) / 100;
  if (!flow) {
    row.nullReason = 'no-respiratory-scoring';
    return row;
  }
  const nameHdr = headerIndex(flow, 'Event name');
  const stageHdr = headerIndex(flow, 'Sleep stage');
  let respAnywhere = 0;
  let respInSleep = 0;
  /* EVERY `Event name` THE VOCABULARY CANNOT PLACE, kept rather than dropped — the ISRUC leg's
     `other` Map, one set over. The old loop ran `continue` on an unplaced name, so a scoring in a
     name outside `ISLEEPS_AHI_EVENTS` plus `RERA` left no trace on this half of the corpus and
     `vocabularyOf` reported the whole set as unmeasured. An empty name cell is not a token. */
  const other = new Map();
  if (nameHdr) {
    for (const r of flow) {
      if (r.__row <= nameHdr.row) continue;
      const name = String(r[nameHdr.col] ?? '').trim();
      if (!(name in counts)) {
        if (name) other.set(name, (other.get(name) || 0) + 1);
        continue;
      }
      if (name === ISLEEPS_RERA) {
        counts[name]++;
        continue;
      }
      respAnywhere++;
      const stage = stageHdr ? String(r[stageHdr.col] ?? '').trim() : '';
      if (ISLEEPS_SLEEP.has(stage)) {
        counts[name]++;
        respInSleep++;
      }
    }
  }
  row.respAnywhere = respAnywhere;
  /* ∅ A SHEET WITH NO `Event name` HEADER IS UNEXAMINED, NOT CLEAN. The loop above never ran, so no
     name was read and a `{}` here would claim this record carries no unplaced name. */
  row.otherTokens = nameHdr ? Object.fromEntries([...other.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) : null;
  /* THE PARITY IS THE CONTROL. An iSleeps `Flow Events` row carries ONE `Event name`, so an unplaced
     name occurs once per row and the two tallies must agree on this half of the corpus. They do, over
     all 40 workbooks on 2026-10-21: 1 occurrence of `Body event` over 1 row. A divergence here would
     mean the row-counting loop had miscounted, since nothing in this sheet can repeat a name inside
     one row the way an ISRUC event cell can. */
  row.otherRowTokens = row.otherTokens;
  row.otherRowCount = nameHdr ? [...other.values()].reduce((a, n) => a + n, 0) : null;
  row.apneas = ISLEEPS_APNEA.reduce((a, t) => a + counts[t], 0);
  row.hypopneas = ISLEEPS_HYPOPNEA.reduce((a, t) => a + counts[t], 0);
  row.rera = counts[ISLEEPS_RERA];
  if (respAnywhere === 0) row.nullReason = 'no-respiratory-scoring';
  else if (!stageHdr) row.nullReason = 'no-event-stage-column';
  else if (row.sleepEpochs === 0) row.nullReason = 'no-sleep-epoch';
  else row.ahi = ahiOf(respInSleep, row.sleepEpochs, rate);
  return row;
}

export function enumerateIsleeps(root) {
  const base = join(root, 'isleeps');
  let names;
  try {
    names = readdirSync(base);
  } catch {
    return [];
  }
  return names
    .filter((n) => n.toLowerCase().endsWith('.xlsx') && !isLockFile(n))
    .map((n) => ({ recordId: basename(n, '.xlsx'), file: join(base, n), kind: 'isleeps' }))
    .sort((a, b) => a.recordId.localeCompare(b.recordId, 'en', { numeric: true }));
}

/* ── the population ───────────────────────────────────────────────────────────────────────────── */

export function deriveRecord(rec) {
  if (rec.kind === 'unsuffixed') {
    return {
      set: 'isruc',
      recordId: rec.recordId,
      scorer: null,
      epochSec: EPOCH_SEC,
      /* ∅ NOTHING HERE WAS READ, so nothing here is 0 (Shrike 383 D2). A zero read as a scored night
         with no event; the iSleeps leg already writes `null` for a class its set does not carry. */
      epochsWithStage: null,
      sleepEpochs: null,
      tstHours: null,
      counts: null,
      apneas: null,
      hypopneas: null,
      rera: null,
      respAnywhere: null,
      unscoredEpochs: null,
      respUnscored: null,
      ahi: null,
      nullReason: 'no-scorer-1-workbook'
    };
  }
  const buf = readFileSync(rec.file);
  const wb = openWorkbook(buf);
  const row = rec.kind === 'isleeps' ? deriveIsleepsWorkbook(wb, rec.recordId) : deriveIsrucWorkbook(wb, rec.recordId);
  /* ── THE MIRROR DUPLICATES RECORDINGS, AND A TREE WALK POOLS THEM TWICE ──────────────────────
     Three ISRUC scorer-1 workbooks are BYTE-IDENTICAL across subgroups: 126 files, 123 distinct
     (measured 2026-10-20). A cohort built by walking the tree therefore double-weights three
     subjects, and nothing in the file names says so. The content hash rides every row so a consumer
     can refuse the second copy; the derivation itself still runs, because the data is valid — it is
     the INDEPENDENCE that is absent, not the measurement. */
  row.contentHash = createHash('sha256').update(buf).digest('hex').slice(0, 12);
  row.duplicateOf = null;
  return row;
}

/* The FIRST occurrence in enumeration order keeps the record; a later copy names it. The order is
   the sorted record id, so the answer does not depend on the directory walk. */
export function markDuplicates(rows) {
  const seen = new Map();
  for (const r of rows) {
    if (!r.contentHash) continue;
    const first = seen.get(r.contentHash);
    if (first) r.duplicateOf = first;
    else seen.set(r.contentHash, r.recordId);
  }
  return rows;
}

/* The pooled shape of one set of derived rows. Taken over whatever rows the caller hands it, so the
   all-files population and the distinct-subject population read through ONE code path and cannot
   drift apart. */
export function pooled(derived) {
  return pooledOf(derived);
}
function pooledOf(derived) {
  /* A null AHI sorts as 0 and would move the minimum. Both callers filter first; a third must too. */
  if (derived.some((r) => typeof r.ahi !== 'number')) throw new Error('pooled: a row with no AHI is not a derived row — filter on `ahi !== null` first');
  const vals = derived.map((r) => r.ahi).sort((a, b) => a - b);
  const q = (p) => (vals.length ? vals[Math.min(vals.length - 1, Math.floor(p * (vals.length - 1) + 0.5))] : null);
  return {
    derived: derived.length,
    distribution: vals.length
      ? {
          min: vals[0],
          p25: q(0.25),
          median: q(0.5),
          p75: q(0.75),
          max: vals[vals.length - 1],
          mean: Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10
        }
      : null,
    bands: {
      under5: derived.filter((r) => r.ahi < 5).length,
      from5to15: derived.filter((r) => r.ahi >= 5 && r.ahi < 15).length,
      from15to30: derived.filter((r) => r.ahi >= 15 && r.ahi < 30).length,
      over30: derived.filter((r) => r.ahi >= 30).length
    }
  };
}

/* THE INSTRUMENT'S OWN BLIND-SPOT REPORT. Every event token the vocabulary could not name, pooled
   over the set, beside the respiratory context the numerator declines by name. A tool that meets a
   token it cannot read must say so, because otherwise its silence reads as the corpus's silence. */
export function vocabularyOf(rows) {
  /* ∅ THE REPORT ITSELF MUST NOT READ ABSENCE AS ZERO. A path that collects no unplaced token makes
     every tally here an honest-looking 0 for a question nothing asked, so a set with no collecting
     record says `measured: false` and carries nulls instead. Both paths collect since 2026-10-21.
     THREE FLAGS, NOT ONE, because the set can be measured on one class and silent on another:
     `measured` is the unplaced-name tally, `contextMeasured` the declined-context tally (ISRUC alone
     has that class), and `unmeasuredRecords` counts the records inside a measured set that carry no
     tally of their own. A zero there is the anti-vacuity leg: it separates a measured zero from a
     pooled report standing on one record. */
  const hasTally = (r) => r.otherTokens && typeof r.otherTokens === 'object';
  const unmeasuredRecords = rows.filter((r) => !hasTally(r)).length;
  const instrumented = rows.some(hasTally);
  if (!instrumented)
    return {
      measured: false,
      context: null,
      contextMeasured: false,
      unnamed: null,
      unnamedTokens: null,
      unnamedOccurrences: null,
      unnamedRows: null,
      unnamedRowsByName: null,
      unmeasuredRecords,
      positionShiftMeasured: false,
      positionShiftRows: null,
      positionShiftRecords: null,
      positionCodeUnexplained: null,
      hrGlueMeasured: false,
      hrGlueRows: null,
      hrGlueRecords: null,
      hrGlueTokens: null,
      hrGlueDuplicates: null,
      hrGlueShiftRows: null
    };
  const context = {};
  const unnamed = {};
  const unnamedRowsByName = {};
  let unnamedRows = 0;
  let contextMeasured = false;
  /* A FOURTH FLAG, for the same reason there are three: the position-column shift is an ISRUC class,
     and iSleeps carries no position column at all. A pooled 0 over a set that cannot leak would read
     as a measured absence. */
  let positionShiftMeasured = false;
  let positionShiftRows = 0;
  let positionShiftRecords = 0;
  let positionCodeUnexplained = 0;
  /* A FIFTH FLAG, on the same reasoning: the HR cell beside an event name is an ISRUC layout, and a
     pooled 0 over a set with no such column would read as a measured absence of glue. */
  let hrGlueMeasured = false;
  let hrGlueRows = 0;
  let hrGlueRecords = 0;
  let hrGlueTokens = 0;
  let hrGlueDuplicates = 0;
  let hrGlueShiftRows = 0;
  for (const r of rows) {
    if (r.context && typeof r.context === 'object') contextMeasured = true;
    if (typeof r.positionShiftRows === 'number') {
      positionShiftMeasured = true;
      positionShiftRows += r.positionShiftRows;
      if (r.positionShiftRows > 0) positionShiftRecords++;
      positionCodeUnexplained += r.positionCodeUnexplained || 0;
    }
    if (typeof r.hrGlueTokens === 'number') {
      hrGlueMeasured = true;
      hrGlueRows += r.hrGlueRows;
      hrGlueTokens += r.hrGlueTokens;
      hrGlueDuplicates += r.hrGlueDuplicates || 0;
      hrGlueShiftRows += r.hrGlueShiftRows || 0;
      if (r.hrGlueTokens > 0) hrGlueRecords++;
    }
    for (const [t, n] of Object.entries(r.context || {})) if (n) context[t] = (context[t] || 0) + n;
    for (const [t, n] of Object.entries(r.otherTokens || {})) unnamed[t] = (unnamed[t] || 0) + n;
    /* THE PER-NAME ROW COUNTS POOL, THE TOTAL DOES NOT. Two names in one row each count that row, so
       a sum over names would exceed the rows. The record's own `otherRowCount` is the distinct count,
       and records are disjoint, so summing THAT is exact. */
    for (const [t, n] of Object.entries(r.otherRowTokens || {})) unnamedRowsByName[t] = (unnamedRowsByName[t] || 0) + n;
    if (typeof r.otherRowCount === 'number') unnamedRows += r.otherRowCount;
  }
  const byCell = (o) => Object.fromEntries(Object.entries(o).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)));
  return {
    measured: true,
    context: contextMeasured ? byCell(context) : null,
    contextMeasured,
    unnamed: byCell(unnamed),
    unnamedTokens: Object.keys(unnamed).length,
    /* `unnamedOccurrences` CARRIED THE NAME `unnamedCells` UNTIL 2026-10-21 and counted neither
       cells nor rows: it summed TOKENS. Row
       `2026-10-21-three-ecg-looking-names-in-the-isruc-event-column-have-no-source` quoted `PAC` as
       46 cells from this field, and the name sits in 36 rows. The field keeps the measurement and
       loses the wrong noun; `unnamedRows` is the epoch count beside it. */
    unnamedOccurrences: Object.values(unnamed).reduce((a, b) => a + b, 0),
    unnamedRows,
    unnamedRowsByName: byCell(unnamedRowsByName),
    unmeasuredRecords,
    positionShiftMeasured,
    positionShiftRows: positionShiftMeasured ? positionShiftRows : null,
    positionShiftRecords: positionShiftMeasured ? positionShiftRecords : null,
    positionCodeUnexplained: positionShiftMeasured ? positionCodeUnexplained : null,
    hrGlueMeasured,
    hrGlueRows: hrGlueMeasured ? hrGlueRows : null,
    hrGlueRecords: hrGlueMeasured ? hrGlueRecords : null,
    hrGlueTokens: hrGlueMeasured ? hrGlueTokens : null,
    hrGlueDuplicates: hrGlueMeasured ? hrGlueDuplicates : null,
    hrGlueShiftRows: hrGlueMeasured ? hrGlueShiftRows : null
  };
}

/* The unscored span beside the pooled index (Shrike 383 D1). Summed over the DERIVED rows, the ones
   the index reads. `measured: false` with nulls when no row carries the field (the iSleeps leg has
   no unscored stage), so a set that cannot ask the question never reads as 0. */
export function coverageOf(derived) {
  const carry = derived.filter((r) => typeof r.unscoredEpochs === 'number');
  if (!carry.length) return { measured: false, unscoredEpochs: null, respUnscored: null, records: null };
  return {
    measured: true,
    unscoredEpochs: carry.reduce((a, r) => a + r.unscoredEpochs, 0),
    respUnscored: carry.reduce((a, r) => a + r.respUnscored, 0),
    records: carry.filter((r) => r.unscoredEpochs > 0).length
  };
}

export function summarize(rows) {
  const derived = rows.filter((r) => r.ahi !== null);
  const byReason = {};
  for (const r of rows) if (r.nullReason) byReason[r.nullReason] = (byReason[r.nullReason] || 0) + 1;
  const dupes = rows.filter((r) => r.duplicateOf);
  const all = pooled(derived);
  /* ── THE DISTINCT-SUBJECT POPULATION RIDES BESIDE THE ALL-FILES ONE ──────────────────────────
     `duplicates` and `distinctDerived` were counts with no figures behind them, so a reader could
     see that three files repeat and still quote a median pooled over all of them. The subject rule
     is `markDuplicates`: the first copy in sorted record-id order keeps the record. A set with no
     duplicate reads IDENTICAL figures in both fields, which is the control. */
  const distinctRows = derived.filter((r) => !r.duplicateOf);
  return {
    records: rows.length,
    derived: all.derived,
    nulls: rows.length - derived.length,
    duplicates: dupes.length,
    distinctDerived: distinctRows.length,
    coverage: coverageOf(derived),
    byReason,
    distribution: all.distribution,
    bands: all.bands,
    distinct: pooled(distinctRows),
    vocabulary: vocabularyOf(rows)
  };
}

/* The disagreement count the criterion names. The committed half compares COUNTS. A private
   expectation file adds the per-set distribution, which is the half §0 withholds from the repo. */
export function disagreements(bySet, expect) {
  const out = [];
  for (const [set, sum] of Object.entries(bySet)) {
    const want = SURVEY[set];
    if (!want) continue;
    if (sum.records !== want.eligible) out.push(`${set}: ${sum.records} record(s) enumerated, survey says ${want.eligible}`);
    if (sum.derived !== want.derived) out.push(`${set}: ${sum.derived} derived, survey says ${want.derived}`);
    const reasons = new Set([...Object.keys(want.nullsByReason), ...Object.keys(sum.byReason)]);
    for (const r of [...reasons].sort()) {
      const a = sum.byReason[r] || 0;
      const b = want.nullsByReason[r] || 0;
      if (a !== b) out.push(`${set}: ${a} null(s) with reason ${r}, survey says ${b}`);
    }
    const e = expect && expect[set];
    if (e && e.distribution && sum.distribution) {
      for (const k of ['min', 'p25', 'median', 'p75', 'max', 'mean']) {
        if (e.distribution[k] !== undefined && e.distribution[k] !== sum.distribution[k]) out.push(`${set}: ${k} ${sum.distribution[k]}, the private note says ${e.distribution[k]}`);
      }
    }
    if (e && e.bands && sum.bands) {
      for (const k of Object.keys(sum.bands)) {
        if (e.bands[k] !== undefined && e.bands[k] !== sum.bands[k]) out.push(`${set}: band ${k} ${sum.bands[k]}, the private note says ${e.bands[k]}`);
      }
    }
  }
  return out;
}

/* ⚠️ `eligible` is the population this run ENUMERATED, never the survey's total. The survey said 167
   and the mirror holds 168, which is one of the four disagreements this tool exists to report — and a
   verdict that borrowed the survey's figure for its own population would have had to choose between
   an invalid object (`checked + excluded ≠ eligible`) and hiding the extra record. */
export function verdictFor({ bySet, rows, expect, commit, scopeNote, enumerated, partial }) {
  const checked = rows.length;
  const eligible = Number.isFinite(enumerated) ? enumerated : checked;
  const diffs = checked ? disagreements(bySet, expect) : [];
  let status = 'PASS';
  let reason = null;
  if (checked === 0) {
    status = 'NOT_RUN';
    reason = 'no record was examined — the corpus mount is absent (--root names it)';
  } else if (partial || checked !== eligible) {
    status = 'SHORTFALL';
    reason = `${checked} of ${eligible} enumerated record(s) examined${partial ? ' and the scope is narrower than the population (--set or --limit)' : ''} — the criterion needs both sets whole`;
  } else if (diffs.length) {
    status = 'FAIL';
    reason = `${diffs.length} disagreement(s) with the survey: ${diffs.slice(0, 3).join('; ')}`;
  }
  const v = Verdict.make({
    gate: 'derive-open-ahi',
    status,
    population: { checked, eligible, excluded: Math.max(0, eligible - checked) },
    criterion: { name: 'survey_count_match', threshold: 0, unit: 'records', direction: 'lte' },
    result:
      checked === 0
        ? null
        : {
            disagreements: diffs.length,
            detail: diffs,
            compared: expect ? 'counts+distribution' : 'counts',
            surveyEligible: Object.values(SURVEY).reduce((a, x) => a + x.eligible, 0),
            note: scopeNote || null
          },
    evidence: ['tools/derive-open-ahi.mjs', 'briefs/OPEN-DATASET-AHI-DERIVATION-2026-10-12-BRIEF.md'],
    reason,
    producedBy: { tool: 'tools/derive-open-ahi.mjs', commit: commit || null, commitReason: commit ? undefined : 'run from a working tree, no commit stamped' }
  });
  const ck = Verdict.validate(v);
  if (!ck.ok) throw new Error(`verdict invalid: ${ck.errors.join('; ')}`);
  return v;
}

/* ── CLI ──────────────────────────────────────────────────────────────────────────────────────── */

export function parseArgs(argv) {
  const opt = { set: 'both', root: process.env.TEPNA_OPEN_ROOT || DEFAULT_ROOT, json: false, expect: null, limit: 0, selftest: false, sample: false };
  /* the flag is read in a CALL position too, because that is the predicate both
     `tools/selftest-all.mjs` and `tools/verdict-adoption.mjs` discover a gated tool by. */
  if (argv.includes('--selftest')) opt.selftest = true;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--selftest') opt.selftest = true;
    else if (a === '--verdict-sample') opt.sample = true;
    else if (a === '--json') opt.json = true;
    else if (a === '--set') opt.set = argv[++i];
    else if (a === '--root') opt.root = argv[++i];
    else if (a === '--expect') opt.expect = argv[++i];
    else if (a === '--limit') opt.limit = Number(argv[++i]);
    /* §🧾: an unread token is a REFUSAL, never a shrug. A silent skip is how a run reports a figure
       for a population the operator did not ask for. */ else throw new Error(`unread argv token: ${a}`);
  }
  if (!['both', 'isruc', 'isleeps'].includes(opt.set)) throw new Error(`--set must be both, isruc or isleeps, not ${opt.set}`);
  if (!Number.isFinite(opt.limit) || opt.limit < 0) throw new Error('--limit must be a non-negative number');
  return opt;
}

function headCommit() {
  try {
    return createRequire(import.meta.url)('node:child_process')
      .execSync('git rev-parse --short=9 HEAD', { encoding: 'utf8' })
      .trim();
  } catch {
    return null;
  }
}

function run(opt) {
  const sets = opt.set === 'both' ? ['isruc', 'isleeps'] : [opt.set];
  const expect = opt.expect ? JSON.parse(readFileSync(opt.expect, 'utf8')) : null;
  const rows = [];
  const bySet = {};
  let enumerated = 0;
  for (const set of sets) {
    const recs = set === 'isruc' ? enumerateIsruc(opt.root) : enumerateIsleeps(opt.root);
    enumerated += recs.length;
    const take = opt.limit ? recs.slice(0, opt.limit) : recs;
    const setRows = [];
    for (const rec of take) {
      /* one workbook in memory at a time — the 8 GB rule */
      let row;
      try {
        row = deriveRecord(rec);
      } catch (err) {
        row = { set, recordId: rec.recordId, scorer: null, ahi: null, nullReason: 'unreadable', error: String(err.message || err) };
      }
      setRows.push(row);
      rows.push(row);
    }
    bySet[set] = summarize(markDuplicates(setRows));
  }
  const partial = opt.limit > 0 || sets.length < 2;
  const v = verdictFor({
    bySet,
    rows,
    expect,
    commit: headCommit(),
    enumerated,
    partial,
    scopeNote: partial ? 'a partial run: --set or --limit narrowed the population' : null
  });
  return { rows, bySet, verdict: v };
}

/* ── selftest ─────────────────────────────────────────────────────────────────────────────────── */

function xlsxOf(sheets, { shared = false } = {}) {
  const strings = [];
  const idx = (s) => {
    let i = strings.indexOf(s);
    if (i < 0) {
      strings.push(s);
      i = strings.length - 1;
    }
    return i;
  };
  const files = [];
  const relEntries = [];
  const sheetTags = [];
  sheets.forEach((sh, n) => {
    const rid = `rId${n + 1}`;
    /* the stored filename deliberately does NOT match the sheet order, which is the iSleeps shape */
    const file = `sheet${90 - n}.xml`;
    sheetTags.push(`<sheet name="${sh.name}" sheetId="${n + 1}" r:id="${rid}"/>`);
    relEntries.push(`<Relationship Id="${rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/${file}"/>`);
    const body = sh.rows
      .map((cells, r) => {
        const cs = Object.entries(cells)
          .map(([col, val]) => {
            if (val === null || val === undefined) return `<c r="${col}${r + 1}"/>`;
            if (typeof val === 'number') return `<c r="${col}${r + 1}"><v>${val}</v></c>`;
            const esc = String(val).replace(/&/g, '&amp;').replace(/</g, '&lt;');
            return shared ? `<c r="${col}${r + 1}" t="s"><v>${idx(String(val))}</v></c>` : `<c r="${col}${r + 1}" t="inlineStr"><is><t>${esc}</t></is></c>`;
          })
          .join('');
        return `<row r="${r + 1}">${cs}</row>`;
      })
      .join('');
    files.push([`xl/worksheets/${file}`, `<?xml version="1.0"?><worksheet><sheetData>${body}</sheetData></worksheet>`]);
  });
  files.push(['xl/workbook.xml', `<?xml version="1.0"?><workbook><sheets>${sheetTags.join('')}</sheets></workbook>`]);
  files.push(['xl/_rels/workbook.xml.rels', `<?xml version="1.0"?><Relationships>${relEntries.join('')}</Relationships>`]);
  if (shared) files.push(['xl/sharedStrings.xml', `<?xml version="1.0"?><sst>${strings.map((s) => `<si><t>${s.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</t></si>`).join('')}</sst>`]);
  return buildZip(files);
}

function isrucSheet(rows) {
  return xlsxOf([{ name: 'Sheet1', rows }]);
}

function selftest() {
  let n = 0;
  const fails = [];
  const ok = (label, got, want) => {
    n++;
    const a = JSON.stringify(got);
    const b = JSON.stringify(want);
    if (a !== b) fails.push(`${label}: got ${a}, want ${b}`);
  };
  const throws = (label, fn, re) => {
    n++;
    try {
      fn();
      fails.push(`${label}: did not throw`);
    } catch (err) {
      if (!re.test(String(err.message || err))) fails.push(`${label}: threw ${err.message}`);
    }
  };

  /* the zip layer */
  ok('crc32 of the empty buffer', crc32(Buffer.alloc(0)), 0);
  ok('crc32 of the check vector', crc32(Buffer.from('123456789')), 0xcbf43926);
  const z = buildZip([
    ['a.txt', 'hello'],
    ['b/c.txt', 'world']
  ]);
  const read = readZip(z);
  ok('a stored zip round-trips its entry names', [...read.keys()], ['a.txt', 'b/c.txt']);
  ok('…and its bytes', read.get('b/c.txt').toString(), 'world');
  throws('a truncated zip refuses by name', () => readZip(z.subarray(0, 12)), /end-of-central-directory/);
  const cdOff = z.readUInt32LE(z.length - 22 + 16);
  const bad = Buffer.from(z);
  bad[30 + 5] = bad[30 + 5] ^ 0xff; /* the first payload byte, past the 30-byte header and the name */
  throws('a corrupt payload fails its CRC', () => readZip(bad), /fails its CRC/);
  const method = Buffer.from(z);
  method.writeUInt16LE(99, cdOff + 10); /* the first central-directory record's method field */
  throws('an unknown compression method refuses', () => readZip(method), /compression method/);

  /* the sheet layer */
  const rowsXml = '<row r="2"><c r="A2" t="inlineStr"><is><t>66 AR</t></is></c><c r="B2"/><c r="C2"><v>7</v></c></row><row><c r="A3" t="s"><v>0</v></c></row>';
  const parsed = sheetRows(rowsXml, ['N2']);
  ok('a row keeps its spreadsheet number', parsed[0].__row, 2);
  ok('an inline string reads through', parsed[0].A, '66 AR');
  ok('a self-closing cell reads as empty, never as absent', parsed[0].B, '');
  ok('a numeric cell reads as its text', parsed[0].C, '7');
  ok('a row with no r continues the count', parsed[1].__row, 3);
  ok('a shared string resolves through the table', parsed[1].A, 'N2');
  ok('an escaped entity is decoded once', sheetRows('<row r="1"><c r="A1" t="inlineStr"><is><t>a&amp;amp;b</t></is></c></row>', [])[0].A, 'a&amp;b');

  /* the workbook layer — the name, never the filename */
  const wbMulti = openWorkbook(
    xlsxOf([
      { name: 'Sleep profile', rows: [{ A: 'x' }] },
      { name: 'Flow Events', rows: [{ A: 'y' }] }
    ])
  );
  ok('a workbook lists its sheet names in order', wbMulti.sheetNames, ['Sleep profile', 'Flow Events']);
  ok('a sheet is found by NAME although the stored filename disagrees', wbMulti.rows('Flow Events')[0].A, 'y');
  ok('an absent sheet reads null, never an empty sheet', wbMulti.rows('Obstruction'), null);
  ok('a shared-string workbook reads the same', openWorkbook(xlsxOf([{ name: 'Sheet1', rows: [{ A: 'OH' }] }], { shared: true })).rows(0)[0].A, 'OH');

  /* the two traps */
  ok('an epoch prefix is stripped', stripEpochPrefix('66 AR'), 'AR');
  ok('a bare token keeps its text', stripEpochPrefix('AR'), 'AR');
  ok('a numeric-only cell is not emptied', stripEpochPrefix('66'), '66');
  ok('an interior digit survives', stripEpochPrefix('12 N3 OH'), 'N3 OH');
  /* THE REAL SHAPE BEHIND THAT PREFIX: a heart rate glued to the event list, 557 of 641 such cells
     sitting beside an empty HR cell. The events still come out whole. */
  ok('a heart rate glued to an event list yields the events', splitEventCell('82 MChg,AR'), ['MChg', 'AR']);
  ok('a comma splits a cell', splitEventCell('OH, AR'), ['OH', 'AR']);
  ok('a semicolon splits it too', splitEventCell('OA; MChg'), ['OA', 'MChg']);
  ok('both separators in one cell', splitEventCell('7 OH, AR; MChg'), ['OH', 'AR', 'MChg']);
  ok('an empty cell yields no token', splitEventCell(''), []);
  ok('a whitespace cell yields no token', splitEventCell('   '), []);
  ok('an absent cell yields no token', splitEventCell(undefined), []);

  /* ISRUC: 120 sleep epochs is one hour, so a count IS the index */
  const sleepEpochs = (k, ev) => {
    const rows = [];
    for (let i = 0; i < 120; i++) rows.push({ A: String(i + 1), B: 'N2', E: i < k ? ev : '' });
    return rows;
  };
  const r1 = deriveIsrucWorkbook(openWorkbook(isrucSheet(sleepEpochs(6, 'OH'))), 'sub/1');
  ok('an hour of sleep reads as one hour', r1.tstHours, 1);
  ok('six hypopneas in that hour read as an AHI of 6', r1.ahi, 6);
  ok('…and the subtype count is kept', r1.counts.OH, 6);
  ok('…with the apnea count separate', r1.apneas, 0);
  ok('…and no RERA concept in ISRUC', r1.rera, null);
  ok('the scorer is named in every row', r1.scorer, 1);
  const r2 = deriveIsrucWorkbook(openWorkbook(isrucSheet(sleepEpochs(4, '66 OA, AR'))), 'sub/2');
  ok('a prefixed multi-event cell counts one apnea', r2.counts.OA, 4);
  ok('…and the arousal token is not an apnea', r2.apneas, 4);
  const wake = [{ A: '1', B: 'W', E: 'OH' }, ...sleepEpochs(0, '')];
  const r3 = deriveIsrucWorkbook(openWorkbook(isrucSheet(wake)), 'sub/3');
  ok('an event scored in wake stays out of the numerator', r3.ahi, 0);
  ok('…and still counts as respiratory scoring present', r3.respAnywhere, 1);
  const r4 = deriveIsrucWorkbook(openWorkbook(isrucSheet(sleepEpochs(0, ''))), 'sub/4');
  ok('a workbook with no respiratory token is null', r4.ahi, null);
  ok('…with the reason named', r4.nullReason, 'no-respiratory-scoring');
  const r5 = deriveIsrucWorkbook(
    openWorkbook(
      isrucSheet([
        { A: '1', E: 'OH' },
        { A: '2', E: 'OA' }
      ])
    ),
    'sub/5'
  );
  ok('events with no stage column are null', r5.ahi, null);
  ok('…with the reason named', r5.nullReason, 'no-event-stage-column');
  const r6 = deriveIsrucWorkbook(
    openWorkbook(
      isrucSheet([
        { A: '1', B: 'W', E: 'OH' },
        { A: '2', B: 'W', E: 'OA' }
      ])
    ),
    'sub/6'
  );
  ok('a hypnogram with no sleep epoch is null, never a zero index', r6.ahi, null);
  ok('…with the reason named', r6.nullReason, 'no-sleep-epoch');
  ok('…and the denominator reports itself as zero hours', r6.tstHours, 0);

  /* THE VOCABULARY THE LIST CANNOT NAME, and the context it declines on purpose. A record scored in
     context alone cannot yield an index: an AHI of 0 beside a Cheyne-Stokes run would assert that the
     scorer looked and found no event, and the pattern says otherwise. So the row is null under its
     OWN reason, never the one that says nobody scored respiration. */
  const v1 = deriveIsrucWorkbook(openWorkbook(isrucSheet(sleepEpochs(3, 'CSBr'))), 'sub/7');
  ok('a record scored in respiratory context alone is null', v1.ahi, null);
  ok('…under its own reason, not the unscored one', v1.nullReason, 'respiratory-context-only');
  ok('…with the context token counted', v1.context.CSBr, 3);
  ok('…and nothing in the unnamed set', v1.otherTokens, {});
  const v2 = deriveIsrucWorkbook(openWorkbook(isrucSheet(sleepEpochs(6, 'OH, Zzz'))), 'sub/8');
  ok('an unknown token beside a hypopnea leaves the index alone', v2.ahi, 6);
  ok('…and the unknown token is recorded by name', v2.otherTokens, { Zzz: 6 });
  /* DECOY: an arousal is not respiratory context, so an arousal-only record stays unscored. */
  const v3 = deriveIsrucWorkbook(openWorkbook(isrucSheet(sleepEpochs(9, 'AR'))), 'sub/9');
  ok('an arousal-only record keeps the unscored reason', v3.nullReason, 'no-respiratory-scoring');
  ok('…and the arousal counts as known and ignored', v3.nonRespCells, 9);
  ok('…so it never reaches the unnamed tally', v3.otherTokens, {});
  const v3b = deriveIsrucWorkbook(openWorkbook(isrucSheet(sleepEpochs(9, 'Zzz'))), 'sub/9b');
  ok('a token in no list at all is unnamed', v3b.otherTokens, { Zzz: 9 });
  ok('…and does not pass for non-respiratory scoring', v3b.nonRespCells, 0);
  /* CONTROL: context beside a scored event changes no figure. */
  const v4 = deriveIsrucWorkbook(openWorkbook(isrucSheet(sleepEpochs(6, 'OH, Desat'))), 'sub/10');
  ok('context beside a scored event reads the same index', v4.ahi, r1.ahi);
  ok('…and the desaturation is declined by name', v4.context.Desat, 6);
  /* the header row half the population carries */
  const v5 = deriveIsrucWorkbook(openWorkbook(isrucSheet([{ A: 'Epoch', B: 'Stage', E: 'Events' }, ...sleepEpochs(6, 'OH')])), 'sub/11');
  ok('a header row is not an epoch', v5.epochsWithStage, 120);
  ok('…and the header cell is not an unnamed token', v5.otherTokens, {});
  ok('…and the index equals the same workbook without a header', v5.ahi, r1.ahi);
  /* THE BODY-POSITION COLUMN LEAKING ONE CELL LEFT. The predicate first, because both halves of the
     discriminator carry weight and a fixture can only show them together. */
  ok('a position code beside a position column reading 0 is the shift', isPositionShiftRow('0', ['L']), true);
  ok('…and a real position in that column is not', isPositionShiftRow('L', ['L']), false);
  ok('…and a scored event in the same cell is not, whatever the position column reads', isPositionShiftRow('0', ['B', 'OH']), false);
  ok('…and an empty event cell is not a shift either', isPositionShiftRow('0', []), false);
  const shiftTail = (k, tail) => {
    const rows = [];
    for (let i = 0; i < 120; i++) rows.push({ A: String(i + 1), B: 'N2', C: '95', D: '60', E: i < 6 ? 'OH' : '', F: 'L', G: '0', H: '0' });
    for (let i = 0; i < k; i++) rows.push({ A: String(121 + i), B: 'N2', C: '95', D: '60', E: tail, F: '0', G: '0' });
    return rows;
  };
  const w1 = deriveIsrucWorkbook(openWorkbook(isrucSheet(shiftTail(3, 'L'))), 'sub/12');
  ok('a shifted trailing row is counted as a shift', w1.positionShiftRows, 3);
  ok('…and the position code is NOT reported as an event name the tool cannot place', w1.otherTokens, {});
  ok('…and no scored event is lost', w1.respAnywhere, 6);
  /* CONTROL: the shifted epoch behaves EXACTLY like an epoch whose event cell is empty — it stays in
     the denominator, which is what makes this reduced coverage rather than a refusal. */
  const w1ctl = deriveIsrucWorkbook(openWorkbook(isrucSheet(shiftTail(3, ''))), 'sub/12b');
  ok('…and the index equals the same workbook with three blank event cells instead', w1.ahi, w1ctl.ahi);
  ok('…which is below the 120-epoch index, because the denominator grew', w1.ahi < r1.ahi, true);
  /* ANTI-VACUITY: a record with no shifted row reports a measured zero, not silence. */
  const w2 = deriveIsrucWorkbook(openWorkbook(isrucSheet(shiftTail(0, ''))), 'sub/13');
  ok('a record with no shifted row reports zero of them', w2.positionShiftRows, 0);
  /* DECOY: a scored event in the shifted cell. The hypopnea survives and the row surfaces instead. */
  const w3 = deriveIsrucWorkbook(openWorkbook(isrucSheet(shiftTail(2, 'B, OH'))), 'sub/14');
  ok('a hypopnea beside a position code is still counted', w3.counts.OH, 8);
  ok('…the row is not taken for the measured shift', w3.positionShiftRows, 0);
  ok('…the unmeasured shape is counted', w3.positionCodeUnexplained, 2);
  ok('…and the position code still surfaces by name', w3.otherTokens, { B: 2 });
  /* THE TRIPWIRE'S OTHER SHAPE: a position code while the position column holds a real position. */
  const w4 = deriveIsrucWorkbook(openWorkbook(isrucSheet([{ A: '1', B: 'N2', E: 'OH', F: 'L' }, { A: '2', B: 'N2', E: 'B', F: 'L' }, ...shiftTail(0, '').slice(2)])), 'sub/15');
  ok('a position code beside a real position is not a shift', w4.positionShiftRows, 0);
  ok('…it is counted as the shape nobody measured', w4.positionCodeUnexplained, 1);
  ok('…and it stays in the unplaced tally', w4.otherTokens, { B: 1 });
  const wPool = vocabularyOf([w1, w2, w3]);
  ok('the pooled report says the shift class was measured', wPool.positionShiftMeasured, true);
  ok('…sums the shifted epochs', wPool.positionShiftRows, 3);
  ok('…counts only the records that carry one', wPool.positionShiftRecords, 1);
  ok('…and pools the unmeasured shape separately', wPool.positionCodeUnexplained, 2);
  /* ∅ CONTROL: iSleeps has no position column, so the class is ABSENT there, never a measured zero. */
  const wIsleeps = vocabularyOf([deriveIsleepsWorkbook(openWorkbook(xlsxOf([{ name: 'Sleep profile', rows: [{ A: 'x' }] }])), 'S1')]);
  ok('a set with no position column reports the shift class unmeasured', wIsleeps.positionShiftMeasured, false);
  ok('…with nulls rather than zeros', [wIsleeps.positionShiftRows, wIsleeps.positionShiftRecords], [null, null]);

  /* AN EVENT GLUED INTO THE HR CELL. The predicate first: it is what keeps a technician's note out
     of the event stream, so a fixture that only showed the recovery would prove half of it. */
  ok('a respiratory name is an event token', isIsrucEventToken('OH'), true);
  ok('…so is an arousal', isIsrucEventToken('AR'), true);
  ok('…so is a respiratory-context token', isIsrucEventToken('CSBr'), true);
  ok('a body-position code is NOT an event token', isIsrucEventToken('B'), false);
  ok('a heart rate is not an event token', isIsrucEventToken('72'), false);
  ok('a technician note is not an event token', isIsrucEventToken('02:41:08 - Respira pela boca.'), false);
  ok('a sheet preamble label is not an event token', isIsrucEventToken('HEIGHT:'), false);
  /* 120 sleep epochs again, so a recovered count IS the index it moves. */
  const glueRows = (k, d, e = '') => {
    const rows = [];
    for (let i = 0; i < 120; i++) rows.push({ A: String(i + 1), B: 'N2', C: '95', D: i < k ? d : '60', E: i < k ? e : '', F: 'L' });
    return rows;
  };
  const g1 = deriveIsrucWorkbook(openWorkbook(isrucSheet(glueRows(6, '60 OH'))), 'sub/16');
  ok('a hypopnea glued into the HR cell reaches the index', g1.ahi, 6);
  ok('…and is counted as recovered', [g1.hrGlueTokens, g1.hrGlueRows], [6, 6]);
  /* CONTROL: the same six events scored in the event column give the identical index. */
  ok('…the same index as the same events in the event column', g1.ahi, r1.ahi);
  ok('…and none of it lands in the unplaced tally', g1.otherTokens, {});
  /* THE DUPLICATE: the glue repeats what the event cell already holds, in 107 cells over the corpus. */
  const g2 = deriveIsrucWorkbook(openWorkbook(isrucSheet(glueRows(6, '88 CH', 'CH'))), 'sub/17');
  ok('a glued token the event cell already holds is counted once', g2.counts.CH, 6);
  ok('…and reported as a duplicate, not as a recovery', [g2.hrGlueDuplicates, g2.hrGlueTokens], [6, 0]);
  /* DECOYS: three shapes the HR cell really carries over the corpus, none of them an event. */
  const g3 = deriveIsrucWorkbook(openWorkbook(isrucSheet(glueRows(6, '02:41:08 - Respira pela boca.'))), 'sub/18');
  ok('a technician note in the HR cell is never an event', [g3.hrGlueTokens, g3.otherTokens], [0, {}]);
  const g4 = deriveIsrucWorkbook(openWorkbook(isrucSheet(glueRows(6, '72'))), 'sub/19');
  ok('a bare heart rate is not an event', g4.hrGlueTokens, 0);
  const g5 = deriveIsrucWorkbook(openWorkbook(isrucSheet(glueRows(6, 'Zzz'))), 'sub/20');
  ok('an unknown token in the HR cell stays out of the unplaced tally', [g5.hrGlueTokens, g5.otherTokens], [0, {}]);
  /* …and the same unknown token in the EVENT cell still surfaces by name: the discriminator is the
     COLUMN, and without this pair the leg above could pass on a broken splitter. */
  ok('…while the same token in the event column still surfaces', v3b.otherTokens, { Zzz: 9 });
  /* THE SHIFTED ROW'S HR CELL. The shift starts at column E, so A through D are intact: 11 of the
     108 shifted rows carry a glued event, and the old loop dropped the row before reading it. */
  const shiftGlue = (k, d) => {
    const rows = [];
    for (let i = 0; i < 120; i++) rows.push({ A: String(i + 1), B: 'N2', C: '95', D: '60', E: i < 6 ? 'OH' : '', F: 'L', G: '0', H: '0' });
    for (let i = 0; i < k; i++) rows.push({ A: String(121 + i), B: 'N2', C: '95', D: d, E: 'L', F: '0', G: '0' });
    return rows;
  };
  const g6 = deriveIsrucWorkbook(openWorkbook(isrucSheet(shiftGlue(2, '52 LM'))), 'sub/21');
  ok('a shifted row is still counted as a shift when its HR cell carries an event', g6.positionShiftRows, 2);
  ok('…the glued limb movement is read', g6.hrGlueTokens, 2);
  ok('…and reported as recovered from a shifted row', g6.hrGlueShiftRows, 2);
  ok('…while the position code stays out of the unplaced tally', g6.otherTokens, {});
  const g7 = deriveIsrucWorkbook(openWorkbook(isrucSheet(shiftGlue(2, '60 OA'))), 'sub/22');
  ok("an apnea glued into a shifted row's HR cell reaches the numerator", g7.counts.OA, 2);
  ok('…and the row is still a shift', g7.positionShiftRows, 2);
  /* ANTI-VACUITY: a record with no glue reports a measured zero. */
  ok('a record with no glued event reports zero of them', w1.hrGlueTokens, 0);
  const gPool = vocabularyOf([g1, g2, w1]);
  ok('the pooled report says the glue class was measured', gPool.hrGlueMeasured, true);
  ok('…sums the recovered tokens', gPool.hrGlueTokens, 6);
  ok('…counts only the records carrying one', gPool.hrGlueRecords, 1);
  ok('…and pools the duplicates separately', gPool.hrGlueDuplicates, 6);
  /* ∅ CONTROL: iSleeps has no HR cell beside an event name, so the class is ABSENT, never zero. */
  ok('a set with no HR column reports the glue class unmeasured', wIsleeps.hrGlueMeasured, false);
  ok('…with nulls rather than zeros', [wIsleeps.hrGlueTokens, wIsleeps.hrGlueRecords], [null, null]);

  /* ∅ CONTROL: a set the ISRUC path never instrumented reports that, never a tally of zero. */
  const blind = vocabularyOf([{ set: 'isleeps', ahi: 7 }]);
  ok('an uninstrumented set says so', blind.measured, false);
  ok('…and its tallies are null, never 0', [blind.unnamedTokens, blind.unnamedOccurrences, blind.unnamed], [null, null, null]);
  ok('…including the row tallies', [blind.unnamedRows, blind.unnamedRowsByName], [null, null]);
  const vocab = vocabularyOf([v2, v3, v4]);
  ok('an instrumented set says so', vocab.measured, true);
  ok('the pooled report names every unnamed token', vocab.unnamed, { Zzz: 6 });
  ok('…counts their occurrences', vocab.unnamedOccurrences, 6);
  ok('…and pools the declined context', vocab.context, { Desat: 6 });

  /* ── OCCURRENCES ARE NOT ROWS, AND THE CORPUS IS WHERE THEY PART ─────────────────────────────
     `PAC` reads 46 occurrences over 36 rows in `subgroupII/8`, because the scorer writes the name
     once per instance and an epoch cell can hold `PAC,PAC,PAC`. The fixtures below carry that exact
     shape, so the two tallies cannot be derived from one another and a reader is told which is
     which. The old field summed tokens and called them cells. */
  const vRep = deriveIsrucWorkbook(openWorkbook(isrucSheet(sleepEpochs(4, 'OH, PAC, PAC'))), 'sub/8r');
  ok('a name repeated inside one cell counts twice', vRep.otherTokens, { PAC: 8 });
  ok('…while the row it sits in counts once', vRep.otherRowTokens, { PAC: 4 });
  ok('…and the record counts its unplaced rows once each', vRep.otherRowCount, 4);
  /* CONTROL · the paired twin carries the same hypopneas and no repeated name, so the index it
     reads is what the repeats must not move. */
  const vRepTwin = deriveIsrucWorkbook(openWorkbook(isrucSheet(sleepEpochs(4, 'OH'))), 'sub/8w');
  ok('…leaving the hypopnea index untouched', vRep.ahi, vRepTwin.ahi);
  ok('…and the twin carries no unplaced name at all', [vRepTwin.otherTokens, vRepTwin.otherRowCount], [{}, 0]);
  /* THE TRAP THE POOLING COMMENT NAMES: two unplaced names in one row each count that row, so a sum
     over names exceeds the rows. The record's own count is the distinct one. */
  const vTwo = deriveIsrucWorkbook(openWorkbook(isrucSheet(sleepEpochs(3, 'OH, Zzz, Qqq'))), 'sub/8t');
  ok('two unplaced names in one row each count the row', vTwo.otherRowTokens, { Qqq: 3, Zzz: 3 });
  ok('…and the row count stays at the rows', vTwo.otherRowCount, 3);
  const vocab2 = vocabularyOf([v2, vRep, vTwo]);
  ok('the pooled occurrences add the repeats', vocab2.unnamedOccurrences, 20);
  ok('…the pooled rows do not', vocab2.unnamedRows, 13);
  ok('…and the per-name rows are reported separately', vocab2.unnamedRowsByName, { Zzz: 9, PAC: 4, Qqq: 3 });
  /* ANTI-VACUITY: a set with no unplaced name reports measured zeros, not nulls. */
  const vocabClean = vocabularyOf([v3, v4]);
  ok('a measured set with every name placed reports zeros', [vocabClean.unnamedOccurrences, vocabClean.unnamedRows], [0, 0]);

  /* iSleeps */
  const profile = (k, stage = 'N2') => {
    const rows = [
      { A: 'Signal ID', B: 'SchlafProfil' },
      { A: 'Rate [s]', B: '30' },
      { A: 'Time', B: 'Value' }
    ];
    for (let i = 0; i < k; i++) rows.push({ A: String(i), B: stage });
    return rows;
  };
  const flow = (events, { stageCol = true } = {}) => {
    const rows = [
      { A: 'Signal ID', B: 'FlowD' },
      stageCol ? { A: 'Time start', B: 'Time end', C: 'Value', D: 'Event name', E: 'Sleep stage' } : { A: 'Time start', B: 'Time end', C: 'Value', D: 'Event name' }
    ];
    for (const [name, stage] of events) rows.push(stageCol ? { A: '1', B: '2', C: '30', D: name, E: stage } : { A: '1', B: '2', C: '30', D: name });
    return rows;
  };
  const mk = (prof, fl, opts) => openWorkbook(xlsxOf([{ name: 'Sleep profile', rows: prof }, ...(fl ? [{ name: 'Flow Events', rows: fl }] : [])], opts));
  const s1 = deriveIsleepsWorkbook(
    mk(
      profile(240),
      flow([
        ['Hypopnea', 'N2'],
        ['Obstructive Apnea', 'N1'],
        ['Central Apnea', 'REM'],
        ['Mixed Apnea', 'N3'],
        ['RERA', 'N2']
      ])
    ),
    'SN1'
  );
  ok('two hours of sleep read as two hours', s1.tstHours, 2);
  ok('four apnea and hypopnea events over two hours read as an AHI of 2', s1.ahi, 2);
  ok('RERA is reported beside the index', s1.rera, 1);
  ok('…and stays out of the numerator', s1.apneas + s1.hypopneas, 4);
  ok('the AASM subtypes are kept separately', [s1.counts['Obstructive Apnea'], s1.counts['Central Apnea'], s1.counts['Mixed Apnea']], [1, 1, 1]);
  const s2 = deriveIsleepsWorkbook(
    mk(
      profile(240),
      flow([
        ['Hypopnea', 'Wake'],
        ['Hypopnea', 'N2']
      ])
    ),
    'SN2'
  );
  ok('an event scored in wake stays out of the iSleeps numerator', s2.ahi, 0.5);
  /* the SN28 shape: scored events, no column E */
  const s3 = deriveIsleepsWorkbook(
    mk(
      profile(240),
      flow(
        [
          ['Hypopnea', null],
          ['Obstructive Apnea', null]
        ],
        { stageCol: false }
      )
    ),
    'SN28'
  );
  ok('the SN28 shape is null', s3.ahi, null);
  ok('…with the reason named', s3.nullReason, 'no-event-stage-column');
  ok('…and its unplaceable events are still counted', s3.respAnywhere, 2);
  const s4 = deriveIsleepsWorkbook(mk(profile(240), null), 'SN3');
  ok('a workbook with no Flow Events sheet is null', s4.nullReason, 'no-respiratory-scoring');
  const s5 = deriveIsleepsWorkbook(mk(profile(240, 'Wake'), flow([['Hypopnea', 'Wake']])), 'SN4');
  ok('a hypnogram with no sleep epoch is null here too', s5.nullReason, 'no-sleep-epoch');
  const rate20 = profile(180).map((r) => (r.A === 'Rate [s]' ? { A: 'Rate [s]', B: '20' } : r));
  const s6 = deriveIsleepsWorkbook(mk(rate20, flow([['Hypopnea', 'N2']])), 'SN5');
  ok('the hypnogram rate is read, never assumed', s6.epochSec, 20);
  ok('…so the denominator follows it', s6.tstHours, 1);

  /* ── THE UNPLACED `Event name`, WHICH THIS LEG HAD NO WAY TO SEE BEFORE 2026-10-21 ───────────
     Row `2026-10-20-the-isleeps-event-vocabulary-is-uninstrumented`: the loop dropped a name outside
     `ISLEEPS_AHI_EVENTS` plus `RERA` and kept no record, so a scoring in an unknown name was
     invisible on this half of the corpus. DECOY: the empty cell, which is no token. */
  const s7 = deriveIsleepsWorkbook(
    mk(
      profile(240),
      flow([
        ['Hypopnea', 'N2'],
        ['Desaturation', 'N2'],
        ['Desaturation', 'N1'],
        ['Arousal', 'N2'],
        ['', 'N2']
      ])
    ),
    'SN6'
  );
  ok('an event name outside the vocabulary is tallied', s7.otherTokens, { Arousal: 1, Desaturation: 2 });
  ok('…and reaches no numerator', s7.ahi, 0.5);
  ok('an empty name cell is no token', Object.keys(s7.otherTokens).includes(''), false);
  /* CONTROL: a record scored in known names alone reports a MEASURED ZERO rather than silence. That
     leg is what separates an instrumented set from the one this row found. */
  ok('a record scored in known names alone reports an empty tally', s1.otherTokens, {});
  const isv = vocabularyOf([s1, s7]);
  ok('the iSleeps set reads as measured', isv.measured, true);
  ok('…pools every unplaced name', isv.unnamed, { Desaturation: 2, Arousal: 1 });
  ok('…counts their occurrences', isv.unnamedOccurrences, 3);
  /* THE PARITY CONTROL. One `Event name` per row means occurrences and rows must agree on this half
     of the corpus, and they do over all 40 workbooks: 1 and 1. A divergence would be a miscount. */
  ok('…reads the same number of rows, because a row carries one name', isv.unnamedRows, 3);
  ok('…and the per-name row counts mirror the occurrences', isv.unnamedRowsByName, isv.unnamed);
  ok('…declines no context class this set does not have', [isv.context, isv.contextMeasured], [null, false]);
  ok('…and every record carries its own tally', isv.unmeasuredRecords, 0);
  /* ∅ A `Flow Events` sheet whose header row carries no `Event name` cell READ NO NAME AT ALL. */
  const s8 = deriveIsleepsWorkbook(
    mk(profile(240), [
      { A: 'Signal ID', B: 'FlowD' },
      { A: 'Time start', B: 'Time end' }
    ]),
    'SN7'
  );
  ok('a sheet with no event-name header leaves the tally unmeasured', s8.otherTokens, null);
  ok('…so one such record alone reads as an unmeasured set', vocabularyOf([s8]).measured, false);
  ok('…and it is counted inside a measured set', vocabularyOf([s1, s8]).unmeasuredRecords, 1);
  /* THE REASON A RECORD SCORED ONLY IN UNPLACED NAMES CARRIES. `no-respiratory-scoring` says nobody
     scored respiration, and an unplaced name could be a desaturation or an arousal — so the reason is
     borrowed the moment such a record exists. This leg pins today's behaviour, and the 2026-10-21
     corpus run measured that population at 0 of 40 records: every unplaced name sits beside a placed
     one. So the reason is reachable in theory and unreached on this corpus, and a repair with no
     record behind it would be a guess. */
  const s9 = deriveIsleepsWorkbook(mk(profile(240), flow([['Desaturation', 'N2']])), 'SN8');
  ok('a record scored only in unplaced names is null', s9.ahi, null);
  ok('…under the unscored reason', s9.nullReason, 'no-respiratory-scoring');
  ok('…and its name is visible rather than dropped', s9.otherTokens, { Desaturation: 1 });

  /* the unsuffixed ISRUC workbook — a named refusal, and no basename leaves the process */
  const u = deriveRecord({ kind: 'unsuffixed', recordId: 'subgroupII/65#unsuffixed' });
  ok('an unsuffixed workbook names no scorer', u.scorer, null);
  ok('…and refuses with its own reason', u.nullReason, 'no-scorer-1-workbook');
  ok('…and its id carries no basename', /#unsuffixed$/.test(u.recordId), true);
  ok(
    '…and every channel it never opened is null, never 0',
    [u.epochsWithStage, u.sleepEpochs, u.tstHours, u.counts, u.apneas, u.hypopneas, u.respAnywhere, u.unscoredEpochs],
    [null, null, null, null, null, null, null, null]
  );
  throws('pooled refuses a row with no AHI', () => pooledOf([{ ahi: 3 }, { ahi: null }]), /no AHI/);
  ok('CONTROL · pooled reads derived rows', pooledOf([{ ahi: 3 }, { ahi: 1 }]).distribution.min, 1);
  /* Shrike 383 D1: an unscored epoch mid-night is counted, with the events it took out of the index */
  {
    const night = sleepEpochs(4, 'OH');
    night[60] = { A: '61', B: 'U', E: 'OA' };
    night[61] = { A: '62', B: '', E: 'OH' };
    const tail = [
      { A: '121', B: '', E: '' },
      { A: '122', B: '', E: '' }
    ];
    const ru = deriveIsrucWorkbook(openWorkbook(isrucSheet([...night, ...tail])), 'sub/u');
    ok('a U epoch and a blank epoch inside the night count as unscored; the trailing blanks do not', ru.unscoredEpochs, 2);
    ok('…and the respiratory events they hold are counted beside the index', ru.respUnscored, 2);
    ok('…while the index itself stays over the scored sleep epochs', [ru.sleepEpochs, ru.counts.OH, ru.counts.OA], [118, 4, 0]);
    const rc = deriveIsrucWorkbook(openWorkbook(isrucSheet(sleepEpochs(4, 'OH'))), 'sub/uc');
    ok('CONTROL · a fully scored night carries 0 unscored epochs', [rc.unscoredEpochs, rc.respUnscored], [0, 0]);
  }

  /* the lock file and the duplicate pair */
  ok('an Excel owner file is not a recording', isLockFile('~$SN1.xlsx'), true);
  ok('…and a real workbook is', isLockFile('SN1.xlsx'), false);
  const pair = markDuplicates([
    { recordId: 'subgroupII/17', contentHash: 'aaaaaaaaaaaa', ahi: 48.3, nullReason: null, duplicateOf: null },
    { recordId: 'subgroupIII/2/1', contentHash: 'aaaaaaaaaaaa', ahi: 48.3, nullReason: null, duplicateOf: null },
    { recordId: 'subgroupII/18', contentHash: 'bbbbbbbbbbbb', ahi: 7, nullReason: null, duplicateOf: null }
  ]);
  ok('the first copy of a workbook keeps the record', pair[0].duplicateOf, null);
  ok('…and the second names it', pair[1].duplicateOf, 'subgroupII/17');
  ok('…while a different workbook is untouched', pair[2].duplicateOf, null);
  const dupSum = summarize(pair);
  ok('a duplicate still derives its index', dupSum.derived, 3);
  ok('…and the distinct population is reported beside it', [dupSum.duplicates, dupSum.distinctDerived], [1, 2]);
  ok(
    'coverage sums the unscored span over derived rows',
    coverageOf([
      { ahi: 1, unscoredEpochs: 3, respUnscored: 1 },
      { ahi: 2, unscoredEpochs: 0, respUnscored: 0 }
    ]),
    { measured: true, unscoredEpochs: 3, respUnscored: 1, records: 1 }
  );
  ok('…and a set whose rows cannot carry it is unmeasured, never 0', coverageOf([{ ahi: 1 }]), { measured: false, unscoredEpochs: null, respUnscored: null, records: null });
  ok('…and the distinct figures count the subjects, not the files', dupSum.distinct.derived, 2);
  ok('…so a band loses the repeated copy', dupSum.distinct.bands.over30, 1);
  ok('…while the all-files band still carries both', dupSum.bands.over30, 2);
  /* THE CONTROL: a set with no duplicate must read identical figures in both fields. A `distinct`
     block that differs there would be filtering on something other than `duplicateOf`. */
  const cleanSum = summarize([
    { recordId: 'a', contentHash: 'aaaaaaaaaaaa', ahi: 4, nullReason: null, duplicateOf: null },
    { recordId: 'b', contentHash: 'bbbbbbbbbbbb', ahi: 20, nullReason: null, duplicateOf: null }
  ]);
  ok(
    'with no duplicate the two populations agree on every figure',
    [cleanSum.distinct.derived, cleanSum.distinct.distribution, cleanSum.distinct.bands],
    [cleanSum.derived, cleanSum.distribution, cleanSum.bands]
  );
  /* THE DECOY: a null row carries no `ahi`, so it belongs to neither population even when its hash
     repeats one that derived. */
  const decoySum = summarize([
    { recordId: 'a', contentHash: 'cccccccccccc', ahi: 11, nullReason: null, duplicateOf: null },
    { recordId: 'b', contentHash: 'cccccccccccc', ahi: null, nullReason: 'no-respiratory-scoring', duplicateOf: 'a' }
  ]);
  ok('a null row joins neither population', [decoySum.derived, decoySum.distinct.derived, decoySum.nulls], [1, 1, 1]);
  /* The quantile moves when the repeated copy sits off centre, which is the whole question the row
     asks. Five files, four subjects: the median of 1·2·3·9 is 3 with the copy and 2.5 without. */
  const moved = summarize(
    markDuplicates([
      { recordId: 'a', contentHash: 'a1a1a1a1a1a1', ahi: 1, nullReason: null, duplicateOf: null },
      { recordId: 'b', contentHash: 'b2b2b2b2b2b2', ahi: 2, nullReason: null, duplicateOf: null },
      { recordId: 'c', contentHash: 'b2b2b2b2b2b2', ahi: 2, nullReason: null, duplicateOf: null },
      { recordId: 'd', contentHash: 'c3c3c3c3c3c3', ahi: 3, nullReason: null, duplicateOf: null },
      { recordId: 'e', contentHash: 'd4d4d4d4d4d4', ahi: 9, nullReason: null, duplicateOf: null }
    ])
  );
  ok('a repeated copy off centre moves the pooled median', moved.distribution.median, 2);
  ok('…and the distinct median differs from it', moved.distinct.distribution.median, 3);
  ok('a row with no hash is never a duplicate', markDuplicates([{ recordId: 'x', ahi: null, nullReason: 'no-scorer-1-workbook', duplicateOf: null }])[0].duplicateOf, null);

  /* the summary and the criterion */
  const sum = summarize([
    { ahi: 1, nullReason: null },
    { ahi: 9, nullReason: null },
    { ahi: 40, nullReason: null },
    { ahi: null, nullReason: 'no-respiratory-scoring' }
  ]);
  ok('the summary counts the derived records', [sum.records, sum.derived, sum.nulls], [4, 3, 1]);
  ok('…and the nulls by reason', sum.byReason, { 'no-respiratory-scoring': 1 });
  ok('…and the severity bands', [sum.bands.under5, sum.bands.from5to15, sum.bands.from15to30, sum.bands.over30], [1, 1, 0, 1]);
  ok('…and the distribution ends', [sum.distribution.min, sum.distribution.max], [1, 40]);
  const full = {
    isruc: { records: 127, derived: 115, byReason: { 'no-respiratory-scoring': 11, 'no-scorer-1-workbook': 1 }, distribution: { median: 8 }, bands: { under5: 35 } },
    isleeps: { records: 40, derived: 39, byReason: { 'no-event-stage-column': 1 } }
  };
  ok('the survey counts agree with themselves', disagreements(full, null), []);
  const short = JSON.parse(JSON.stringify(full));
  short.isruc.derived = 116;
  ok('one derived record too many is a disagreement', disagreements(short, null).length, 1);
  const pooled = JSON.parse(JSON.stringify(full));
  pooled.isruc.byReason['no-respiratory-scoring'] = 0;
  ok('a reason that stops appearing is a disagreement', disagreements(pooled, null).length, 1);
  ok('a private expectation adds the distribution comparison', disagreements(full, { isruc: { distribution: { median: 99 } } }).length, 1);
  ok('…and a band of the distribution too', disagreements(full, { isruc: { bands: { under5: 34 } } }).length, 1);
  ok('…while the committed counts alone compare nothing clinical', disagreements(full, null), []);

  /* the verdict */
  const vFull = verdictFor({ bySet: full, rows: new Array(167).fill({}), expect: null, commit: 'abc1234', enumerated: 167 });
  ok('the whole population with no disagreement is PASS', vFull.status, 'PASS');
  ok('…over the pre-stated criterion', [vFull.criterion.name, vFull.criterion.threshold, vFull.criterion.direction], ['survey_count_match', 0, 'lte']);
  ok('…and the population adds up', vFull.population.checked + vFull.population.excluded, vFull.population.eligible);
  ok('…and it names what it compared', vFull.result.compared, 'counts');
  const vNone = verdictFor({ bySet: {}, rows: [], expect: null, commit: 'abc1234' });
  ok('examining nothing is NOT_RUN, never PASS', vNone.status, 'NOT_RUN');
  ok('…with a null result (§∅)', vNone.result, null);
  ok('…and a reason', /mount is absent/.test(vNone.reason), true);
  const vPart = verdictFor({ bySet: { isleeps: full.isleeps }, rows: new Array(40).fill({}), expect: null, commit: 'abc1234', enumerated: 40, partial: true });
  ok('a narrower scope is SHORTFALL, never PASS', vPart.status, 'SHORTFALL');
  const vMore = verdictFor({ bySet: full, rows: new Array(168).fill({}), expect: null, commit: 'abc1234', enumerated: 168 });
  ok('a population one record larger than the survey stays a valid object', vMore.population, { checked: 168, eligible: 168, excluded: 0 });
  ok('…and the survey total rides the result rather than the population', vMore.result.surveyEligible, 167);
  ok('…and an unexamined enumerated record is EXCLUDED, never absent', verdictFor({ bySet: full, rows: new Array(100).fill({}), expect: null, commit: 'abc1234', enumerated: 168 }).population, {
    checked: 100,
    eligible: 168,
    excluded: 68
  });
  const vBad = verdictFor({ bySet: short, rows: new Array(167).fill({}), expect: null, commit: 'abc1234', enumerated: 167 });
  ok('a disagreement is FAIL', vBad.status, 'FAIL');
  ok('…and the reason names the count', /1 disagreement/.test(vBad.reason), true);
  ok('every verdict validates', Verdict.validate(vBad).ok, true);

  /* exits. Shrike 2391 — an absent corpus root left with 0 */
  const gone = spawnSync(process.execPath, [process.argv[1], '--root', join(process.argv[1], 'no-such-root')], { encoding: 'utf8' });
  ok('an absent corpus root exits 2', gone.status, 2);
  ok('…and the object still says NOT_RUN', JSON.parse(gone.stdout).status, 'NOT_RUN');
  ok('FAIL and SHORTFALL keep 1, PASS keeps 0', [runExit('FAIL'), runExit('SHORTFALL'), runExit('PASS')], [1, 1, 0]);

  /* argv */
  ok('the default set is both', parseArgs([]).set, 'both');
  ok('a root is read', parseArgs(['--root', '/x']).root, '/x');
  throws('an unread token refuses', () => parseArgs(['--sett', 'isruc']), /unread argv token/);
  throws('an unknown set refuses', () => parseArgs(['--set', 'shhs']), /--set must be/);
  throws('a negative limit refuses', () => parseArgs(['--limit', '-1']), /--limit must be/);

  if (fails.length) {
    for (const f of fails) console.error(`  ✗ ${f}`);
    console.error(`${fails.length} of ${n} selftests FAILED`);
    process.exit(1);
  }
  console.log(`all ${n} selftests passed`);
}

/* ── entry ────────────────────────────────────────────────────────────────────────────────────── */

/* A run that examined nothing could not look, so it is 2. A narrower scope than the survey stays 1, as before. */
const runExit = (status) => exitFor(status, { couldNotLook: true, failOn: ['SHORTFALL'] });

const DIRECT = isCliEntry(import.meta.url);
if (DIRECT) {
  let opt;
  try {
    opt = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`derive-open-ahi: ${err.message}`);
    process.exit(2);
  }
  if (opt.selftest) {
    selftest();
  } else if (opt.sample) {
    console.log(JSON.stringify(verdictFor({ bySet: {}, rows: [], expect: null, commit: null }), null, 1));
  } else if (!existsSync(opt.root)) {
    const v = verdictFor({ bySet: {}, rows: [], expect: null, commit: headCommit() });
    console.error(`derive-open-ahi: the corpus root ${opt.root} is absent — nothing examined`);
    console.log(JSON.stringify(v, null, 1));
    process.exit(runExit(v.status));
  } else {
    const { rows, bySet, verdict } = run(opt);
    if (opt.json) {
      console.log(JSON.stringify({ verdict, bySet, rows }, null, 1));
    } else {
      for (const [set, s] of Object.entries(bySet)) {
        console.log(`\n${set}: ${s.derived} derived, ${s.nulls} null of ${s.records} record(s)`);
        for (const [r, k] of Object.entries(s.byReason).sort()) console.log(`  null ${r}: ${k}`);
        if (s.distribution)
          console.log(
            `  AHI min ${s.distribution.min} · p25 ${s.distribution.p25} · median ${s.distribution.median} · p75 ${s.distribution.p75} · max ${s.distribution.max} · mean ${s.distribution.mean}`
          );
        if (s.coverage.measured)
          console.log(
            `  unscored epochs inside the night: ${s.coverage.unscoredEpochs} over ${s.coverage.records} derived record(s), holding ${s.coverage.respUnscored} respiratory event(s) the index does not count`
          );
        if (s.duplicates) console.log(`  duplicates: ${s.duplicates} record(s) repeat an earlier workbook byte for byte — ${s.distinctDerived} distinct derived`);
        console.log(`  bands: ${s.bands.under5} under 5 · ${s.bands.from5to15} from 5 to 15 · ${s.bands.from15to30} from 15 to 30 · ${s.bands.over30} at 30 or above`);
        const ctx = Object.entries(s.vocabulary.context || {});
        if (ctx.length) console.log(`  respiratory context declined by name: ${ctx.map(([t, n]) => `${t} ${n}`).join(' · ')}`);
        if (s.vocabulary.measured) {
          const un = s.vocabulary.unnamedTokens
            ? `${s.vocabulary.unnamedOccurrences} occurrence(s) of ${s.vocabulary.unnamedTokens} token(s) this tool cannot name, over ${s.vocabulary.unnamedRows} epoch row(s)`
            : 'every event name placed';
          console.log(`  vocabulary: ${un}${s.vocabulary.unmeasuredRecords ? ` · ${s.vocabulary.unmeasuredRecords} record(s) carry no tally` : ''}`);
        } else console.log(`  vocabulary: not measured over ${s.vocabulary.unmeasuredRecords} record(s)`);
        if (s.vocabulary.positionShiftMeasured && s.vocabulary.positionShiftRows)
          console.log(
            `  position column shifted into the event column: ${s.vocabulary.positionShiftRows} epoch(s) in ${s.vocabulary.positionShiftRecords} record(s) have no event cell — in the denominator, unscorable`
          );
        if (s.vocabulary.positionCodeUnexplained) console.log(`  position code beside a real position: ${s.vocabulary.positionCodeUnexplained} row(s) — a shape this tool has not measured`);
        if (s.vocabulary.hrGlueMeasured && s.vocabulary.hrGlueTokens)
          console.log(
            `  event glued into the HR cell: ${s.vocabulary.hrGlueTokens} token(s) recovered from ${s.vocabulary.hrGlueRows} row(s) in ${s.vocabulary.hrGlueRecords} record(s); ${s.vocabulary.hrGlueDuplicates} dropped as duplicates of the event cell, ${s.vocabulary.hrGlueShiftRows} recovered from a shifted row`
          );
        if (s.duplicates && s.distinct.distribution) {
          const d = s.distinct.distribution;
          console.log(`  distinct subjects: ${s.distinct.derived} derived · median ${d.median} · p25 ${d.p25} · p75 ${d.p75} · mean ${d.mean}`);
          console.log(
            `  distinct bands: ${s.distinct.bands.under5} under 5 · ${s.distinct.bands.from5to15} from 5 to 15 · ${s.distinct.bands.from15to30} from 15 to 30 · ${s.distinct.bands.over30} at 30 or above`
          );
        }
      }
      const unread = rows.filter((r) => r.nullReason === 'unreadable');
      for (const r of unread) console.log(`  unreadable ${r.recordId}: ${r.error}`);
      console.log(`\n${verdict.status} — ${verdict.reason || 'the derivation reproduces the survey counts'}`);
      console.log(JSON.stringify(verdict, null, 1));
    }
    process.exit(runExit(verdict.status));
  }
}
