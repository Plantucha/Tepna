---
bump: patch
type: fixed
---
Withings files: a file whose stamps hold no value is no longer a usable recording. The four adapters now name the reason. Before, they gave a usable recording with only empty samples.

A row with a missing duration cannot place the samples after it, so the reader leaves them out. A row whose two lists differ in length is left out whole. The reader now counts these samples and gives a warning. Before, nothing told the user that a part of the night was missing.
