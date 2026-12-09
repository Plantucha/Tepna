---
bump: patch
type: fixed
brief: KLIMBAT-STAGERS-2026-12-05-BRIEF.md
---

- The EEGDex hypnogram strip now names the built-in net as `Klimbat eeg-small-net`. It also prints the digest of the released file. Until now the strip printed only the pin of the lab file, and no reader can fetch that file. A test holds both values against the comparison record. A file that carries the id over other weights gets no release name.
