---
bump: patch
type: fixed
brief: none
---

The band shares of a sleep stage in the EEGDex export now tell two cases apart. A stage that has epochs, none of them with a spectrum, gives the reason `no-spectrum-in-stage`. It gave `no-epoch-of-stage`, as if the night had none. Each stage also has a new field, `stageEpochs`, with the count of all its epochs. The field `epochs` keeps its meaning: the epochs behind the shares.
