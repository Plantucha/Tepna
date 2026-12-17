#!/usr/bin/env node
/*
 * tools/fleet-turns.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * FLEET TURNS — how many turns each session spends, and how much each turn carries.
 *
 *     node tools/fleet-turns.mjs                  # every local session active since 04:00 local today
 *     node tools/fleet-turns.mjs --since 2026-10-12   # a day (starts 04:00 local), or an ISO instant
 *     node tools/fleet-turns.mjs --json           # one object per session, no prose
 *     node tools/fleet-turns.mjs --selftest       # the wake classifier against fixed transcript lines
 *     node tools/fleet-turns.mjs --project <path> # the checkout whose transcripts to read (default: the main
 *                                                 # checkout of this repository, so a worktree reads the fleet's)
 *
 * WHY IT EXISTS. The fleet rule "fewer turns" (owner, 2026-10-11) is measurable or it is a wish.
 * A turn is one model call. Every call re-reads the whole context window. The window, not the
 * output, is the cost: measured 2026-10-11, the read per turn was 410k–607k tokens on about 1k of
 * output. So the lever is the number of calls, and two habits add calls for nothing:
 *   · one tool call per turn where several independent calls fit in one;
 *   · a text message between tool calls that narrates instead of acting.
 * This tool counts both, per session, from the local transcripts, so a bird can be told its own
 * number and the next day's number can be compared.
 *
 * WHAT IS MEASURED. `~/.claude/projects/<cwd-slug>/<session>.jsonl`, streamed line by line, never
 * loaded whole. One API call writes several lines that share a `requestId`; those are ONE turn.
 *   turns          distinct requestIds with a usage block
 *   tools/turn     tool_use blocks ÷ turns (higher is better batching; 0 is a prose-only session)
 *   narration      turns that carry text AND a tool call (text written between actions)
 *   compactions    lines flagged isCompactSummary
 *   ctx/turn       median of input + cache_creation + cache_read per turn (the window size)
 *   out/turn       mean output tokens per turn
 * Names come from the herder when it answers (`herdr agent list`); otherwise the id prefix.
 *
 * WAKES (board #9619, #9620). A WAKE is a user line that is not a tool result: something started the
 * bird. Every turn until the next wake belongs to that wake, so the table says WHAT spends the window:
 *   board-ping · task-notification · stop-hook · herdr-relay · resume (a compaction summary) · typed.
 * A wake of 1–5 turns is the short kind (an ack, a no-op, a quick read). Measured 2026-11-28 09:00Z
 * to 23:30Z over 908 turns: short board-ping wakes spent 7 % of the context, and wakes of 6 or more
 * turns spent 85 %. So the cost is the work and the window it carries, not the pings.
 *
 * WHAT IT DOES NOT SAY. It prints no decision word. A target per bird is the owner's to set once
 * two days exist to compare. It cannot see a session whose transcript is elsewhere (the capture box).
 */
import { createReadStream, readdirSync, statSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { execFileSync, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const argv = process.argv.slice(2);
const flag = (k) => {
  const i = argv.indexOf(k);
  return i >= 0 ? argv[i + 1] : null;
};
const JSON_OUT = argv.includes('--json');
const sinceArg = flag('--since');

function sinceMs(a) {
  if (!a) {
    const d = new Date();
    d.setHours(4, 0, 0, 0);
    if (d > Date.now()) d.setDate(d.getDate() - 1);
    return d.getTime();
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(a)) {
    const [y, m, d] = a.split('-').map(Number);
    return new Date(y, m - 1, d, 4, 0, 0).getTime();
  }
  const t = Date.parse(a);
  if (!Number.isFinite(t)) throw new Error(`--since: not a day or an ISO instant: ${a}`);
  return t;
}
const SINCE = sinceMs(sinceArg);
function mainCheckout() {
  try {
    const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return common.replace(/\/\.git$/, '');
  } catch {
    return process.cwd();
  }
}
const project = flag('--project') ?? mainCheckout();
const slug = project.replace(/\//g, '-');
const dir = join(homedir(), '.claude', 'projects', slug);

function herderNames() {
  try {
    const out = execFileSync('herdr', ['agent', 'list'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 });
    const j = JSON.parse(out);
    const m = new Map();
    for (const a of j?.result?.agents ?? []) if (a.agent_session?.value && a.name) m.set(a.agent_session.value, a.name);
    return m;
  } catch {
    return new Map();
  }
}

/* What started a bird, from one transcript line. PURE. null = not a wake (a tool result, an
   assistant line, or a user line with no text). */
export function wakeKind(o) {
  if (!o || o.type !== 'user' || !o.message) return null;
  const c = o.message.content;
  const parts = typeof c === 'string' ? [{ type: 'text', text: c }] : Array.isArray(c) ? c : [];
  if (parts.some((p) => p && p.type === 'tool_result')) return null;
  const text = parts
    .filter((p) => p && p.type === 'text')
    .map((p) => String(p.text ?? ''))
    .join(' ');
  if (!text.trim()) return null;
  if (o.isCompactSummary || /^\s*This session is being continued/.test(text)) return 'resume';
  if (/<task-notification>/.test(text)) return 'task-notification';
  if (/^\s*Board: \d+ new/.test(text)) return 'board-ping';
  if (/Stop hook (feedback|blocking)/i.test(text)) return 'stop-hook';
  if (/THROUGH HERDR/i.test(text)) return 'herdr-relay';
  return 'typed';
}
export const SHORT_WAKE_TURNS = 5;

async function readSession(file) {
  const turns = new Map(); // requestId → { ctx, out, tools, text, wake }
  let compactions = 0;
  let wake = null; // { kind } of the current wake; turns before the first wake read 'start'
  const wakeList = [];
  const rl = createInterface({ input: createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.startsWith('{')) continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    const ts = Date.parse(o.timestamp ?? '');
    if (Number.isFinite(ts) && ts < SINCE) continue;
    if (o.isCompactSummary) compactions++;
    const wk = wakeKind(o);
    if (wk) {
      wake = { kind: wk };
      wakeList.push(wake);
    }
    if (o.type !== 'assistant' || !o.message) continue;
    const id = o.requestId ?? o.uuid;
    const t = turns.get(id) ?? { ctx: 0, out: 0, tools: 0, text: 0, usage: false, wake };
    const u = o.message.usage;
    if (u && !t.usage) {
      t.usage = true;
      t.ctx = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
      t.out = u.output_tokens ?? 0;
    }
    for (const c of o.message.content ?? []) {
      if (c.type === 'tool_use') t.tools++;
      else if (c.type === 'text' && String(c.text ?? '').trim()) t.text++;
    }
    turns.set(id, t);
  }
  const list = [...turns.values()].filter((t) => t.usage);
  if (!list.length) return null;
  const ctx = list.map((t) => t.ctx).sort((a, b) => a - b);
  const tools = list.reduce((s, t) => s + t.tools, 0);
  const narration = list.filter((t) => t.tools > 0 && t.text > 0).length;
  const wakes = {};
  for (const w of [{ kind: 'start' }, ...wakeList]) {
    const ts = list.filter((t) => (t.wake ?? null) === (w.kind === 'start' ? null : w));
    if (w.kind === 'start' && !ts.length) continue;
    const a = (wakes[w.kind] ??= { wakes: 0, turns: 0, ctx: 0, shortWakes: 0, shortCtx: 0 });
    const ctxSum = ts.reduce((s, t) => s + t.ctx, 0);
    a.wakes++;
    a.turns += ts.length;
    a.ctx += ctxSum;
    if (ts.length <= SHORT_WAKE_TURNS) {
      a.shortWakes++;
      a.shortCtx += ctxSum;
    }
  }
  return {
    turns: list.length,
    toolsPerTurn: +(tools / list.length).toFixed(2),
    narration,
    narrationShare: +(narration / list.length).toFixed(2),
    compactions,
    ctxMedian: ctx[Math.floor(ctx.length / 2)],
    ctxP90: ctx[Math.min(ctx.length - 1, Math.floor(ctx.length * 0.9))],
    outPerTurn: Math.round(list.reduce((s, t) => s + t.out, 0) / list.length),
    wakes
  };
}

if (argv.includes('--selftest')) {
  let pass = 0;
  const fails = [];
  const eq = (name, got, want) => (got === want ? pass++ : fails.push(`${name}: got ${got} · want ${want}`));
  const u = (content, extra = {}) => ({ type: 'user', message: { content }, ...extra });
  eq('a board ping is a board-ping wake', wakeKind(u('Board: 1 new unread entry for you (#9620). Run: agent-board --as crane inbox')), 'board-ping');
  eq('a task notification is its own kind', wakeKind(u([{ type: 'text', text: '<task-notification>\n<task-id>b1</task-id>' }])), 'task-notification');
  eq('a stop-hook block is a stop-hook wake', wakeKind(u('Stop hook feedback:\nBoard post owed')), 'stop-hook');
  eq('a peer typing through the herder is a herdr-relay', wakeKind(u('TYPED BY KESTREL THROUGH HERDR, NOT THE OWNER. Read board #7')), 'herdr-relay');
  eq('a compaction summary is a resume', wakeKind(u('This session is being continued from a previous conversation')), 'resume');
  eq('the flag alone marks a resume', wakeKind(u('Summary: ...', { isCompactSummary: true })), 'resume');
  eq('anything else a person typed is typed', wakeKind(u('dont forget about you token saving initiative')), 'typed');
  eq('a tool result is NOT a wake — it continues the current one', wakeKind(u([{ type: 'tool_result', content: 'Board: 1 new' }])), null);
  eq('a user line with no text is not a wake', wakeKind(u([{ type: 'image' }])), null);
  eq('an assistant line is not a wake', wakeKind({ type: 'assistant', message: { content: 'Board: 1 new' } }), null);
  eq('a ping quoted mid-sentence is typed, not a ping', wakeKind(u('why did "Board: 1 new" wake you?')), 'typed');
  const gone = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--json', '--project', '/nonexistent/fleet-turns-selftest'], { encoding: 'utf8' });
  eq('a transcript folder that does not open exits 2', gone.status, 2);
  eq('…and its sessions are null, not an empty list', JSON.parse(gone.stdout || '{}').sessions, null);
  if (fails.length) {
    console.log(fails.join('\n'));
    console.log(`${pass} passed, ${fails.length} failed`);
    process.exit(1);
  }
  console.log(`all ${pass} selftests passed`);
  process.exit(0);
}

// The report path is one function, so the --selftest guard above exits over no module-scope read.
async function main() {
  const names = herderNames();
  const rows = [];
  let files;
  try {
    files = readdirSync(dir).filter((f) => f.endsWith('.jsonl'));
  } catch (e) {
    /* A folder that does not open is not a quiet fleet: no session was looked for. */
    const reason = `the transcript folder ${dir} does not open (${e.code ?? e.message}), so no session was examined`;
    if (JSON_OUT) console.log(JSON.stringify({ since: new Date(SINCE).toISOString(), transcripts: dir, sessions: null, reason }, null, 1));
    console.error(`fleet-turns: REFUSING — ${reason}`);
    process.exit(2);
  }
  for (const f of files) {
    const p = join(dir, f);
    if (statSync(p).mtimeMs < SINCE) continue;
    const r = await readSession(p);
    if (!r || r.turns < 5) continue;
    const id = f.replace(/\.jsonl$/, '');
    rows.push({ session: id, name: names.get(id) ?? id.slice(0, 8), ...r });
  }
  rows.sort((a, b) => b.turns - a.turns);
  /* The fleet wake table: every session's wakes summed by kind. `share` is of the context all wakes spent. */
  const wakeTable = {};
  for (const r of rows)
    for (const [kind, a] of Object.entries(r.wakes)) {
      const w = (wakeTable[kind] ??= { wakes: 0, turns: 0, ctx: 0, shortWakes: 0, shortCtx: 0 });
      for (const f of Object.keys(w)) w[f] += a[f];
    }
  const wakeCtx = Object.values(wakeTable).reduce((s, w) => s + w.ctx, 0);
  if (JSON_OUT) {
    console.log(JSON.stringify({ since: new Date(SINCE).toISOString(), transcripts: dir, sessions: rows, wakeTable, shortWakeTurns: SHORT_WAKE_TURNS }, null, 1));
    process.exit(0);
  }
  console.log(`fleet turns since ${new Date(SINCE).toISOString()} — ${rows.length} session(s) with ≥5 turns, transcripts in ${dir}`);
  if (!rows.length) {
    console.log('no session examined: nothing to report');
    process.exit(0);
  }
  const k = (n) => `${Math.round(n / 1000)}k`;
  console.log('name       turns  tools/turn  narration  compactions  ctx/turn(med)  ctx/turn(p90)  out/turn');
  for (const r of rows)
    console.log(
      `${r.name.padEnd(10)} ${String(r.turns).padStart(5)}  ${String(r.toolsPerTurn).padStart(10)}  ${String(`${r.narration} (${Math.round(r.narrationShare * 100)} %)`).padStart(9)}  ${String(r.compactions).padStart(11)}  ${k(r.ctxMedian).padStart(13)}  ${k(r.ctxP90).padStart(13)}  ${String(r.outPerTurn).padStart(8)}`
    );
  const TARGET_TOOLS_PER_TURN = 2.0; // owner, 2026-10-11 evening (TOKEN-DIET rule 7)
  const CAP_CTX_MEDIAN = 300_000; // owner, 2026-10-11 evening (TOKEN-DIET rule 6)
  const misses = rows.flatMap((r) => [
    ...(r.toolsPerTurn < TARGET_TOOLS_PER_TURN ? [`${r.name}: tools/turn ${r.toolsPerTurn} < ${TARGET_TOOLS_PER_TURN}`] : []),
    ...(r.ctxMedian > CAP_CTX_MEDIAN ? [`${r.name}: ctx/turn median ${k(r.ctxMedian)} > ${k(CAP_CTX_MEDIAN)}`] : [])
  ]);
  console.log(`\ntargets (owner, 2026-10-11): tools/turn >= ${TARGET_TOOLS_PER_TURN}, ctx/turn median <= ${k(CAP_CTX_MEDIAN)}.`);
  console.log(misses.length ? `misses:\n  ${misses.join('\n  ')}` : 'misses: none');

  const m = (n) => `${(n / 1e6).toFixed(1)}M`;
  const pct = (n) => (wakeCtx > 0 ? `${Math.round((100 * n) / wakeCtx)} %` : '—');
  console.log(`\nwakes — what started each bird, and the context its turns read (short = ≤${SHORT_WAKE_TURNS} turns)`);
  console.log('kind               wakes  turns   context  share   short wakes  short context');
  for (const [kind, w] of Object.entries(wakeTable).sort((a, b) => b[1].ctx - a[1].ctx))
    console.log(
      `${kind.padEnd(17)} ${String(w.wakes).padStart(6)} ${String(w.turns).padStart(6)} ${m(w.ctx).padStart(9)} ${pct(w.ctx).padStart(6)} ${String(w.shortWakes).padStart(13)} ${`${m(w.shortCtx)} (${pct(w.shortCtx)})`.padStart(14)}`
    );
}

await main();
