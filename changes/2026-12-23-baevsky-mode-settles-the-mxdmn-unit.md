---
bump: patch
type: fixed
brief: none
---
Baevsky: Mode now settles the unit of an MxDMn from 0.5 to below 3.

- A seconds Mode reads the MxDMn as seconds, with the flag. The Stress Index of Mode 0.8, MxDMn 0.7 and AMo50 40 is 35.7, not 35,714.
- A milliseconds Mode cannot settle it. HRVDex then gives no Stress Index, CSI or MxDMn ratio.
- The night names the refusal `mxdmn-unit-unsettled-by-ms-mode`, and the render says why.
- The summary adapter puts the refusal and its reason on the row only when it occurs. It counts a refused row apart from a flagged row, and gives the refused rows a warning of their own.
