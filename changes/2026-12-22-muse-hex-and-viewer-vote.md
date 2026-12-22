---
bump: patch
type: fixed
brief: none
---

A headband row whose payload holds one bad hex digit is now refused as `payload-not-hex`. Before, the pair `1z` decoded as 1, so a damaged row gave wrong samples. In the viewer CSV, the 5 min column now takes the majority of the scored slots. Before, slots with no data could win that vote.
