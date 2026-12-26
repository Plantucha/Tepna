---
bump: patch
type: fixed
---

fix(tools): the PAT tools read a seam file of unreadable rows as unknown, and they print the rows they could not read

`tools/pat-seams.mjs` gave an empty seam list for a sidecar whose rows all had an unreadable time.
The pair then read as a pair with no clock seam. The list is now null, with the reason that the ECG
and PPG parsers give for the same file, and the leg goes in `unknown`.

A bad row beside a good row does not refuse the pair, but the tools now report it.
`pat-dip-index` and `pat-fiducial-compare` give the count as `seamBadRows`. `clockSteps` adds the
rows that the parser rejected for their time to `unplaced`. `pat-hrv-windows` and
`pat-drift-attribution` print that count. Each count prints at zero also. The count is null when no
pair had a seam sidecar with a column line.

A skipped row of `pat-fiducial-compare` now also names the legs whose seam list was not read.
