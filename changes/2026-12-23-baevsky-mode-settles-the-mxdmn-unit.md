---
bump: patch
type: fixed
brief: none
---
Baevsky: Mode now settles the unit of an MxDMn from 0.5 to below 3. A seconds Mode reads the MxDMn as seconds, with the flag; the Stress Index of Mode 0.8, MxDMn 0.7 and AMo50 40 is 35.7, not 35,714. A milliseconds Mode cannot settle it, so HRVDex gives no Stress Index, CSI or MxDMn ratio, names the refusal `mxdmn-unit-unsettled-by-ms-mode` on the night, and the render says why.
