---
bump: patch
type: fixed
brief: none
---

# MotionDex refuses posture, activity and quality when a stuck axis hides gravity

An accelerometer axis that was present but held one value for the whole recording still decided a
posture. With Z dead, a propped-supine night that read 0.6 g on X and on Y became an upright night
at full quality, and the export carried an `upright` event.

MotionDex now reads the longest unbroken run of one value on each axis. An axis is stuck when that
run covers 90 % of its samples and a second axis of the same recording moves. A stuck axis alone
does not refuse, because an axis that lies across gravity reads near zero all night. The node
refuses when an axis is stuck and the median magnitude of the recording is under 0.9 g.

In that case `position` and `activity` return `hasData: false` with the reason `axis-stuck`, the
stuck axis names and the median magnitude. `sqi.conf` is null with the flag `axis-stuck`, and the
export writes that reason beside the null quality. The export carries no posture event.

The node does not detect a stuck axis whose value completes 1 g. Three stuck axes are a
flatline, which the quality score already measures.
