---
bump: patch
type: security
nodes: [ECGDex, GlucoDex, MotionDex, PpgDex, HRVDex, PulseDex, OxyDex, CPAPDex]
brief: none
---
A scrubbed export now drops an identity name in each spelling, for example `serialNumber` and `device_id`. It keeps the mark of a made-up recording, and a second scrub keeps the drop list. When the shared scrub does not load, the export refuses and no longer gives the full file. The privacy statement now says that an export can carry the user profile, such as age, sex and weight. The scrub keeps these values.
