---
bump: patch
type: fixed
brief: none
---

# OxyDex fits the stability trend in date order, and names the population of three figures

The Multi-Night Summary fitted the stability scores in the order of the page, which is newest
first. A series that rose each night got a negative slope and the line "Declining". The fit now
reads the scored nights oldest first, by the date of each night. The slope card, the fit card and
the trend line say how many scored nights the fit read.

`stats.t90pct` is a share of the measured seconds. The night now carries `stats.spo2MeasuredSec`
beside it. The night row and the T90 tile print that count. A night with the flag
`NOT_FULLY_ASSESSED` takes no good class on those two sites. A warn class and a bad class stay.

The two 7-night rolling charts drew each point with no count. Each chart now prints how many
nights each point averaged. A point over one night stays on the chart.

The rolling window also read the wrong side. The page holds the nights newest first, and the
window of a night took the six newer nights. It now takes the night and the six older nights.

Tern batch 193, unit OX-7 (S1, S2 and S3). The change refuses no figure. Each figure keeps its value
and gains its population, as the 2026-09-17 ruling asks.
