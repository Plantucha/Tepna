---
bump: patch
type: fixed
brief: RESIDUE.md
---

### The analysis-page builder reports the worker it cannot resolve, and its exit code says what its verdict says

`tools/build-analysis.mjs` rewrites each `new Worker('x.js')` into a blob worker, so a downloaded page
carries its own worker source. A file the tree does not hold returned the literal unchanged, and no leg
counted it. The run then printed `analysis tools current — 14 checked, all self-contained` over a page
whose worker can never start. The artifact audit gained an `L4` leg that reads the served bytes, so the
literal is a finding on a page in the tree and on bytes about to ship. The rewrite also returns the
names it could not resolve, and the run prints them.

The gate also told CI it passed over pages nobody examined. A tree holding none of the fourteen pages
gave `NOT_RUN` at exit 0. A tree holding thirteen gave `PASS` with `excluded: 1` at exit 0. A page the
run cannot examine is now a `SHORTFALL`, and both statuses exit 2, as `pat-mask-census.mjs` and
`wild-anchor-census.mjs` already do.

Three smaller repairs ride with it. A `--tool <page>` run carries its own gate name, so a reader cannot
read one page as fourteen. The stage line names the tree it wrote into. A throw inside one page's
bundle excludes that page with a named finding, and the run still emits one verdict.

An unknown flag is now a refusal. `tools/analysis-rerun.mjs` passed `--only <page>` at both of its
rebuild sites, which this tool reads as no flag at all, so it rebuilt all fourteen pages under a
swapped generator and `stdio: 'ignore'` hid them. Both call sites now pass `--tool`.
