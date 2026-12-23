---
bump: patch
type: fixed
brief: none
---

ECGDex grades `SDNN` with one limit pair now: from 50 ms ok, from 30 ms warn. The headline card and the bench card used 35 ms, so an `SDNN` of 32 ms was red there and amber on the tile. In a record that is too short, or with no `SDNN`, no place has a colour.
