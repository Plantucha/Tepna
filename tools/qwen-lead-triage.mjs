#!/usr/bin/env node
/*
 * tools/qwen-lead-triage.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * FIRST-PASS TRIAGE OF THE LOCAL MODEL'S LEADS THROUGH THE ANTHROPIC BATCH API
 * (owner 2026-11-23: "Use API coder to triage Qwen work"; brief LOCAL-QWEN-SWEEPS-2026-11-22 §3.4–3.6).
 *
 * The compute feeder writes leads that pass the mechanical check to
 * `<git common dir>/tepna-mutation/compute-feeder/leads/*.kept.jsonl`. No bird had triaged one of
 * them: 312 kept leads and no `triage.jsonl` on 2026-11-23. This tool sends each lead, with the code
 * around its site at origin/main, to the API model and asks the lens question again.
 *
 *   node tools/qwen-lead-triage.mjs pack     [--limit N] [--model M] [--windows]   # dedupe, re-check at origin/main, group by file
 *   node tools/qwen-lead-triage.mjs submit   --cap-usd N [--model M] [--dry-run]
 *   node tools/qwen-lead-triage.mjs poll
 *   node tools/qwen-lead-triage.mjs collect                  # writes the lens ledgers
 *   node tools/qwen-lead-triage.mjs report                   # per-lens counts against the §3.5 band
 *   node tools/qwen-lead-triage.mjs --selftest
 *
 * WHAT THE OUTPUT IS. Every ledger line carries `triagedBy: "api:<model>"`. It is a first pass, not a
 * bird's triage: a bird re-reads the site before any residue row or fix (brief §3.4), and a bird
 * spot-checks a sample before a lens keep, narrow or retire decision. An `unsure` answer goes to
 * `api-unsure.jsonl`, never into the ledger, so the ledger keeps the brief's three-word vocabulary.
 *
 * COST. The key draws on a promotional API grant that expires 2026-12-20 19:00 EST (Kestrel #10011).
 * Several tools spend it, and their ledgers do not add up to the Console: on 2026-11-29 nine local
 * ledgers in three places held about $76 of the $90.93 the Console showed spent. So the local ledgers
 * cannot gate a submit. `--cap-usd` is the HEADROOM for this one submit, read from
 * platform.claude.com/settings/billing just before it (balance minus the floor the owner set); there
 * is no default. `submit` refuses when the estimate passes it, and prints the local ledger totals for
 * information only. The key is never printed; every line written to disk passes `scrub`.
 * The code it sends is this public repository's own source at origin/main.
 *
 * MODEL. `--model` picks the model; `MODELS` holds its list price beside it, so the estimate and the
 * recorded cost follow the model. The default is memory-program.mjs's MODEL. Each batch row records
 * its model; a row written before 2026-11-29 carries none and ran on that default.
 *
 * CACHE. The pack is sorted by file, then line. Each request carries the file's code block first, the
 * same bytes for every packed lead in that file, and the lead after it.
 * When a file holds two or more packed leads, a cache breakpoint sits after the code block, so the
 * second and later leads can read it from the cache. `collect` prints the cache read ratio per batch.
 * The code block is the whole file by default. `--windows` sends only the merged ±CONTEXT_LINES windows.
 * On 86 bird-judged leads (2026-11-29, Kestrel #10050) Sonnet 5.5 agreed with the bird on 51 with whole
 * files and on 38 with windows.
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isCliEntry, positionalArgs, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { CHARS_PER_TOKEN, MODEL as DEFAULT_MODEL, resolveKey, scrub, spent as memorySpent, stateDir as memoryStateDir } from './memory-program.mjs';
import { checkLeads, LENSES, readLeads, repoSource } from './qwen-lead-check.mjs';

export const CONTEXT_LINES = 60; /* lines each side of the site; an absence verdict needs the caller's guard */
export const MAX_OUT = 8000;
export const EST_OUT_TOKENS = 1500; /* pre-submit estimate per request; the ledger records the real usage */
/* List prices in $ per MTok and the cache-read multiplier (claude-api reference, cached 2026-11-03). */
export const MODELS = {
  'claude-opus-5-5': { inPerMTok: 4, outPerMTok: 20, cacheRead: 0.05 },
  'claude-sonnet-5-5': { inPerMTok: 2, outPerMTok: 10, cacheRead: 0.05 }
};
export const BATCH_FACTOR = 0.5; /* the Batch API bills half the list price */
export const CACHE_WRITE = 1.25; /* 5-minute TTL */
export function priceOf(model) {
  const p = MODELS[model];
  if (!p) throw new Error(`no price for model ${JSON.stringify(model)}; known: ${Object.keys(MODELS).join(', ')}`);
  return p;
}
/* Batch cost of one answer from its usage. The API omits a cache count it did not use. */
export function batchUsd(model, u) {
  const p = priceOf(model);
  const inTok = u.input_tokens + (u.cache_creation_input_tokens ?? 0) * CACHE_WRITE + (u.cache_read_input_tokens ?? 0) * p.cacheRead; // absence-ok: an unused cache count is omitted by the API, and none is billed
  return (BATCH_FACTOR * (inTok * p.inPerMTok + u.output_tokens * p.outPerMTok)) / 1e6;
}
/* Share of input tokens served from the cache; null when no input was counted. */
export function cacheRatio(usages) {
  let read = 0;
  let all = 0;
  for (const u of usages) {
    read += u.cache_read_input_tokens ?? 0; // absence-ok: an omitted count is an unused cache
    all += u.input_tokens + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0); // absence-ok: as above
  }
  return all > 0 ? read / all : null;
}
const API = 'https://api.anthropic.com/v1/messages/batches';
const HEADERS = (key) => ({ 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' });

export const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['verdict', 'reason', 'fix'],
  properties: {
    verdict: { type: 'string', enum: ['confirmed', 'rejected', 'unsure'] },
    reason: { type: 'string' },
    fix: { type: ['string', 'null'] }
  }
};

export const SYSTEM = `You check one lead that a small local model wrote about one line of a JavaScript or Python file in a physiological-signal analysis repository.
The lead names a lens, the house rule for that lens, and one question about the marked line. You get the code around the line, as it stands now.

Answer the lens question for the marked line only:
- "confirmed": the marked line breaks the rule, and you can say which value or path shows it.
- "rejected": the line obeys the rule. Typical cases: the zero is a true count, a sum accumulator, an index, a real measured value, a length, or a layout number; the date is built from a numeric floating time and read with getUTC*; the number is not shown to the user or a badge sits on the same card.
- "unsure": the answer depends on code you cannot see (for example a caller in another file). Say what you would need.

reason: at most 60 words, plain English, naming the variable and the path. Do not repeat the lead's claim back.
fix: for "confirmed" only, one sentence on the smallest repair that keeps absence visible (null plus a named reason or count); else null.
Judge the code, not the lead. The local model is often wrong.`;

/* ── paths ──────────────────────────────────────────────────────────────── */
const mutationDir = () => join(memoryStateDir(), '..');
export const leadsDir = () => join(mutationDir(), 'compute-feeder', 'leads');
export const ledgerPath = (lens) => join(mutationDir(), 'qwen-sweeps', lens, 'triage.jsonl');
function stateDir() {
  const d = join(mutationDir(), 'qwen-lead-triage');
  mkdirSync(d, { recursive: true });
  return d;
}
// A torn state line is skipped and named on stderr, never read as a row with no fields.
const readJsonl = (p) => {
  if (!existsSync(p)) return [];
  const rows = readLeads(p);
  const whole = rows.filter((r) => !(r && typeof r === 'object' && 'malformedLine' in r));
  if (whole.length < rows.length) console.error(`⚠ ${p}: ${rows.length - whole.length} torn line(s) skipped`);
  return whole;
};
function arg(flag, dflt) {
  const i = process.argv.indexOf(flag);
  return i > 0 ? process.argv[i + 1] : dflt;
}
function key() {
  const r = resolveKey({
    keyVar: 'ANTHROPIC_API_KEY',
    keyFile: join(homedir(), '.config', 'tepna', 'anthropic.env'),
    env: process.env,
    exists: existsSync,
    mode: (p) => statSync(p).mode,
    read: (p) => readFileSync(p, 'utf8')
  });
  if (!r.key) throw new Error(`no key: ${r.reason}`);
  return r.key;
}

/* ── pure helpers (selftested) ──────────────────────────────────────────── */
export const leadKey = (l) => `${l.lens}|${l.file}|${String(l.quote).trim()}`;

/* The first lead per key wins; a key already in a ledger is skipped. */
export function dedupe(leads, seen = new Set()) {
  const out = [];
  const keys = new Set(seen);
  for (const l of leads) {
    const k = leadKey(l);
    if (keys.has(k)) continue;
    keys.add(k);
    out.push(l);
  }
  return out;
}

/* The line in `text` whose trim equals the quote, nearest to the lead's line; null when none. */
export function locate(text, quote, near) {
  const q = String(quote).trim();
  let best = null;
  text.split('\n').forEach((l, i) => {
    if (l.trim() === q && (best == null || Math.abs(i + 1 - near) < Math.abs(best - near))) best = i + 1;
  });
  return best;
}

/* Numbered lines around `line` (1-based), the marked line prefixed with ">>". */
export function excerpt(text, line, span = CONTEXT_LINES) {
  const lines = text.split('\n');
  const lo = Math.max(1, line - span);
  const hi = Math.min(lines.length, line + span);
  const out = [];
  for (let n = lo; n <= hi; n++) out.push(`${n === line ? '>>' : '  '}${String(n).padStart(6)}  ${lines[n - 1]}`);
  return out.join('\n');
}

/* Merged [lo, hi] line ranges (1-based) covering `span` lines each side of every line in `at`. */
export function windows(at, total, span = CONTEXT_LINES) {
  const out = [];
  for (const n of [...at].sort((a, b) => a - b)) {
    const lo = Math.max(1, n - span);
    const hi = Math.min(total, n + span);
    const last = out[out.length - 1];
    if (last && lo <= last[1] + 1) last[1] = Math.max(last[1], hi);
    else out.push([lo, hi]);
  }
  return out;
}

/* The file's code block, the same bytes for every lead in the file: numbered lines, no marker. */
export function fileBlock(file, text, at, span = CONTEXT_LINES) {
  /* span = Infinity gives one window, lines 1..end: the whole file. */
  const lines = text.split('\n');
  const parts = windows(at, lines.length, span).map(([lo, hi]) => {
    const out = [];
    for (let n = lo; n <= hi; n++) out.push(`  ${String(n).padStart(6)}  ${lines[n - 1]}`);
    return out.join('\n');
  });
  return `File: ${file} (origin/main)\n\n<code>\n${parts.join('\n   ...\n')}\n</code>`;
}

/* The per-lead question, sent after the code block. */
export function leadMessage(lead, curLine) {
  const lens = LENSES[lead.lens];
  return `Lens: ${lead.lens}
Rule: ${lens.rule}
Question: ${lens.question}
File: ${lead.file}, marked line ${curLine} (the line numbered ${curLine} in the code above)
Local model's claim: ${lead.claim}`;
}

/* Pre-submit estimate. A file's code block is billed once in full and at the cache-read rate after. */
export function estimateUsd(pack, model = DEFAULT_MODEL) {
  const p = priceOf(model);
  const seen = new Set();
  let inTok = 0;
  for (const o of pack) {
    const code = (o.code ?? '').length / CHARS_PER_TOKEN; // absence-ok: a row without a code block sends none
    const cached = o.cache && seen.has(o.lead?.file);
    if (o.cache) seen.add(o.lead?.file);
    inTok += (o.chars - (o.code ?? '').length) / CHARS_PER_TOKEN + 500 + (cached ? code * p.cacheRead : o.cache ? code * CACHE_WRITE : code); // absence-ok: as above
  }
  return (BATCH_FACTOR * (inTok * p.inPerMTok + pack.length * EST_OUT_TOKENS * p.outPerMTok)) / 1e6;
}

/* The ledger line for one answer, or null when the answer is not a ledger verdict. */
export function ledgerLine(entry, answer, meta) {
  if (!answer || !['confirmed', 'rejected'].includes(answer.verdict)) return null;
  return {
    lens: entry.lens,
    file: entry.file,
    line: entry.line,
    quote: entry.quote,
    ref: entry.ref,
    verdict: answer.verdict,
    reason: answer.reason,
    fix: answer.fix ?? null,
    triagedBy: `api:${meta.model}`,
    batch: meta.batch,
    at: meta.at
  };
}

/* Per-lens counts. A lens under 30 triaged leads reports no rate: the §3.5 band needs 30. */
/* A row repeated from one batch (a collect that stopped part-way, then ran again) counts once, and the
   repeat counts as `repeated` (Shrike 636 F2). */
export function tally(lines) {
  const by = {};
  const seen = new Set();
  for (const l of lines) {
    if (!by[l.lens]) by[l.lens] = { confirmed: 0, rejected: 0, duplicate: 0, repeated: 0 }; // absence-ok: counters of answers seen
    const t = by[l.lens];
    if (l.batch != null) {
      const k = [l.batch, l.lens, l.file, l.line, l.quote].join('\t');
      if (seen.has(k)) {
        t.repeated++;
        continue;
      }
      seen.add(k);
    }
    if (l.verdict in t) t[l.verdict]++;
  }
  for (const t of Object.values(by)) {
    t.triaged = t.confirmed + t.rejected + t.duplicate;
    t.confirmedRate = t.triaged >= 30 ? t.confirmed / t.triaged : null;
  }
  return by;
}

/* ── commands ───────────────────────────────────────────────────────────── */
function allLedgerLines() {
  return Object.keys(LENSES).flatMap((lens) => readJsonl(ledgerPath(lens)));
}
function spentHere() {
  /* A row without a cost is unknown spend, never $0: NaN makes the cap refuse (fail closed). */
  return readJsonl(join(stateDir(), 'results.jsonl')).reduce((s, r) => s + (Number.isFinite(r.usd) ? r.usd : Number.NaN), 0);
}

export function cmdPack() {
  const dir = leadsDir();
  const files = existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith('.kept.jsonl')) : [];
  const raw = files.flatMap((n) => readLeads(join(dir, n)));
  const seen = new Set([...allLedgerLines(), ...readJsonl(join(stateDir(), 'api-unsure.jsonl'))].map(leadKey));
  const uniq = dedupe(raw, seen);
  const src = repoSource();
  const { kept, dropped } = checkLeads(uniq, src);
  const limit = Number(arg('--limit', 0));
  const model = arg('--model', DEFAULT_MODEL);
  priceOf(model);
  const span = process.argv.includes('--windows') ? CONTEXT_LINES : Number.POSITIVE_INFINITY;
  const located = [];
  for (const lead of limit > 0 ? kept.slice(0, limit) : kept) {
    const cur = src.fileAt(src.mainRef, lead.file);
    const at = cur == null ? null : locate(cur, lead.quote, lead.line);
    if (at == null) {
      dropped['not-located'] = (dropped['not-located'] || 0) + 1; // absence-ok: a count of dropped leads
      continue;
    }
    located.push({ lead: { ...lead, line: at, ref: src.mainRef }, cur });
  }
  located.sort((a, b) => (a.lead.file < b.lead.file ? -1 : a.lead.file > b.lead.file ? 1 : a.lead.line - b.lead.line));
  const byFile = new Map();
  for (const o of located) byFile.set(o.lead.file, [...(byFile.get(o.lead.file) || []), o]);
  const pack = [];
  for (const [file, group] of byFile) {
    const code = fileBlock(
      file,
      group[0].cur,
      group.map((o) => o.lead.line),
      span
    );
    for (const o of group) {
      const text = leadMessage(o.lead, o.lead.line);
      pack.push({ lead: o.lead, code, text, cache: group.length > 1, chars: code.length + text.length + SYSTEM.length });
    }
  }
  writeFileSync(join(stateDir(), 'pack.jsonl'), pack.map((o) => JSON.stringify(o)).join('\n') + (pack.length ? '\n' : ''));
  console.log(
    `kept-lead files ${files.length} · leads ${raw.length} · unique and untriaged ${uniq.length} · packed ${pack.length} in ${byFile.size} files · ${span === CONTEXT_LINES ? `±${CONTEXT_LINES}-line windows` : 'whole files'}`
  );
  console.log(`dropped before packing: ${JSON.stringify(dropped)}`);
  console.log(`estimate $${estimateUsd(pack, model).toFixed(2)} at ${model} (batch price)`);
}

export async function cmdSubmit() {
  const cap = Number(arg('--cap-usd', Number.NaN));
  if (!(cap > 0)) throw new Error('--cap-usd is required: read the balance at platform.claude.com/settings/billing first');
  const model = arg('--model', DEFAULT_MODEL);
  priceOf(model);
  const pack = readJsonl(join(stateDir(), 'pack.jsonl'));
  if (!pack.length) throw new Error('nothing packed');
  if (pack.some((o) => o.code == null)) throw new Error('the pack predates the per-file layout; re-run pack');
  const est = estimateUsd(pack, model);
  const local = spentHere() + memorySpent();
  console.log(`requests ${pack.length} · model ${model} · estimate $${est.toFixed(2)} · headroom $${cap} · local ledgers $${local.toFixed(2)} (information only; the Console is the truth)`);
  if (!(est <= cap)) throw new Error('refused: the estimate passes the headroom read from the Console');
  if (process.argv.includes('--dry-run')) return;
  const requests = pack.map((o, i) => ({
    custom_id: `t${String(i).padStart(4, '0')}`,
    params: {
      model,
      max_tokens: MAX_OUT,
      thinking: { type: 'adaptive' },
      output_config: { effort: 'medium', format: { type: 'json_schema', schema: SCHEMA } },
      system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }],
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: o.code, ...(o.cache ? { cache_control: { type: 'ephemeral' } } : {}) },
            { type: 'text', text: o.text }
          ]
        }
      ]
    }
  }));
  const k = key();
  const res = await fetch(API, { method: 'POST', headers: HEADERS(k), body: JSON.stringify({ requests }) });
  const body = await res.text();
  if (!res.ok) throw new Error(scrub(`submit ${res.status}: ${body.slice(0, 600)}`, k));
  const batch = JSON.parse(body);
  const map = Object.fromEntries(requests.map((r, i) => [r.custom_id, pack[i].lead]));
  appendFileSync(join(stateDir(), 'batches.jsonl'), JSON.stringify({ id: batch.id, at: new Date().toISOString(), model, n: requests.length, est, map }) + '\n');
  console.log(`submitted ${batch.id} (${requests.length} requests)`);
}

const pending = () => {
  const collected = new Set(readJsonl(join(stateDir(), 'collected.jsonl')).map((c) => c.id));
  return readJsonl(join(stateDir(), 'batches.jsonl')).filter((b) => !collected.has(b.id));
};

/* Every API read checks the status, as submit does. An error body is never read as a batch status
   (Shrike 636 F1): the throw reaches the CLI wrapper, which exits 1. */
export async function apiText(url, k, what, get = fetch) {
  const res = await get(url, { headers: HEADERS(k) });
  const body = await res.text();
  if (!res.ok) throw new Error(scrub(`${what} ${res.status}: ${body.slice(0, 600)}`, k));
  return body;
}
export const apiJson = async (url, k, what, get = fetch) => JSON.parse(await apiText(url, k, what, get));

export async function cmdPoll() {
  const k = key();
  for (const b of pending()) {
    const r = await apiJson(`${API}/${b.id}`, k, `poll ${b.id}`);
    console.log(`${b.id} ${r.processing_status} ${JSON.stringify(r.request_counts)}`);
  }
}

/* Plan one ended batch: every row to append, and the counts, with no write. A torn results line throws
   here, before any write, so the batch stays pending and a re-run starts clean (Shrike 636 F2). */
export function planBatch(lines, b, { model, at, k, sd = stateDir() }) {
  const parsed = lines.map((line, i) => {
    try {
      return JSON.parse(line);
    } catch {
      throw new Error(`${b.id}: results line ${i + 1} did not parse; nothing written, the batch stays pending`);
    }
  });
  const writes = [];
  const n = { confirmed: 0, rejected: 0, unsure: 0, failed: 0 };
  let usd = 0;
  const usages = [];
  for (const r of parsed) {
    const lead = b.map?.[r.custom_id];
    if (!lead) {
      n.failed++;
      writes.push([join(sd, 'errors.jsonl'), { custom_id: r.custom_id, error: 'custom_id not in the batch map' }]);
      continue;
    }
    if (r.result?.type !== 'succeeded') {
      n.failed++;
      writes.push([join(sd, 'errors.jsonl'), { lead, result: r.result }]);
      continue;
    }
    const m = r.result.message;
    const u = m.usage || {};
    const cost = batchUsd(model, u);
    usages.push(u);
    usd += cost;
    const text = (m.content || [])
      .filter((c) => c.type === 'text')
      .map((c) => c.text)
      .join('');
    let answer = null;
    try {
      answer = JSON.parse(text);
    } catch {
      /* a refusal or a cut answer: counted as failed, kept in results */
    }
    writes.push([join(sd, 'results.jsonl'), { lead, stop: m.stop_reason, usage: u, usd: cost, answer }]);
    if (!answer) {
      n.failed++;
      continue;
    }
    const row = ledgerLine(lead, answer, { model, batch: b.id, at });
    if (row) {
      writes.push([ledgerPath(lead.lens), row]);
      n[row.verdict]++;
    } else if (answer.verdict === 'unsure') {
      writes.push([join(sd, 'api-unsure.jsonl'), { ...lead, reason: answer.reason, batch: b.id, at }]);
      n.unsure++;
    } else {
      /* An answer outside the schema is a failed request, not a considered `unsure`: it stays out of
         api-unsure.jsonl, so the next pack offers the lead again (Shrike 636 F3). */
      n.failed++;
      writes.push([join(sd, 'errors.jsonl'), { lead, error: 'answer outside the schema', verdict: answer.verdict ?? null }]);
    }
  }
  return { writes: writes.map(([path, obj]) => [path, `${scrub(JSON.stringify(obj), k)}\n`]), n, usd, usages };
}

export async function cmdCollect() {
  const k = key();
  const sd = stateDir();
  for (const b of pending()) {
    const meta = await apiJson(`${API}/${b.id}`, k, `collect ${b.id}`);
    if (meta.processing_status !== 'ended') {
      console.log(`${b.id} still ${meta.processing_status}`);
      continue;
    }
    const lines = (await apiText(meta.results_url, k, `results ${b.id}`)).split('\n').filter(Boolean);
    const model = b.model ?? DEFAULT_MODEL; // absence-ok: a batch row from before 2026-11-29 ran on the default model
    const at = new Date().toISOString();
    const { writes, n, usd, usages } = planBatch(lines, b, { model, at, k, sd });
    for (const [path, text] of writes) {
      mkdirSync(join(path, '..'), { recursive: true });
      appendFileSync(path, text);
    }
    const ratio = cacheRatio(usages);
    appendFileSync(join(sd, 'collected.jsonl'), JSON.stringify({ id: b.id, at, model, ...n, usd, cacheReadRatio: ratio }) + '\n');
    console.log(`${b.id}: ${JSON.stringify(n)} · $${usd.toFixed(2)} · cache read ratio ${ratio == null ? 'n/a (no input counted)' : `${(100 * ratio).toFixed(1)} %`}`);
  }
  console.log(`this tool's ledger total $${spentHere().toFixed(2)}`);
}

export function cmdReport() {
  const by = tally(allLedgerLines());
  const unsure = readJsonl(join(stateDir(), 'api-unsure.jsonl')).length;
  const usd = spentHere();
  for (const [lens, t] of Object.entries(by)) {
    const rate = t.confirmedRate == null ? `no rate (under 30 triaged)` : `${(100 * t.confirmedRate).toFixed(0)} % confirmed (band: keep at 30 % or more)`;
    console.log(`${lens.padEnd(8)} triaged ${String(t.triaged).padStart(4)} · confirmed ${t.confirmed} · rejected ${t.rejected} · ${rate}`);
  }
  const conf = Object.values(by).reduce((s, t) => s + t.confirmed, 0);
  const repeated = Object.values(by).reduce((s, t) => s + t.repeated, 0);
  // A failed request reaches no ledger, so the per-lens lines cannot show it: read it from collected.jsonl.
  const rows = readJsonl(join(stateDir(), 'collected.jsonl'));
  const failed = rows.filter((c) => Number.isInteger(c.failed)).reduce((s, c) => s + c.failed, 0);
  const unknown = rows.filter((c) => !Number.isInteger(c.failed)).length;
  console.log(`failed requests, in no ledger: ${failed}${unknown ? ` (${unknown} collected row(s) carry no failed count)` : ''} · repeated ledger rows counted once: ${repeated}`);
  console.log(`unsure, held for a bird: ${unsure} · API spend $${usd.toFixed(2)}${conf ? ` · $${(usd / conf).toFixed(3)} per confirmed lead` : ''}`);
  console.log('Every line is an API first pass (triagedBy api:*). A bird re-reads a site before any row or fix.');
}

async function selftest() {
  let ok = 0;
  let fail = 0;
  const ck = (name, got, want) => {
    const pass = JSON.stringify(got) === JSON.stringify(want);
    pass ? ok++ : fail++;
    console.log(`  ${pass ? '✓' : '✕'} ${name}${pass ? '' : ` got ${JSON.stringify(got)} want ${JSON.stringify(want)}`}`);
  };
  const a = { lens: 'absence', file: 'x.js', line: 3, quote: ' const v = r.v || 0; ' }; // absence-ok: selftest fixture text
  ck('dedupe keeps the first lead per lens, file and trimmed quote', dedupe([a, { ...a, line: 9, quote: 'const v = r.v || 0;' }]).length, 1); // absence-ok: selftest fixture text
  ck('dedupe skips a key a ledger already holds', dedupe([a], new Set([leadKey(a)])).length, 0);
  const text = ['a', 'const v = r.v || 0;', 'b', 'c', 'd', 'const v = r.v || 0;', 'e'].join('\n'); // absence-ok: selftest fixture text
  ck('locate picks the matching line nearest the lead', locate(text, 'const v = r.v || 0;', 5), 6); // absence-ok: selftest fixture text
  ck('locate answers null when the quote is gone', locate(text, 'nothing here', 2), null);
  const ex = excerpt(text, 2, 1).split('\n');
  ck('excerpt spans the window and marks the line', [ex.length, ex[1].startsWith('>>'), ex[0].startsWith('  ')], [3, true, true]);
  ck('excerpt clamps at the file start', excerpt(text, 1, 3).split('\n').length, 4);
  const meta = { model: 'm', batch: 'b', at: 't' };
  ck('an unsure answer makes no ledger line', ledgerLine(a, { verdict: 'unsure', reason: 'r', fix: null }, meta), null);
  ck('a null answer makes no ledger line', ledgerLine(a, null, meta), null);
  ck('a confirmed answer names the API as the triager', ledgerLine(a, { verdict: 'confirmed', reason: 'r', fix: 'f' }, meta).triagedBy, 'api:m');
  const rows = Array.from({ length: 30 }, (_, i) => ({ lens: 'clock', verdict: i < 9 ? 'confirmed' : 'rejected' }));
  ck('30 triaged leads give a rate', tally(rows).clock.confirmedRate, 0.3);
  ck('29 triaged leads give no rate', tally(rows.slice(1)).clock.confirmedRate, null);
  ck('the estimate grows with the pack', estimateUsd([{ chars: 3500 }]) < estimateUsd([{ chars: 3500 }, { chars: 3500 }]), true);
  ck('Sonnet estimates at half the Opus price', estimateUsd([{ chars: 3500 }], 'claude-sonnet-5-5') * 2, estimateUsd([{ chars: 3500 }], 'claude-opus-5-5'));
  let threw = false;
  try {
    priceOf('claude-unknown');
  } catch {
    threw = true;
  }
  ck('an unknown model has no price and refuses', threw, true);
  const big = { lead: { file: 'f' }, code: 'x'.repeat(35000), chars: 36000, cache: true };
  ck('a cached code block is cheaper for the second lead', estimateUsd([big, big]) < 2 * estimateUsd([big]), true);
  ck('batch cost of a usage: 1M in + 1M out on Opus is $12', batchUsd('claude-opus-5-5', { input_tokens: 1e6, output_tokens: 1e6 }), 12);
  ck('a cache read bills 0.05 of input', batchUsd('claude-opus-5-5', { input_tokens: 0, cache_read_input_tokens: 1e6, output_tokens: 0 }), 0.1);
  ck(
    'cache ratio counts reads over all input',
    cacheRatio([
      { input_tokens: 10, cache_read_input_tokens: 30 },
      { input_tokens: 10, cache_creation_input_tokens: 50 }
    ]),
    0.3
  );
  ck('cache ratio with no input is null, not 0', cacheRatio([]), null);
  ck('windows merge overlaps and clamp', windows([5, 8, 40], 45, 3), [
    [2, 11],
    [37, 43]
  ]);
  const fb = fileBlock('x.js', text, [2, 6], 0);
  ck('the file block numbers each lead line and carries no marker', [fb.includes('     2  const'), fb.includes('>>')], [true, false]);
  ck('the file block is identical for every lead in the file', fileBlock('x.js', text, [6, 2]) === fileBlock('x.js', text, [2, 6]), true);
  const whole = fileBlock('x.js', text, [2], Number.POSITIVE_INFINITY);
  ck('a whole-file block holds every line and no gap', [whole.split('\n').filter((l) => /^ {2} *\d+ {2}/.test(l)).length, whole.includes('   ...')], [text.split('\n').length, false]);
  ck(
    'every lens has a rule and a question for the message',
    Object.values(LENSES).every((l) => l.rule && l.question),
    true
  );
  // Shrike 636 F1: an error response throws with its status; a good one parses.
  const stub = (status, body) => async () => ({ ok: status < 400, status, text: async () => body });
  let apiErr = null;
  try {
    await apiJson('u', 'sk-test', 'poll b1', stub(500, '{"type":"error","error":{"type":"api_error"}}'));
  } catch (e) {
    apiErr = e.message;
  }
  ck('an API error response throws with its status, never reads as a batch status', /^poll b1 500: /.test(String(apiErr)), true);
  ck('a good API response parses', (await apiJson('u', 'sk-test', 'poll b1', stub(200, '{"processing_status":"ended"}'))).processing_status, 'ended');
  let textErr = null;
  try {
    await apiText('u', 'sk-test', 'results b1', stub(404, 'gone'));
  } catch (e) {
    textErr = e.message;
  }
  ck('a failed results fetch throws too', textErr, 'results b1 404: gone');
  // Shrike 636 F2 and F3: planBatch writes nothing itself, and sorts every answer.
  const lead = { lens: 'absence', file: 'x.js', line: 3, quote: 'q' };
  const b1 = { id: 'b1', map: { r1: lead, r2: lead, r3: lead, r4: lead } };
  const msg = (text) => ({ type: 'succeeded', message: { stop_reason: 'end_turn', usage: { input_tokens: 0, output_tokens: 0 }, content: [{ type: 'text', text }] } });
  const L = (id, result) => JSON.stringify({ custom_id: id, result });
  const plan = planBatch(
    [
      L('r1', msg('{"verdict":"confirmed","reason":"r"}')),
      L('r2', msg('{"verdict":"unsure","reason":"r"}')),
      L('r3', msg('{"verdict":"maybe"}')),
      L('r4', msg('not json')),
      L('zz', msg('{}')),
      L('r1', { type: 'errored' })
    ],
    b1,
    { model: 'claude-opus-5-5', at: 't', k: 'sk-test', sd: '/sd' }
  );
  ck('planBatch counts each answer once', plan.n, { confirmed: 1, rejected: 0, unsure: 1, failed: 4 });
  ck(
    'a stray custom_id is a failed request with an error row, never a throw',
    plan.writes.some(([path, t]) => path === '/sd/errors.jsonl' && /custom_id not in the batch map/.test(t)),
    true
  );
  ck(
    'an answer outside the schema is failed and stays out of api-unsure',
    [plan.writes.filter(([path]) => path === '/sd/api-unsure.jsonl').length, plan.writes.some(([, t]) => /answer outside the schema/.test(t))],
    [1, true]
  );
  let torn = null;
  try {
    planBatch([L('r1', msg('{"verdict":"confirmed","reason":"r"}')), '{"custom_id":'], b1, { model: 'claude-opus-5-5', at: 't', k: 'sk-test', sd: '/sd' });
  } catch (e) {
    torn = e.message;
  }
  ck('a torn results line throws before any write is planned', torn, 'b1: results line 2 did not parse; nothing written, the batch stays pending');
  const twice = { lens: 'clock', file: 'f', line: 1, quote: 'q', verdict: 'confirmed', batch: 'b1' };
  ck('a ledger row repeated from one batch counts once', [tally([twice, twice]).clock.confirmed, tally([twice, twice]).clock.repeated, tally([twice, twice]).clock.triaged], [1, 1, 1]);
  ck('one site in two batches counts twice', tally([twice, { ...twice, batch: 'b2' }]).clock.confirmed, 2);
  console.log(fail === 0 ? `all ${ok} selftests passed` : `${ok} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

const SPEC = { valued: ['--limit', '--cap-usd', '--model'], boolean: ['--selftest', '--dry-run', '--windows'], positional: true };

if (isCliEntry(import.meta.url)) {
  const argv = process.argv.slice(2);
  refuseUnknownArgvOrExit(argv, SPEC, { tool: 'qwen-lead-triage' });
  const [cmd] = positionalArgs(argv, { valued: SPEC.valued });
  const run = argv.includes('--selftest') ? selftest : { pack: cmdPack, submit: cmdSubmit, poll: cmdPoll, collect: cmdCollect, report: cmdReport }[cmd];
  if (!run) {
    console.error('usage: node tools/qwen-lead-triage.mjs pack|submit|poll|collect|report [--limit N] [--model M] [--windows] [--cap-usd N] [--dry-run] | --selftest');
    process.exit(2);
  }
  Promise.resolve(run()).catch((e) => {
    console.error(String(e.message || e));
    process.exit(1);
  });
}
