---
bump: major
type: changed
brief: none
---

OxyDex: the SpO₂–HR decoupling share leaves (#25122, card 24).
It counted the 30 s windows in which SpO₂ and pulse moved the same way, and no source gives that share or its bands.
The export field `rolling.spo2HrDecouplingPct` leaves the summary and the node-export, with its CSV row and its guide card.
`overallScore` does not change, because the share gave no points to the ranked list.
