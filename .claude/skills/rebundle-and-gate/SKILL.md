---
name: rebundle-and-gate
description: Use when a change touches any *-dsp.js, *-render.js, *-app.js, *-cross.js, a *.src.html or a shared spine module and the bundle must be rebuilt — gives the load-bearing order of typecheck, lint, build.mjs, npm run check, golden regen and verify-fixtures. Use before committing a bundle change, and when a provenance or fixture gate reds after a rebuild.
---

# Re-bundle and gate, in order

The order is load-bearing; the rationale is `CLAUDE.md` §🔏 and its re-bundle checklist.

1. `npm run typecheck && npm run lint` — **before** building. A reflow after `build.mjs` moves
   `manifestHash` and re-runs the whole chain.
2. `node tools/build.mjs --app <App>` for **every** bundle carrying the file. A DSP inlined into
   `OverDex.html` / `Data Unifier.html` means those too: `grep -lc 'data-inline-src="<file>"' *.html`.
3. `npm run check` — the FULL gate. Never `build.mjs --check` alone, never a hand-picked subset of the
   four generated trees.
4. **Regen goldens LAST**: `node tools/regen-<node>-goldens.mjs`.
5. `node tools/verify-fixtures.mjs` when the compute closure moved. There is no per-node mode, and
   `--node` was never a flag — the tool now refuses an unread token instead of running the whole suite.

## Measured

Step 4's position cost two full chains in one night: regen stamps the current hash, so a rebuild
after it stalens every fixture it just wrote. Step 3's scope cost a CI red when
`treatment-response-analysis.html` was left off a staging list — `npm run check` covers all four
generated trees and a subset misses one.

A DSP edit also moves pinned analysis closures: `oxydex-dsp.js` changes each cost a 22-minute
`analysis-rerun` to re-measure the treatment-response yield pin (four separate times on 2026-10-11).
Budget that before starting, or batch the units.

Memory: `shared-module-change-rebundles-every-tool`, `invoke-a-gate-the-way-the-gate-invokes-it`.

## Moved from CLAUDE.md (2026-11-29, unit token-floor)

CLAUDE.md keeps a short pointer to this section. The text below is verbatim.

### Re-bundle checklist

```sh
node tools/build.mjs --all            # edit the *.js / .src.html first, then rebuild every carrier
node tools/regen-<node>-goldens.mjs   # only for a node whose fixtures moved
npm run check                         # ← the FULL gate. Not `build.mjs --check` alone.
node tools/verify-fixtures.mjs        # stamps verifiedUnder over the real corpus
git checkout -- <every build output>  # restore main's bytes; commit source + provenance + fixtures
```

- **You still build locally, and you never commit what you built.** `verify-fixtures.mjs`, the browser
  lane and `Dex-Test-Suite.html?full` read built pages, so build before you gate. Then restore every
  build output to main's bytes before you commit (§5, check 10). `wt-done.mjs` refuses a worktree
  that still holds them. An orchestrator is a carrier that `--app` never rebuilds, so a `*-dsp.js`
  edit owes `--all`.

- **Pre-flight `npm run typecheck && npm run lint` BEFORE bundling** — a reflow after `build.mjs` moves
  `manifestHash` and `computeHash` and re-runs the whole chain. Hook-enforced at commit by
  `guard-format.sh` (staged `*.js`/`*.mjs` must be Biome-clean; hatch `CLAUDE_ALLOW_UNFORMATTED=1`).
- **Four generated trees, four checks — `npm run check` runs them all; never a hand-picked subset:**

| tree | built by | checked by |
|---|---|---|
| the 12 owned bundles | `tools/build.mjs` | `npm run build:check` |
| `docs/` served copies of those bundles | `tools/build-docs.mjs` | `npm run verify:docs` |
| the analysis tools | `tools/build-analysis.mjs` | `npm run verify:analysis` |
| `docs/TOOLS-INDEX.md` (stalened by `tools/`, not by a re-bundle) | `tools/tools-index.mjs` | `npm run verify:tools-index` |

  The enumeration is `package.json` (`grep -E '"(verify|build):' package.json`), not this table. CI
  builds every tree before it checks, so a stale committed copy is the walker's to regenerate, not yours.
- **Stage by explicit path, and never a path `--build-outputs` names** — not the `git add` line
  `build-docs.mjs` prints.
- `build.mjs` auto-writes `manifestHash` and re-stamps code-gated fixtures — never hand-edit either;
  never use `super_inline_html`. **Owned ≠ in GATE A:** `build.mjs` owns **`CLAIM ownedBundles = 12`**
  bundles — the 10 in `manifest-gate.js MANIFEST_BUNDLES` (9 apps + `Integrator.html`) plus
  **`CLAIM orchestrators = 2`** orchestrators (`Data Unifier.html`, `OverDex.html`); GATE A covers the 10,
  `--check` all 12 (markers machine-checked).
- **Regenerate a moved fixture OUTPUT by re-running the app on its committed inputs**
  (`tools/regen-<node>-goldens.mjs`), never by editing a hash.
- If GATE A/B already reconcile, do not hand-edit a ledger — a hash moving with no edit of yours is a
  concurrent session; rebase and re-run `build.mjs`.
