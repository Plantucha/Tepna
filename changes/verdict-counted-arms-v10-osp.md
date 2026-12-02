---
bump: patch
type: fixed
brief: none
---

Four tools now name the absence they publish (Tern batch 35, V10: F3, F4, F6, F7).

- `mutation-suite.mjs` F3: a canary that RAN and died keeps UNKNOWN. An arm that read nothing now answers NOT_RUN. Before, one word covered both, so a sweep with no canary read as a measured unknown.
- `mutation-survivors.mjs` F4: the ratchet guards on `checked`, not on `eligible`. A ledger of only stale-line entries answers NOT_APPLICABLE over a null result, and each cause names itself. The tool threw there before. A PASS with slack now carries a null reason, and the slack rides in `result.open`.
- `nsrr-effort-typing.mjs` F6: `excluded` now counts each central apnea the belt cannot answer. The printed line names that count. The population held the literal 0 before. A corpus could drop half of its events, and nobody saw it. A synthetic belt drives the new exported `scanEvents`.
- `nsrr-score-pool.mjs` F7: a scorer's status is a claim. The emitter validates it. An unpublishable status becomes UNKNOWN over a null result. The reason names the scorer and its answer. The run threw after the corpus pass before.

Each fix has `--selftest` legs. A hand plant of each revert turns its leg red by name. Three inert control comments survived.
