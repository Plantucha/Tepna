---
bump: patch
type: fixed
brief: none
---
The EEGDex band-power-over-time chart printed each epoch's band share as a fraction with a percent sign, so a 50 % delta share read `0.5 %`. The chart now scales the share to a percentage, as the band table does. An absent share stays absent and never draws as 0 %.
