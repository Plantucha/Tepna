---
bump: patch
type: fixed
brief: none
---

capture-host: the monitor server reads a token, an address and a share in one safe way.

- **Token:** a `web.token` with letters outside ASCII gave a 500 for each control request. The server now compares bytes.
- **Token that is not text:** a `0` or a `false` left the control surface open. Each control request now gets a 401 with the reason, and the log names it at the start. Put the token in quotes.
- **Address:** each endpoint now reads an address in either case as one device. A lower-case request added a second entry for a known device. The daemon still gets the text that `config.yaml` holds.
- **Remember and Forget:** the server writes the new device list first and then uses it. A failed write now changes nothing. Forget removes the bond last.
- **Share:** a NAS that does not answer held the event loop, and that stopped each capture. The check now runs on its own thread with a limit of 5 s. After the limit the target reads as unknown, with the reason.
- **Night lookup:** the timeline and the probe-night request list the captures directory off the event loop.
