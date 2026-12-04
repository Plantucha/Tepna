---
bump: patch
type: fixed
---

EEGDex counts a run within one count of its centre. An electrode that keeps its least significant bit now refuses its epoch (EG-5, Tern batch 138 F1).

A disconnected electrode writes its own noise, so each sample differs from the one before it. The run counter tested exact equality, so it counted no run. The dead epoch then took the healthy path: it staged `wake` and its noise entered the five night band medians.

`runCensus` now reads the record's own count, the smallest non-zero step between two finite neighbours. A run is a stretch whose spread stays within one count either side of a centre. A rail run is a sample within one count of the declared bound. A float record has a step far under one count, so the test stays exact equality there.

The spread rule refuses a chain of one-count steps. A ramp of one count a sample is signal, and the new test holds it as signal. The epoch walk, the epoch shares and the quality census read the one counter, so all three move together.
