<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->
# Note on PAT-MODE-POSTURE-2026-09-22.json: two posture names come from an old rule

**Date:** 2026-12-29. The audit file stays as the tool wrote it.

The audit gives each segment of a night one posture name. On 2026-09-22 the rule had two axes of the Polar H10 strap the
wrong way round. #9474 repaired the rule on 2026-12-29, also in `tools/pat-mode-posture.mjs`.

| name in the file | segments | what the name can mean now |
|---|---|---|
| `supine` | 57 | supine, because that part of the rule did not change |
| `left` | 18 | upright, or on the side |
| `upright` | 11 | on the side, or upright |

- Do not read `left` or `upright` in the file as a posture.
- The verdict of the file is `FAIL`, with a median ratio of 2.00. It compares segments with the same name and segments
  with different names. A new split can change the names, so it can also change the verdict.
- Nobody ran the tool again. The verdict under the new rule is thus not known.
