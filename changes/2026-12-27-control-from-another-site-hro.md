---
bump: patch
type: fixed
---
The capture box refuses a control request that a page of another site sends.

- **Control requests.** The browser says which page sent a request. When it is a page of another site, the box answers 403 and does nothing. The monitor and the scripts of the box work as before.
- **The list of recordings on a Polar device** is now a POST, because it uses the link to the device.
- **The example config** opens the port of the monitor to its own machine only. An existing `config.yaml` does not change.
- **The vendor, the model and the device ID** of a pairing request go into file names. They can hold only letters, digits, spaces, dots and hyphens.
- **The streams** of a pairing request must be streams that the box can write.
- **The Devices page** prints a stream name as text.
