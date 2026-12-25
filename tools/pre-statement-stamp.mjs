// Copyright 2026 Michal Planicka
// SPDX-License-Identifier: Apache-2.0
/* ════════════════════════════════════════════════════════════════════════
   tools/pre-statement-stamp.mjs — time stamps that a reader outside the fleet can check

       node tools/pre-statement-stamp.mjs stamp FILE...     # two RFC 3161 services + the OpenTimestamps calendars
       node tools/pre-statement-stamp.mjs upgrade [FILE...] # hours later: fetch the Bitcoin block proofs
       node tools/pre-statement-stamp.mjs verify [FILE...]  # NO network: check every stamp (default: pre-statements/*.md)
       node tools/pre-statement-stamp.mjs verify --json     # the verdict alone
       node tools/pre-statement-stamp.mjs verify --bitcoin  # also check each claimed block header (two explorers)
       node tools/pre-statement-stamp.mjs --selftest        # offline, over committed synthetic input
       node tools/pre-statement-stamp.mjs --verdict-sample

   A port of Klimbat's `pre-statements/stamp.py` (same author, Apache-2.0),
   per `briefs/PRE-STATEMENT-STAMPS-2026-12-09-BRIEF.md`. The order and the
   meaning of each stamp are in `pre-statements/README.md`.

   WHAT LEAVES THE MACHINE. `stamp` sends the SHA-256 of each file, and nothing
   else, to two RFC 3161 time stamp services (DigiCert, Sectigo) and through the
   `ots` program to the OpenTimestamps calendars. The owner approved this step
   (2026-12-09). `verify` sends nothing. `--bitcoin` sends the block heights that
   the proofs name, and nothing else, to two public block explorers
   (blockstream.info, mempool.space). The owner approved these two
   destinations, opt-in only (2026-12-09).

   THREE THINGS THIS TOOL MUST NOT DO.

   1 · IT MUST NOT READ A STAMP IT CANNOT PARSE AS A PASS. A `.tsr` that
       `openssl ts -reply` cannot read is a refusal: that text is excluded,
       the status is UNKNOWN and the exit is 2. A stamp that parses but does
       not match the file, or does not chain to a trusted root, is a FAIL
       (exit 1). The brief's acceptance line: "a refusal, never a pass".

   2 · IT MUST NOT PASS ON ONE COMPANY'S WORD. Two services that do not depend
       on each other sign each text. The tool reads the organization in each
       stamp's signing certificate. Two DIFFERENT organizations must sign
       verified stamps, and each file name must match its pin in `SERVICES`.
       A count of `.tsr` files decides nothing: two files from one company
       are a FAIL (review of #7567, 2026-12-09).

   3 · IT MUST NOT MAKE A STAMP TWICE. An existing `.tsr` or `.ots` is kept.
       A second stamp of the same file at a later time adds nothing and
       could hide the first.

   THE `.ots` CHECK PARSES THE WHOLE PROOF (`parseOts`). It runs every
   operation from this file's SHA-256 and reads every attestation, so a tag
   inside an operation's argument is data. A byte after the tree is a refusal.
   A Bitcoin attestation gives a height and a commitment. Offline, the block
   is "claimed". With `--bitcoin`, the header from two agreeing explorers must
   hash to the named block, meet its target and a work floor, and carry the
   commitment as its merkle root. Until #7567's review the check searched the
   proof for tag bytes, which a crafted argument satisfies.

   WHAT `verify` DOES NOT PROVE. Offline, it does not prove that the block
   exists. `--bitcoin` trusts two explorers for the main chain; a local node
   with `ots verify FILE.ots` removes that trust. An RFC 3161 check uses the
   system's certificate store at the time of the check, so a service
   certificate that has since expired reads as a FAIL; the time in the stamp
   is still printed.

   THE SELFTEST INPUT (`tests/fixtures/pre-statement-stamp/`) is synthetic: two
   test roots (A, B), and one time stamp service under each, made with
   `openssl req`, `openssl x509` and `openssl ts -reply`. `alpha` and `gamma`
   come from authority A, `beta` from authority B. Every name carries "not a
   real authority". The private keys were discarded, so nobody can add a
   stamp to that set. The `.ots` proofs and the block header are built in
   the selftest itself.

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
import { findings as steFindings, readGlossary, scan as steScan } from './ste-lint.mjs';

const Verdict = createRequire(import.meta.url)('../verdict.js');
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TOOL = 'tools/pre-statement-stamp.mjs';
/** Relative to the directory the caller runs in, never to this module's checkout (the write-root reading above). */
export const TEXT_DIR = resolve('pre-statements');
export const FIXTURE_DIR = join(ROOT, 'tests', 'fixtures', 'pre-statement-stamp');

/** Two services that do not depend on each other. Each name is pinned to the
    organization that signs its stamps: a stamp counts only when its signing
    certificate names that organization (⚠️2). */
export const SERVICES = {
  digicert: { url: 'http://timestamp.digicert.com', org: 'DigiCert, Inc.' },
  sectigo: { url: 'http://timestamp.sectigo.com', org: 'Sectigo Limited' }
};
export const PINS = Object.fromEntries(Object.entries(SERVICES).map(([n, s]) => [n, s.org]));
/** Distinct signing organizations a text needs, never a count of files. */
export const MIN_AUTHORITIES = 2;

/** The fixed first 31 bytes of an OpenTimestamps proof file. */
export const OTS_MAGIC = Buffer.from('004f70656e54696d657374616d7073000050726f6f6600bf89e2e884e89294', 'hex');
/** The attestation tags: "in a Bitcoin block" and "a calendar server holds it, no block yet". */
export const BITCOIN_TAG = Buffer.from('0588960d73d71901', 'hex');
export const PENDING_TAG = Buffer.from('83dfe30d2ef90c8e', 'hex');
/** The operation tags of the proof format (python-opentimestamps `core/op.py`). keccak256 has no Node hash, so a proof that uses it is refused. */
export const OTS_OPS = { 0xf0: 'append', 0xf1: 'prepend', 0xf2: 'reverse', 0xf3: 'hexlify', 0x02: 'sha1', 0x03: 'ripemd160', 0x08: 'sha256', 0x67: 'keccak256' };
/** The limits of the reference client: message and argument 4096 bytes, attestation payload 8192, calendar address 1000, tree depth 256. */
export const OTS_LIMITS = { msg: 4096, payload: 8192, uri: 1000, depth: 256 };
const OTS_URI_CHARS = /^[A-Za-z0-9._/:-]+$/;
/** Two block explorers that must give the same header (`--bitcoin`). */
export const EXPLORERS = ['https://blockstream.info/api', 'https://mempool.space/api'];
/** A header whose hash has fewer leading zero bits than this is refused as a forgery
    that costs too little work. Mainnet blocks of 2026 carry about 79. */
export const MIN_ZERO_BITS = 74;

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

const sha256 = (buf) => createHash('sha256').update(buf).digest();

class OtsError extends Error {}

/** Pure: parse a whole OpenTimestamps proof. It evaluates every operation from the
    file digest and parses every attestation, so tag bytes inside an operation's
    argument are data and never an attestation. Throws OtsError on any defect,
    including a byte after the end of the tree. */
export function parseOts(buf) {
  let i = 0;
  const bytes = (n) => {
    if (i + n > buf.length) throw new OtsError('the proof ends early, at byte ' + buf.length);
    const b = buf.subarray(i, i + n);
    i += n;
    return b;
  };
  const byte = () => bytes(1)[0];
  const varuint = (r = byte) => {
    let v = 0;
    for (let shift = 0; ; shift += 7) {
      if (shift > 49) throw new OtsError('a variable-length integer is too long');
      const b = r();
      v += (b & 0x7f) * 2 ** shift;
      if (!(b & 0x80)) return v;
    }
  };
  const varbytes = (max, min = 0) => {
    const n = varuint();
    if (n > max || n < min) throw new OtsError('a field of ' + n + ' bytes is outside ' + min + '..' + max);
    return bytes(n);
  };
  if (!bytes(OTS_MAGIC.length).equals(OTS_MAGIC)) throw new OtsError('not an OpenTimestamps proof: the header is wrong');
  const version = varuint();
  if (version !== 1) throw new OtsError('proof version ' + version + ' is unknown');
  if (byte() !== 0x08) throw new OtsError('the file hash is not SHA-256');
  const digest = Buffer.from(bytes(32));
  const attestations = [];
  const attestation = (tag, payload, msg) => {
    let j = 0;
    const pbyte = () => {
      if (j >= payload.length) throw new OtsError('an attestation payload ends early');
      return payload[j++];
    };
    let a;
    if (tag.equals(BITCOIN_TAG)) {
      const height = varuint(pbyte);
      /* The reference client compares the message with the block's merkle root, so it must be 32 bytes. */
      a =
        msg.length === 32
          ? { kind: 'bitcoin', height, commitment: msg.toString('hex') }
          : { kind: 'bitcoin', height, commitment: null, defect: 'the attested message is ' + msg.length + ' bytes, not 32' };
    } else if (tag.equals(PENDING_TAG)) {
      const n = varuint(pbyte);
      if (n > OTS_LIMITS.uri || j + n > payload.length) throw new OtsError('a calendar address of ' + n + ' bytes');
      const uri = payload.subarray(j, j + n).toString('latin1');
      j += n;
      if (!OTS_URI_CHARS.test(uri)) throw new OtsError('a calendar address with a character outside the allowed set');
      a = { kind: 'pending', uri };
    } else {
      return attestations.push({ kind: 'unknown', tag: tag.toString('hex') });
    }
    if (j !== payload.length) throw new OtsError('an attestation payload has bytes after its value');
    attestations.push(a);
  };
  const walk = (msg, depth) => {
    if (depth > OTS_LIMITS.depth) throw new OtsError('the proof tree is deeper than ' + OTS_LIMITS.depth);
    const item = (tag) => {
      if (tag === 0x00) return attestation(Buffer.from(bytes(8)), varbytes(OTS_LIMITS.payload), msg);
      const op = OTS_OPS[tag];
      if (!op) throw new OtsError('operation 0x' + tag.toString(16).padStart(2, '0') + ' is unknown');
      if (op === 'keccak256') throw new OtsError('operation keccak256 has no hash here');
      if (msg.length > OTS_LIMITS.msg) throw new OtsError('a message of ' + msg.length + ' bytes');
      let out;
      if (op === 'append' || op === 'prepend') {
        const arg = varbytes(OTS_LIMITS.msg, 1);
        out = op === 'append' ? Buffer.concat([msg, arg]) : Buffer.concat([arg, msg]);
      } else if (op === 'reverse') out = Buffer.from(msg).reverse();
      else if (op === 'hexlify') out = Buffer.from(msg.toString('hex'), 'latin1');
      else out = createHash(op).update(msg).digest();
      if (out.length > OTS_LIMITS.msg) throw new OtsError('an operation result of ' + out.length + ' bytes');
      walk(out, depth + 1);
    };
    let tag = byte();
    while (tag === 0xff) {
      item(byte());
      tag = byte();
    }
    item(tag);
  };
  walk(digest, 0);
  if (i !== buf.length) throw new OtsError(buf.length - i + ' byte(s) after the end of the proof');
  return { digest, attestations };
}

/** Pure: one claimed block against the header that two explorers agreed on. */
export function blockCheck(att, got, { minZeroBits = MIN_ZERO_BITS } = {}) {
  if (!got || got.error) return { readable: false, ok: false, why: 'block ' + att.height + ': ' + (got ? got.error : 'no header was fetched') };
  const h = got.header;
  const hash = Buffer.from(sha256(sha256(h))).reverse();
  if (h.length !== 80 || hash.toString('hex') !== got.hash) return { readable: true, ok: false, why: 'block ' + att.height + ': the header does not hash to the block hash the explorers named' };
  const bits = h.readUInt32LE(72);
  const target = BigInt(bits & 0x7fffff) * 256n ** BigInt((bits >>> 24) - 3);
  const value = BigInt('0x' + hash.toString('hex'));
  if (value > target) return { readable: true, ok: false, why: 'block ' + att.height + ': the header hash does not meet its own target' };
  const zeros = 256 - value.toString(2).length;
  if (zeros < minZeroBits) return { readable: true, ok: false, why: 'block ' + att.height + ': the header carries ' + zeros + ' zero bits of work, under ' + minZeroBits };
  /* The header stores the merkle root in the byte order that the proof computes; an explorer prints it reversed. */
  if (!h.subarray(36, 68).equals(Buffer.from(att.commitment, 'hex'))) return { readable: true, ok: false, why: 'block ' + att.height + ': the proof commitment is not the merkle root of the block' };
  return { readable: true, ok: true, time: new Date(h.readUInt32LE(68) * 1000).toISOString() };
}

/** Pure: does this proof file prove THIS file, and how far has it got?
    `headers` (height → { header, hash } | { error }) adds the block check. */
export function otsCheck(proof, fileSha, { headers = null, minZeroBits } = {}) {
  let p;
  try {
    p = parseOts(proof);
  } catch (e) {
    if (!(e instanceof OtsError)) throw e;
    return { readable: false, ok: false, proves: false, state: 'the proof cannot be parsed: ' + e.message, blocks: [] };
  }
  const blocks = p.attestations.filter((a) => a.kind === 'bitcoin');
  const base = { readable: true, proves: p.digest.equals(fileSha), blocks };
  if (!base.proves) return { ...base, ok: false, state: 'the proof file is not a proof of this file' };
  const bad = blocks.filter((a) => a.defect);
  if (bad.length) return { ...base, ok: false, state: 'block ' + bad[0].height + ': ' + bad[0].defect };
  if (blocks.length && headers) {
    const checks = blocks.map((a) => blockCheck(a, headers.get(a.height), { minZeroBits }));
    const failed = checks.find((c) => c.readable && !c.ok);
    if (failed) return { ...base, ok: false, state: failed.why };
    const refused = checks.find((c) => !c.readable);
    if (refused) return { ...base, readable: false, ok: false, state: refused.why };
    const first = blocks.map((a, k) => ({ a, c: checks[k] })).sort((x, y) => x.a.height - y.a.height)[0];
    return { ...base, ok: true, state: 'in Bitcoin block ' + first.a.height + ' (header checked, block time ' + first.c.time + ')' };
  }
  if (blocks.length) return { ...base, ok: true, state: 'Bitcoin block ' + Math.min(...blocks.map((a) => a.height)) + ' claimed (the header is not checked; add --bitcoin)' };
  if (p.attestations.some((a) => a.kind === 'pending')) return { ...base, ok: true, state: 'waits for a block' };
  return { ...base, ok: false, state: 'no attestation' };
}

/** The signing certificate of one stamp: exactly one certificate, exactly one organization. Null when either is not so. */
export function tsrSigner(tsr, openssl) {
  const d = mkdtempSync(join(tmpdir(), 'pss-signer-'));
  try {
    const tok = join(d, 'token.der');
    const pem = join(d, 'signer.pem');
    const quiet = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] };
    if (spawnSync(openssl, ['ts', '-reply', '-in', tsr, '-token_out', '-out', tok], quiet).status !== 0) return null;
    /* -noverify: the chain is `ts -verify`'s job. This step only names the certificate that signed. */
    if (spawnSync(openssl, ['cms', '-verify', '-inform', 'DER', '-in', tok, '-noverify', '-signer', pem, '-out', join(d, 'content')], quiet).status !== 0) return null;
    if (!existsSync(pem) || (readFileSync(pem, 'utf8').match(/-----BEGIN CERTIFICATE-----/g) || []).length !== 1) return null;
    const s = spawnSync(openssl, ['x509', '-in', pem, '-noout', '-subject', '-nameopt', 'sep_multiline,utf8'], quiet);
    const orgs = [...(s.stdout || '').matchAll(/^\s+O=(.+)$/gm)].map((m) => m[1].trim());
    if (s.status !== 0 || orgs.length !== 1) return null;
    const subject = (s.stdout || '')
      .split('\n')
      .slice(1)
      .map((l) => l.trim())
      .filter(Boolean)
      .join(', ');
    return { org: orgs[0], subject };
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
}

/** One RFC 3161 stamp. `readable` false = openssl could not parse the reply or name its signer (a refusal, ⚠️1). */
export function tsrCheck(file, tsr, { openssl, caArgs }) {
  const text = spawnSync(openssl, ['ts', '-reply', '-in', tsr, '-text'], { encoding: 'utf8' });
  const when = /Time stamp: (.+)/.exec(text.stdout || '');
  const alg = /Hash Algorithm: (\S+)/.exec(text.stdout || '');
  const signer = text.status === 0 && when ? tsrSigner(tsr, openssl) : null;
  if (!signer) return { readable: false, ok: false, when: null, alg: null, org: null, subject: null };
  const v = spawnSync(openssl, ['ts', '-verify', '-data', file, '-in', tsr, ...caArgs], { encoding: 'utf8' });
  return { readable: true, ok: v.status === 0 && /Verification: OK/.test(v.stdout || ''), when: when[1].trim(), alg: alg ? alg[1] : null, org: signer.org, subject: signer.subject };
}

const serviceOf = (file, tsr) => basename(tsr).slice(basename(file).length + 1, -'.tsr'.length);

/** Every check over one text. `outcome` is ok | fail | unreadable. A text passes on
    two DISTINCT signing organizations, each named by its file's pin, never on a
    count of files. */
export function checkText(file, opts) {
  const pins = opts.pins || PINS;
  const dir = dirname(file);
  const base = basename(file);
  const row = { file: base, sha256: null, stamps: [], authorities: [], bitcoin: 'absent', outcome: 'ok', why: [] };
  if (!existsSync(file)) return { ...row, outcome: 'fail', why: ['the text is absent'] };
  const sha = sha256(readFileSync(file));
  row.sha256 = sha.toString('hex').slice(0, 16);
  const fail = [];
  const refuse = [];
  const tsrs = readdirSync(dir)
    .filter((n) => n.startsWith(base + '.') && n.endsWith('.tsr'))
    .sort()
    .map((n) => join(dir, n));
  for (const t of tsrs) {
    const name = serviceOf(file, t);
    const c = tsrCheck(file, t, opts);
    const stamp = { service: name, ok: c.ok, readable: c.readable, time: c.when, alg: c.alg, signer: c.org, subject: c.subject, counts: false };
    if (!c.readable) refuse.push(name + ': openssl cannot read the stamp or name its signer');
    else if (!c.ok) fail.push(name + ': the stamp does not verify against this file');
    else if (!Object.hasOwn(pins, name)) fail.push(name + ': no authority is pinned to this name');
    else if (c.org !== pins[name]) fail.push(name + ': "' + c.org + '" signed it, not "' + pins[name] + '"');
    else stamp.counts = true;
    row.stamps.push(stamp);
  }
  row.authorities = [...new Set(row.stamps.filter((s) => s.counts).map((s) => s.signer))].sort();
  if (tsrs.length === 0) fail.push('no service stamp');
  else if (row.authorities.length + refuse.length < MIN_AUTHORITIES)
    fail.push(row.authorities.length === 1 ? 'one authority only: "' + row.authorities[0] + '" signed every verified stamp' : 'no verified stamp from a pinned authority');
  if (existsSync(file + '.ots')) {
    const o = otsCheck(readFileSync(file + '.ots'), sha, opts);
    row.bitcoin = o.state;
    if (!o.readable) refuse.push('bitcoin: ' + o.state);
    else if (!o.ok) fail.push('bitcoin: ' + o.state);
  }
  row.why = [...fail, ...refuse];
  row.outcome = fail.length ? 'fail' : refuse.length ? 'unreadable' : 'ok';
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
    criterion: { name: 'texts_without_two_verified_authorities', threshold: 0, unit: 'texts', direction: 'lte' },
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

export function verify(files, { openssl = resolveOpenssl(), caArgs = systemCaArgs(), pins = PINS, headers = null, minZeroBits = MIN_ZERO_BITS } = {}) {
  const rows = openssl ? files.map((f) => checkText(f, { openssl, caArgs, pins, headers, minZeroBits })) : [];
  const v = buildVerdict({ openssl, rows, files });
  const chk = Verdict.validate(v);
  if (!chk.ok) throw new Error('verdict invalid: ' + chk.errors.join('; '));
  return { verdict: v, rows };
}

function printRows(rows) {
  for (const r of rows) {
    for (const s of r.stamps)
      console.log(
        '  ' +
          (s.counts ? 'ok  ' : s.readable ? 'FAIL' : 'REFUSE').padEnd(6) +
          ' ' +
          r.file +
          '  ' +
          s.service +
          '  ' +
          (s.time || '?') +
          '  signed by ' +
          (s.signer ? '"' + s.signer + '"' : '?') +
          '  sha256 ' +
          r.sha256
      );
    console.log('  ' + (r.bitcoin === 'absent' ? 'note' : /^(in Bitcoin block|Bitcoin block \d+ claimed|waits)/.test(r.bitcoin) ? 'ok' : 'FAIL').padEnd(6) + ' ' + r.file + '  bitcoin  ' + r.bitcoin);
    for (const w of r.why) console.log('         ' + r.file + ': ' + w);
  }
}

/* ── the refusal before a stamp ────────────────────────────────────────── */

/* A text cannot change after its stamp: one changed byte makes each stamp false. A finding of the
   writing rules in a stamped text therefore has no repair, and `tools/pr-compliance.mjs` check 7
   reads each new Markdown file. So `stamp` reads the text with the same rules BEFORE it sends a
   hash (Kestrel, board #26322). A text that already has a stamp is not read: its bytes are fixed,
   and a refusal there would only stop its remaining proof. */

/** Pure: why `stamp` refuses this text, or null. The same two rules as check 7 of the PR gate. */
export function lintRefusal(text, glossary) {
  const found = steFindings(text, glossary);
  if (found.length) {
    const named = found
      .slice(0, 3)
      .map((x) => 'line ' + x.line + ' ' + x.rule)
      .join(', ');
    return found.length + ' finding(s) of the writing rules (tools/ste-lint.mjs): ' + named + (found.length > 3 ? ', …' : '');
  }
  if (steScan(text).checked === 0 && text.split('\n').some((l) => l.trim())) return 'the writing rules examined 0 lines of this text, so nothing was checked';
  return null;
}

/** True when a service stamp or a Bitcoin proof already sits beside the text. */
export function hasStamp(file) {
  const base = basename(file);
  return existsSync(file + '.ots') || readdirSync(dirname(file)).some((n) => n.startsWith(base + '.') && n.endsWith('.tsr'));
}

/** The texts `stamp` refuses, each with its reason. An absent file is left to the stamp step, which names it. */
export function stampRefusals(files, glossary = readGlossary()) {
  const out = [];
  for (const file of files) {
    if (!existsSync(file) || hasStamp(file)) continue;
    const why = lintRefusal(readFileSync(file, 'utf8'), glossary);
    if (why) out.push({ file, why });
  }
  return out;
}

/* ── the network verbs ─────────────────────────────────────────────────── */

async function serviceStamp(file, openssl) {
  let bad = 0;
  for (const [name, { url, org }] of Object.entries(SERVICES)) {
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
    if (res.ok && c.ok && c.org === org) {
      renameSync(tmp, out);
      console.log('  ok    ' + basename(out) + ': ' + c.when);
    } else {
      unlinkSync(tmp);
      bad++;
      console.log('  FAIL  ' + name + ': HTTP ' + res.status + (c.ok ? ', "' + c.org + '" signed the reply, not "' + org + '"' : ', the reply does not verify'));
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
  console.log('  ' + (o.ok ? 'ok  ' : o.readable ? 'FAIL' : 'REFUSE') + '  ' + basename(out) + ': ' + o.state);
  return o.ok ? 0 : 1;
}

/** The header of each claimed block, from two explorers that must agree byte for byte.
    Only the block height leaves the machine. A disagreement or an absent reply is an error entry, which the check refuses. */
export async function fetchHeaders(heights, explorers = EXPLORERS) {
  const out = new Map();
  for (const h of heights) {
    try {
      const seen = [];
      for (const e of explorers) {
        const get = async (path) => {
          const r = await fetch(e + path, { headers: { 'User-Agent': 'curl' }, signal: AbortSignal.timeout(20000) });
          if (!r.ok) throw new Error(new URL(e).host + ' replied HTTP ' + r.status);
          return (await r.text()).trim();
        };
        const hash = await get('/block-height/' + h);
        const header = /^[0-9a-f]{64}$/.test(hash) ? await get('/block/' + hash + '/header') : '';
        if (!/^[0-9a-f]{160}$/.test(header)) throw new Error(new URL(e).host + ' gave no block header');
        seen.push(hash + header);
      }
      if (new Set(seen).size !== 1) throw new Error('the explorers disagree on the header');
      out.set(h, { header: Buffer.from(seen[0].slice(64), 'hex'), hash: seen[0].slice(0, 64) });
    } catch (e) {
      out.set(h, { error: e.message });
    }
  }
  return out;
}

async function report(files, json, bitcoin) {
  let headers = null;
  if (bitcoin) {
    const heights = new Set();
    for (const f of files) {
      try {
        for (const a of parseOts(readFileSync(f + '.ots')).attestations) if (a.kind === 'bitcoin') heights.add(a.height);
      } catch {
        /* an absent or broken proof: checkText reports it */
      }
    }
    headers = await fetchHeaders([...heights].sort((x, y) => x - y));
  }
  const { verdict, rows } = verify(files, { headers });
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
  const bitcoin = argv.includes('--bitcoin');
  const args = argv.filter((a) => a !== '--json' && a !== '--bitcoin');
  const verb = args[0];
  const files = args.slice(1).map((p) => resolve(p));
  if (verb === 'stamp' && files.length) {
    /* The refusal comes first: no hash of ANY named text leaves this host when one text is refused. */
    const refused = stampRefusals(files);
    if (refused.length) {
      for (const r of refused) console.log('pre-statement-stamp: REFUSED ' + basename(r.file) + ' — ' + r.why);
      console.log('  No hash was sent. Repair the text, then stamp it: a text cannot change after its stamp.');
      return 2;
    }
    const openssl = resolveOpenssl();
    if (!openssl) {
      console.log('pre-statement-stamp: no openssl program');
      return 2;
    }
    let bad = 0;
    for (const f of files) bad += (await serviceStamp(f, openssl)) + otsStamp(f);
    const code = await report(files, json, bitcoin);
    return bad ? 1 : code;
  }
  if (verb === 'upgrade') {
    const list = files.length ? files : defaultTexts().filter((f) => existsSync(f + '.ots'));
    const bad = list.reduce((n, f) => n + otsUpgrade(f), 0);
    const code = await report(list, json, bitcoin);
    return bad ? 1 : code;
  }
  if (verb === 'verify') return report(files.length ? files : defaultTexts(), json, bitcoin);
  console.log('usage: node ' + TOOL + ' stamp FILE... | upgrade [FILE...] | verify [FILE...] [--json] [--bitcoin] | --selftest | --verdict-sample');
  return 2;
}

function verdictSample() {
  const v = Verdict.make({
    gate: 'pre-statement-stamp',
    status: 'NOT_RUN',
    population: { checked: 0, eligible: 0, excluded: 0 },
    criterion: { name: 'texts_without_two_verified_authorities', threshold: 0, unit: 'texts', direction: 'lte' },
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
  const caArgs = ['-CAfile', join(FIXTURE_DIR, 'synthetic-roots.pem')];
  const ORG_A = 'Synthetic Authority A (not a real authority)';
  const ORG_B = 'Synthetic Authority B (not a real authority)';
  /* alpha and gamma come from authority A, beta from authority B. */
  const pins = { alpha: ORG_A, beta: ORG_B, gamma: ORG_A };
  const tmp = mkdtempSync(join(tmpdir(), 'pss-'));
  const TEXT = 'synthetic.txt';
  /** A case directory with the committed text and committed stamps: 'alpha', or ['gamma', 'beta'] to copy gamma under the name beta. */
  const kase = (name, stamps, text) => {
    const d = join(tmp, name);
    execFileSync('mkdir', ['-p', d]);
    const f = join(d, TEXT);
    if (text === undefined) copyFileSync(join(FIXTURE_DIR, TEXT), f);
    else writeFileSync(f, text);
    for (const st of stamps) {
      const [src, dst] = Array.isArray(st) ? st : [st, st];
      copyFileSync(join(FIXTURE_DIR, TEXT + '.' + src + '.tsr'), f + '.' + dst + '.tsr');
    }
    return f;
  };
  const run = (f, extra = {}) => verify([f], { openssl, caArgs, pins, ...extra });
  /* OpenTimestamps proof bytes, built field by field. */
  const vu = (n) => {
    const out = [];
    do {
      let b = n % 128;
      n = Math.floor(n / 128);
      if (n) b |= 0x80;
      out.push(b);
    } while (n);
    return Buffer.from(out);
  };
  const vb = (buf) => Buffer.concat([vu(buf.length), buf]);
  const B = (...xs) => Buffer.concat(xs.map((x) => (Buffer.isBuffer(x) ? x : Buffer.from(Array.isArray(x) ? x : [x]))));
  const att = (tag, payload) => B(0x00, tag, vb(payload));
  const btc = (h) => att(BITCOIN_TAG, vu(h));
  const pend = (uri) => att(PENDING_TAG, vb(Buffer.from(uri, 'latin1')));
  const URI = 'https://calendar.example.org';
  const ots = (sha, body) => B(OTS_MAGIC, 0x01, 0x08, sha, body);
  const nonce = Buffer.alloc(16, 7);
  const fixtureSha = sha256(readFileSync(join(FIXTURE_DIR, TEXT)));
  const commitment = sha256(B(fixtureSha, nonce));
  const branch = (tail) => B(0xf0, vb(nonce), 0x08, tail);
  try {
    /* two authorities */
    const good = kase('good', ['alpha', 'beta']);
    let r = run(good);
    ck('stamps from two synthetic authorities over the committed text: PASS', r.verdict.status, 'PASS');
    ck(
      '… both stamps verify and count',
      r.rows[0].stamps.map((st) => [st.ok, st.counts]),
      [
        [true, true],
        [true, true]
      ]
    );
    ck('… the row names the two signing organizations', r.rows[0].authorities, [ORG_A, ORG_B]);
    ck(
      '… each prints its time',
      r.rows[0].stamps.every((st) => /GMT/.test(String(st.time))),
      true
    );
    ck('… population 1 of 1', r.verdict.population, { checked: 1, eligible: 1, excluded: 0 });
    ck('… no .ots reads as absent, not as a fail', r.rows[0].bitcoin, 'absent');
    ck('… exit 0', exitFor(r.verdict.status), 0);
    r = verify([good], { openssl, caArgs: systemCaArgs(), pins });
    ck('the same stamps against the system store: FAIL (the roots are not trusted there)', r.verdict.status, 'FAIL');
    r = verify([good], { openssl, caArgs });
    ck('the same stamps under the real pins: FAIL (no synthetic name is pinned)', [r.verdict.status, /no authority is pinned/.test(r.verdict.reason)], ['FAIL', true]);
    /* one byte changed */
    const tampered = kase('tampered', ['alpha', 'beta'], readFileSync(join(FIXTURE_DIR, TEXT), 'utf8') + ' ');
    r = run(tampered);
    ck('one byte added after the stamp: FAIL', r.verdict.status, 'FAIL');
    ck(
      '… both stamps fail',
      r.rows[0].stamps.map((st) => st.ok),
      [false, false]
    );
    ck('… exit 1', exitFor(r.verdict.status), 1);
    /* one company (⚠️2) */
    r = run(kase('one', ['alpha']));
    ck('one stamp alone: FAIL (⚠️2)', [r.verdict.status, /one authority only/.test(r.verdict.reason)], ['FAIL', true]);
    r = run(kase('same', ['alpha', 'gamma']));
    ck('two files that ONE authority signed: FAIL, the count of files does not decide', [r.verdict.status, r.rows[0].authorities], ['FAIL', [ORG_A]]);
    ck('… the reason names the one authority', r.verdict.reason, 'synthetic.txt: one authority only: "' + ORG_A + '" signed every verified stamp');
    r = run(kase('three', ['alpha', 'beta', 'gamma']));
    ck('three stamps from two authorities: PASS', [r.verdict.status, r.rows[0].authorities.length], ['PASS', 2]);
    r = run(kase('renamed', ['alpha', ['gamma', 'beta']]));
    ck('an authority-A stamp under the name pinned to B: FAIL', [r.verdict.status, r.rows[0].stamps.map((st) => st.counts)], ['FAIL', [true, false]]);
    ck('… the reason names the signer and the pin', /beta: "Synthetic Authority A \(not a real authority\)" signed it, not "Synthetic Authority B/.test(r.verdict.reason), true);
    r = run(kase('unpinned', ['alpha', ['beta', 'delta']]));
    ck('a verified stamp under a name with no pin: FAIL', [r.verdict.status, /delta: no authority is pinned/.test(r.verdict.reason)], ['FAIL', true]);
    r = run(kase('none', []));
    ck('no stamp: FAIL', r.verdict.status, 'FAIL');
    /* an unreadable stamp is a refusal (⚠️1) */
    const unread = kase('unread', ['alpha', 'beta']);
    writeFileSync(unread + '.beta.tsr', 'not a time stamp reply');
    r = run(unread);
    ck('a stamp openssl cannot read: UNKNOWN, never PASS (⚠️1)', r.verdict.status, 'UNKNOWN');
    ck('… the text is excluded, not checked', r.verdict.population, { checked: 0, eligible: 1, excluded: 1 });
    ck('… exit 2', exitFor(r.verdict.status), 2);
    r = verify([tampered, unread], { openssl, caArgs, pins });
    ck('a FAIL beside a refusal: FAIL outranks it', r.verdict.status, 'FAIL');
    ck('… population 1 checked, 1 excluded', r.verdict.population, { checked: 1, eligible: 2, excluded: 1 });
    ck('tsrSigner refuses a reply it cannot read', tsrSigner(unread + '.beta.tsr', openssl), null);
    /* the Bitcoin proof file */
    const withOts = (body, sha = fixtureSha, extra) => {
      writeFileSync(good + '.ots', ots(sha, body));
      return run(good, extra);
    };
    r = withOts(branch(pend(URI)));
    ck('a pending proof of this file: PASS, waits for a block', [r.verdict.status, r.rows[0].bitcoin], ['PASS', 'waits for a block']);
    r = withOts(branch(btc(900000)));
    ck(
      'a block attestation: PASS, the block is claimed and not yet checked',
      [r.verdict.status, r.rows[0].bitcoin],
      ['PASS', 'Bitcoin block 900000 claimed (the header is not checked; add --bitcoin)']
    );
    ck('… the parser computes the commitment from the file digest', parseOts(ots(fixtureSha, branch(btc(900000)))).attestations, [
      { kind: 'bitcoin', height: 900000, commitment: commitment.toString('hex') }
    ]);
    const fork = B(0xff, branch(pend(URI)), 0xff, branch(btc(900002)), branch(btc(900001)));
    ck(
      'a three-way fork: every branch parses, the lowest block is named',
      parseOts(ots(fixtureSha, fork)).attestations.map((x) => x.height || x.kind),
      ['pending', 900002, 900001]
    );
    r = withOts(fork);
    ck('… and the row claims block 900001', r.rows[0].bitcoin, 'Bitcoin block 900001 claimed (the header is not checked; add --bitcoin)');
    /* the defect that the byte search had: tag bytes inside an append argument are data */
    const hidden = B(0xf0, vb(B(0x00, BITCOIN_TAG, vu(5))), 0x08, att(Buffer.alloc(8, 1), Buffer.alloc(0)));
    ck('the old byte search would find the Bitcoin tag in this proof', ots(fixtureSha, hidden).includes(BITCOIN_TAG), true);
    r = withOts(hidden);
    ck('… the parser reads it as an argument: no attestation, FAIL', [r.verdict.status, r.rows[0].bitcoin], ['FAIL', 'no attestation']);
    r = withOts(B(branch(pend(URI)), btc(5)));
    ck(
      'a Bitcoin attestation after the end of the tree: UNKNOWN, never a block',
      [r.verdict.status, r.rows[0].bitcoin],
      ['UNKNOWN', 'the proof cannot be parsed: 11 byte(s) after the end of the proof']
    );
    const whole = ots(fixtureSha, branch(btc(900000)));
    writeFileSync(good + '.ots', whole.subarray(0, whole.length - 1));
    ck('a proof cut short by one byte: UNKNOWN', run(good).verdict.status, 'UNKNOWN');
    r = withOts(B(0xf0, vb(nonce), btc(900000)));
    ck('a Bitcoin attestation over a 48-byte message: FAIL', [r.verdict.status, r.rows[0].bitcoin], ['FAIL', 'block 900000: the attested message is 48 bytes, not 32']);
    ck('an unknown operation: UNKNOWN', withOts(B(0x99, pend(URI))).verdict.status, 'UNKNOWN');
    ck('a keccak256 operation: UNKNOWN', withOts(B(0x67, pend(URI))).verdict.status, 'UNKNOWN');
    ck('a tree deeper than 256: UNKNOWN', withOts(B(Buffer.alloc(300, 0x08), pend(URI))).verdict.status, 'UNKNOWN');
    ck('an append argument over 4096 bytes: UNKNOWN', withOts(B(0xf0, vb(Buffer.alloc(5000, 1)), 0x08, pend(URI))).verdict.status, 'UNKNOWN');
    ck('a calendar address with a space: UNKNOWN', withOts(branch(pend('https://a b'))).verdict.status, 'UNKNOWN');
    ck('a Bitcoin payload with a byte after the height: UNKNOWN', withOts(branch(att(BITCOIN_TAG, B(vu(5), 0x00)))).verdict.status, 'UNKNOWN');
    r = withOts(branch(btc(900000)), sha256(Buffer.from('another file')));
    ck('a proof of another file: FAIL', [r.verdict.status, r.rows[0].bitcoin], ['FAIL', 'the proof file is not a proof of this file']);
    ck('otsCheck refuses a short file', otsCheck(Buffer.alloc(10), fixtureSha).readable, false);
    /* the block header (--bitcoin), over a synthetic header at the lowest difficulty */
    const mine = (merkle, bits = 0x207fffff) => {
      const h = Buffer.alloc(80);
      h.writeUInt32LE(0x20000000, 0);
      merkle.copy(h, 36);
      h.writeUInt32LE(1765000000, 68);
      h.writeUInt32LE(bits, 72);
      const target = BigInt(bits & 0x7fffff) * 256n ** BigInt((bits >>> 24) - 3);
      for (let n = 0; ; n++) {
        h.writeUInt32LE(n, 76);
        const hash = Buffer.from(sha256(sha256(h))).reverse();
        if (BigInt('0x' + hash.toString('hex')) <= target) return { header: Buffer.from(h), hash: hash.toString('hex') };
      }
    };
    const head = mine(commitment);
    const withHead = (got, minZeroBits = 0) => withOts(branch(btc(900000)), fixtureSha, { headers: new Map([[900000, got]]), minZeroBits });
    r = withHead(head);
    ck('a header whose merkle root is the commitment: PASS, checked', [r.verdict.status, r.rows[0].bitcoin], ['PASS', 'in Bitcoin block 900000 (header checked, block time 2025-12-06T05:46:40.000Z)']);
    r = withHead(mine(sha256(Buffer.from('another root'))));
    ck('a header with another merkle root: FAIL', [r.verdict.status, r.rows[0].bitcoin], ['FAIL', 'block 900000: the proof commitment is not the merkle root of the block']);
    r = withHead({ ...head, hash: '00'.repeat(32) });
    ck('a header that does not hash to the named block: FAIL', r.verdict.status, 'FAIL');
    r = withHead(head, MIN_ZERO_BITS);
    ck('the same header under the mainnet work floor: FAIL', /zero bits of work, under 74/.test(r.rows[0].bitcoin), true);
    const lowTarget = Buffer.from(head.header);
    lowTarget.writeUInt32LE(0x1d00ffff, 72);
    r = withHead({
      header: lowTarget,
      hash: Buffer.from(sha256(sha256(lowTarget)))
        .reverse()
        .toString('hex')
    });
    ck('a header whose hash misses its own target: FAIL', /does not meet its own target/.test(r.rows[0].bitcoin), true);
    r = withHead({ error: 'the explorers disagree on the header' });
    ck('explorers that disagree: UNKNOWN', [r.verdict.status, r.rows[0].bitcoin], ['UNKNOWN', 'block 900000: the explorers disagree on the header']);
    unlinkSync(good + '.ots');
    /* absence */
    r = verify([join(tmp, 'good', 'absent.md')], { openssl, caArgs, pins });
    ck('a named text that is absent: FAIL', r.verdict.status, 'FAIL');
    r = verify([good], { openssl: null, caArgs, pins });
    ck('no openssl: NOT_RUN, checked 0, result null (§∅)', [r.verdict.status, r.verdict.population.checked, r.verdict.result], ['NOT_RUN', 0, null]);
    ck('… exit 2', exitFor('NOT_RUN'), 2);
    /* THE REFUSAL BEFORE A STAMP. Made-up texts only. */
    const glossary = readGlossary();
    const BAD = 'The value was measured by the tool.\n';
    const CLEAN = 'The tool reads the file.\n';
    ck('a text with a passive sentence is refused, by line and rule', /^1 finding\(s\).*line 1 passive/.test(lintRefusal(BAD, glossary) || ''), true);
    ck('CONTROL: a clean text is not refused', lintRefusal(CLEAN, glossary), null);
    ck('a text whose prose sits in a table is refused: 0 lines examined', /examined 0 lines/.test(lintRefusal('| a |\n|---|\n| The value was measured by the tool. |\n', glossary) || ''), true);
    ck('CONTROL: an empty text has nothing to examine and is not refused', lintRefusal('\n', glossary), null);
    const badNew = kase('lint-bad', [], BAD);
    const badStamped = kase('lint-stamped', ['alpha'], BAD);
    const badProof = kase('lint-proof', [], BAD);
    writeFileSync(badProof + '.ots', 'x');
    const cleanNew = kase('lint-clean', [], CLEAN);
    ck(
      'stampRefusals names the bad text that has no stamp, and only it',
      stampRefusals([cleanNew, badNew, badStamped, badProof, join(tmp, 'lint-bad', 'absent.md')], glossary).map((x) => x.file),
      [badNew]
    );
    ck('hasStamp: a .tsr or an .ots beside the text counts, none does not', [hasStamp(badStamped), hasStamp(badProof), hasStamp(badNew)], [true, true, false]);
    /* The command itself. `OPENSSL` names no program, so a broken refusal ends at "no openssl" and never reaches a service. */
    const cli = (f) => spawnSync(process.execPath, [join(ROOT, TOOL), 'stamp', f], { encoding: 'utf8', env: { ...process.env, OPENSSL: join(tmp, 'no-such-openssl') } });
    let c = cli(badNew);
    ck('`stamp` on the bad text: exit 2, REFUSED, and no stamp file', [c.status, /REFUSED synthetic\.txt — 1 finding/.test(c.stdout), hasStamp(badNew)], [2, true, false]);
    c = cli(cleanNew);
    ck('CONTROL: `stamp` on the clean text passes the refusal (it stops at the absent openssl)', [c.status, /REFUSED/.test(c.stdout), /no openssl program/.test(c.stdout)], [2, false, true]);
    r = verify([], { openssl, caArgs, pins });
    ck('no text at all: NOT_APPLICABLE, result null, exit 0', [r.verdict.status, r.verdict.result, exitFor(r.verdict.status)], ['NOT_APPLICABLE', null, 0]);
    ck(
      'defaultTexts skips README.md and non-.md files',
      defaultTexts(join(tmp, 'good')).map((x) => basename(x)),
      []
    );
    writeFileSync(join(tmp, 'good', 'README.md'), 'x');
    writeFileSync(join(tmp, 'good', '2026-12-09-x.md'), 'x');
    ck(
      '… and lists a dated text',
      defaultTexts(join(tmp, 'good')).map((x) => basename(x)),
      ['2026-12-09-x.md']
    );
    ck('the real pins name two organizations', new Set(Object.values(PINS)).size, 2);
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
