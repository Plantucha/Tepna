---
bump: patch
type: fixed
brief: none
---

# ECGDex scores no 5-min window whose beats were replaced

`buildNN` replaces a beat below the quality floor of 0.3 with the local median. A 5-min rail span
flags every beat, and a loose chest strap makes one. The epoch row for that window gave a mean
quality of 0.068 beside a rate of 60.1 bpm, an rMSSD of 90.4 ms and an SDNN of 45.8 ms, and the
refusal list was empty. The three numbers described the filler.

The epoch engine now refuses a window whose mean beat quality is below the same floor. The window
leaves the epoch series and joins the refusal list with the reason `low-sqi`, and the row carries
the quality that refused it. A window with no per-beat quality keeps a null quality and is not
refused. A clock seam, a blanking run and a window under 20 beats keep their own reasons.

The summary export gives each epoch row its `sqi`, as the node-export does. The node-export gives
the `low-sqi` refusal row its `sqi`.

Tern batch 170 F1, unit EP-1. 28 new assertions drive the engine, `analyze` over a 15-min record
with a rail window, and the two exports.
