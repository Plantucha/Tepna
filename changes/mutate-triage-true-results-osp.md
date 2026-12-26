---
bump: patch
type: fixed
---

fix(tools): the mutation triage writes the full mutated line, keeps its backup, and reports what it did not read

`tools/mutate-triage.mjs` gave a success text in five cases where the result was not true (board
#26790, ruling #26799).

- `--apply` wrote the `after` field of a mutant. The generator cuts that field at 100 characters, so
  `--apply` cut each longer source line, and the line did not parse. Each gate then failed, and that
  read as a kill. `--apply` now writes `mutated`, the full line, and refuses a mutant record that has none. A
  file with CRLF line ends keeps the CR on the mutated line.
- A second `--apply --force` wrote the first mutant into the backup. `--apply` now refuses while a
  backup of that file is there, with `--force` also. `--revert` is the way out.
- `--revert` wrote an old backup over a later edit of the source. `--apply` now writes the hash of
  the mutated file beside the backup, in `<file>.mutate-triage-backup.sha256`. `--revert` keeps a
  source with another hash, or a backup with no hash file, names the file and exits 2.
  `--revert --force` restores the backup.
- `--report` dropped a line that did not parse and said nothing. It now counts those lines and prints
  the count. The JSON form has `unparsedLines`.
- `--report` printed "No survivors in that run" for a run that held only error records, or records
  with no `survivors` list. That text now needs one measured file or more and no record that was not
  read. If not, the report exits 2. The JSON form has `measuredFiles`, `errorRecords` and
  `noSurvivorsKey`.

The backup and the restore now copy bytes, not decoded text. The selftest runs `--apply`, `--revert`
and `--report` through the command function in a scratch repository, one leg or more for each case.
