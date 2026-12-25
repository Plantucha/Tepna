---
bump: patch
type: fixed
brief: none
---

Seven repairs of the Bluetooth helper and of the nightly radio verdict.

- **Device names.** A property line such as `ManufacturerData.Key: 0x006b` no longer becomes the name of a device. The `Name:` line of BlueZ now wins each time.
- **A scan that did not start.** The watchdog no longer counts it as silence when another scan holds the radio. It counts each other refusal, and the log line gives the reason.
- **A cancelled session** ends its `bluetoothctl` process.
- **Pairing.** The bond of a different device no longer reads as a success. A device that BlueZ already knows reads as bonded only when BlueZ holds its own key.
- **A radio that is dead all night** now reads FAIL at each poll interval that the settings permit. Above 300 s it read SHORTFALL. The verdict now shows its limit in `run_break_ms`.
- **A damaged field** in the probe file reads as no answer, and no longer as "did not answer".
