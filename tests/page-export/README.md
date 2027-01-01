<!-- SPDX-License-Identifier: Apache-2.0 -->
# The page and export test

This test compares each number that a page shows with the files that the same page saves. It covers the ten apps. The input is made up, and no recorded night opens.

```sh
npm run gates:page-export -- --app hrvdex   # one app, in a browser: 2 to 9 minutes
npm run verify:page-export-legs             # the legs that need no browser: 2 seconds
```

The exit code is 0 for a pass, 1 for a fault and 2 when the test could not look. A run that looked at nothing is never a pass.

## What it does

1. `inputs/<app>.mjs` makes the files, with fixed seeds and fixed dates. `inputs/hashes.json` holds the hash of each file. A moved hash is exit 2.
2. `run.mjs` builds the page from the source of this checkout. It reads no built page of the checkout.
3. `scenes/<app>.mjs` loads the files, clicks through the page and saves the exports. One look at the page is a state.
4. `rules/<app>.mjs` says which export field each number states. `compare.mjs` compares the two.
5. `audit.mjs` judges all states against `known/<app>.json`.
6. The run then puts five wrong values into its own copy of the results. It must find each one.

`inputs/exports/` holds small example exports of made-up nights. The apps that read exports of other apps need them.

## What makes it fail

| Fault | Meaning |
|---|---|
| `different` | The page and the export give two values. |
| `absence differs` | One side has a value and the other side says that it is absent. |
| `page only` | The rule names a field that the export does not hold. |
| `unmatched` | No rule takes this number. No list can hold it. |
| a text that is no result and is not listed | A new limit, name or axis text needs a row in `known/`. |
| a rule with no text | The page lost a text, or the rule is old. Delete the rule, or give it an `idle` reason. |
| a known difference that is gone | Your change repaired it, in one state or in all. Delete that state, or delete the row. |
| a scene with no compared number | The page showed nothing to compare. |

## A new number on a page

1. Run the app with `--suggest out.json`. The log names each place with no rule.
2. If an export holds the number, add a rule to `rules/<app>.mjs`. In it, `at` is the end of the class path. `t` takes the number, and `to` names the field.
3. If no export holds it, the rule says so with `none: '<reason>'`.
4. If the text is no result, the rule says `skip: '<reason>'`, and `known/<app>.json` lists the text. Take the line from `out.json`.
5. Run the app again.

A real difference that you do not repair goes into `differences` in `known/<app>.json`. The row needs the key of its row in `briefs/RESIDUE.md`, or a `why` with the reason. It also names each state and the count of the fault there (`states`). `--suggest` prints both. The same fault in another state is a new fault. **Never add a row to make a red run green without that reason.**

## In CI

The workflow `browser-gates` runs the apps that a pull request moves, one machine for each app. `affected.mjs` makes that list. A runtime file that no page names moves all ten. When no page moves, the list job says `NOT_RUN` with its reason, and the job `page-export` shows as skipped.

The job is not a required check. The author reads a red before the merge, and repairs it or gives the reason.

## Limits

- The test repairs nothing, and it says nothing about the correctness of a number. Two places that share one mistake agree.
- `guard.mjs` stops each read below `uploads/`.
- The work folder needs about 400 MB on a disk. The test refuses a folder in memory. `--work` names another one.
