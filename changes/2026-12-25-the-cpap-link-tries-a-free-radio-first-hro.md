---
bump: patch
type: fixed
brief: none
---

The CPAP link now tries a free radio when its configured radio is gone.

- **Before**, the first try went to the default radio of BlueZ. The wearables can use that radio, and the log gave it the name of the configured radio.
- **Now** the first try goes to a radio that is up and that no wearable holds. The log names the radio that is gone and the radio that it uses.
- **The radio of the wearables** stays last, with its warning.
- **With no free radio**, the default radio of BlueZ stays the fallback, with its warning.
- **The pairing** does not change. It refuses when the configured radio is gone.
