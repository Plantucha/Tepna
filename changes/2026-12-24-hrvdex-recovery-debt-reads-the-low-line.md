---
bump: patch
type: fixed
---
HRVDex: the recovery debt counts a day only when its Recovery Index is below the usual day-to-day spread of the person. This is the rule of the low alert. Before, each day with an index under 0.9 counted, and most stable people got an amber chip.

The check ran the HRVDex code on made-up records of 28 days, 400 for each case. On stable independent days with a spread of 20 %, the mean debt fell from 4.9 to 0.7 days in 14. The share of amber or red chips fell from 0.97 to 0.01.

The cost is detection. After a drop of 30 % that stays, at a spread of 10 %, the chip is amber on 0.15 of the records, against 1.00 before. The baseline follows a drop that stays, so a low debt does not show recovery. The page and the guide now say this.

The colour limits of 3 and 7 days do not change. No record in the check got to 7 days.

Residue row: `2026-12-24-hrvdex-recovery-debt-counts-stable-days`.
