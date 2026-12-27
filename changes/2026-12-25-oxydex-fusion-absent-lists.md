---
bump: patch
type: fixed
nodes: [OxyDex]
---

The ECG cross-confirmation of OxyDex gives no count when one of its two lists is absent, and it keeps three counts of desaturations apart.

- An ECG file with no event list gave "0 confirmed" in green. It now gives no count and the reason. An empty list stays a true 0.
- A list in which no surge has a readable time gives no count and the reason. If only some surges have no time, the count stays and the page shows how many were left out.
- Desaturations with no time read as "no scored desaturations this night". The page now says that none of the scored desaturations has a time.
- The counts are: scored (the whole night), placed (with a time) and covered (inside the ECG window). The coverage share, the burden share and the chance level use the placed count. The confirmed percent uses the covered count.
- Export: `confirmedApnea.confirmed` is null with `confirmReason` (`no-surge-list`, `no-surge-time`, `no-desat-time`). `desaturations` is the scored count. `placedDesaturations` and `surgesWithNoTime` are new. The CSV has two new lines for them.
- With no count, the dose per event uses the CVHR count, as it does for a count of 0. The tile names that basis.
- A Recovery Readiness with no score showed FLAG in the table of all metrics. It now shows no status.
- The story no longer has the sentence "ECG apnea read", because ECGDex retired `riskCategory`. The story says CVHR, not CVHR/AHI.
- A value of the ECG file that is not a number is absent on the page and in the computation. This applies to rMSSD, SDNN, mean HR and the three PLV values. It also applies to the resting floor and the two breathing-rate values.
- The story below the tiles gives the same coverage reason as the tile. It said "desats here look non-apneic" for a night whose desaturations the ECG did not cover. It also does not say so when some ECG surges have no readable time.
- Export: `ecgApnea.cvhrIndex` and `ecgApnea.cvhrEvents` are null when the ECG file has a text or a negative value there. The page already refused such a value. A field that the ECG file does not have stays absent.
