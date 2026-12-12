---
bump: patch
type: fixed
brief: RESIDUE.md
---

### A commented workflow line no longer covers a local gate step

`tools/ci-step-parity.mjs` pins the gap between the local gate's steps and the workflow lines that run
them. It decided coverage by text containment over the raw workflow bytes, so a step named in a comment
read as run. This file's own header records three comments in `tests.yml` that name `npm run check`. The
coverage read now strips YAML comments first, by the YAML rule: a `#` at the start of a line, or after
whitespace, outside a quoted scalar. A shell comment inside a `run:` block has the same shape and is also
never executed.

The second half of the same reading credited a longer flagged run of the step's own tool, which the
header says must never count. A step's command must now end the run line, or end at a shell separator.
The boundary sits on the trailing side only, and one measurement says why: `format.yml:70` runs `lint` as
`npx @biomejs/biome ci --no-errors-on-unmatched`, where the command begins right after a slash, so a
leading boundary read a covered step as uncovered.

Four smaller repairs ride with it. `NOT_RUN` exits 2, where a found gap keeps exit 1. A tree that is not
a checkout writes `producedBy.commitReason` instead of making the verdict validator throw. The exempt
step is an exclusion in every field that counts it: outside `population.checked`, outside
`result.uncoveredSteps`, and named in `result.exemptSteps`.

The whole tree reads PASS under the strict reading, at 79 of 80 steps covered, so no step in it was
credited by a comment or by a longer run.
