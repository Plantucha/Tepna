---
bump: patch
type: fixed
---
The capture box refuses a control request that a page of another site sends.

- **Control requests.** The browser says which page sent a request. When it is a page of another site, the box answers 403 and does nothing. The monitor and the scripts of the box work as before.
- **The list of recordings on a Polar device** is now a POST, because it uses the link to the device.
- **The example config** opens the port of the monitor to its own machine only. An existing `config.yaml` does not change.
