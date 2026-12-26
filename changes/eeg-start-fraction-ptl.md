---
bump: patch
type: fixed
---

fix(eegdex): a continuous EDF+ file keeps the fraction of a second in its start

The header stamp of an EDF file holds whole seconds, and the first data record states the fraction. EEGDex
read it for a file with time gaps only, so a continuous file started up to 1 s early. It now reads the
fraction for the two forms. An onset of 1 s or more contradicts the header stamp. The page then names it
and does not use it.
