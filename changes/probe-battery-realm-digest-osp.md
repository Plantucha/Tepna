---
bump: patch
type: fixed
---

fix(tools): the probe batteries repeat their own answers, and their digest reads each member of a long list

The mutation equivalence tool compares the answers of a battery on the source and on a mutant. Two
faults made that comparison wrong (board #26962, ruling #26969).

- A battery gave the host `Math` and `Date` to its realm. `genSynthetic` of GlucoDex reads the random
  generator and the time of day, so the unchanged source gave two different answers. In the old realm
  39 of the 53 GlucoDex families did not repeat. `tools/probe-realm.mjs` is new: it gives each realm a
  seeded `Math.random` and a fixed clock, and it starts the seed again before each family. No DSP
  source changes. Now 0 of the 220 families of the 8 batteries do not repeat.
- `node tools/probe-realm.mjs --repeat` runs each family two times and names each one that does not
  repeat. `probe-equivalence.mjs` does the same check before the controls of a family, and excludes
  such a family as `not-repeatable`.
- The digest of four batteries did not read the middle of a long member. A typed array gave its
  length and its head. A long list gave a sum over finite numbers only, so `0`, `null` and `NaN` were
  one value. The batteries of GlucoDex, ECGDex, PulseDex and CPAPDex now use one `digest`, which
  hashes each member.
- The GlucoDex battery had no list on the edge of the reading floor of `detectClampSaturation`. It
  now has lists of exactly 19, 20 and 21 finite readings. It names `adrrStats`, not `adrr`.
- `probe-equivalence.mjs` stopped with a stack at a family whose function name has two declarations
  (`perDay` in `glucodex-dsp.js`), so no later family ran. It now excludes that family as
  `fn-ambiguous` and continues.
