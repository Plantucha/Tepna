---
bump: patch
type: fixed
brief: none
---

The ring's lossless pleth had no run rule. Nothing watched its waveform for a held run (CLAUDE.md §∅, Tern batch 29 rows ABS-1 and ABS-5, board #11104).

`RUN_MIN_BY_STREAM` in `capture-host/writers.py` carried a key for every optical stream except `pletha` (cmd 0x03). `_runs` was therefore `None` for that stream, so `write_pletha` fed nothing. It was the one optical stream of the fleet with no validity companion at all. The key is now `T_STUCK`, like every other optical column, and `write_pletha` feeds its `sample` column. The `beat` column stays unfed, because a run of a 0/1 flag is the ordinary absence of a marker and never an absence of signal.

The table's ACC note still said ACC is deliberately not wired, which the 2026-11-19 fix made false. It now states what is true. The hold classifier reads each channel's whole run distribution, and `write_acc` feeds it. `examined` is the denominator that tells a looked-at file from an unexamined one.

`test_the_rings_lossless_pleth_tracks_its_sample_column_and_ignores_the_beat_flag` holds both halves. A held waveform emits its run row. A moving waveform under a held flag emits no row, and it still reports `examined`. The no-sidecar guard test gained a `write_pletha` case, so the new guard's false arm has a witness.
