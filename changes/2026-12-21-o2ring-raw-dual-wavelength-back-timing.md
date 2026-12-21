---
bump: patch
type: fixed
brief: none
---

Back-time each raw dual-wavelength ring reply over the time since the previous reply, so its host stamps stay monotonic. A first reply keeps its arrival stamp. The OxyDex waveform SpO₂ trend cuts a run of more than 150 rows into 100-row pieces, so it still reads one buffer for each reply. The frame-cadence tool gives no boundary count for stamps that never step back.
