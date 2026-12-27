---
bump: patch
type: fixed
---
One device address has one form in the capture daemon, and so one runner.

- **Before:** an address in small letters and the same address in capital letters gave two runners on one link.
- **Now:** the daemon puts each address of the config in capital letters at the start. The monitor page does the same with each request, so a Forget finds the device too.
- **Two entries of the config with one address** get a warning at the start. Only the last one records, as before.
