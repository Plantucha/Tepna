---
bump: patch
type: fixed
brief: none
---
OxyDex shows a gap, not a 0, for a night that carries no data for a metric (MSX-25). The T88 and T85 seconds and minutes are null when the night has no measured SpO2 second. A re-imported export with no HR spike block keeps that absence in the night view, the CSV and the next export. The multi-night charts for HR spikes, oscillation windows, motion and autonomic arousal skip such a night. The T88 Time and HR Spikes tiles no longer show the good colour over an absent value.
