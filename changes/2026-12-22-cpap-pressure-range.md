---
bump: patch
type: fixed
brief: none
---
CPAPDex refuses a pressure lane that holds a sample past 100 cmH2O, with the reason `pressure-out-of-range`. A wrong range in the EDF header published such a lane as a measured pressure. The two stamp helpers of the EDF reader give null for an absent anchor and for a component that is not a number.
