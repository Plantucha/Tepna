---
bump: patch
type: fixed
nodes: [OxyDex]
---

The PB Trend, SOL Trend and ODI-4 Δ cards of OxyDex read the nights in date order.

- Before, a rise from the oldest night to the newest night had a minus sign.
- The slope is now per day, from the dates. Before, a gap of ten nights counted as one step.
- Each slope card names the number of nights that it read. The ODI-4 Δ card names its two dates. A night with no date is left out.
- The three cards have no colour, because no source gives a limit for them. The guide says the same.
- The Trend card of the multi-night summary now reads the dates too. It gives points per day, and its line says Rising, Falling or Flat.
