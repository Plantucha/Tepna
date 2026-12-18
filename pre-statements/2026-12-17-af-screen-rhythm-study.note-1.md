<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

# Note 1: comments in the scoring tool after the read

- **Pre-statement:** `pre-statements/2026-12-17-af-screen-rhythm-study.md`.
- **Result:** `pre-statements/2026-12-17-af-screen-rhythm-study.result.md`.
- **This note changes neither text.** Each of them keeps its stamps.

## What changed

The pre-statement holds the SHA-256 of `tools/af-screen-rhythm-study.mjs` as the tool was at the read:
`593ae8a31c180c2073c3a9c0df933f4c3067ce846a031fdb385c9ea8cce99db9`. Commit `57fb6b60b` holds that
file.

After the read, the full gate of the repository refused the tool for two causes.

1. The header of the tool had no copyright line and no licence line. I added the two lines to the
   header comment, after line 3.
2. The absence rule refuses the spelling `x || 0` unless the line declares a legal zero in a
   comment. I added that comment to each of three lines.

The SHA-256 of the tool is now:
`212466d91ee91f384eb31b7cfb1f0f6666f39090e59eb9cd4b85e8212e0ee49b`.

The three zeros are these:

- the start of the count of beat types in one record;
- the start of the count of beat types in one set;
- a record header that states no sample count. The tool then takes the last beat as the record end.

## Why the result holds

- The change adds comment text and no code. This command shows it:
  `git diff 57fb6b60b HEAD -- tools/af-screen-rhythm-study.mjs`.
- With the two header lines and the three comments removed, the file has the SHA-256 of the
  pre-statement again.
- The self-test of the changed tool passes all 49 assertions.
- I did not run the read again. The result text reports the one read, and that read used the file
  of commit `57fb6b60b`.

## Deviation

The pre-statement asks for a note when the tool changes. This is that note. The gates, the sets,
the windows and the statistics did not change.
