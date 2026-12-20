/*
  qwen-agent.mjs — Tepna
  Copyright 2026 Michal Planicka
  SPDX-License-Identifier: Apache-2.0

  READ-ONLY LOCAL-MODEL AGENT — owner-directed 2026-08-27: "make sure qwen will read CLAUDE.md
  and have access to bge and other stuff so it can behave like normal Claude coder."

  qwen3-coder gets an agent loop with READ-ONLY tools — it pulls its own context the way a
  session does (read files, semantic doc-search, git grep, list dirs), then must produce a
  markdown BRIEF. ⚠️ THE §0 INVARIANT IS STRUCTURAL HERE: there is no write tool, no shell
  tool, no network tool. The agent's only output is a report file for coordinator triage; it
  proposes (including full draft code), it never decides and it cannot touch the tree.

  The system prompt embeds a DISTILLED CLAUDE.md read at runtime from the real file, so the
  house rules the agent reasons under track the document, not a paraphrase frozen in this tool.

  Usage:
    node tools/qwen-agent.mjs "review the flush gate for races with a new recording"
    node tools/qwen-agent.mjs --max-rounds 12 "task ..."
    node tools/qwen-agent.mjs --selftest
  Output: .git/tepna-mutation/qwen-agent/<timestamp>-<slug>.md

  WRITE-ROOT READING (brief WRITE-ROOT-ADOPTION-2026-11-03 §3, `pending` row 2026-12-19). The one write
  is the brief of the model. It goes to the mutation state folder of the primary checkout, which git
  does not track. The row stays pending, as the brief asks.
*/
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { positionalArgs, refuseUnknownArgvOrExit, isCliEntry } from './argv-guard.mjs';
import { primaryGitDir } from './home-paths.mjs';
import { boundedFetch } from './net-bound.mjs';
import { boundedChild } from './child-bound.mjs';

/* ONE spec, read twice: the guard refuses an undeclared flag with it, and `positionalArgs`
   skips each valued flag's VALUE with it, so a flag written before the positional cannot be
   mistaken for the positional (residue `2026-10-21-a-dash-test-picker-takes-a-valued-flags-value`). */
const ARGV_SPEC = { valued: ['--max-rounds'], boolean: ['--selftest'], positional: true };

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(join(HERE, '..'));
/* The listing cap. It is named because the truncation notice quotes it and a selftest asserts the
   notice: a literal in three places is how the notice and the cap come apart. */
const LIST_CAP = 80;
const OLLAMA = 'http://127.0.0.1:11434';
const MODEL = 'qwen3-coder:30b';
const RESULT_CAP = 9000; // chars per tool result handed back to the model
const HISTORY_CAP = 24000; // chars of tool-result history kept before oldest are elided

/* Path jail: every file access resolves inside ROOT or is refused. */
export function jail(p) {
  const r = resolve(ROOT, String(p || ''));
  if (r !== ROOT && !r.startsWith(ROOT + sep)) return null;
  return r;
}

export const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a file from the Tepna repo (path relative to repo root). Large files are truncated; pass start_line to page.',
      parameters: { type: 'object', properties: { path: { type: 'string' }, start_line: { type: 'number' } }, required: ['path'] }
    }
  },
  {
    type: 'function',
    function: {
      name: 'doc_search',
      description: 'Semantic (bge) search over the repo docs/briefs/code. Returns top hits with snippets. Use for INTENT: what a thing is documented to do.',
      parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] }
    }
  },
  {
    type: 'function',
    function: {
      name: 'grep_repo',
      description: 'git grep -n a fixed string (not regex) across the repo. Use for occurrences of an identifier.',
      parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] }
    }
  },
  {
    type: 'function',
    function: { name: 'list_dir', description: 'List a repo directory (names + sizes).', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } }
  }
];

export function runTool(name, args, { impl = undefined } = {}) {
  try {
    if (name === 'read_file') {
      const p = jail(args.path);
      if (!p) return 'REFUSED: path escapes the repo';
      if (!existsSync(p)) return 'NOT FOUND: ' + args.path;
      const lines = readFileSync(p, 'utf8').split('\n');
      const start = Math.max(0, (args.start_line || 1) - 1);
      const slice = lines.slice(start, start + 250);
      return `[${args.path} lines ${start + 1}-${start + slice.length} of ${lines.length}]\n` + slice.map((l, i) => `${start + i + 1}\t${l}`).join('\n');
    }
    /* 🔴 THE MODEL READ THE CLASS OF A FAILURE AND NOT THE FAILURE. Both calls below used to fall
       through to `runTool`'s generic catch, which answered `TOOL ERROR: Command failed: node …` —
       the same line for a stalled index, a crash and an absent file. A tool-using model cannot
       recover from a reason it never sees, so each call now names its own breach. */
    if (name === 'doc_search') {
      const r = boundedChild('node', [join(HERE, 'doc-search.mjs'), String(args.query || '')], {
        ms: 60000,
        label: 'the doc_search call',
        ...(impl ? { impl } : {})
      });
      if (!r.ok) return 'TOOL ERROR: ' + r.reason;
      if (!r.wrote) return 'TOOL ERROR: the doc_search call exited 0 and printed nothing, so the search did not run'; // Shrike 511
      return r.out.split('\n').slice(0, 14).join('\n');
    }
    if (name === 'grep_repo') {
      const r = boundedChild('git', ['grep', '-nF', '--', String(args.text || '')], {
        ms: 30000,
        label: 'the grep_repo call',
        cwd: ROOT
      });
      /* ∅ `git grep` EXITS 1 TO SAY "NO MATCHES", AND THAT IS AN ANSWER. The old generic catch turned
         every clean no-match search into `TOOL ERROR: Command failed`, so a model asking whether a
         symbol exists was told the TOOL broke rather than that the symbol is absent. The test reads
         `timedOut` and NOT `killed`, because a child that exits under its own cap reads `killed:
         false` with a status, and that shape would otherwise pass for an answer. */
      if (!r.ok && !r.timedOut && r.status === 1) return 'NO MATCHES for ' + JSON.stringify(String(args.text || ''));
      if (!r.ok) return 'TOOL ERROR: ' + r.reason;
      return r.out.split('\n').slice(0, 40).join('\n');
    }
    if (name === 'list_dir') {
      const p = jail(args.path || '.');
      if (!p) return 'REFUSED: path escapes the repo';
      const all = readdirSync(p);
      const rows = all.slice(0, LIST_CAP).map((f) => {
        try {
          const st = statSync(join(p, f));
          return `${st.isDirectory() ? 'd' : '-'} ${st.size}\t${f}`;
        } catch {
          return '? ?\t' + f;
        }
      });
      /* ∅ A TRUNCATED LISTING THAT LOOKS COMPLETE REPORTS SOMETHING IT NEVER SHOWED. The cap hid 269
         of the 349 entries in `tools/` and the reader — a model deciding whether a file exists — read
         the remainder as absence. The count of what was cut travels with the listing.
         Measured 2026-11-03: `doc-search.mjs` was entry 80 of `tools/`, so the selftest leg asserting
         it appears passed on the cap's last slot, and ONE new file in `tools/` reded it. */
      const hidden = all.length - rows.length;
      if (hidden > 0) rows.push(`… ${hidden} more entr${hidden === 1 ? 'y' : 'ies'} not shown (cap ${LIST_CAP})`);
      return rows.join('\n');
    }
    return 'UNKNOWN TOOL: ' + name;
  } catch (e) {
    return 'TOOL ERROR: ' + String(e.message || e).slice(0, 200);
  }
}

function distilledClaudeMd() {
  try {
    const s = readFileSync(join(ROOT, 'CLAUDE.md'), 'utf8');
    // Case-insensitive, and an absent marker is REPORTED: the old exact-case `ALWAYS` marker stopped
    // matching when CLAUDE.md wrote `always`, and the clause dropped out of the prompt with no sign
    // (briefs/LOCAL-QWEN-SWEEPS-2026-11-22-BRIEF.md §4).
    const low = s.toLowerCase();
    const grab = (marker, n) => {
      const i = low.indexOf(marker.toLowerCase());
      return i < 0 ? `(CLAUDE.md section "${marker}" not found)\n` : s.slice(i, i + n) + '\n…\n';
    };
    return (grab('## 🔒 THE CLOCK CONTRACT', 1500) + grab('### 5. Display — always `getUTC*`', 300) + grab('## 📏 Units', 400) + grab('## 🎫 Evidence badges', 400)).slice(0, 3000);
  } catch {
    return '(CLAUDE.md unavailable — apply the Clock Contract and honest-null rules from memory)';
  }
}

function systemPrompt() {
  return `You are a careful engineer working on Tepna, a local-first physiological signal suite. You have READ-ONLY tools: read_file, doc_search (semantic), grep_repo, list_dir. Investigate before concluding — read the actual code (a read_file result header says how many lines the file has: if your target is past the returned page, CALL read_file AGAIN with start_line — never conclude from a truncated page), check documented intent with doc_search, verify identifier usage with grep_repo. Cite file:line for every claim.

HOUSE RULES (distilled live from the repo's CLAUDE.md):
${distilledClaudeMd()}

HARD INVARIANT: you are an advisor. Your findings and any code you write are PROPOSALS for a human coordinator's triage — you cannot modify anything, and your report must not claim anything is fixed or decided. A wrong confident claim is worse than an honest "could not establish".

When you have enough evidence, STOP calling tools and write your final answer as a markdown brief: ## Finding(s), each with file:line citations, a concrete scenario, and (where you can stand behind it) a proposed fix as a code block.`;
}

async function chat(messages, useTools) {
  const res = await boundedFetch(
    OLLAMA + '/api/chat',
    {
      method: 'POST',
      body: JSON.stringify({ model: MODEL, messages, tools: useTools ? TOOLS : undefined, think: false, stream: false, options: { temperature: 0.2, num_predict: 1400 } })
    },
    { cls: 'model', label: 'the ollama chat call' }
  );
  if (!res.ok) throw new Error('ollama HTTP ' + res.status);
  return (await res.json()).message || {};
}

function trimHistory(messages) {
  let size = messages.reduce((a, m) => a + String(m.content || '').length, 0);
  for (let i = 2; i < messages.length - 2 && size > HISTORY_CAP; i++) {
    if (messages[i].role === 'tool' && String(messages[i].content || '').length > 200) {
      size -= messages[i].content.length - 60;
      messages[i] = { ...messages[i], content: '[elided earlier tool result]' };
    }
  }
  return messages;
}

async function main() {
  const argv = process.argv.slice(2);
  refuseUnknownArgvOrExit(argv, ARGV_SPEC, { tool: 'qwen-agent' });
  if (argv.includes('--selftest')) return selftest();
  const mi = argv.indexOf('--max-rounds');
  const maxRounds = mi >= 0 ? Math.min(20, +argv[mi + 1] || 10) : 10;
  const task = positionalArgs(argv, ARGV_SPEC).join(' ');
  if (!task) {
    console.error('usage: qwen-agent.mjs "task"');
    process.exit(2);
  }
  const PRIMARY_GIT = primaryGitDir();
  const outDir = join(existsSync(PRIMARY_GIT) ? join(PRIMARY_GIT, 'tepna-mutation') : join(ROOT, '.git', 'tepna-mutation'), 'qwen-agent');
  mkdirSync(outDir, { recursive: true });

  let messages = [
    { role: 'system', content: systemPrompt() },
    { role: 'user', content: task }
  ];
  const toolLog = [];
  let final = null;
  for (let round = 0; round < maxRounds; round++) {
    const msg = await chat(trimHistory(messages), round < maxRounds - 1);
    messages.push({ role: 'assistant', content: msg.content || '', tool_calls: msg.tool_calls });
    if (msg.tool_calls && msg.tool_calls.length) {
      for (const tc of msg.tool_calls.slice(0, 4)) {
        const name = tc.function?.name,
          args = tc.function?.arguments || {};
        const result = String(runTool(name, typeof args === 'string' ? JSON.parse(args || '{}') : args)).slice(0, RESULT_CAP);
        toolLog.push(`${name}(${JSON.stringify(args).slice(0, 120)})`);
        process.stderr.write(`  [${round}] ${toolLog[toolLog.length - 1]}\n`);
        messages.push({ role: 'tool', content: result });
      }
      continue;
    }
    const text = msg.content || '';
    const looksFinal = /##\s|Finding/i.test(text) && text.length > 200;
    if (looksFinal) {
      final = text;
      break;
    }
    // Narration-as-final is this model's dominant failure (measured twice on the
    // 2026-08-27 calibration smoke): it emits "Let me look at..." with no tool call
    // and the loop would accept it. A text nudge did NOT fix it — the model resumed
    // narrating. The structural fix: ONE last request with NO tools field, so
    // continuing the investigation is impossible and answering is the only move.
    messages.push({ role: 'assistant', content: text });
    messages.push({
      role: 'user',
      content:
        'STOP. Investigation is over. From what you have already read, write the final markdown brief NOW: ## Finding, the direct answer, file:line citations. If you could not establish it, say exactly that.'
    });
    final = (await chat(trimHistory(messages), false)).content || '(no final answer)';
    break;
  }
  if (final === null) {
    messages.push({ role: 'user', content: 'Round limit reached. Write your final brief NOW from the evidence you have; mark anything unestablished as such.' });
    final = (await chat(trimHistory(messages), false)).content || '(no final answer)';
  }
  const slug = task
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 50)
    .replace(/^-|-$/g, '');
  const path = join(outDir, new Date().toISOString().replace(/[:.]/g, '').slice(0, 15) + '-' + slug + '.md');
  writeFileSync(path, `# qwen-agent brief — MODEL PROPOSAL, untriaged\n\n**Task:** ${task}\n**Tool calls (${toolLog.length}):** ${toolLog.join(' · ') || 'none'}\n\n---\n\n${final}\n`);
  console.log(path);
}

function selftest() {
  let ok = 0,
    fail = 0;
  const ck = (n, c) => {
    c ? ok++ : (fail++, console.error('✗ ' + n));
  };
  ck('jail: inside ok', jail('tools/doc-search.mjs') !== null);
  ck('doc_search: a child that printed nothing is a TOOL ERROR, never an empty result (Shrike 511)', /^TOOL ERROR: .*printed nothing/.test(runTool('doc_search', { query: 'q' }, { impl: () => '' })));
  ck('doc_search: a child that printed text hands it back', runTool('doc_search', { query: 'q' }, { impl: () => 'a\nb' }) === 'a\nb');
  ck('jail: escape refused', jail('../../etc/passwd') === null);
  ck('jail: absolute escape refused', jail('/etc/passwd') === null);
  ck('jail: root itself ok', jail('.') === ROOT);
  ck('read_file: refuses escape', runTool('read_file', { path: '../secrets' }).startsWith('REFUSED'));
  ck('read_file: reads real file', runTool('read_file', { path: 'package.json' }).includes('"name"'));
  ck('read_file: pages', runTool('read_file', { path: 'CLAUDE.md', start_line: 50 }).includes('lines 50-'));
  ck('grep: finds fixed string', runTool('grep_repo', { text: 'DEFAULT_FLEET' }).includes('mutation-crawl'));
  /* ∅ `git grep` EXITS 1 FOR "NO MATCHES", so the generic catch used to report a broken TOOL where
     the truth was an absent symbol. A model cannot act on that difference unless the tool states it. */
  /* 🔴 THE NEEDLE IS BUILT, NEVER WRITTEN — a literal here is itself a line of the repo, so the first
     spelling of this leg found its own source and read 2 matches where it wanted none (§👥.4's
     self-match, applied to a SEARCH TERM rather than a process pattern). */
  const needle = 'ZqQx' + 'NoSuchString' + 'AnywhereInThisRepo';
  const noHit = runTool('grep_repo', { text: needle });
  ck('grep: no match is an ANSWER, never a tool error', noHit.startsWith('NO MATCHES'));
  ck('grep: …and it names what it searched for', noHit.includes(needle));
  ck('list: jailed', runTool('list_dir', { path: '/etc' }).startsWith('REFUSED'));
  /* 🔴 THE LEG USED TO NAME `doc-search.mjs`, WHICH MADE AN UNRELATED FILE'S ALPHABETICAL POSITION
     LOAD-BEARING. It was entry 80 of `tools/`, the cap's last slot, so adding any file that sorts
     before it reded this leg with nothing wrong in the tool. The listing's SHAPE is the contract, and
     the truncation notice is the part a reader cannot do without. */
  ck('list: works', /^[d-] \d+\t\S/m.test(runTool('list_dir', { path: 'tools' })));
  ck('list: a truncated listing says what it hid', /more entr(?:y|ies) not shown \(cap \d+\)/.test(runTool('list_dir', { path: 'tools' })));
  ck('unknown tool named', runTool('nope', {}).startsWith('UNKNOWN'));
  ck('distill: nonempty', distilledClaudeMd().length > 200);
  ck('distill: clock contract present', distilledClaudeMd().includes('CLOCK CONTRACT'));
  console.log(`selftest: ${ok} ok, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
if (isCliEntry(import.meta.url)) main();
