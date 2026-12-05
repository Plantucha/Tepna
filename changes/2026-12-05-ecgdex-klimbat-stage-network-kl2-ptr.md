---
bump: minor
type: added
brief: KLIMBAT-STAGERS-2026-12-05-BRIEF.md
---

# ECGDex scores each night recording with the Klimbat strap network

ECGDex now carries a stage network and scores each night recording with it. The reader loads no file
and sets no switch. The network is the strap feature network of Klimbat release v0.1.0: five fitted
members, averaged. Its weights are CC BY 4.0.

The network is a third stage series, in a card of its own. The rule stager stays the answer of the
node and keeps its minutes. The fitted formula stays on its switch.

The page stores each weight in half precision, which makes the file 2.9 MB. A test holds that file
against posteriors of the unrounded weights. The mean posterior stays within 2e-4 and no epoch changes
its stage, on 680 epochs of four synthetic tables.

The card shows a strip and a count of scored epochs. It shows no stage minutes. The grade is
`experimental`. The paper tested these networks on sleep-laboratory leads and together with the
waveform networks, and this page carries the feature networks only.
