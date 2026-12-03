---
bump: patch
type: fixed
---
The SHHS ODI-4 tools report the Table 3 bias twice, each with its n (Tern batch 101 F2, unit OB-2).
One bias covers all records, and one covers the records at or above 95 % SpO2 coverage.
`summarise` and `recut` count the records below the floor and the records with no measured share.
The ODI-4 paper states the population behind its Table 3 bias.
