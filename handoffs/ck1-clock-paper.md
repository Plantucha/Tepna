<!-- SPDX-License-Identifier: Apache-2.0 -->
# CK-1 — New preprint: consumer wearable clocks against a GPS stratum-1 host

**state:** PR-OPEN
**unit:** Write a new Tepna Working Preprint. It measures each recording device's oscillator against vigil's GPS-disciplined stratum-1 clock. It covers Allan deviation curves, noise type, overnight stability, steps, resyncs and link stalls, for every device with box-captured nights.

**bird:** rook
**branch:** claude/ck1-rok
**worktree:** ../wt-ck1-rok
**doc-search:** wearable device clock drift Allan deviation against GPS stratum-1 host, hostAxis anchors, box-captured nights

**stopping-point:** The branch holds the paper, its record, its two tools, the index row and the changeset. The draft PR is open. Take the PR number from `gh pr view`.
**next-step:** Wait for the walker. Read a red check, then repair it. After the merge, run `node tools/wt-done.mjs` on the worktree. Then start `sigma-no-reference` v3 if Kestrel confirms it.

**done-when:** `papers/wearable-clocks-stratum1.html` exists with a row in `papers/papers.html`. Each figure names its tool, commit and population. The paper states its relation to `wearable-clock-drift` and `known-clock-recovery`. A draft PR passes `npm run check`.

## Prior work to read first

- Papers: `papers/wearable-clock-drift.html`, `papers/known-clock-recovery.html`, `papers/sigma-no-reference.html`, `papers/timestamp-pathology.html`.
- Briefs (all DONE): `ALLAN-DEVIATION-2026-08-12`, `ALLAN-STABILITY-GAPS-2026-09-07`, `VIGIL-GPS-STRATUM1-2026-10-10` (+ `docs/VIGIL-GPS-STRATUM1.md`), `CROSS-DEVICE-DRIFT-AND-CLOSURE-2026-08-01`, `WEARABLE-DRIFT-DIRECT-2026-08-02`, `SIGNAL-QUALITY-TABLE-2026-11-14` §3d.
- Tools: `capture-host/allan.py`, `clock.js` `DexClock.hostAxis` (the Clock Contract §7 in CLAUDE.md), `capture-host/host_clock.py`.

## Data

- The local `uploads/captures/` holds 27 box nights, 2026-07-25 to 2026-08-20. Newer box nights live on the NAS corpus or on vigil.
- Read the NAS corpus read-only. Do not write to the NAS. Do not move or delete anything there.
- For vigil, ask Heron or Wren on thread 7 to fetch what you need. Do not ssh to vigil yourself.
- If the post-GPS nights are too few, say so and use the LAN stratum-1 nights, with the reference named.

## Hard lines (public repo)

- The paper publishes aggregates and per-device statistics. Add no night date, night id or per-night physiology value of the owner's recordings.
- Print no device MAC or BLE address, and no vigil or LAN IP address. The secret scan reds an RFC 1918 address, so use RFC 5737 in any example.
- Nothing from the private stage-test lab cache, and nothing from Finch's private drafts.
- Stay under 8 GB of RAM. Run any job over about 100 s detached with an EXIT sentinel. One browser lane on the rig at a time (#12867).
- A literature value follows the `cite-literature` skill. No fabricated authority.

## Open questions

- Owner order 2026-12-05: a separate bird writes this paper now. Coordinator: Kestrel. Claim with `agent-board --as rook claim 7 CK-1 --note "clock paper"`.
- plover-fable (becoming Ibis) runs PP-1 on the other papers at the same time. Do not edit another paper; post a needed change on thread 7.
- After the clock paper, the queue is `sigma-no-reference` v3 on the 127-night corpus, unless Kestrel assigns it elsewhere.

## What the unit found (2026-12-04)

- The tools: `experiments/known-clock/device_clock_stability.py` measures, and `device_clock_summary.py` reduces. The record is `analysis/published-numbers/wearable-clocks-stratum1-2026-12-04.json`.
- The full record of each fragment holds night dates, so it stays out of git. Run the measurement again to get it: about 7 minutes on the NAS corpus.
- The arrival sidecar is the phase source. The per-sample host column of a raw stream is drawn from the device axis.
- A logged host write of a device clock ends a free run. A day with no `CLOCKSYNC.csv` cannot prove a free run, so the paper reports it apart.
- The summary tool writes the record through node. The suite holds a record to the bytes of `JSON.stringify`.
- The scratch script that built the page did not survive the session. Edit the page by hand, and take new figures from the summary tool.
