// Copyright 2026 Michal Planicka
// SPDX-License-Identifier: Apache-2.0
/* ════════════════════════════════════════════════════════════════════════
   tools/pre-statement-stamp.mjs — time stamps that a reader outside the fleet can check

       node tools/pre-statement-stamp.mjs stamp FILE...     # two RFC 3161 services + the OpenTimestamps calendars
       node tools/pre-statement-stamp.mjs upgrade [FILE...] # hours later: fetch the Bitcoin block proofs
       node tools/pre-statement-stamp.mjs verify [FILE...]  # NO network: check every stamp (default: pre-statements/*.md)
       node tools/pre-statement-stamp.mjs verify --json     # the verdict alone
       node tools/pre-statement-stamp.mjs --selftest        # offline, over committed synthetic input
       node tools/pre-statement-stamp.mjs --verdict-sample

   A port of Klimbat's `pre-statements/stamp.py` (same author, Apache-2.0),
   per `briefs/PRE-STATEMENT-STAMPS-2026-12-09-BRIEF.md`. The order and the
   meaning of each stamp are in `pre-statements/README.md`.

   WHAT LEAVES THE MACHINE. `stamp` sends the SHA-256 of each file, and nothing
   else, to two RFC 3161 time stamp services (DigiCert, Sectigo) and through the
   `ots` program to the OpenTimestamps calendars. The owner approved this step
   (2026-12-09). `verify` sends nothing.

   THREE THINGS THIS TOOL MUST NOT DO.

   1 · IT MUST NOT READ A STAMP IT CANNOT PARSE AS A PASS. A `.tsr` that
       `openssl ts -reply` cannot read is a refusal: that text is excluded,
       the status is UNKNOWN and the exit is 2. A stamp that parses but does
       not match the file, or does not chain to a trusted root, is a FAIL
       (exit 1). The brief's acceptance line: "a refusal, never a pass".

   2 · IT MUST NOT PASS ON ONE COMPANY'S WORD. Two services that do not depend
       on each other sign each text. One `.tsr` alone is a FAIL.

   3 · IT MUST NOT MAKE A STAMP TWICE. An existing `.tsr` or `.ots` is kept.
       A second stamp of the same file at a later time adds nothing and
       could hide the first.

   WHAT `verify` DOES NOT PROVE. The `.ots` check here is offline: the proof
   file names this file's SHA-256 and carries a Bitcoin or a calendar
   attestation. Whether that block exists, and its time, needs a Bitcoin node
   or a block explorer: `ots verify FILE.ots`. An RFC 3161 check uses the
   system's certificate store at the time of the check, so a service
   certificate that has since expired reads as a FAIL; the time in the stamp
   is still printed.

   THE SELFTEST INPUT (`tests/fixtures/pre-statement-stamp/`) is synthetic: a
   test root, and a test time stamp service that the root signed, made with
   `openssl req`, `openssl x509` and `openssl ts -reply`. Both carry "not a
   real authority" in their names. The private keys were discarded, so nobody
   can add a stamp to that set.

   THE WRITE-ROOT READING (`tools/write-root-adoption.json`, write arm,
   pending). `ROOT` comes from `import.meta.url`, and the tool writes files,
   so it matches the shape. The writes never land under `ROOT`: `stamp` and
   `upgrade` write beside the texts the caller names, and the default folder
   is `pre-statements/` under the caller's current directory. `ROOT` serves
   only to read the committed selftest input and to name the commit. The
   selftest writes under the system temporary folder and removes it.
   ════════════════════════════════════════════════════════════════════════ */
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { basename, dirname, join, resolve } from 'node:path';
import { isCliEntry } from './argv-guard.mjs';

const Verdict = createRequire(import.meta.url)('../verdict.js');
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TOOL = 'tools/pre-statement-stamp.mjs';
/** Relative to the directory the caller runs in, never to this module's checkout (the write-root reading above). */
export const TEXT_DIR = resolve('pre-statements');
export const FIXTURE_DIR = join(ROOT, 'tests', 'fixtures', 'pre-statement-stamp');

/** Two services that do not depend on each other. */
export const SERVICES = { digicert: 'http://timestamp.digicert.com', sectigo: 'http://timestamp.sectigo.com' };
export const MIN_SERVICE_STAMPS = 2;

/** The fixed first 31 bytes of an OpenTimestamps proof file, then version 0x01 and op 0x08 (SHA-256). */
export const OTS_MAGIC = Buffer.from('004f70656e54696d657374616d7073000050726f6f6600bf89e2e884e89294', 'hex');
export const OTS_SHA256_HEAD = Buffer.from([0x01, 0x08]);
/** The attestation tags: "in a Bitcoin block" and "a calendar server holds it, no block yet". */
export const BLOCK_TAG = Buffer.from('0588960d73d71901', 'hex');
export const PENDING_TAG = Buffer.from('83dfe30d2ef90c8e', 'hex');

const sha256 = (buf) => createHash('sha256').update(buf).digest();

/** `openssl` from `$OPENSSL`, else PATH. Null when absent: the caller reports NOT_RUN. */
export function resolveOpenssl(env = process.env) {
  const cands = env.OPENSSL ? [env.OPENSSL] : ['openssl'];
  for (const c of cands) {
    const r = spawnSync(c, ['version'], { encoding: 'utf8' });
    if (r.status === 0) return c;
  }
  return null;
}

/** The system certificate store. A directory first, as stamp.py did. */
export function systemCaArgs() {
  for (const d of ['/etc/ssl/certs', '/etc/pki/tls/certs']) if (existsSync(d) && statSync(d).isDirectory()) return ['-CApath', d];
  return [];
}

/** Pure: does this proof file prove THIS file, and how far has it got? */
export function otsCheck(proof, fileSha) {
  const head = proof.subarray(0, OTS_MAGIC.length);
  const ver = proof.subarray(OTS_MAGIC.length, OTS_MAGIC.length + 2);
  const dig = proof.subarray(OTS_MAGIC.length + 2, OTS_MAGIC.length + 34);
  const proves = head.equals(OTS_MAGIC) && ver.equals(OTS_SHA256_HEAD) && dig.equals(fileSha);
  const state = proof.includes(BLOCK_TAG) ? 'in a Bitcoin block' : proof.includes(PENDING_TAG) ? 'waits for a block' : 'no attestation';
  return { ok: proves && state !== 'no attestation', proves, state };
}

/** One RFC 3161 stamp. `readable` false = openssl could not parse the reply (a refusal, ⚠️1). */
export function tsrCheck(file, tsr, { openssl, caArgs }) {
  const text = spawnSync(openssl, ['ts', '-reply', '-in', tsr, '-text'], { encoding: 'utf8' });
  const when = /Time stamp: (.+)/.exec(text.stdout || '');
  const alg = /Hash Algorithm: (\S+)/.exec(text.stdout || '');
  if (text.status !== 0 || !when) return { readable: false, ok: false, when: null, alg: null };
  const v = spawnSync(openssl, ['ts', '-verify', '-data', file, '-in', tsr, ...caArgs], { encoding: 'utf8' });
  return { readable: true, ok: v.status === 0 && /Verification: OK/.test(v.stdout || ''), when: when[1].trim(), alg: alg ? alg[1] : null };
}

const serviceOf = (file, tsr) => basename(tsr).slice(basename(file).length + 1, -'.tsr'.length);

/** Every check over one text. `outcome` is ok | fail | unreadable. */
export function checkText(file, opts) {
  const dir = dirname(file);
  const base = basename(file);
  const row = { file: base, sha256: null, stamps: [], bitcoin: 'absent', outcome: 'ok', why: [] };
  if (!existsSync(file)) return { ...row, outcome: 'fail', why: ['the text is absent'] };
  const sha = sha256(readFileSync(file));
  row.sha256 = sha.toString('hex').slice(0, 16);
  const tsrs = readdirSync(dir)
    .filter((n) => n.startsWith(base + '.') && n.endsWith('.tsr'))
    .sort()
    .map((n) => join(dir, n));
  for (const t of tsrs) {
    const c = tsrCheck(file, t, opts);
    row.stamps.push({ service: serviceOf(file, t), ok: c.ok, readable: c.readable, time: c.when, alg: c.alg });
    if (!c.readable) row.why.push(serviceOf(file, t) + ': openssl cannot read the stamp');
    else if (!c.ok) row.why.push(serviceOf(file, t) + ': the stamp does not verify against this file');
  }
  if (tsrs.length === 0) row.why.push('no service stamp');
  else if (tsrs.length < MIN_SERVICE_STAMPS) row.why.push('one service stamp only; two services sign each text');
  if (existsSync(file + '.ots')) {
    const o = otsCheck(readFileSync(file + '.ots'), sha);
    row.bitcoin = o.proves ? o.state : 'the proof file is not a proof of this file';
    if (!o.ok) row.why.push('bitcoin: ' + row.bitcoin);
  }
  const unreadable = row.stamps.some((s) => !s.readable);
  const failed = row.why.length > row.stamps.filter((s) => !s.readable).length;
  row.outcome = failed ? 'fail' : unreadable ? 'unreadable' : 'ok';
  return row;
}

/** Pure: the verdict status over the rows. FAIL outranks a refusal; a refusal outranks a pass. */
export function statusFor({ openssl, rows }) {
  if (!openssl) return 'NOT_RUN';
  if (rows.length === 0) return 'NOT_APPLICABLE';
  if (rows.some((r) => r.outcome === 'fail')) return 'FAIL';
  if (rows.some((r) => r.outcome === 'unreadable')) return 'UNKNOWN';
  return 'PASS';
}

export const exitFor = (status) => (status === 'FAIL' ? 1 : status === 'UNKNOWN' || status === 'NOT_RUN' ? 2 : 0);

function gitCommit(root = ROOT) {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    return null;
  }
}

/** The texts `verify` and `upgrade` read when no file is named. */
export function defaultTexts(dir = TEXT_DIR) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((n) => n.endsWith('.md') && n !== 'README.md')
    .sort()
    .map((n) => join(dir, n));
}

export function buildVerdict({ openssl, rows, files }) {
  const status = statusFor({ openssl, rows });
  const checked = openssl ? rows.filter((r) => r.outcome !== 'unreadable').length : 0;
  const bad = rows.filter((r) => r.outcome !== 'ok');
  return Verdict.make({
    gate: 'pre-statement-stamp',
    status,
    /* No openssl means nothing was examined. §∅: checked 0 and result null, never "0 failures". */
    population: { checked, eligible: files.length, excluded: files.length - checked },
    criterion: { name: 'texts_without_two_verified_service_stamps', threshold: 0, unit: 'texts', direction: 'lte' },
    result: openssl && rows.length ? { texts: rows.length, failed: rows.filter((r) => r.outcome === 'fail').length, unreadable: rows.filter((r) => r.outcome === 'unreadable').length, rows } : null,
    evidence: [TOOL, ...files.map((f) => f.replace(ROOT + '/', ''))],
    reason:
      status === 'PASS'
        ? null
        : status === 'NOT_RUN'
          ? 'no openssl program: no stamp was examined'
          : status === 'NOT_APPLICABLE'
            ? 'no stamped text to check'
            : bad.map((r) => r.file + ': ' + r.why.join('; ')).join(' | '),
    producedBy: { tool: TOOL, commit: gitCommit() }
  });
}

export function verify(files, { openssl = resolveOpenssl(), caArgs = systemCaArgs() } = {}) {
  const rows = openssl ? files.map((f) => checkText(f, { openssl, caArgs })) : [];
  const v = buildVerdict({ openssl, rows, files });
  const chk = Verdict.validate(v);
  if (!chk.ok) throw new Error('verdict invalid: ' + chk.errors.join('; '));
  return { verdict: v, rows };
}

function printRows(rows) {
  for (const r of rows) {
    for (const s of r.stamps) console.log('  ' + (s.ok ? 'ok  ' : s.readable ? 'FAIL' : 'REFUSE').padEnd(6) + ' ' + r.file + '  ' + s.service + '  ' + (s.time || '?') + '  sha256 ' + r.sha256);
    console.log('  ' + (r.bitcoin === 'absent' ? 'note' : /^(in a|waits)/.test(r.bitcoin) ? 'ok' : 'FAIL').padEnd(6) + ' ' + r.file + '  bitcoin  ' + r.bitcoin);
    for (const w of r.why) console.log('         ' + r.file + ': ' + w);
  }
}

/* ── the network verbs ─────────────────────────────────────────────────── */

async function serviceStamp(file, openssl) {
  let bad = 0;
  for (const [name, url] of Object.entries(SERVICES)) {
    const out = file + '.' + name + '.tsr';
    if (existsSync(out)) {
      console.log('  kept  ' + basename(out) + ' (a stamp is never made twice)');
      continue;
    }
    const q = execFileSync(openssl, ['ts', '-query', '-data', file, '-sha256', '-cert'], { stdio: ['ignore', 'pipe', 'ignore'] });
    const res = await fetch(url, { method: 'POST', body: q, headers: { 'Content-Type': 'application/timestamp-query', 'User-Agent': 'curl' }, signal: AbortSignal.timeout(40000) });
    const tmp = out + '.part';
    writeFileSync(tmp, Buffer.from(await res.arrayBuffer()));
    const c = tsrCheck(file, tmp, { openssl, caArgs: systemCaArgs() });
    if (res.ok && c.ok) {
      renameSync(tmp, out);
      console.log('  ok    ' + basename(out) + ': ' + c.when);
    } else {
      unlinkSync(tmp);
      bad++;
      console.log('  FAIL  ' + name + ': HTTP ' + res.status + ', the reply does not verify');
    }
  }
  return bad;
}

const otsProgram = (env = process.env) => {
  if (env.TEPNA_OTS) return env.TEPNA_OTS;
  const r = spawnSync('sh', ['-c', 'command -v ots'], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
};

function otsStamp(file) {
  const out = file + '.ots';
  if (existsSync(out)) {
    console.log('  kept  ' + basename(out) + ' (a stamp is never made twice)');
    return 0;
  }
  const prog = otsProgram();
  if (!prog) {
    console.log('  note  no `ots` program: no Bitcoin stamp made (pip install opentimestamps-client)');
    return 0;
  }
  const r = spawnSync(prog, ['stamp', file], { encoding: 'utf8', timeout: 180000 });
  if (r.status !== 0 || !existsSync(out)) {
    console.log('  FAIL  ots stamp: ' + String(r.stderr || '').slice(-200));
    return 1;
  }
  console.log('  ok    ' + basename(out) + ': sent to the calendars; run `upgrade` some hours later');
  return 0;
}

function otsUpgrade(file) {
  const out = file + '.ots';
  const prog = otsProgram();
  if (!existsSync(out)) {
    console.log('  FAIL  ' + basename(out) + ': no proof file');
    return 1;
  }
  if (!prog) {
    console.log('  FAIL  no `ots` program: cannot upgrade');
    return 1;
  }
  spawnSync(prog, ['upgrade', out], { encoding: 'utf8', timeout: 180000 });
  if (existsSync(out + '.bak')) unlinkSync(out + '.bak');
  const o = otsCheck(readFileSync(out), sha256(readFileSync(file)));
  console.log('  ' + (o.ok ? 'ok  ' : 'FAIL') + '  ' + basename(out) + ': ' + o.state);
  return o.ok ? 0 : 1;
}

function report(files, json) {
  const { verdict, rows } = verify(files);
  if (json) {
    console.log(JSON.stringify(verdict, null, 2));
  } else {
    printRows(rows);
    console.log(JSON.stringify(verdict));
    console.log(
      'pre-statement-stamp: ' + verdict.status + ' — ' + verdict.population.checked + ' of ' + verdict.population.eligible + ' text(s) examined' + (verdict.reason ? ' — ' + verdict.reason : '')
    );
  }
  return exitFor(verdict.status);
}

async function main(argv) {
  const json = argv.includes('--json');
  const args = argv.filter((a) => a !== '--json');
  const verb = args[0];
  const files = args.slice(1).map((p) => resolve(p));
  if (verb === 'stamp' && files.length) {
    const openssl = resolveOpenssl();
    if (!openssl) {
      console.log('pre-statement-stamp: no openssl program');
      return 2;
    }
    let bad = 0;
    for (const f of files) bad += (await serviceStamp(f, openssl)) + otsStamp(f);
    const code = report(files, json);
    return bad ? 1 : code;
  }
  if (verb === 'upgrade') {
    const list = files.length ? files : defaultTexts().filter((f) => existsSync(f + '.ots'));
    const bad = list.reduce((n, f) => n + otsUpgrade(f), 0);
    const code = report(list, json);
    return bad ? 1 : code;
  }
  if (verb === 'verify') return report(files.length ? files : defaultTexts(), json);
  console.log('usage: node ' + TOOL + ' stamp FILE... | upgrade [FILE...] | verify [FILE...] [--json] | --selftest | --verdict-sample');
  return 2;
}

function verdictSample() {
  const v = Verdict.make({
    gate: 'pre-statement-stamp',
    status: 'NOT_RUN',
    population: { checked: 0, eligible: 0, excluded: 0 },
    criterion: { name: 'texts_without_two_verified_service_stamps', threshold: 0, unit: 'texts', direction: 'lte' },
    result: null,
    evidence: [TOOL],
    reason: 'sample only — this invocation checked no stamp',
    producedBy: { tool: TOOL, commit: gitCommit() }
  });
  console.log(JSON.stringify(v, null, 2));
  process.exit(0);
}

function selftest() {
  let ran = 0;
  let bad = 0;
  const ck = (name, got, want) => {
    ran++;
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) bad++;
    console.log('  ' + (ok ? '✓' : '✗') + ' ' + name + (ok ? '' : '  got ' + JSON.stringify(got) + ' want ' + JSON.stringify(want)));
  };
  const openssl = resolveOpenssl();
  ck('an openssl program is on this host (the selftest needs one)', Boolean(openssl), true);
  const caArgs = ['-CAfile', join(FIXTURE_DIR, 'synthetic-root.pem')];
  const tmp = mkdtempSync(join(tmpdir(), 'pss-'));
  const TEXT = 'synthetic.txt';
  /** A case directory with the committed text and the named committed stamps. */
  const kase = (name, stamps, text) => {
    const d = join(tmp, name);
    execFileSync('mkdir', ['-p', d]);
    const f = join(d, TEXT);
    if (text === undefined) copyFileSync(join(FIXTURE_DIR, TEXT), f);
    else writeFileSync(f, text);
    for (const s of stamps) copyFileSync(join(FIXTURE_DIR, TEXT + '.' + s + '.tsr'), f + '.' + s + '.tsr');
    return f;
  };
  const otsBytes = (sha, tag) => Buffer.concat([OTS_MAGIC, OTS_SHA256_HEAD, sha, Buffer.from([0xf0, 0x10]), Buffer.alloc(16, 7), Buffer.from([0x00]), tag]);
  const fixtureSha = sha256(readFileSync(join(FIXTURE_DIR, TEXT)));
  const run = (f) => verify([f], { openssl, caArgs });
  try {
    /* the committed pair passes */
    const good = kase('good', ['alpha', 'beta']);
    let r = run(good);
    ck('two committed synthetic stamps over the committed text: PASS', r.verdict.status, 'PASS');
    ck(
      '… both stamps verify',
      r.rows[0].stamps.map((s) => s.ok),
      [true, true]
    );
    ck(
      '… each prints its time',
      r.rows[0].stamps.every((s) => /GMT/.test(String(s.time))),
      true
    );
    ck('… population 1 of 1', r.verdict.population, { checked: 1, eligible: 1, excluded: 0 });
    ck('… no .ots reads as absent, not as a fail', r.rows[0].bitcoin, 'absent');
    ck('… exit 0', exitFor(r.verdict.status), 0);
    /* the system store does not trust the synthetic root */
    r = verify([good], { openssl, caArgs: systemCaArgs() });
    ck('the same stamps against the system store: FAIL (the root is not trusted there)', r.verdict.status, 'FAIL');
    /* one byte changed */
    const tampered = kase('tampered', ['alpha', 'beta'], readFileSync(join(FIXTURE_DIR, TEXT), 'utf8') + ' ');
    r = run(tampered);
    ck('one byte added after the stamp: FAIL', r.verdict.status, 'FAIL');
    ck(
      '… both stamps fail',
      r.rows[0].stamps.map((s) => s.ok),
      [false, false]
    );
    ck('… exit 1', exitFor(r.verdict.status), 1);
    /* one company */
    r = run(kase('one', ['alpha']));
    ck('one service stamp alone: FAIL (⚠️2)', r.verdict.status, 'FAIL');
    ck('… the reason names it', /one service stamp only/.test(r.verdict.reason), true);
    r = run(kase('none', []));
    ck('no stamp: FAIL', r.verdict.status, 'FAIL');
    /* an unreadable stamp is a refusal */
    const unread = kase('unread', ['alpha', 'beta']);
    writeFileSync(unread + '.beta.tsr', 'not a time stamp reply');
    r = run(unread);
    ck('a stamp openssl cannot read: UNKNOWN, never PASS (⚠️1)', r.verdict.status, 'UNKNOWN');
    ck('… the text is excluded, not checked', r.verdict.population, { checked: 0, eligible: 1, excluded: 1 });
    ck('… exit 2', exitFor(r.verdict.status), 2);
    /* a fail beside a refusal is a FAIL */
    r = verify([tampered, unread], { openssl, caArgs });
    ck('a FAIL beside a refusal: FAIL outranks it', r.verdict.status, 'FAIL');
    ck('… population 1 checked, 1 excluded', r.verdict.population, { checked: 1, eligible: 2, excluded: 1 });
    /* the Bitcoin proof file */
    writeFileSync(good + '.ots', otsBytes(fixtureSha, PENDING_TAG));
    r = run(good);
    ck('a pending .ots of this file: PASS, waits for a block', [r.verdict.status, r.rows[0].bitcoin], ['PASS', 'waits for a block']);
    writeFileSync(good + '.ots', otsBytes(fixtureSha, BLOCK_TAG));
    ck('a .ots with a block attestation: in a Bitcoin block', run(good).rows[0].bitcoin, 'in a Bitcoin block');
    writeFileSync(good + '.ots', otsBytes(sha256(Buffer.from('another file')), BLOCK_TAG));
    r = run(good);
    ck('a .ots of another file: FAIL', [r.verdict.status, r.rows[0].bitcoin], ['FAIL', 'the proof file is not a proof of this file']);
    writeFileSync(good + '.ots', otsBytes(fixtureSha, Buffer.alloc(8, 1)));
    ck('a .ots with no attestation: FAIL', run(good).verdict.status, 'FAIL');
    unlinkSync(good + '.ots');
    /* absence */
    r = verify([join(tmp, 'good', 'absent.md')], { openssl, caArgs });
    ck('a named text that is absent: FAIL', r.verdict.status, 'FAIL');
    r = verify([good], { openssl: null, caArgs });
    ck('no openssl: NOT_RUN, checked 0, result null (§∅)', [r.verdict.status, r.verdict.population.checked, r.verdict.result], ['NOT_RUN', 0, null]);
    ck('… exit 2', exitFor('NOT_RUN'), 2);
    r = verify([], { openssl, caArgs });
    ck('no text at all: NOT_APPLICABLE, result null, exit 0', [r.verdict.status, r.verdict.result, exitFor(r.verdict.status)], ['NOT_APPLICABLE', null, 0]);
    ck(
      'defaultTexts skips README.md and non-.md files',
      defaultTexts(join(tmp, 'good')).map((p) => basename(p)),
      []
    );
    writeFileSync(join(tmp, 'good', 'README.md'), 'x');
    writeFileSync(join(tmp, 'good', '2026-12-09-x.md'), 'x');
    ck(
      '… and lists a dated text',
      defaultTexts(join(tmp, 'good')).map((p) => basename(p)),
      ['2026-12-09-x.md']
    );
    /* pure parts */
    ck('otsCheck refuses a short file', otsCheck(Buffer.alloc(10), fixtureSha).ok, false);
    ck('the sample verdict validates', Verdict.validate(JSON.parse(execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--verdict-sample'], { encoding: 'utf8' }))).errors, []);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  console.log(bad ? '  ✗ ' + bad + ' of ' + ran + ' selftests failed' : '  all ' + ran + ' selftests passed');
  process.exit(bad ? 1 : 0);
}

/* One guarded dispatch at the foot of the module, so no flag exits above
   module-scope work it never reaches (`tools/flag-exit-scan.mjs`). */
if (isCliEntry(import.meta.url)) {
  if (process.argv.includes('--verdict-sample')) verdictSample();
  else if (process.argv.includes('--selftest')) selftest();
  else
    main(process.argv.slice(2)).then(
      (code) => process.exit(code),
      (e) => {
        console.error('pre-statement-stamp: ' + e.message);
        process.exit(2);
      }
    );
}
