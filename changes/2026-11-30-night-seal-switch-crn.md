<!-- Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0 -->
---
bump: patch
type: added
brief: CAPTURE-NIGHT-SEAL-2026-09-21-BRIEF.md
---

`capture-host/deploy/enable-night-seal.sh` is the owner's switch for the night seal on the capture box.
The owner runs it once, in daytime. It stops if a recording is in progress. It sets
`seal.enabled: true` with `deploy/seal_config.py`, which edits only the `seal:` block and proves the
edit with a reload of both texts. It keeps `research_consent` as `null` (NOT ASKED).

Then it arms the nightly seal audit and restarts the capture daemon once. It reports the daemon's own
`seal: ARMED` line. If that line is absent, the script exits 7, never 0.
