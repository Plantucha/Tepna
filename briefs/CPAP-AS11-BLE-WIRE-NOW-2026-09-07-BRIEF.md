<!-- SPDX-License-Identifier: Apache-2.0 -->
**Status:** IN-PROGRESS (**2026-12-22 (Heron), re-read against main:** the units that need a live night wait for the next deploy. They are WU4, WU5, WU6 and WU9, and WU9 also waits for the owner to arm it. WU3 is open, and WU10 waits for it. WU7 needs a DSP change and an input that carries the RPC events. **WU1 DONE 2026-10-17 (Finch):** `capture-host/cpap_spool_decode.py` decodes every committed Summary round with no bytes left over, and every day shared with the SD `STR.edf` matches to the minute. The measured figures are in the WU1 result block. **WU2 MECHANISM DONE 2026-12-12 (Heron):** `spool_type` takes a list, the committed cursor reads back per type, and one type failing leaves the others committed. The shipped default stays one `Summary` type, and the WU2 result block holds the detail. WU8 pull-only is next by §10. **WU8 DECODER AND VALIDATION DONE 2026-12-16 (Heron):** `capture-host/cpap_rc03.py` decodes every archived block, and the WU8 result block of §8.4 scores the nights against the card. **WU8 DERIVED EDF AND RETENTION DEPTH DONE 2026-12-17 (Heron):** `capture-host/cpap_archive_edf.py` writes the archive as EDF files that CPAPDex opens, and the results are at the end of §8.4. The daemon runs it after each pull that takes a waveform. Open: CPAPDex does not show the sidecar. **WU9 SECOND-STEP MECHANISM BUILT 2026-12-12 (Heron):** the harvest now follows the spool commit under a 30-minute bound. The knob `cpap.harvest_after_spool` ships off, so the live-night done-when and the owner's arming stay open.) · was PROPOSED (**the AS11 TRANSPORT is BUILT; this brief wires DECODE and consumers on top of it — verified 2026-09-11 (Osprey) in the tree, not from the prose.** Present: `as11_pull.py`, `as11_link.py`, `as11_cipher.py`, `as11_pair.py`, `as11_clock.py`, `cpap_spool.py`, `cpap_edf_dict.py`. Absent and therefore genuinely WU1 work: `cpap_spool_decode.py`. So no unit here should be sized as "bring up AS11 over BLE" — pairing, cipher, link, clock and the spool round-transaction all already exist and ship green; what is owed is decoding the committed Summary rounds rig-side and the consumers above it (WU2 CPAPDex-loadable, WU10 the monitor stream-rate selector, WU7 the one bundle/provenance touch). Owner: Kestrel (coordination); units go to the rig coders.) · ⚠️ **API-LANE TRIAGE 2026-11-04 — RE-VERIFIED BY MAGPIE, NOT TAKEN ON ITS WORD.** The managed-agent lane read this brief at `4ca6b91cc` and reported fifteen acceptance items: three met, eight open, four blocked. I re-ran the cited check behind every MET item in my own tree and **every one reproduces** (three capture-host pytest selections). An empty `-k` or `--group=` filter exits 0. So I read the collected count and the plan line, never the exit code, and none of them collected nothing. **The OPEN and BLOCKED verdicts stay the lane's self-report, unverified here.** The remainder the lane reports is twelve items, which its own batch file lists. · **Created:** 2026-09-07 · **Owner:** Kestrel (coordination) — units go to the rig coders · **Scope:** out-of-suite `capture-host/` + one CPAPDex vocabulary unit; no bundle/provenance impact except WU7 · **Residue:** 2026-09-17-cpap-spool-cursor-advanced-past-uncommitted · verified 2026-09-25 (cloud): 1 parked item unblocked, see §1

# CPAP AS11 over BLE — WIRE NOW (stock firmware · BLE only · read-only RPCs)

**What the stock AirSense 11 already serves over BLE that Tepna does not yet consume — and the one thing
that changes the product: the four RC03 archived signals (`RespiratoryFlow6p25Hz` · `MaskPressure6p25Hz`
· `Leak0p5Hz` · `InspiratoryPressure0p5Hz`) are a full-night waveform history pulled through the SAME
`StartSpool`/`PullSpoolFragments` path the Summary pull already uses. That is the night's flow and
pressure with NO SD card and NO Wi-Fi harvest.** Everything in this brief runs against the firmware the
device shipped with, over the BLE session `as11_pull.establish` already opens, using only RPCs that read.
Nothing here writes to the machine — no `Set*`, no `SetDateTime`, no `EraseData`, no `ResetDevice`, no
therapy control, no upgrade path, no CAN/NCP lane, no patched firmware. Those stay out of scope by owner
rule, not by omission.

Protocol source throughout: `m-kozlowski/airbreak-plus docs/as11` (`rpc_protocol.md`, `rpc_spools.md`,
`rpc_streams.md`, `rpc_events.md`) — already the cited reference in `README.md`, `THIRD-PARTY.md` and
`RESMED-AS11-PROTOCOL-REFERENCE`. Tepna reimplements from the documentation and vendors nothing.

## 0 · Ground truth (measured 2026-09-07, read-only, on the box)

| fact | value | consequence |
|---|---|---|
| device / firmware | AirSense 11 AutoSet, application `17.8.6.0` (= the reference docs' `8.6.0`) | every RPC below is documented for this firmware line |
| BLE session | `as11_pull.establish` (RequestSession → key exchange → encrypted JSON-RPC) works nightly; `GetDateTime`, `GetItems`, `StartSpool`, `PullSpoolFragments`, `StartStream` are the builders `as11_link.py` carries | the transport is DONE; this brief adds selectors and consumers, not a link |
| stock SD schema | STR ns=78 (= `cpap_edf_dict.py`'s 78-signal contract, complete for stock), BRP 3 (`Flow.40ms`, `Press.40ms`, `Crc16`), PLD 10 (`MaskPress.2s`, `Press.2s`, `EprPress.2s`, `Leak.2s`, `RespRate.2s`, `TidVol.2s`, `MinVent.2s`, `Snore.2s`, `FlowLim.2s`, `Crc16`), SA2 3 (no oximeter — `−1` on 193/194 nights), EVE/CSL 2, **no `TCV.edf`** | the SD card is the comparator for §8; SA2 is not a lane |
| Summary spool ledger | `cpap_spool_ledger.jsonl`: **2 rounds, both 2026-09-01 10:00** — 3431 B `MORE_DATA_PENDING` + 3477 B `NO_MORE_DATA`, ~1.0 s apart; nothing since. `/api/state.cpap_spool` = `null` at 06:12 UTC 09-07 (daemon 46 min old, outside the window — expected) | ~3.4 KB per round at ~1 round/s is the only spool throughput figure Tepna has. **Why six days produced no further round is WU1's first check, not a fact this brief supplies** |
| daily pull arming | `cpap.spool_pull.enabled` · `at_hour: 10` · `window_h: 2` · `spool_type: Summary` (a scalar) · `epoch_start 2026-08-01` | `window_h` is a *scheduling* window (when the pull may run), not a device limit |
| spool sizing | `as11_link.start_spool(max_spool_size=4096)` · `pull_spool_fragments(max_fragment_size=3000)` (firmware clamps >3576) · `as11_pull.pull_spool(max_rounds=64)` | the current defaults cap one pull at **256 KB** — a Tepna parameter, not a device one; `maxSpoolSize` is a positive int32 |
| detector | `as11_detector` SHADOW; `POLL_ITEMS = FGState · MaskPressure · MachineMetrics` (`cpap_shadow_runner.py:37`) | polling, not events — WU4 |
| **prior art (doc-search, 2026-09-07)** | (a) the reference tree ships an MIT `as11_spool.py` with `rc03_decode_block` and a CLI that already pulls `RespiratoryFlow6p25Hz` to CSV; (b) the reference implementation's firmware (public, already cited in `CPAP-BLE-CAPTURE`) runs **ONE** `StartStream` at 40 ms carrying 16 short tags — BRP `_RFL _MKP` + all 12 PLD tags + SA2 — and `SubscribeEvent` on three selectors, in production; (c) the reference implementation measured that **Summary spool timestamps are in synced UTC, NOT the device's internal clock** (verified against its own event log) | three of this brief's original "unknowns" were already answered before it was written (§9 marks which); the RC03 decoder has an oracle; and the archive's clock domain is a hypothesis to test, not the device RTC by assumption (§8.3) |

⚠️ `config.example.yaml` says `Summary` is "the ONLY type the device is known to serve" and that a guessed
name returns `-32602`. That refutes the *guessed string*, nothing more. The names in this brief are the
documented selectors, spelled exactly; a `-32602` on one of them is a finding about that selector on this
firmware. We record it as such and never generalise it.

## 1 · Scope and non-goals

**In:** read-only RPCs over the existing encrypted BLE session; new spool selectors; the therapy-end
retrieval chain; one widened live stream carrying the PLD cadence, with a rate selector on the monitor;
event subscription in shadow; a version read; CPAPDex vocabulary; the RC03 decoder and
its validation against the SD record. **Out (forbidden, owner rule):** any write to the machine, firmware
modification, the CAN/NCP lane, SA2 oximetry (no oximeter present), SWD. **Out (not this brief):** acting
mode for the session detector (unblocked 2026-09-25: `AS11-SESSION-DETECTOR-IMPLEMENTATION` is DONE 2026-09-25 — not executed here); any change to WHAT the
SD/Wi-Fi harvest copies — it keeps copying the whole card and is the comparator for §8 until §8's bands
pass. Its *trigger* does change (WU9, owner ruling 2026-09-07): it runs after the spool, not before it.

## 2 · Units

Every unit below is one PR, one changeset (`capture-host` behavioural), `./check.sh` green, and a
pre-stated done-when. File anchors were verified 2026-09-07 against `origin/main` `9a362c63`.

### WU1 — decode the committed Summary rounds rig-side; explain the six-day silence

> ✅ **WU1 RESULT (Finch, 2026-10-17): DONE against all three done-when clauses.**
> `capture-host/cpap_spool_decode.py <store> --str <STR.edf>` reads the ledger and walks each round
> strictly. It writes one JSON line per record and compares usage per day with the card.
>
> | measure | value |
> |---|---|
> | committed Summary rounds in the ledger (box store, copied read-only) | 24 (2026-09-01 → 2026-10-17) |
> | unknown-field bytes left over, all rounds | **0** |
> | truncated or missing rounds | 0 |
> | distinct therapy days served | 78 (2026-07-31 → 2026-10-16) |
> | days served by more than one round that decode differently | 0 |
> | days shared with the SD `STR.edf` (77 records, 2026-07-29 →) | 75 |
> | of those, days whose duration AND every session on/off differ by ≥ 1 min | **0** |
>
> Findings the sizing table did not have:
>
> 1. **Summary carries no Rice coding.** It is plain nested protobuf. The Rice / second-difference
>    streams in the source document belong to RC03 records, so that component moves to WU8.
> 2. **Field 4 `TimeZoneOffsetMin` is a zigzag `sint`.** EDT is served as `479`, which decodes to −240.
> 3. **Field 43 `SmdSmtTimestamp` is ONE varint** on firmware 17.8.6.0, not a date/time pair. It reads
>    UTC ms 1785354106968 in every record. That is 2026-07-29, the first day in `STR.edf`. The
>    meaning is not established; the decoder keeps the integer as served.
> 4. **The silence ended.** Rounds commit again from 2026-09-19. Each later round re-serves the whole
>    range from its cursor, so the record count grows by one per day. Osprey's journal reading below
>    stays the named cause for 09-01 → 09-17. The cursor behaviour is the open residue row
>    `2026-09-17-cpap-spool-cursor-advanced-past-uncommitted`, which this unit does not close.
>
> No therapy data enters the tree: the tests build synthetic rounds by hand.

> 🔴 **THE FIRST CHECK IS DONE (Osprey, 2026-09-17), AND IT REFUTES THIS SECTION'S OWN HYPOTHESIS.**
> WU1 says *"wearables streaming through the 10:00–12:00 window is the obvious candidate; `_cpap_spool_loop`
> deliberately does not consume the day when blocked."* **There is no blockage.** Read-only on the box,
> `journalctl -u tepna-capture --since 2026-08-25`, every spool-pull outcome line:
>
> | outcome | count |
> |---|---|
> | `CPAP spool pull: 0 round(s), cursor now 2026-09-01T16:00:00.000Z, stopped=no-new-data` | **22** |
> | `CPAP spool pull: 2 round(s), cursor now 2026-08-16T16:00:00.000Z, stopped=no-more-data` | 1 (Sep 01 10:00:45) |
> | lines matching `pull_blocked` or `blocked`, the hypothesised cause | **0** |
>
> The loop is healthy: it arms on schedule, connects, asks, and the device answers. Quoted line, as the
> done-when requires — `Sep 17 11:03:49 vigil python[4143865]: CPAP spool pull: 0 round(s), cursor now
> 2026-09-01T16:00:00.000Z, stopped=no-new-data`. **Named cause: the device reports no Summary records
> past its cursor, on all 22 attempts since the single successful pull.** The silence is not six days,
> it is sixteen, and it is upstream of Tepna rather than a capture defect.
>
> ⚠️ **WHAT THIS DOES NOT ESTABLISH, and the distinction decides whether anything is owed here.**
> `no-new-data` is *the device's answer to our query*, not proof the device HAS no data. A wrong cursor,
> a malformed range or a device that has stopped retaining Summary records all produce the identical
> answer. The two hypotheses are not separated by any evidence above, and a reading that stops at "the
> device has nothing" is fitting a story to one branch. **They ARE separated by WU1's existing
> done-when** — matching decoded usage hours against the SD `STR.edf` for the same dates — because the
> SD card is ground truth independent of the BLE query. So this check does not add work; it renames
> what the STR comparison is FOR: it is no longer only a decode correctness check, it is the control
> that tells a quiet device from a query that cannot see it.
>
> ⚠️ Second observation, NOT diagnosed: the cursor sits at **2026-09-01T16:00** while the ledger's
> `committed_cursor` and the successful pull both read **2026-08-16T16:00**. So it advanced ~16 days
> with zero rounds committed. That may be by design (not re-asking a range the device declared empty)
> or it may skip records that arrive late for an earlier range. Flagged rather than resolved — I have
> not read `_cpap_spool_loop`'s cursor rule, and guessing at it is how a second wrong hypothesis gets
> written into this brief.
The two `.bin` rounds under `captures/cpap-spool/committed/` are pulled and hashed and READ BY NOTHING.
Add `cpap_spool_decode.py`: protobuf-wrapper walk → the documented Summary record fields (per-session
usage, AHI components, leak percentiles, pressure percentiles) → one JSON per record, `null` for any field
absent from the record (§∅). First check, before any decode: why the ledger stopped on 09-01 — read the
daemon journal for `CPAP spool pull` lines and `pull_blocked` reasons (wearables streaming through the
10:00–12:00 window is the obvious candidate; `_cpap_spool_loop` deliberately does not consume the day
when blocked). **Done when:** both rounds decode with zero unknown-field bytes left over, the decoded
usage hours match the SD `STR.edf` for the same dates to the minute, and the silence has a named cause
with a journal line quoted.

#### WU1 sizing, against the source document (Kestrel, 2026-09-12)

WU1 says "protobuf-wrapper walk → the documented Summary record fields". **The document it leans on has
now been read at source** — `m-kozlowski/airbreak-plus` `docs/as11/rpc_spools.md` — and it settles the
question that decided whether this unit was one job or two: it is a **payload schema**, not an RPC
guide. It documents the record that arrives *after* a successful pull; the calls that request one live
in `rpc_protocol.md#spool-rpc`. Since Tepna's transport already works and the two rounds are committed
on disk, **only the schema half is owed**, which is what makes WU1 sizeable at all.

Three components, and the third is the one the unit was under-sized for:

| component | prior art in Tepna | verdict |
|---|---|---|
| protobuf field walk (nested, numeric field IDs) | `polar_psftp.py` `_read_varint` (:95), `_uvarint` (:61) | **reuse** — hand-rolled, no library |
| fixed-point divisors (Leak · RespiratoryFlow · BlowerFlow ÷ 100 → L/s) | none needed | cited constants, inlined at author time |
| **Rice / second-difference streams** (fields `1..7`, `18`, `21`; RC03 delta reconstruction) | **NONE** | **genuinely new, and the bulk of the unit** |

⚠️ **Do not take a protobuf dependency.** `capture-host/requirements*.txt` carries **zero runtime
third-party packages** — every entry is dev/test tooling (mypy, ruff, pytest, hypothesis, mutmut). The
varint reader already in `polar_psftp.py` is the precedent and it is ~30 lines; adding `protobuf` to
decode a handful of documented fields would be the first runtime dependency in the tree, for something
already solved twice in it.

⚠️ **The Rice half has NO prior art here, and a grep will tell you otherwise.** Searching the tree for
`rice` returns exactly one hit — the word "**Priced**" inside `ppgdex-dsp.js`. `allan.py` and `clock.js`
match "second-difference" because Allan deviation *is* a second difference, which is a different thing
entirely from a second-difference-coded byte stream. Size this component as new work, not as an
adaptation.

**This does not change WU1's Done-when**, and that bar is well chosen: *"both rounds decode with zero
unknown-field bytes left over"* is exactly the check a Rice decoder can fail silently — a wrong `k`
parameter yields plausible numbers and a residue of unconsumed bytes, so the leftover-byte count is the
signal, not the values looking reasonable.

**Provenance.** `docs/as11` is citable as `m-kozlowski/airbreak-plus docs/as11`. Take protocol FACTS
(field ids, divisors, stream layout) and cite them per §📚; do not lift source, identifiers or structure
— the implementation is clean-room in Tepna's own terms. Everything else in that repository is a
**firmware-modification toolkit** (`patches/`, `ota_protocol.md`, `bootloader_service_protocol.md`,
`patch_rpc_dispatcher.md`, `conf_block_format.md`) and is **out of scope for Tepna at any priority** —
Tepna is read-only acquisition and opens no write path to the device. The `can_*` documents are out for
a second reason: CAN is the internal bus and needs a physical adapter, while this brief is BLE-only.

### WU9 — the therapy-end CHAIN: spool first, card second; 10:00 / 13:00 become the backup (owner ruling 2026-09-07)
Today the two retrievals are triggered differently. The Wi-Fi harvest is already **edge-triggered on
therapy end** (`_cpap_loop`: `cpap_live.observe` → `harvest_due` with `therapy_end_debounce_sec` 600 s,
seeded across restarts by `_cpap_boot_watch`), with the 13:00 window demoted to a reconciliation/retry
path (`cpap_job.should_reconcile`). The spool pull is **window-only** (`_cpap_spool_loop`: `due_now` on
`at_hour 10`/`window_h 2`, nothing else). The owner's ruling inverts the shape into ONE chain:

1. **Therapy end → spool pull, immediately** (same EndWatch edge and debounce the harvest uses — the
   detector is the single therapy-end source; do not add a second). All configured types (WU2 list, WU8
   selectors) in one BLE session, subject to the existing `pull_blocked` radio interlock: if wearables
   are still streaming, the chain WAITS (does not consume the night) and retries each minute.
2. **Spool committed → Wi-Fi harvest**, in that order, never concurrently — both are 2.4 GHz on one box
   (the measured 5–7 dB / 17-reconnect contention is why the two windows were 3 h apart). The harvest
   job's provenance records `after_spool` with the spool ledger row it followed. If the spool has not
   completed within a pre-stated bound (**30 min** from the edge — the Summary pull is seconds; WU8's
   fit band is ≤ 30 min), the harvest proceeds anyway and logs `spool_incomplete_at_harvest` — the card
   must not wait on a stalled pull, and the spool then falls to its backup window.
3. **10:00 spool window and 13:00 harvest window stay, as BACKUP** — the reconciliation shape the harvest
   already has (`should_reconcile`: a job completed for THIS night ⇒ window skipped, else the window
   runs): a night whose edge was missed (reboot across the edge, interlock never cleared, BLE session
   failure) is still collected by the clock. Neither window is removed and neither hour moves.

**Done when:** on a live night the journal shows `TherapyStop edge → spool rounds committed → harvest
started`, with the three timestamps in the night report; the 10:00 and 13:00 windows both log
`RECONCILE … skipped` for that night; and a night with the edge deliberately hidden (detector disabled
for one night — per-night config flip, Wren's grant) is collected by the windows with `daily_window`
provenance. Config: `spool_pull.on_therapy_end: true` + `cpap.harvest_after_spool: true`, both
default-off in `config.example.yaml` per the arming convention, flipped on the box by the owner's go.

**Step 2 BUILT 2026-12-12 (Heron).** `cpap_live.harvest_after_spool` answers one question: may the
harvest start yet? The spool loop records the committed row in `_CPAP_SPOOL_DONE`, and `_cpap_loop`
holds the card read until that row arrives or the bound expires. A hold writes `HARVEST_DEFERRED`; an
expiry logs `spool_incomplete_at_harvest` and records `after_spool: null` (§∅).

The knob ships off, so this unit changes no live night until the owner arms it. Step 1 already runs live
through `SPOOL_AFTER_THERAPY_S_DEFAULT`. **ONE detector publishes the therapy end since 2026-12-12
(row `2026-12-12-two-therapy-end-detectors-for-one-wu9-edge`):** the `EndWatch` fold in `_cpap_loop`
writes `_CPAP_THERAPY_END`, and the spool trigger reads it there. Step 2 still matches on ORDER, never
on edge identity.

### WU2 — `spool_pull.spool_type` becomes a LIST; one cursor per type
`capture.py` `_maybe_start_cpap_spool_pull` reads a scalar; `cpap_spool.make_row` already keys rows by `spool_type`, so the
ledger needs no schema change — the committed cursor becomes per-type (`committed_cursor` read back by
type, not by last row). Pull types in list order in one BLE session. Add `TherapyOneMinutePeriodic`
(family `periodic`, field 5) and `TherapyEvents-RespiratoryEvents` (family `event`, field 4) to the
configured list; §8 adds the four RC03 types. **Done when:** a config with three types produces three
independent cursors in the ledger, a failure in type 2 leaves type 1 committed and type 3 attempted, and
the daily pull still runs once per window.

**WU2 MECHANISM DONE 2026-12-12 (Heron) — the list, the per-type cursor and the isolation all ship. The
two new type names ship COMMENTED.** The three done-when clauses hold against tests in the tree.

- `spool_type` now takes a scalar or a LIST (`cpap_spool_caller.spool_type_list`). A scalar reads as
  before. A list keeps its config order and drops a repeat. An empty list, or a blank entry, refuses
  before the radio opens.
- The committed cursor reads back BY TYPE. `cpap_spool.sync_spool` filters the ledger to the pass's own
  `spool_type`, and `last_committed_cursor(root, spool_type)` answers for one type. Before this change the
  start cursor read the last row of ANY type. A second type then began at the first type's address, and
  nothing ever pulled the span between them.
- A row that names NO type stays authoritative for every type. Absence of a type claim is not a claim of
  another type. The guards that read a foreign row's unzoned cursor therefore stay load-bearing.
- One type failing leaves the others committed, and every later type still runs. The link opens once for
  the whole list. The one-type path keeps its exception, because the daemon's `LinkBusy` arm reads that
  exception to give the day back.
- The run marker follows the FIRST type, so a one-type box keeps its file name. Reordering the list costs
  one repeated pull on the day of the change.
- `round_seq` stays ledger-wide, because it orders the file and not a type.

**The shipped default stays one `Summary` type (Heron decision 2026-12-12).** `config.example.yaml` now
documents the list form and carries both candidate names as commented examples. A live attempt at
`TherapyOneMinutePeriodic` or `TherapyEvents-RespiratoryEvents` needs one witnessed BLE session, and §11
reserves that first morning for the owner. A guessed name returns -32602, which refutes that string and
nothing more.

### WU3 — ONE live stream carrying BRP + PLD (the reference implementation's shape)
`cpap_stream.BRP_CHANNELS` (`cpap_stream.py:29-32`) streams `PatientFlow` + `MaskPressure` at 40 ms.
Widen that ONE `StartStream` to the 16 short tags the reference implementation runs in production — `_RFL _MKP` (BRP),
`_MKF _MKI _MKE _LKF _RR2 _TD2 _MV2 _TGT _IE2 _SNI _FFL _INT` (PLD), `_HRT _SAO` (SA2 — parse the
columns, expect `valid:false` or constants without an oximeter attached) — at `sampleIntervalMs: 40`,
`reportIntervalMs: 200`. A slow source repeats its value at 40 ms (documented): **decimate the 2-s
channels on write**, never store 25 copies. Honour `valid:false` per dataId (unsupported ids are refused
per id, not per request) and record the refused set in the sidecar. ⚠️ **Ordering is a contract:**
`GetDateTime`, `GetVersion` (WU6) and `SubscribeEvent` (WU4) go BEFORE `StartStream` — streaming
congests the BLE ACL buffers and later request/reply RPCs fail (the reference implementation's BLE layer); Tepna's
`pull_blocked` already keeps spool pulls off a streaming session for the same reason. Do NOT open a
second concurrent stream to get PLD — there is no `StopStream`, and the one-stream shape is proven.
**Done when:** a live night writes a PLD-shaped EDF whose 2-s channels match the SD `PLD.edf` at ≥ 99 %
of samples within 1 LSB, and the BRP channels match `BRP.edf` as they do today.

### WU4 — `SubscribeEvent` (0x3a) in SHADOW beside the poller
Builder in `as11_link.py`; selectors `UsageEvents-TherapyStatusEvents` (MaskOn/MaskOff/TherapyStart/
TherapyStop/PowerOff/…) and `TherapyEvents-RespiratoryEvents` (completion events with `reportTime`;
apnoeas carry `durationSeconds`, CSR `backdateSeconds`). Journal every notification as a row beside the
poller's verdicts; drive nothing. This is the mechanism that answers the detector's known
Standby-during-therapy defect, because it is edge-triggered where `FGState` polling is level-sampled.
**Done when:** over ≥ 3 nights every TherapyStart/Stop event has a poller transition within one poll
interval, or the discrepancy is listed per night; acting-mode promotion remains a separate owner decision.
**Status (verified 2026-09-19, Wren): core BUILT, ships COLD — the ≥ 3-night done-when is OWNER-blocked
(arming).** `as11_link.subscribe_event` · `as11_pull.stream(subscribe=, on_event=, on_subscribed=)`
(sent BEFORE `StartStream`, 10 s bounded, non-fatal) · `cpap_ingest.FrameKind.EVENT` · `cpap_events.py`
(verbatim host-stamped JSONL sidecar + `_ZLE` edges + trigger marks + signed deltas, None over a missing
edge) · `LiveStreamController(events_factory=)` · `cpap.ble_stream.events.enabled: false`. Subscribed
set differs from the text above by owner ruling: `UsageEvents-TherapyStatusEvents` + **`_ZLE`** (the
device's own "data begins/ends", a different subsystem from therapy state — the reference implementation, credit only, no code);
`TherapyEvents-RespiratoryEvents` is NOT subscribed until a consumer is named (the per-id rule of the
same ruling). The comparison the done-when asks for is what the recorder emits per session
(`witness_start_delta_s` / `witness_stop_delta_s` on the gap line and in `provenance.events`); it needs
the key enabled on the box, which is a live BLE change and the owner's.

### WU5 — widen the detector's `Get` poll
`cpap_shadow_runner.POLL_ITEMS` += `Leak`, `FlowLimitation`, `SnoreIndex` (all `GetItems`-readable on
stock). Journal only. **Done when:** the per-poll cost (ms) before/after is in the PR body and the shadow
verdicts are byte-identical to the pre-change run on the same night.

### WU6 — `GetVersion` (0x06) once per session, into the session sidecar
Firmware line is an INPUT to every decoder above (record shapes are documented per firmware). Record the
reply verbatim in the per-session sidecar; refuse nothing on mismatch, flag it. **Done when:** every BLE
session row carries the version string and a changed string reds nothing but is visible in the night
report.

**BUILT 2026-12-17 (Heron), and one live row is still owed.** `capture-host/as11_version.py` reads `GetVersion`
on the detector's own link and appends to `SESSIONDETECT.version.csv`. Two parts differ from the text above:

- **Not the whole reply.** The reply also holds the serial number and a product UUID. Only five named software
  identifiers are kept.
- **Not once per link.** The detector opens a link for each poll. The read runs at each daemon start and then each
  12 hours. A failed read is a row, and the next attempt is one hour later.

`NIGHT-REPORT.txt` names the version of the night, and names a change on the night that it can affect. The unit
closes when the box has written a `read` row after a deploy.

### WU7 — CPAPDex EVE vocabulary + `CurrentSettings`
`cpapdex-dsp.js:863-883` maps the EVE annotations the SD writes; the RPC event vocabulary (RERA end, CSR
start/end, MaskFitStart/Stop, LearnTargets) has no row. Add the mapping (registry-tiered, badged per
§🎫), and read the settings snapshot the Summary spool carries into the night header. This unit touches
a DSP: re-bundle, `npm run check`, regen CPAPDex goldens only if an output moves (report `computeHash`).

### WU10 — a stream-rate selector on the monitor's CPAP card (owner ask, 2026-09-07)
Today `monitor.html`'s CPAP card has only **▶ Start / ■ Stop**; `POST /api/cpap/stream` accepts
`{action}` alone (`webmon.py:599`), and `cpap_stream.run_live_stream(sample_interval_ms=40)` is never
called with anything but the default — the rate is fixed at 25 Hz by omission, not by decision. The
device allows one `sampleIntervalMs` per stream, 10–65 000 ms, and `run_live_stream` already derives
`fs` from the interval (observed-over-requested, `cpap_stream.py:151-182`), so the selector is a
plumb-through: a `<select>` beside the button — **25 Hz (40 ms) · 6.25 Hz (160 ms) · 0.5 Hz (2 s)**, the
three cadences the archive and the SD record use, so a live pick can be compared 1:1 with §8's signals —
carried as `sample_interval_ms` in the POST body, validated server-side against that range (reject, never
clamp), threaded through `cpap_stream(action, …)` into `run_live_stream`, and echoed in the response and
the session sidecar. **It is the STREAM's rate, not a per-channel one:** with WU3's 16-tag stream a 2 s
pick turns `_RFL` into a 0.5 Hz pick of the flow — the card says so next to the control. Default stays
40 ms; the selection is per start, never persisted to config. Read-only, no changeset impact beyond
`capture-host` behavioural. **Done when:** a 160 ms start writes an EDF whose header rate is 6.25 Hz and
whose `observed_interval_ms` evidence is 160, and an out-of-range value returns 400 with the range named.

**BUILT 2026-12-17 (Heron).** Both acceptance items hold in tests: a 160 ms start through the real pump
and the real writer gives a 6.25 Hz header with 160 in the evidence, and a value outside 10–65000 gets a
400 that names the range. It did not wait for WU3, because the page text states the stream's rate now.
Three facts for the next reader:
- The EDF writer wrote a 25 Hz header at every rate, with a warning only. It now takes the device's rate.
- Below 2 Hz the box writes no EDF and says so in the response. CPAPDex counts breaths from that file, and
  flow at 0.5 Hz gives a wrong count.
- WU3 must read `sample_interval_ms` when it decimates the slow channels, because 40 ms is not certain.

No start at 160 ms has run on the device yet. The first one after a deploy is the live check.

### Probe P — `_BYV` / `TCV`
Documented "present from firmware 8.6.0" at 40 ms; the SD card writes no `TCV.edf`. One `StartStream`
with `_BYV` in a live session; record accept/reject and, if accepted, whether values vary. Not a unit
until it answers.

## 8 · WU8 — RC03 archived signals: the full-night history without the card

### 8.1 What the device holds
Four `StartSpool` selectors of family `rc03` (`rpc_spools.md` registry rows 84–87):

| selector | field | rate | SD counterpart (comparator) |
|---|---|---|---|
| `RespiratoryFlow6p25Hz` | 18 | 6.25 Hz | BRP `Flow.40ms` (25 Hz) |
| `MaskPressure6p25Hz` | 19 | 6.25 Hz | BRP `Press.40ms` (25 Hz) |
| `Leak0p5Hz` | 20 | 0.5 Hz | PLD `Leak.2s` (0.5 Hz — **1:1**) |
| `InspiratoryPressure0p5Hz` | 21 | 0.5 Hz | PLD `Press.2s` (0.5 Hz — **1:1**) |

Record shape (documented): protobuf wrapper; inner fields `1` sample interval ms · `2` start UTC ms ·
`3` end UTC ms · `4` the RC03 block. Field 4 = one header-length byte, ASCII `RC03`, six zigzag-varint
format parameters, then the body: one or two signed LE int16 seeds, then Rice-coded zigzag **second**
differences — `sample[n] = 2·sample[n−1] − sample[n−2] + delta2[n]`; parameter 4 is the Rice modulus,
parameter 1 the scale exponent, `value = raw · 2·10^param1`. Rice detail, from the MIT reference decoder
(`airbreak-plus python/lib/as11_spool.py`, `rc03_decode_block(block, sample_count)`): parameters are
0-indexed; the modulus `m = params[4]` is a power of two; each code is a **unary run of 1-bits terminated
by a 0** (the quotient) followed by `log2(m)` remainder bits, **MSB-first**; the decoded value is
zigzag-undone before the second-difference recurrence; `sample_count` is derived from
`(end − start) / interval`, not read from the block (measured 2026-12-16: it is that value **plus one**,
see the WU8 result block in §8.4). Retention depth is NOT documented (the reference
CLI defaults `--from-dt=-7d`, which is a client choice, not the device's) — measured in 8.4.

### 8.2 Pull path — nothing new on the wire
The four selectors go into WU2's list. `pull_spool` already loops `StartSpool(fromDateTime)` →
`PullSpoolFragments` → `nextSpoolAddress` per round, verifies `spoolHash`, commits each round's bytes
under `committed/` with a ledger row. What changes is SIZING: 8 h × 6.25 Hz = 180 000 samples per
waveform per night; the Rice body's bits/sample are unknown until measured. The first pull runs with
`maxSpoolSize` raised from 4096 to a measured value and `max_rounds` unbounded-with-a-byte-budget, and the
PR body reports **bytes per night per selector, rounds, and wall seconds** — after that the defaults are
set from the measurement, not before. (At the Summary figure of ~3.4 KB/s a 200 KB waveform is ~1 min;
if the device serves larger rounds it is faster. Either way it fits inside WU9's 30-min chain bound, and the 2 h backup window.)

**WU8 DESK HALF DONE 2026-12-12 (Heron) — the two sizing knobs reach the wire; the MEASUREMENT stays
owner-gated.** `as11_link.DEFAULT_MAX_SPOOL_SIZE` now holds the shipped 4096 in ONE place, and
`max_spool_size` travels config → `spool_pull_cycle` → `pull_spool_round` → `StartSpool`. `sync_spool`
takes `max_bytes`, a byte budget for one pass, and `max_rounds` may now read `None` so the bytes bound a
waveform pull alone. Both bounds absent raises, because an unbounded loop against MORE_DATA_PENDING is a
night and not a pass.

The budget reads AFTER a round commits, so it discards no retrieved bytes, and it leaves the committed
cursor the next pass resumes from. The new stop reads `stopped=byte-budget`, and the device's own
`no-more-data` terminal outranks it. The four `rc03` selectors and both knobs ship COMMENTED in
`config.example.yaml`: no witnessed pull has answered the selector names, so no default may claim they
exist. 8.2 wants bytes per night per selector, rounds and wall seconds from a real pull, and §11 reserves
the first morning of a new type list for the owner, so the measurement half waits on that night.

### 8.3 Decoder + on-disk form
`cpap_rc03.py`: pure, injectable, 100 % branch-covered against (a) synthetic blocks encoded by a
reference encoder written from the same spec, with the MIT `rc03_decode_block` run OUT-OF-REPO as the
oracle on the same bytes (reimplemented from the spec, not vendored — the repo's own decoder must not
merely be a copy that agrees with itself), and (b) the first real block, committed as a fixture with its
hash. Outputs per night: **the committed `.bin` rounds stay as the immutable evidence**; the derived
artefact is one EDF beside the live-path files — 4-s data records (25 samples for the 6.25 Hz signals,
2 for the 0.5 Hz ones), physical scaling from `param1`, one signal per selector, session boundaries as
EDF+ annotations.

**Timestamps — the clock DOMAIN of fields 2/3 is unknown and is measured, not assumed.** Two hypotheses,
pre-stated: **(A)** device RTC — the same clock that stamps the SD EDF headers (−21.30 min vs box UTC on
this machine, `AS11-CLOCK-DISCIPLINE`); **(B)** synced UTC — the reference implementation found the *Summary* spool's
timestamps are NTP-synced epoch ms, NOT the internal clock, and `GetDateTime.clock_drift_ms` does not
apply to them; the archive family may share that domain. The discriminator is the SD comparator's lag
(8.4 "alignment"): ≈ 0 ⇒ A; ≈ the AS11CLOCK offset ⇒ B; anything else is a finding. Either way the
stamps become floating `tMs` per the Clock Contract, the hypothesis that held and the measured lag ride
in the sidecar (`clockDomain: 'device' | 'synced-utc'`, `offsetVsSdMs`), and **no sample time is
"corrected"** — the correction is a consumer's, at the boundary.

**§∅ applies with force here.** Between blocks (mask off, power off) there are no samples: the EDF
carries the gap as the EDF physical-minimum sentinel declared in the header AND a span list in the
sidecar; a consumer reads the span list, never the sentinel. From the FIRST night, the run-length
signature (`§∅`, keyed on run length, never on value) runs over every decoded signal and its verdict is
in the PR body — the RC03 body's own "not measured" representation, if it has one, is found by that
test, not assumed.

### 8.4 Validation — bands stated BEFORE the first pull
Comparator night: any night with both the SD record (harvest unchanged) and a BLE archive pull. Pairing
is by the raw timestamps on both sides with NO offset applied — the alignment row below is what measures
the offset, so applying one first would erase the measurement (8.3's two hypotheses).

| check | band | fail means |
|---|---|---|
| block self-consistency | `n_samples == (end−start)/interval` ± 1 for every block; Σ block spans == STR therapy duration ± 1 min | wrapper or seed parse wrong |
| `Leak0p5Hz` vs PLD `Leak.2s` | ≥ 99 % of paired samples within 1 LSB of the PLD scale; r ≥ 0.99 | scale exponent or Rice decode wrong |
| `InspiratoryPressure0p5Hz` vs PLD `Press.2s` | same band | same |
| `MaskPressure6p25Hz` vs BRP `Press.40ms` 4:1 | r ≥ 0.98 under BOTH 4:1 mean and 4:1 pick (the device's own reduction is undocumented — the better one is reported and NAMED); RMS residual ≤ 0.2 cmH₂O | the firmware archives something other than a reduction of the BRP stream |
| `RespiratoryFlow6p25Hz` vs BRP `Flow.40ms` 4:1 | r ≥ 0.95 (flow has energy above 3.1 Hz Nyquist); minute ventilation from the archived flow vs PLD `MinVent.2s` within 10 % per 2-s bin median | as above |
| alignment (clock domain) | cross-correlation peak, both 6.25 Hz signals, on the same night: **A** lag = 0 ± 1 archived sample (160 ms) ⇒ fields 2/3 are device-clock; **B** lag = the night's AS11CLOCK offset (−21.30 min class, read from the sidecar, not this number) ± 1 s ⇒ synced UTC. The two bands are ~20 min apart, so one night decides; the verdict is written to the sidecar as `clockDomain` | neither band: field 2 is not the first sample's time, or a third clock — a finding, recorded, not fitted |
| retention | pull from `fromDateTime = epoch_start` (2026-08-01): the earliest block returned dates the archive's depth; report it | — (a measurement, not a pass/fail) |
| fit | full pull of all four ≤ 30 min wall, inside the window, Summary untouched | sizing defaults wrong — re-measure, do not guess |

A band that fails is a finding to record, not a threshold to move. A band that passes on one night is a
result for one night; the unit is DONE at **three** consecutive comparator nights green.

**WU8 RESULT 2026-12-16 (Heron): the four signals decode, and 11 nights in a row match the card.**
The input is the box's spool store: 26 waveform rounds, 7,137 blocks, 7,348,709 samples. The comparator
is the card's BRP and PLD files for 2026-12-05 to 2026-12-15. `cpap_rc03.py` made the scores.

- The reference decoder ran outside the repo on the same blocks. It gives the same samples in all 7,137.
- The sample count is `(end − start) / interval + 1`. `end` is the time of the last sample. With that count
  every block leaves at most 7 spare bits.

| check | 11 nights | band |
|---|---|---|
| block span against the Summary duration | within 1 min on 20 of 20 nights for inspiratory pressure, and on 10 of 10 for both waveforms | met |
| leak against PLD | r 0.997 to 1.000, and at least 99.6 % of samples within 1 LSB | met |
| inspiratory pressure against PLD | r 0.996 to 0.999, and 28 to 31 % of samples within 1 PLD LSB | **r met, LSB not met** |
| mask pressure against BRP | r 0.996 to 0.999, RMS 0.06 cmH₂O for the mean; r 0.993 to 0.998, RMS 0.08 for the pick | met |
| flow against BRP | r 0.999 for the mean, 0.998 for the pick | met |
| ventilation from flow, against PLD `MinVent.2s` | median ratio 0.983 to 0.989 for each night, with a 60 s mean | met |
| alignment | first block −0.2 to −1.1 s, last block +1.2 to +5.0 s | **neither A nor B** |

- **The LSB band cannot hold for inspiratory pressure.** The archive stores it in steps of 0.2 cmH₂O, and
  the card in steps of 0.02. The RMS is 0.06, which is the rounding error of a 0.2 step. The band stays.
- **The device archives the 4:1 mean** (§9 item 7). The mean beats the pick on every night.
- **Fields 2 and 3 are device-clock times** (§9 item 8). The first block starts within 1.2 s of the card, and
  synced UTC would put it about 21 min away.
- **The stamps count samples, and they slip.** A 6.25 Hz channel loses 0.1 to 0.4 s at 7 to 21 block
  boundaries in a night, and the next stamp does not show the loss. Flow and mask pressure of one night
  lose different amounts, so the archive slips and not the card. The 0.5 Hz channels move the other way,
  by up to 6 s.
- **The scores need that shift.** With one shift for the whole night, flow gives r 0.08 to 0.55. The stamps alone
  align two archived channels, or an archive and a card, to about 6 s and no better.
- **No "not measured" value is in the data.** The longest constant runs are leak at 0.0 for 64 min. The card
  covers 16 of the 25 flat leak blocks, and it reads zero there in all samples except one.
- **Size** (§9 item 5)**:** flow and mask pressure take about 100 kB each in a night. Each 0.5 Hz signal takes 18 kB.

The real-block fixture of §8.3 is not in the tree, because it is therapy data. The tests encode synthetic
blocks.

#### WU8 RESULT — retention depth and the derived EDF (Heron, 2026-12-17)

**Retention depth (§9 item 4).** The first pull, on 2026-12-12, asked for data from 2026-08-01. The 0.5 Hz
cursors stay there, so all five daily pulls asked for everything. The oldest block moved forward from pull
to pull, so the device drops its oldest data.

| signal | pulls from 2026-08-01 | therapy hours served | oldest block at the 2026-12-12 pull |
|---|---|---|---|
| flow, 6.25 Hz | 1 | 48.1 | 2026-12-06 |
| mask pressure, 6.25 Hz | 1 | 52.1 | 2026-12-05 |
| inspiratory pressure, 0.5 Hz | 5 | 104.3 to 112.1 | 2026-11-26 |
| leak, 0.5 Hz | 5 | 102.3 to 111.1 | 2026-11-27 |

At 7 h of therapy in a night, the device holds about 7 nights of flow and 15 nights of leak. **A week
without a pull loses flow.** The 6.25 Hz depth is one observation.

**The derived EDF.** `cpap_archive_edf.py <spool root> <out>` writes `DATALOG/<day>/*_BRP.edf` and
`*_PLD.edf` with a sidecar for each. The samples are the device's own integers. Two points differ from §8.3:

- **No filler value.** A mask-off gap starts a new file, as on the card, so no file has a span without
  samples.
- **A file also ends where any signal starts or ends.** The retention depth differs between signals, so the
  oldest nights are uneven. CPAPDex adds the hours of all files. Before this cut, one uneven night
  read about 60 % more hours than the card.
- **The daemon writes the files itself.** After each pull that takes a waveform it runs the command in a
  child process for the last 7 days, into `<spool root>/edf`. `spool_pull.archive_edf: false` turns it off.
- **A later pull can move the start of a file or cut it.** The run then renames its earlier file to
  `*.superseded` and deletes nothing. A run that did not read each round replaces nothing.
  `deploy/archive-pull.sh` makes the same rename in the archive copy.

**Measured in the CPAPDex code, 21 nights (2026-11-25 to 2026-12-15) against the card:**

- CPAPDex refused no file. The 20 nights with complete pressure give the hours of the card to within
  0.015 h. The oldest night gives about half of its hours, because the device had dropped the rest.
- The median pressure agrees to within 0.1 cmH2O, and the median leak is equal.
- The breath count is 0.6 to 2.5 % low on the 10 nights with complete flow. The median breath rate is
  0.2 breaths/min low.
- AHI, the event indices, periodic breathing, snore and flow limitation read as absent, not as zero. The
  archive does not hold them.
- The command left out less than 0.03 % of the samples of each signal.

### 8.5 The deliverable, and what it does NOT change
When 8.4 holds, a night with no SD card in the machine and no Wi-Fi harvest still yields flow, mask
pressure, leak and inspiratory pressure for the whole night from the therapy-end pull (WU9; 10:00 is the
backup), plus the 1-minute
periodic and respiratory events from WU2 — CPAPDex-loadable. **The SD harvest is not retired by this
brief.** Retiring it is an owner decision after the retention depth and a month of comparator nights are
on the table; until then the card stays in and the two records are diffed nightly by the night report.

## 9 · Unknowns (each is a probe with a recorded answer, not an assumption)
1. ~~Second concurrent `StartStream` accepted?~~ — **moot**: one stream carries everything (the reference implementation,
   in production). Not probed.
2. ~~Short `_XXX` tags accepted in `dataIds`?~~ — **answered before this brief existed**: yes, all 16
   (doc-search, 2026-09-07). Tepna still records the `valid` flags per id on its own firmware line.
3. RC03 selectors on firmware `17.8.6.0`: accepted, or `-32602` per selector? (WU8, first pull)
4. ~~RC03 retention depth~~ — **answered 2026-12-17** (8.4): about 50 h at 6.25 Hz and 105 h at 0.5 Hz. 5. RC03 bytes/night (8.2). 6. `_BYV` presence (P).
7. Whether the device's 6.25 Hz is a mean or a pick of the 25 Hz stream (8.4).
8. **Clock domain of RC03 fields 2/3** — device RTC or synced UTC (8.3/8.4; the reference implementation's Summary finding
   makes B live, it does not decide it for the archive family).
9. Whether the interlock clears soon enough after therapy end for the chain to run before the wearables'
   own morning (WU9 — the first three nights' `pull_blocked` durations answer it).

## 10 · Order
WU1 → WU2 (+ **WU8 pull-only**: get the bytes on disk the first night the list lands — the decoder can
follow, the archive cannot be re-captured if retention is short) → **WU9** (the chain — it is the owner's
ruling and it changes when every pull above runs) → WU8 decoder + validation → WU5 + WU6 → WU4 → WU3 →
WU10 → P → WU7. WU8's pull moves ahead of everything except the list it rides on because retention depth
is unknown and every night not pulled may be a night lost. WU10 waits for WU3 because the selector's
"stream rate, not channel rate" caveat only exists once the stream carries the PLD tags.

## 11 · Owner decisions carried in this brief
- **DECIDED 2026-09-07 (owner, in-session):** spool transfers immediately after therapy ends; the Wi-Fi
  card is pulled after the spool is recorded; 10:00 (spool) and 13:00 (card) stay as backup. That is WU9
  verbatim — do not re-ask. **Also asked:** a frequency selector on the monitor's CPAP card — WU10.
- WU2/WU8 change the nightly BLE session's shape (more selectors, more bytes, a longer session at therapy
  end) — per-night config flips are Wren's scoped grant; the arming of the new list and of
  `on_therapy_end` / `harvest_after_spool` is an owner "go" on the first morning.
- Retiring the SD/Wi-Fi harvest (8.5) — owner, after the evidence, not proposed here.
- Acting-mode promotion of the event-driven detector (WU4) — parked, separate decision.

**Residue:** none yet — this brief has not been executed.
