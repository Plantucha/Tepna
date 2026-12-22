<!-- SPDX-License-Identifier: Apache-2.0 -->
---
bump: patch
type: fixed
---
`tools/ppi-jitter-vs-ecg.mjs` compares the CVHR of two devices only when their records overlap by 50 % or more. The overlap share read 1000 times too large, so every pair passed. It also read the whole merged night, while each CVHR index comes from the largest file of that night. The tool now compares those two files and prints how many pairs it left out.
