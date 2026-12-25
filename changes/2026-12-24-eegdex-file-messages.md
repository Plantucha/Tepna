---
bump: patch
type: fixed
brief: none
---

**EEGDex names the true cause when it cannot use a file.** Three messages named a wrong one.

- An empty part of a Muse night refused the whole night as a file that nobody could read. EEGDex now leaves that part out, reads the others and names the empty part. A part whose read fails still refuses the night.
- A model file whose read failed gave "reads schema none". The line now says that the browser could not read the file, or that the file is empty.
- A net file with no usable weights gave "it scores this night", and no epoch got a class. EEGDex now tries the net on one epoch first. It refuses a net that cannot run, or that holds a value that is not a finite number. The line gives the reason and names the model that stays in place.
