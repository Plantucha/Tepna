---
bump: patch
type: fixed
---
PpgDex refuses the HRV of a finger record with no pulse contact. A finger perfusion index under 0.4 % is the "poor contact" band, so the detected beats are noise. The record then keeps null for each whole-record HRV and rate value, with the reason `no-pulse-contact`. The share of analyzable beats is null too, with the same reason.

A wrist record keeps its values, because a worn wrist record can read under 0.4 % with real beats. The readiness hero, the KPI tiles and the HRV Bench card now read the low-confidence verdict of the DSP. Before, a short fragment with alternating noise beats showed a strong readiness score with a `validated` badge.
