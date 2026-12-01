---
bump: patch
type: added
nodes: [OxyDex, HRVDex, ECGDex]
brief: none
---

Add four mutation-kill groups for the three cross clones: the shared crossNight engine, and the OxyDex, ECGDex and HRVDex arms.

Shrike reported 36 surviving hand mutants over `oxydex-cross.js`, `hrvdex-cross.js` and
`ecgdex-cross.js` on 2026-12-01. The three files carry a byte-identical `crossNight`, so one table
pins the shared families on all three clones. The file-specific arms get their own group each.

The new groups add 121 assertions. Every one of the 29 hand plants reds at least one of them. They change no shipped code, so every bundle keeps main's bytes.

| group | assertions | what it pins |
|---|---|---|
| crossNight engine | 85 | Mann-Kendall floor and ties, varS, the bootstrap floor and half split, the baseline floor, Z_SAT, the strict τ threshold, direction from τ, the per-day basis |
| oxydex-cross | 8 | `nightTms` refuses an impossible day, and the UTC formatters keep their pad |
| ecgdex-cross fallback | 19 | night order, the QTc validity gate, the absent-weight count and the per-row flag, `ECG_DEFS` keys |
| hrvdex-cross fallback | 9 | a measured stamp of 0, undated rows last, equal weights |
