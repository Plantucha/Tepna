---
bump: patch
type: fixed
---
A new runner of a device waits until the old runner has closed its files and its link.

- **Before:** a second Remember started the new runner while the old one still closed. The old one could then remove the file of the new one, and no counter showed the lost rows.
- **Now:** the new runner waits, also after a Forget and after a third Remember. Other devices do not wait.
- **When a runner does not end**, the journal and the card of the device say so. The journal says it every 30 seconds.
