---
bump: patch
type: fixed
brief: none
---

**capture-host: the night check reads both folders of one night, and a dead channel fails it**

- A night that starts before midnight has files in two folders. The rates, the arrival floors and the ring contact now come from both, and not from the morning folder alone.
- Coverage divides the rows of each file by the rate of its own folder. Each row of `rates` names its folder.
- A channel with one value from end to end passed the back-check. It now has the mark `constant`, the check is FAIL, and the reason names the channel.
- One PPG start at 55 Hz beside one at 176 Hz removes the device from the set that serves no PPI.
- The radio check is UNKNOWN, with a reason, when the night has no writer offset. It read the wrong hours before.
- The digest says "coverage unknown" for a device with rows and no coverage. It said "no data".
- An infinite sample, or a sidecar with no object in it, does not stop the scan.
- A config with optional devices alone has its own reason. It is not an empty config.
- The GPS zone tool reads the count of open files after the slow position fix, and not before it.
- A config that is no YAML is a refusal in the zone tool and in the sniffer audit. The text does not quote the file.
- A full disk costs the CPAP detector a row. It ended the detector before.
- The ast-grep allow-list follows the Polar readers: one new entry, three removed.
