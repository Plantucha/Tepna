<!-- Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0 -->
---
bump: patch
type: fixed
---

The ordered whole-suite run resolves its junit report path once, so the pytest child and the reader
name one file. The service passes two relative paths, so the child wrote one directory below the
reader and the run answered UNKNOWN with 0 checked over 497 s of real testing.

One test in `tests/test_link_rssi.py` passed the empty string as the ADAPTER address while its own
message claimed an absent DEVICE address. The guard reads `dev_mac`, so the call went through to the
installed helper, twice. The test now puts the empty string in the slot it describes, and it stubs
the subprocess runner, so no test can reach the radio.
