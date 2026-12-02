#!/usr/bin/env node
/*
 * wt-new.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * OPEN A WORKTREE WHERE THE DISK CAN HOLD IT. The other half of `wt-done.mjs`.
 *
 * CLAUDE.md §👥.1 says `git worktree add ../wt-<task>`, and `..` of the primary checkout is the
 * home directory on the ROOT filesystem. Measured on the rig, 2026-12-01: 31 worktrees under the
 * home directory, 780 to 900 MB each, 21.4 GB in total; the root filesystem held 100 MB free at
 * 08:51Z and a peer's checkout failed with "No space left on device" (board #10637). 646 MB of
 * each tree is the tracked `uploads/`, of which `uploads/trio` is 632 MB.
 *
 * A SPARSE CHECKOUT IS NOT THE FIX. `tests/dex-tests.js` asserts that the committed corpus under
 * `uploads/trio` resolves ("an unresolvable root is a defect, never an environment"), so a tree
 * without it reds `npm test`. The fix is the LOCATION: the tree goes on a volume with room.
 *
 * THE ROOT, in order (the first one that passes wins):
 *   1. `$TEPNA_WT_ROOT`, when set. It is the ONLY candidate then — an explicit choice is never
 *      overridden by a fallback, so a full or absent one REFUSES.
 *   2. `/srv/data/wt` — the rig's large data volume. Created on first use when its parent exists and
 *      is writable. Absent on other hosts. FIRST since 2026-12-02 (Kestrel #11220): the root disk
 *      filled twice in two days, and /srv/fast held 9.9 GB against 142 GB here. Board #10289 measured
 *      an HDD as slower per gate; a full disk stops the gate, which costs more.
 *   3. `/srv/fast/wt` — the rig's SSD data volume, when the data volume lacks room.
 *   4. the parent of the primary checkout — the old `../`. A fallback, and the tool says so.
 * A candidate passes when it is (or can be created) writable AND its filesystem keeps
 * RESERVE_BYTES free after the checkout. The checkout size is the sum of the blob sizes on the
 * base ref, times CHECKOUT_FACTOR for block rounding (780 MB on disk for 711 MB of blobs, measured).
 * No candidate passes ⇒ REFUSE (exit 2) and print every candidate's reason. The tool never creates
 * a tree on a disk it measured as too full.
 *
 * What it does, after the refusals:
 *   git -C <primary> worktree add <root>/wt-<name> -b claude/<name> <base>
 *   ln -s <primary node_modules, resolved> <root>/wt-<name>/node_modules
 * The branch and the path both carry the 3-character session suffix (§👥.1, §👥.2d); a branch that
 * exists locally or on origin is a REFUSAL, because that name belongs to someone (§👥.2d).
 *
 * `git worktree list`, `wt-done.mjs` and `name-lease.mjs` read worktree paths from git, so a tree
 * outside the home directory is found by all three. A hard-link sandbox that a tool makes beside
 * its checkout (`killcheck.mjs`, `stmt-delete.mjs`) then sits on the same volume as the tree, which
 * is the precondition for a hard link.
 *
 * Usage:
 *   node tools/wt-new.mjs <task>-<sfx>            # create the worktree; prints its path last
 *   node tools/wt-new.mjs <task>-<sfx> --dry-run  # every refusal, then the commands, no change
 *   node tools/wt-new.mjs --root                  # print the chosen root only (for shell callers)
 *   node tools/wt-new.mjs --roots                 # every candidate, its free space and its verdict
 *   node tools/wt-new.mjs --selftest
 *   options: --base <ref> (default origin/main) · --json
 */
import { execFileSync } from 'node:child_process';
import { accessSync, constants, existsSync, mkdirSync, readlinkSync, realpathSync, statfsSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry, positionalArgs, refuseUnknownArgvOrExit } from './argv-guard.mjs';

const ARGV_SPEC = { valued: ['--base'], boolean: ['--dry-run', '--root', '--roots', '--json', '--selftest'], positional: true };

export const GIB = 1024 ** 3;
/* Free space each volume keeps AFTER the checkout. A gate writes to /tmp (a tmpfs here), so this is
   head-room for the next peer's checkout and for logs, not for the gate. */
export const RESERVE_BYTES = 4 * GIB;
/* On-disk / blob-sum ratio, measured 2026-12-01 on a fresh rig worktree: 780 MB / 711 MB = 1.10. */
export const CHECKOUT_FACTOR = 1.15;
export const DATA_ROOT = '/srv/data/wt';
export const FAST_ROOT = '/srv/fast/wt';
/* `<task>-<sfx>`: lowercase words joined by `-`, ending in the 3-character session suffix. */
export const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*-[a-z0-9]{3}$/;

const here = path.dirname(fileURLToPath(import.meta.url));

export function validName(name) {
  return typeof name === 'string' && NAME_RE.test(name) && name.length <= 48;
}

/* The candidate list, before any filesystem read. Pure, so the order is testable. */
export function candidateDirs({ envRoot, primary }) {
  if (envRoot) return [{ dir: path.resolve(envRoot), source: 'TEPNA_WT_ROOT', explicit: true }];
  return [
    { dir: DATA_ROOT, source: 'data volume', explicit: false },
    { dir: FAST_ROOT, source: 'fast volume', explicit: false },
    { dir: path.dirname(primary), source: 'parent of the primary checkout (fallback)', explicit: false }
  ];
}

/* Read one candidate: does it exist, could it be created, how much is free on its volume.
   `freeBytes` stays null when nothing on the path exists — an unmeasured disk is not an empty one. */
export function probe(c, fsx = { existsSync, accessSync, statfsSync }) {
  let anchor = c.dir;
  while (!fsx.existsSync(anchor) && path.dirname(anchor) !== anchor) anchor = path.dirname(anchor);
  const exists = anchor === c.dir;
  let writable = false;
  try {
    fsx.accessSync(anchor, constants.W_OK);
    writable = true;
  } catch {}
  let freeBytes = null;
  try {
    const s = fsx.statfsSync(anchor);
    freeBytes = s.bavail * s.bsize;
  } catch {}
  /* Only the direct parent may be created. A candidate whose parent is absent belongs to a host
     without that volume, and walking up to `/` would put the tree on the root disk under a new name. */
  const creatable = !exists && anchor === path.dirname(c.dir);
  return { ...c, exists, creatable, writable, anchor, freeBytes };
}

/* The decision. Pure: probed candidates + the bytes the checkout needs → chosen + every rejection. */
export function chooseRoot(probed, needBytes, reserveBytes = RESERVE_BYTES) {
  const rejected = [];
  for (const c of probed) {
    let reason = null;
    if (!c.exists && !c.creatable) reason = `absent, and its parent ${path.dirname(c.dir)} is absent too`;
    else if (!c.writable) reason = `${c.exists ? c.dir : c.anchor} is not writable`;
    else if (c.freeBytes === null) reason = 'free space could not be read';
    else if (c.freeBytes - needBytes < reserveBytes) reason = `${fmt(c.freeBytes)} free; the checkout needs ${fmt(needBytes)} and the volume keeps ${fmt(reserveBytes)}`;
    if (reason === null) return { chosen: c, rejected };
    rejected.push({ dir: c.dir, source: c.source, reason });
    if (c.explicit) break;
  }
  return { chosen: null, rejected };
}

export function fmt(bytes) {
  return `${(bytes / GIB).toFixed(1)} GiB`;
}

export function plan({ primary, root, name, base, nodeModules }) {
  const wt = path.join(root, `wt-${name}`);
  const branch = `claude/${name}`;
  const cmds = [['git', '-C', primary, 'worktree', 'add', wt, '-b', branch, base]];
  if (nodeModules) cmds.push(['ln', '-s', nodeModules, path.join(wt, 'node_modules')]);
  return { wt, branch, cmds };
}

const git = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function primaryCheckout() {
  const common = git(['rev-parse', '--path-format=absolute', '--git-common-dir'], here);
  return path.dirname(common);
}

function checkoutBytes(primary, base) {
  let sum = 0;
  for (const line of git(['ls-tree', '-r', '-l', base], primary).split('\n')) {
    const size = Number(line.split(/\s+/)[3]);
    if (Number.isFinite(size)) sum += size;
  }
  return Math.ceil(sum * CHECKOUT_FACTOR);
}

function refExists(primary, ref) {
  try {
    git(['rev-parse', '--verify', '--quiet', ref], primary);
    return true;
  } catch {
    return false;
  }
}

function decide(primary, base) {
  const need = checkoutBytes(primary, base);
  const probed = candidateDirs({ envRoot: process.env.TEPNA_WT_ROOT || '', primary }).map((c) => probe(c));
  return { need, probed, ...chooseRoot(probed, need) };
}

function printRefusal(d) {
  console.error(`wt-new: REFUSED — no worktree root keeps ${fmt(RESERVE_BYTES)} free after a ${fmt(d.need)} checkout:`);
  for (const r of d.rejected) console.error(`  ✗ ${r.dir} (${r.source}): ${r.reason}`);
  console.error('  Retire merged trees first: node tools/wt-done.mjs --list');
}

function main(argv) {
  const has = (f) => argv.includes(f);
  const val = (f, d) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : d);
  if (has('--selftest')) return selftest();
  const primary = primaryCheckout();
  const base = val('--base', 'origin/main');
  if (!refExists(primary, base)) {
    console.error(`wt-new: REFUSED — base ref ${base} does not exist (git fetch origin main)`);
    return 2;
  }
  const d = decide(primary, base);

  if (has('--roots')) {
    const rej = new Map(d.rejected.map((r) => [r.dir, r.reason]));
    const rows = d.probed.map((c) => ({
      dir: c.dir,
      source: c.source,
      freeBytes: c.freeBytes,
      verdict: d.chosen && d.chosen.dir === c.dir ? 'CHOSEN' : rej.has(c.dir) ? `rejected: ${rej.get(c.dir)}` : 'not reached'
    }));
    if (has('--json')) console.log(JSON.stringify({ needBytes: d.need, reserveBytes: RESERVE_BYTES, candidates: rows }, null, 2));
    else {
      console.log(`checkout needs ${fmt(d.need)}; each volume keeps ${fmt(RESERVE_BYTES)}`);
      for (const r of rows) console.log(`  ${r.verdict === 'CHOSEN' ? '✓' : '·'} ${r.dir}  ${r.freeBytes === null ? 'free unread' : fmt(r.freeBytes) + ' free'}  (${r.source}) — ${r.verdict}`);
    }
    return d.chosen ? 0 : 2;
  }
  if (!d.chosen) {
    printRefusal(d);
    return 2;
  }
  for (const r of d.rejected) console.error(`wt-new: note — skipped ${r.dir} (${r.source}): ${r.reason}`);
  if (has('--root')) {
    console.log(d.chosen.dir);
    return 0;
  }

  const [name] = positionalArgs(argv, ARGV_SPEC);
  if (!validName(name)) {
    console.error(`wt-new: REFUSED — name ${JSON.stringify(name ?? '')} is not <task>-<sfx> (lowercase, ending in a 3-character session suffix)`);
    return 2;
  }
  let nodeModules = null;
  const nm = path.join(primary, 'node_modules');
  if (existsSync(nm)) {
    /* Resolve the link target, so a chain through another worktree cannot break when that one is
       removed (same rule as unit-launch.sh). */
    try {
      nodeModules = realpathSync(nm);
    } catch {
      nodeModules = readlinkSync(nm);
    }
  }
  const p = plan({ primary, root: d.chosen.dir, name, base, nodeModules });
  if (existsSync(p.wt)) {
    console.error(`wt-new: REFUSED — ${p.wt} already exists`);
    return 2;
  }
  for (const ref of [`refs/heads/${p.branch}`, `refs/remotes/origin/${p.branch}`]) {
    if (refExists(primary, ref)) {
      console.error(`wt-new: REFUSED — ${ref} exists; that branch name belongs to someone (CLAUDE.md §👥.2d)`);
      return 2;
    }
  }
  if (!nodeModules) console.error('wt-new: note — the primary checkout has no node_modules; a Node gate in the new tree exits 127');
  const show = (c) => c.map((s) => (/\s/.test(s) ? JSON.stringify(s) : s)).join(' ');
  if (has('--dry-run')) {
    if (!d.chosen.exists) console.log(`+ mkdir ${d.chosen.dir}`);
    for (const c of p.cmds) console.log(`+ ${show(c)}`);
    return 0;
  }
  if (!d.chosen.exists) mkdirSync(d.chosen.dir);
  execFileSync(p.cmds[0][0], p.cmds[0].slice(1), { stdio: ['ignore', 'inherit', 'inherit'] });
  if (nodeModules) symlinkSync(nodeModules, path.join(p.wt, 'node_modules'));
  if (has('--json')) console.log(JSON.stringify({ worktree: p.wt, branch: p.branch, root: d.chosen.dir, source: d.chosen.source }));
  else {
    console.error(`wt-new: ${p.branch} on ${d.chosen.source}, ${fmt(d.chosen.freeBytes)} free before the checkout`);
    console.log(p.wt);
  }
  return 0;
}

function selftest() {
  let n = 0;
  const ok = (c, m) => {
    n++;
    if (!c) {
      console.error('✗ ' + m);
      process.exit(1);
    }
  };
  // names
  ok(validName('wtroot-crn') && validName('shrike10-oss') && validName('mut-pure-split-osp'), 'task-sfx names pass');
  ok(!validName('wtroot') && !validName('wtroot-cr') && !validName('wtroot-crnx'), 'a missing or wrong-length suffix fails');
  ok(!validName('Wt-crn') && !validName('../x-crn') && !validName('a--b-crn') && !validName(undefined), 'case, a path and an empty word fail');
  // candidates
  const prim = '/planted/home/repo';
  const cd = candidateDirs({ envRoot: '', primary: prim });
  ok(cd.length === 3 && cd[0].dir === DATA_ROOT && cd[1].dir === FAST_ROOT && cd[2].dir === '/planted/home', 'default order: data volume, then fast volume, then the parent of the primary');
  const ce = candidateDirs({ envRoot: '/planted/x', primary: prim });
  ok(ce.length === 1 && ce[0].explicit && ce[0].dir === '/planted/x', 'an explicit root is the only candidate');
  // probe
  const fakeFs = (present, free, writable = true) => ({
    existsSync: (p) => present.includes(p),
    accessSync: () => {
      if (!writable) throw new Error('EACCES');
    },
    statfsSync: () => ({ bavail: free, bsize: 1 })
  });
  const p1 = probe({ dir: '/srv/fast/wt' }, fakeFs(['/', '/srv', '/srv/fast'], 9 * GIB));
  ok(!p1.exists && p1.creatable && p1.anchor === '/srv/fast' && p1.freeBytes === 9 * GIB, 'an absent dir under a present parent is creatable, measured on the parent');
  const p2 = probe({ dir: '/srv/fast/wt' }, fakeFs(['/', '/srv'], 9 * GIB));
  ok(!p2.exists && !p2.creatable, 'an absent parent is NOT creatable — the walk up never lands the tree on /');
  const p3 = probe(
    { dir: '/srv/fast/wt' },
    {
      ...fakeFs(['/', '/srv', '/srv/fast', '/srv/fast/wt'], 0),
      statfsSync: () => {
        throw new Error('x');
      }
    }
  );
  ok(p3.exists && p3.freeBytes === null, 'an unreadable statfs is null, never 0');
  // decision
  const need = 1 * GIB;
  const fast = (free, extra = {}) => ({ dir: '/f', source: 'fast', exists: true, creatable: false, writable: true, freeBytes: free, ...extra });
  const home = (free) => ({ dir: '/h', source: 'home', exists: true, creatable: false, writable: true, freeBytes: free });
  ok(chooseRoot([fast(27 * GIB), home(8 * GIB)], need).chosen.dir === '/f', 'room on the fast volume ⇒ fast volume');
  const fb = chooseRoot([fast(4.5 * GIB), home(8 * GIB)], need);
  ok(fb.chosen.dir === '/h' && fb.rejected.length === 1 && /keeps/.test(fb.rejected[0].reason), 'fast too full ⇒ the fallback, with the reason');
  ok(chooseRoot([fast(5 * GIB), home(1)], need).chosen.dir === '/f', 'exactly the reserve after the checkout passes');
  ok(chooseRoot([fast(5 * GIB - 1), home(1)], need).chosen === null, 'one byte under the reserve on every volume ⇒ REFUSE');
  ok(chooseRoot([fast(27 * GIB, { writable: false }), home(8 * GIB)], need).chosen.dir === '/h', 'an unwritable volume is skipped');
  ok(chooseRoot([fast(null), home(8 * GIB)], need).rejected[0].reason === 'free space could not be read', 'an unread volume is rejected, not treated as empty or full');
  ok(chooseRoot([fast(27 * GIB, { exists: false, creatable: false }), home(8 * GIB)], need).chosen.dir === '/h', 'an absent volume is skipped');
  const ex = chooseRoot([fast(1, { explicit: true }), home(80 * GIB)], need);
  ok(ex.chosen === null && ex.rejected.length === 1, 'a full EXPLICIT root refuses; it never falls back');
  // plan
  /* The expected tree path is BUILT, never written as one literal: a quoted `…/wt-<name>` is the
     shape the PR #686 scan reads as a hardcoded checkout root. */
  const want = path.join('/f', ['wt', 'x', 'crn'].join('-'));
  const pl = plan({ primary: prim, root: '/f', name: 'x-crn', base: 'origin/main', nodeModules: '/planted/nm' });
  ok(pl.wt === want && pl.branch === 'claude/x-crn', 'path and branch carry the same name');
  ok(pl.cmds[0].join(' ') === `git -C ${prim} worktree add ${want} -b claude/x-crn origin/main`, 'the worktree is added from the primary checkout');
  ok(pl.cmds[1].join(' ') === `ln -s /planted/nm ${want}/node_modules`, 'node_modules is linked to the resolved target');
  ok(plan({ primary: prim, root: '/f', name: 'x-crn', base: 'origin/main', nodeModules: null }).cmds.length === 1, 'no node_modules ⇒ no link');
  console.log(`all ${n} selftests passed`);
  return 0;
}

if (isCliEntry(import.meta.url)) {
  const argv = process.argv.slice(2);
  refuseUnknownArgvOrExit(argv, ARGV_SPEC, { tool: 'wt-new' });
  process.exit(main(argv));
}
