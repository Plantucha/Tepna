---
bump: patch
type: fixed
nodes: [EEGDex]
brief: none
---

The EEGDex stage model reads the place of each epoch in the night, and it takes that place from the recording alone. The fit read whole nights. Before this change, the page did not say so, and a recording of a part of a night was read as a whole night with no word. The text under the hypnogram now states this on each night that a model staged.

No number moves. The input of the model does not change, because the app cannot know the true place of a part recording in its night.
