<!-- SPDX-License-Identifier: Apache-2.0 -->
**Status:** IN-PROGRESS — 2026-11-01 · **2026-12-24 (Plover):** #8795 changes the start rule of the collector (see the note at the feature detection), and no open item moves. · **2026-12-22 (Heron), re-read against main:** the fixture item stays open. No `.src.html` inlines `radio-clock.js`, and no node DSP calls it, so no corpus output can move yet. §4.1 measured no stream in the under-2 ms band, so the consumer must first show what it gains. The residue item stays open too: `briefs/RESIDUE.md` holds no row for the choice between the Sena and the Holyiot. · (owner-requested 2026-09-07 — "wire up holyiot with time improvement, but keep in mind that not everybody will have same ability so original functionality must be kept"; firmware image with the anchor reports is BUILT and **FLASHED 2026-09-07 21:30** — `iProduct` reads `Zephyr USBD BT HCI anchor` on vigil, address `AA:BB:CC:DD:E0:2E` unchanged; **§5(a) MEASURED 2026-09-07 21:34: `0xfd1f enable=1` → Command Complete status 0x00 in 0.8 ms**, sent from uid 1000 on a RAW HCI socket with `CAP_NET_RAW` alone while bluetoothd kept the adapter, monitor file `/srv/tepna/captures/probe-fd1f-20260907T213441.btsnoop`; §5(b)/(c) still owed — they need a strap connected on the Holyiot; **2026-09-11 — `CONFIG_BT_CTLR_PRIVACY=n` flashed to all three dongles on the rig and the anchor report re-confirmed under it (`0xfd1f` → status `0x00`, echo `1F FD`, 3/3; `ll-privacy` absent from supported settings, 3/3), BUT ALL THREE were first flashed with the FEM-LESS dongle image by mistake, which left them deaf (0/7/16 live peers) — corrected image since FLASHED to all three 2026-09-11 and the fix measured — the deaf unit went 0 -> 82 live peers, the set beats the Realtek control by ~30 dB, and one of them opened the AS11 link UNBONDED (5 services / 14 characteristics); see §2.1**) · ⚠️ **API-LANE TRIAGE 2026-11-04 — RE-VERIFIED BY MAGPIE, NOT TAKEN ON ITS WORD.** The three §0.x legs re-ran green here, including the disabled-by-default test and the non-Nordic exit, and the ingest-exclusion group passes. §0.4's consumer stays open, because no `*.src.html` inlines the twin yet. The Holyiot residue row is still absent, so that box stays open as well. The flashed-image probe and the spread measurement stay box-gated. · **Created:** 2026-09-07 · **TRIAGED 2026-09-25 (Magpie) — the COLLECTOR IS BUILT AND TEST-BACKED; 4 of 5 done-when items verified DONE by reading the code:** §0.1 `capture.py` carries **zero** radioclock references, so the collector is fully isolated; §0.2 `config.example.yaml:483` is `enabled: false` and `deploy/install-services.sh` installs the unit WITHOUT enabling it, stating why; §0.3 is test-backed by `test_main_exits_0_and_writes_NOTHING_on_every_way_this_box_cannot` (99 tests in `tests/test_radioclock.py`); the `dex-ingest.js` exclusion is DONE — `RADIOCLOCK` sits in the `nonSignalName` alternation at line 92. ⚠ **A grep for the brief's own string `_RADIOCLOCK` returns 0 and is a FALSE NEGATIVE** — the literal never appears because it is an alternation branch. **Re-verified 2026-11-03 (Heron), tree + box read-only:** §0.1, §0.2 and §0.3 are now TICKED rather than
described in this header, which is what a later session reads. The CONSUMER has since landed —
`radio-clock.js`, 2026-11-01, with its hole count (#4273) and its floor statistic — so the remainder is
narrower than it was: no `.src.html` inlines that file, so no bundle reads the sidecar and
`verify-fixtures` has nothing to move. On the box today `radio_clock.enabled` reads `true`,
`tepna-radioclock.service` is on and active, and 11 RADIOCLOCK sidecars exist with the newest
written 2026-11-03. The residue item below stays open: the ref holds no row for the O2Ring frames and
none for the Sena-against-Holyiot production decision.
· **§3 DEPLOYED 2026-10-30 and §4's READER BUILT 2026-11-01 (Magpie).** The collector has run on vigil since 2026-10-30. `radio-clock.js` reads the sidecar and classifies one axis per `<device>|<meas>` against §4's pre-stated bands. **§5(b) and §5(c) now read MEASURED over six sidecars: 938 176 rows, 0 non-monotonic anchors, and `acl_rx_ns` on 938 176 of 938 176 rows.** **`vs_rx_ns` — the column §4 defines `ctrl_host_offset` on — stood blank in all 938 176 of them, and the collector carries it from 2026-11-02**: each anchor now travels with its own host receive stamp, so a night captured after that date populates the column and the six files above predate it. **NO stream reaches the under-2 ms band.** The best is the H10 accelerometer at 12.43 ms, and the four H10 streams are the only ones in the 2-50 ms band. `timingSource:'radio'` stays reachable in code and unreached on this corpus, which §4's own Done-when calls a result. The per-stream numbers, the delta grid and the three degenerate shapes sit in §4.1. Remainder for DONE: the node ingest (PPGDex, ECGDex), the Integrator `timed` vocabulary, the committed twin fixtures and the corpus `verify-fixtures` run — each moves a DSP, so each lands as its own unit.

> **Identifiers:** every device address and unit serial in this brief is an invented stand-in, one per device
> (2026-12-17). A statement about a vendor prefix describes the real device, so the stand-in does not show it.

# Radio-clock sidecar — controller-side connection-event timestamps as an OPTIONAL second clock

**Parent:** [`ZEPHYR-INSTRUMENT-2026-08-23-BRIEF.md`](ZEPHYR-INSTRUMENT-2026-08-23-BRIEF.md) Task 1 remainder
("controller-side ACL timestamping — not in this build"). **Hardware/flash procedure:**
[`NRF52840-DONGLE-FLASHING-2026-09-07-BRIEF.md`](NRF52840-DONGLE-FLASHING-2026-09-07-BRIEF.md).
**Clock rules this inherits:** CLAUDE.md §🔒 §7 (`hostAxis`: ≥3 anchors, running median, refusal bound,
`independent`, ONE DEVICE CLOCK PER AXIS) and §∅ (absence is `null`, validity travels out-of-band in a sidecar).

## 0 · The constraint that shapes everything (owner, verbatim)

> keep in mind that not everybody will have same ability so original functionality must be kept

Read as four invariants, each of which is a Done-when item below:

1. **`capture.py` is not touched.** The collector is a separate process and a separate systemd unit; the
   capture daemon neither knows nor cares whether it runs. A box with any ordinary adapter (Realtek, CSR,
   Intel, a phone) captures exactly as today.
2. **Default OFF, opt-in by config.** `radio_clock.enabled: false` in `config.example.yaml`; the unit is
   installed but not enabled by `install-services.sh` unless the flag is on. Same shape as the AS11 shadow
   detector block (`config.example.yaml` ~line 391: "Default OFF — flip `enabled` on").
3. **Feature-detected, never assumed.** The collector proves the controller can do it (manufacturer 89 =
   Nordic AND the VS enable command returns success) before it writes a byte. On any other controller it
   exits 0 with one log line and writes **no file** — absence is the absence of a file, not an empty or
   zero-filled one.
4. **Consumers are unchanged when the sidecar is absent.** Every existing fixture's output stays
   byte-identical (`verify-fixtures`); `timingSource`'s existing value set is untouched; the new value
   `'radio'` appears only when a sidecar was present AND passed the pre-stated bands (§4).

## 1 · What "time improvement" is, mechanically

Today the second clock on a box capture is the **host arrival stamp** of each PMD packet (`*_PMDARRIVAL.csv`,
`writers.py PmdArrivalLogWriter`; the vendor file's `Phone timestamp` is that stamp back-timed per sample).
It reaches Python through USB → kernel → BlueZ → D-Bus → bleak, and `hostAxis` measures its spread at
**102–5124 ms on box nights** (§🔒 §7 `spreadMs`). That spread is what the running median exists to fight,
and it is why the H10↔Verity offset on a box night is only good to ~0.2 s and PAT (needs ~10 ms) is out of reach.

Nordic's SoftDevice Controller can report the **anchor point of every connection event** on its own clock —
the instant the radio actually opened the event in which the packet was received, timestamped by the
controller's 32 kHz crystal (`CONFIG_CLOCK_CONTROL_NRF_K32SRC_XTAL=y` in our build) rather than by a
kernel that saw the bytes some hundreds of milliseconds later.

| item | value (from `nrfxlib/softdevice_controller/include/sdc_hci_vs.h`, NCS v3.4.0) |
|---|---|
| enable command | `SDC_HCI_OPCODE_CMD_VS_CONN_ANCHOR_POINT_UPDATE_EVENT_REPORT_ENABLE` = **`0xfd1f`** (OGF 0x3f), param `uint8 enable` |
| event | HCI event **`0xff`** (vendor), subevent **`0x82`** `SDC_HCI_SUBEVENT_VS_CONN_ANCHOR_POINT_UPDATE_REPORT` |
| payload | `{ uint16 conn_handle, uint16 event_counter, uint64 anchor_point_us }` — "absolute time of the new anchor point in microseconds on the controller's clock" |
| cadence | one per connection interval per link, on the **central** |
| firmware gate | routed by `nrf/subsys/bluetooth/controller/hci_internal.c:1820` **only** under `CONFIG_BT_CTLR_SDC_CONN_ANCHOR_POINT_REPORT` (`Kconfig:369`) — **NOT set in `build-holyiot`**, the image this row was written against; `CONFIG_BT_HCI_VS=y` is. ⚠️ It IS set in the images flashed since — `build-holyiot-anchor` (2026-09-07) and `build-holyiot-nopriv` (2026-09-11), the latter now on all three dongles, which answer `0xfd1f` with status `0x00`. Read this row as a property of a named BUILD, not of the hardware |

So the chain becomes two hops instead of one: **device sample ↔ controller anchor** (tight — the packet
was received inside that event, a few ms wide at most) and **controller clock ↔ host clock** (slow and
smoothable — the VS event's own kernel receive time against `anchor_point_us`, USB latency ~1 ms, one
offset per night). The first hop is where the improvement lives; the second is just a re-labelling.

Pre-stated expectation, to be measured not assumed: device↔anchor spread **< 2 ms** on a Polar link
(the connection interval is the only slack). If it measures > 50 ms the mechanism is not what §1 says it
is, and the brief stops there (§4 bands).

## 2 · Firmware step (rig-side; one magnet reflash — owner)

- `capture-host/deploy/nrf52840/vigil-sdc.conf` (lands with #2349) gains one line:
  ```
  # Controller-side connection-event anchor timestamps (VS event 0xff/0x82, enable opcode 0xfd1f):
  # the radio clock source the RADIO-CLOCK sidecar reads. Off by default in SDC; costs nothing until enabled per link.
  CONFIG_BT_CTLR_SDC_CONN_ANCHOR_POINT_REPORT=y
  ```
- **Built 2026-09-07 on the rig** from exactly that conf (`build-holyiot-anchor`, EXIT=0; `.config` verified
  `ANCHOR_POINT_REPORT=y` · `MPSL_FEM=y` · `K32SRC_XTAL=y`; FLASH 155 020 B / RAM 60 276 B; elf carries the
  public-address patch). Package: `/srv/data/ncs/vigil_sdc_holyiot21017_anchor_dfu.zip` (application-version
  5, sha256 `0e55c6d5efe5ca7f…`). Rig-local, not a repo artifact — the repo carries the INPUTS.
- **The image announces itself, so "is it flashed?" has an answer that can be false.** The USB product
  string is `Zephyr USBD BT HCI anchor` (`CONFIG_SAMPLE_USBD_PRODUCT`, also in `vigil-sdc.conf`); the
  predecessor reads `Zephyr USBD BT HCI`. `lsusb -d 2fe3:000b` shows it unprivileged. The USB ID
  `2fe3:000b` is the SAME before and after and is not a signal (Wren, 2026-09-07 — it was already on the
  bus, so a gate on its presence was already true).
- Flash per the dongle brief §5 (magnet → `1915:521f` → `nrfutil dfu usb-serial`). The dongle keeps its
  address (`AA:BB:CC:DD:E0:2E`, FICR-derived) so no config on vigil changes.
- **Nothing else on vigil changes.** Pinning the Holyiot as a capture adapter is a separate owner deploy
  (dongle brief §9) and is NOT required for this brief — the collector can run on the Holyiot while the
  Sena keeps capturing, as long as the Polar links it observes are on the Holyiot. See §3 "which links".
- ⚠️ **Name the adapter by ADDRESS, never by `hciN`.** Indices are enumeration order: the Holyiot was
  `hci3` while the UB500 was on the bus and became `hci0` the moment it was pulled (Wren, 2026-09-07).
  Resolve the index at run time (`hciconfig` / `btmgmt info`, match the address) — every command below
  that needs an index means "the index that currently carries `AA:BB:CC:DD:E0:2E`".

### 2.1 · 2026-09-11 — privacy disabled on all three dongles, and the Holyiot got the WRONG image (Kestrel)

**What was flashed and why.** The 2026-09-07 image carries the anchor report but still carries LL Privacy,
and that is the `0x202d` wedge which took vigil's capture down on 09-10: BlueZ disables address
resolution during every connection setup, `LE Set Address Resolution Enable` never returns, and each
attempt leaves a half-finished operation (`org.bluez.Error.InProgress` on all three sensors). With
`CONFIG_BT_CTLR_PRIVACY=n` there is no resolving list to manage and the command is never sent.

**Measured on rig-x870, three units, 2026-09-11:**

| adapter | BD address | `ll-privacy` in supported settings | `0xfd1f enable=1` |
|---|---|---|---|
| hci1 | `AA:BB:CC:DD:E0:51` | absent | Command Complete, echo `1F FD`, status `00` |
| hci2 | `AA:BB:CC:DD:E0:47` | absent | same |
| hci3 | `AA:BB:CC:DD:E0:2E` | absent | same |

So the two changes are **independent**: disabling controller privacy does not disturb anchor reporting.
That is the result this section exists to record.

🔴 **AND THE HOLYIOT GOT THE FEM-LESS IMAGE — my error, and it is still in that state.** I flashed
`vigil_sdc_nopriv_dfu.zip` (the plain-dongle build) onto `AA:BB:CC:DD:E0:2E`. `build-hci-nopriv`'s
`.config` has **no `CONFIG_MPSL_FEM=y`**; `build-holyiot-anchor`'s does. Both target the same
`CONFIG_BOARD="raytac_mdbt50q_cx_40_dongle"`, so **FEM is a conf+overlay choice, not a board default** —
which is exactly why a filename is not a build. `vigil-holyiot21017.overlay` exists for this: the Raytac
board routes uart0 RX/CTS onto the FEM control pins P0.24/P0.22 with pull-ups, which *"parks the FEM in
TX with the LNA off -> the radio hears nothing."* Consistent with measurement — that unit saw **0 peers**
in a 20 s scan in which two siblings saw 7 and 16. **Do not put it on vigil as a capture adapter until
it is reflashed**; its RX is worse than before the flash, on the one unit whose purpose is range.

🟢 **RESOLVED 2026-09-11 — corrected image flashed to ALL THREE, and the fix is measured.** Two
corrections to the paragraph above, both against myself. (1) **It was not one unit.** All three dongles
are the same model (owner-confirmed), so all three lost their front end, not just the Holyiot; the text
above says "the Holyiot" and understated it. (2) The deafness is now quantified rather than argued —
40 s scans counting only addresses that emit a live RSSI update, so BlueZ cache replay cannot inflate
them:

| adapter | live peers | median RSSI | AS11 sightings |
|---|---|---|---|
| Realtek (control) | 22 | −95 | 8 |
| `AA:BB:CC:DD:E0:2E` | **0 → 82** | −66 | 66 |
| `AA:BB:CC:DD:E0:51` | 44 | −59 | 24 |
| `AA:BB:CC:DD:E0:47` | 96 | −68 | 19 |

All three report `iProduct` = `Zephyr USBD BT HCI anchor np`, keep their BD addresses across the
reflash, and answer `0xfd1f` with status `00`. The previously-deaf unit went **0 → 82** and the set now
beats the Realtek control by ~30 dB on median RSSI.

⚠️ **The earlier "the rig is too far from the CPAP" conclusion in this session was an ARTIFACT of this
bug.** It was measured on the Realtek and on radios that had been made deaf; the AS11 actually sits at
**−53…−73 dBm** here. A broken instrument that agrees with a plausible story is worse than no
measurement, because it closes the question.

**Original image, built 2026-09-11** (kept for provenance; superseded by the flash above):
`/srv/data/ncs/vigil_sdc_holyiot21017_anchor_nopriv_dfu.zip`, 154 322 B, sha256 `2a6f64a82665f3c0e646…`,
from `vigil-sdc-holyiot-nopriv.conf` + `vigil-holyiot21017.overlay`. Verified in the GENERATED output
against the known-good reference rather than in the conf: `CONFIG_MPSL_FEM=y`, `CONFIG_BT_CTLR_PRIVACY`
unset, anchor `=y`, FEM node on P0.24/P0.22 at 22 dB TX gain, and `uart0 status="disabled"` sourced from
the overlay — the last being the load-bearing line, since the FEM node alone does not help while the
pull-ups still hold it in TX.

⚠️ **§2's `iProduct` FLASH-VERIFICATION SIGNAL IS NOW AMBIGUOUS, AND THAT IS WHAT MADE THIS INVISIBLE.**
§2 says the product string distinguishes the anchor image from its predecessor. Three strings are now in
play, and the bare one is no longer a negative:

| `iProduct` | means |
|---|---|
| `Zephyr USBD BT HCI` | the predecessor **OR** the 2026-09-11 mis-flash (anchor present, FEM absent) |
| `Zephyr USBD BT HCI anchor` | 2026-09-07 build (anchor + FEM, privacy ON) |
| `Zephyr USBD BT HCI anchor np` | the corrected build (anchor + FEM + privacy off) |

The mis-flashed unit answers `0xfd1f` with status `00` **while reporting the bare string**, so the
string is NECESSARY, NOT SUFFICIENT, until every unit is on a named build. A reader applying §2's rule
to it today would conclude the anchor image is absent, and be wrong. `CONFIG_SAMPLE_USBD_PRODUCT` lives
in the conf, so any build from a conf lacking that line silently inherits the predecessor's identity —
which is how the wrong image passed its own verification.

⚠️ **THE USB SERIAL IS AN APPLICATION-MODE IDENTITY, NOT AN ABSOLUTE ONE.** The same three devices read
`C0DE74DDE074` / `AABBCCDDE047` / `C0DE3DDDE03D` in the DFU bootloader and `00000000000000A3` /
`00000000000000A2` / `00000000000000A1` in the application. Different strings, same hardware. **Only the
BD address survived both the mode change and the reflash**, which is why §2's "name the adapter by
ADDRESS" is the rule that holds across a flash as well as across enumeration. The DFU-mode serial's last
five bytes do match the BD address (`C0DE74DDE074` → `AA:BB:CC:DD:E0:51`), but the top byte does **not**
transform consistently across the three units (`E1`→`21`, `D9`→`99`, `E7`→`E7`) — treat it as a lookup,
never as a derivation.

**Consequence for §3:** the anchor enable is a RUNTIME command and is not expected to survive a
controller reset, so a collector that sends `0xfd1f` once at startup stops receiving anchors silently
after any adapter bounce. Found live in `radioclock.py` and fixed in #2392, keyed on the BD address the
`hci_mon_new_index` packet carries at offset 2 rather than on a remembered index (Heron).

## 3 · Collector — `capture-host/radioclock.py` + `tepna-radioclock.service` (Heron)

**Lane:** capture-host (`./check.sh` gate; additive behavioural feature ⇒ changeset `minor`).

- **Source:** the HCI **monitor channel** (`AF_BLUETOOTH` / `HCI_CHANNEL_MONITOR`, what `btmon` reads) on
  the configured adapter, filtered to that index. Needs `CAP_NET_RAW` — and **that is the whole grant**: the VS
  enable goes out on a RAW HCI socket under `CAP_NET_RAW` alone (measured 2026-09-07 on vigil, uid 1000, both
  before and after the reflash; the kernel gates a vendor-OGF opcode on CAP_NET_RAW, not CAP_NET_ADMIN, and
  without it the send fails `EPERM`). `CAP_NET_ADMIN` adds nothing but a "privileged" tag on the monitor
  stream — do not grant it. Two more measured facts for the writer: `setsockopt(SOL_HCI, HCI_FILTER)` wants the
  full 16-byte `hci_ufilter` (`<IIIH2x`; 14 bytes → `EINVAL` on kernel 7.0), and **a hung controller answers
  nothing at all** — the 2026-09-07 21:20 run got the command onto the wire and no event back, because the
  Holyiot had been wedged since 20:31 (`command 0x0406 tx timeout` ×99). So the enable has FOUR outcomes,
  not three: `status 0` · `Unknown Command` · `send refused: <errno>` · **`no reply` — which is UNKNOWN, never
  "not this image"**; the collector logs it as such and retries on the next adapter reset (§∅: absence is
  null). **Separate unit** — `tepna-radioclock.service`, `User=vigil`,
  `AmbientCapabilities=CAP_NET_RAW`, `ExecStart=… radioclock.py --config …`. Do NOT widen
  `tepna-capture.service`'s capabilities for this; the whole point is that capture runs without them.
- **Feature detection, in order, before any file is opened:** (1) adapter resolved by **address** from
  `radio_clock.adapter` (never `hciN`, §BLE identity rule); (2) `HCI_Read_Local_Version` manufacturer ==
  **89** (Nordic); (3) send `0xfd1f enable=1` and require status 0x00. Any miss ⇒ log ONE line
  (`radio clock unavailable on <addr>: <reason>`), exit 0, write nothing. A non-Nordic controller is not
  an error; it is the common case.
  **Changed by #8795 (2026-12-24):** an adapter that is absent, down or silent at the start is no longer
  such a miss. The collector probes it again with no end, and it logs the first reason and each change of
  reason at WARNING. A vendor that is not Nordic, an absent permission and a refused enable still exit 0.
- **Which links:** the enable is per-controller and reports every connection the controller is central
  on. Map `conn_handle → peer address` from `LE Connection Complete` / `LE Enhanced Connection Complete`
  on the same monitor stream; drop the handle on `Disconnection Complete`. Only peers listed under
  `devices:` are written; anything else is ignored (no unrelated addresses land on disk).
- **The join key is inside the packet, so `capture.py` needs no hook.** The monitor channel carries the
  ACL payload. A Polar PMD data frame is `[meas_type][8-byte LE ns since 2000-01-01][frame_type][payload]`
  (`capture-host/polar_pmd.py`, known-answer-pinned by `tests/test_polar_pmd.py`) — bytes 1..9 are the
  frame's **LAST** sample stamp (`polar_pmd.py:589` `last_ns`), which is exactly the `last_sensor_ns` column
  `PmdArrivalLogWriter` records (`capture.py` `on_pmd` writes `samples[-1].sensor_ns`) — so the sidecar reads
  the raw 8 bytes, decodes nothing, and joins to `*_PMDARRIVAL.csv` on `(device, last_sensor_ns)`: an exact
  integer identity. ⚠️ This read `first_sensor_ns` until 2026-09-07 (Heron, measured on a synthetic 3-sample
  H10 frame: raw field == `samples[-1]`, ≠ `samples[0]` by 2 sample periods). `first_sensor_ns` is a value the
  decoder BACK-TIMES from `fs` and `prev_last_ns`; a collector joining on it would have matched **zero** rows
  on every multi-sample frame, and an empty join reads exactly like a night with no correlated packets. Do
  not reimplement the back-timing in the collector to recover the first-sample key — the raw field is the key. O2Ring realtime
  frames carry no device clock and are OUT of scope for v1 (a later increment may key them on
  `(handle, event_counter)`).
- **Association of an ACL packet to its connection event:** nearest anchor with
  `anchor_point_us ≤ (pkt_host_rx − ctrl_host_offset)`, where `ctrl_host_offset` is the running median of
  `(vs_event_kernel_rx_us − anchor_point_us)` over the last 64 reports. Record which anchor was used
  (`event_counter`) so the choice is auditable; if two anchors are within `ctrl_host_offset` jitter of the
  packet, write the row with `anchor_us` blank — ambiguous is absent, not guessed.
- **Sidecar:** `<night>/<stamp>_<DEVICE>_RADIOCLOCK.csv`, header
  `Phone timestamp;device;meas;last_sensor_ns;conn_handle;event_counter;anchor_us;vs_rx_ns;acl_rx_ns;`
  `device_clock;anchor_epoch`
  — `Phone timestamp` = the kernel monitor timestamp of the ACL packet rendered as the existing
  `_phone_ts` floating wall-clock (so a reader that only knows `PMDARRIVAL` can read it), `vs_rx_ns` /
  `acl_rx_ns` the raw `CLOCK_REALTIME` ns of the two monitor packets. Blank cell = not measured (never 0).
  `vs_rx_ns` holds the arrival of the vendor event the packet associated with — never the newest anchor's,
  and never the packet's own, because an ACL packet leaves after the connection event it rides, so the two
  stamps answer different questions (2026-11-02, row
  `2026-11-01-the-collector-leaves-the-column-the-offset-is-defined-on-blank`). The last two columns append
  at the tail: `device_clock` names which clock `last_sensor_ns` came from, or why the cell is empty, and
  `anchor_epoch` counts the link establishments this collector saw, which is where a consumer cuts the axis
  rather than interpolating across a re-establishment (row
  `2026-11-01-the-radio-anchor-sequence-interpolates-across-a-link-gap`). It is named for the series it
  governs, not for the event it counts, because `capture.py` already publishes a `link_epoch` to the LINK
  sidecar from a poll-loop edge that cannot see a drop and reconnect inside one interval. Two observers of
  one event, two reliabilities: the columns carry different names so that no consumer joins them.
  Torn-tail / resume handling copied from `PmdArrivalLogWriter`. Rolls with `writers.night_dir` like every
  other sidecar. It is **TELEMETRY**, never a metric.
- **Tests (in `capture-host/tests/`):** feature-detect refusal on manufacturer ≠ 89 writes no file; refusal
  on enable status ≠ 0 writes no file; handle↔address map follows connect/disconnect; a synthetic monitor
  stream with 3 anchors and 2 ACL packets yields the expected `event_counter` per packet and blank
  `anchor_us` on the ambiguous case; a PMD frame's ns field is parsed at the right offset (use a real
  H10 frame from the corpus, hex-inlined). 100 % branch coverage is the lane floor.
- **`install-services.sh`:** installs the unit; `systemctl enable` only when `radio_clock.enabled` is
  true in the config it reads. `check-system-files.sh` learns the unit's expected caps.

## 4 · Consumer — the DSP side (Magpie)

**Lane:** JS (`npm run check`; compute-path change ⇒ `computeHash` moves ⇒ `verify-fixtures` on the
corpus; changeset `minor` — additive `timingSource` value).

- **`dex-ingest.js:92`** — add `RADIOCLOCK` to the sidecar-exclusion regex (both alternations) so the file
  is never mistaken for a signal; this is the generation-later defect that line's comment already names.
- **Ingest:** a `*_RADIOCLOCK.csv` beside a `_ECG.txt` / `_PPG.txt` / `_ACC.txt` is parsed into
  `rec.radioClock = { rows, anchors:[{devMs, ctrlMs, hostMs}], spreadMs, n }` keyed by device address;
  absent ⇒ the field is **absent** (not `null`-filled, not `[]`). Join on `last_sensor_ns` ≡ the vendor
  row's `sensor timestamp [ns]` for the packet's LAST sample (PpgDex/ECGDex already know packet
  boundaries — `PMDARRIVAL` consumers in `ppgdex-dsp.js` / `ecgdex-dsp.js` are the pattern).
- **Pre-stated bands on the device↔anchor residual spread (after the host-axis-style running median),
  written here before anyone measures it:**

  | measured spread | action | `timingSource` |
  |---|---|---|
  | **< 2 ms** | anchors feed `hostAxis` as the second clock in place of host stamps (`hostMs := ctrlMs + ctrl_host_offset`) | **`'radio'`** (new) |
  | 2 – 50 ms | anchors used only as a lower-jitter host stamp; existing logic unchanged | unchanged (`'device+host'`), `quality.radioSpreadMs` reported |
  | > 50 ms, or `n < 3`, or refusal | sidecar ignored | unchanged; `quality.radio = { rejected: <reason> }` |

  A `'radio'` result that came from a spread the band table does not admit is a bug, not a good night.
- **Every §🔒 §7 rule still applies to the radio anchors**: ≥3, median not fit, flat outside, refusal
  bound, ONE DEVICE CLOCK PER AXIS (a `_clockResyncs` seam splits the radio anchors exactly as it splits
  host anchors — a resync is a change of *device* clock, and the radio side does not exempt it).
- **Export:** `recording.timingSource` may now read `'radio'`; additive — and the Integrator is IN SCOPE
  for this unit, because it was checked and the pass-through claim is only half true (Magpie, 2026-09-07):
  `integrator-dsp.js:741` forwards the value verbatim, but **`:2916` marks a TCH corner `pseudo` unless the
  value is literally `'device'` or `'device+host'`** — so the BEST band would downgrade the hat to a
  heuristic badge, silently and in the safe-looking direction. Same defect as `'device+host-verified'`
  (#1643, OXYDEX-PB §3b, pinned by `tests/dex-tests.js:4707`). **A radio-disciplined axis IS a timed
  corner** (three independent clocks is what TCH wants; a radio clock is more independent than
  `device+host`, not less). Fix the *class*, not the instance: ONE exported predicate over an enumerated
  `timingSource` vocabulary (each value carries `timed: true|false`), used at `:2916`, and a test that
  reds when a value exists in any emitter without an entry — so the next value cannot be added without
  deciding. `:5833` (`=== 'host'`, host-only list) is correct as-is for `'radio'`; `pat-gate.js:131/:321`
  (`=== 'none'`) are safe. Integrator `computeHash` moves ⇒ its 3 fixtures are in the verify-fixtures run.
- **Fixtures:** a **committed** synthetic twin (an H10 `_ECG.txt` + matching `_RADIOCLOCK.csv` with a
  planted 1.3 ms spread and a planted 80 ms one) so CI exercises both the accept and reject band without
  the corpus. Then `node tools/verify-fixtures.mjs` on the corpus: **zero existing outputs move** — that is
  the byte-level form of §0.4.
- **What NOT to do:** no `!= 0` / `?? 0` anywhere in the join; an absent anchor is an absent anchor. Do not
  quote `ppm` without span and `n`. Do not hand-roll a rate from the anchors — `hostAxis` only.

### 4.1 · MEASURED 2026-11-01 (Magpie) — the first real corpus, and what it rejects

Six sidecars, two nights, three sensors, 938 176 rows, 142 device streams. One axis per
`<device>|<meas>`, each through `DexClock.hostAxis`. The band statistic is the spine's own
`stackJitterMs`: the half-IQR of the residual its width-21 running median removed. Re-deriving an
estimator here would fork one whose MAD variant already read 1.2 ms against a 5.5 ms plant.

| device | stream | n (10-30 / 10-31) | band statistic | band |
|---|---|---|---|---|
| Polar H10 | ACC | 97 954 / 99 106 | 12.43 / 15.20 ms | 2-50 ms |
| Polar H10 | ECG | 30 982 / 31 435 | 16.39 / 18.82 ms | 2-50 ms |
| Verity | PPG | 25 910 / 25 578 | 82.47 / 84.23 ms | over 50 ms |
| Verity | ACC | 7 981 / 8 086 | refused / refused | discontinuity · rate |
| Verity | PPI | 5 708 / 5 624 | refused / refused | zero device span |
| O2Ring | 128 streams | 153 117 / 153 424 rows | refused | rate |

**0 radio · 4 jitter-aid · 138 rejected.** The O2Ring contributes 128 of the 142 streams because its
frames carry no device clock: the collector writes payload bytes into `last_sensor_ns` AND into `meas`,
so one ring file reads as 64 measurement types.

**§5(b) and §5(c), measured over the same six files.** `anchor_us` rises monotonically in all 938 176
rows, and `acl_rx_ns` carries a value in 938 176 of 938 176. `vs_rx_ns` carries one in **0** of them, so
the reader publishes `offsetFrom: 'acl_rx_ns'` rather than §4's `ctrl_host_offset` column. **That figure
dates the files, not the column:** every one of those six sidecars predates 2026-11-02, when the collector
learned to stamp the vendor event's own arrival. A file written after it carries `vs_rx_ns`, and the same
reader then names `vs_rx_ns` without a change of its own — the next box night is what moves this row. The anchor
deltas fall on a 30 ms grid for the Verity, 40 and 50 ms for the H10, and 20 ms for the ring — each a
legal BLE connection interval. The collector logs only events that carried data, so the delta grid names
the interval and the negotiated value still owes a box-side `btmon` read.

**`vs_rx_ns` — 2026-11-02.** The collector held that stamp all along and wrote `None` into the row:
`self.offsets.add` consumes the anchor report's own host receive time for the offset median. The anchor
series now carries that stamp beside the pair identifying the anchor, so a row placed on an anchor also
dates it, and `radio-clock.js:230` prefers `vs_rx_ns` over `acl_rx_ns` by itself. These six files predate
the change, so the numbers above stand as measured. The next vigil night re-measures the column.

| device | anchor delta median | p95 | controller-host offset spread | offset step p95 |
|---|---|---|---|---|
| Verity | 720 / 750 ms | 1440 ms | 6473.9 / 6146.1 ms | 32.16 / 32.10 ms |
| Polar H10 | 200 / 200 ms | 360 / 400 ms | 3615.9 / 3700.3 ms | 2.80 / 2.75 ms |
| O2Ring | 60 / 80 ms | 500.0 / 487.5 ms | 7359.7 / 6176.0 ms | 21.72 / 22.05 ms |

**The O2Ring's p95 step reads 500.0 and 487.5 ms, not 300 ms.** Its controller-host offset steps 21.72
and 22.05 ms at p95. The nearest 300 ms figure in the corpus belongs to the H10, whose anchor delta p95
reads 360.1 and 393.3 ms.

**ONE WILD ANCHOR SURVIVES BOTH SPINE STATISTICS.** `stackJitterMs` is a half-IQR and `maxStepMs` walks
the SMOOTHED series, so a single corrupt anchor passes both. A planted twin proves it: the spine returns
`ok:true` with 1.04 ms of jitter and 0.88 ms of max step while the raw divergence steps
885 000 000 001 ms, and the band read `'radio'`. The real Verity ACC stamp does the same thing, and
`maxStepMs` on that file reads 120.45 ms. §∅ decides it — a discontinuity refuses, reduced coverage
annotates — so `radio-clock.js` adds ONE criterion of its own, after the spine accepts: a divergence step
between two ADJACENT anchors may not reach the span it happened in. The denominator is the SMALLER of the
host and device spans, because a corrupt sample inflates its own column's span by about as much as the
step it creates. Against that column alone the ratio reads 1.00003 and passes by luck.

**THE READER REFUSES A DRAWN DEVICE COLUMN ON PROVENANCE.** `clock.js` publishes `deviceDrawn`
additively and leaves `independent` true for a drawn axis, because a synthetic fixture's uniform device
counter reads the same way. A reader that mints `'radio'` claims two clocks exist, so `radio-clock.js`
refuses a drawn column and names it. The arm costs no verdict here: of the 7 streams the spine accepts,
0 read `deviceDrawn:true`, and all 142 band verdicts match the arm-free run. An axis that
publishes no flag at all refuses as well, because board #1687 measured that read defaulting to admit. The suite's own plants carry
a realistic device axis, so they earn the flag rather than trip it.

### 4.2 · MEASURED 2026-11-02 (Heron) — the anchor step against the recording's own span

`radio-clock.js` publishes `anchorStep` and the pre-stated bound `CK_RADIO_STEP_OVER_SPAN` (1,
`radio-clock.js:131`), and until this census no caller held the corpus against them. Row
`2026-11-01-both-host-axis-statistics-walk-past-one-wild-anchor` asks for that measurement before the
spine change, because a spine publishing a new statistic owes a population first.
`tools/wild-anchor-census.mjs` walks every Polar Sensor Logger stream under the corpus root, builds
anchors at the nodes' own `AXIS_EVERY` stride of 500, and reports the raw step over the span beside
the answer `DexClock.hostAxis` gave for the same stream.

**Population.** 16078 streams found, 6854 measured, 9224 excluded — 7046 carry no
`sensor timestamp [ns]` column, 2089 hold fewer anchors than the spine's floor of three, and 89 are
empty. The walk declined 208 directories, 192 of them one CPAP tree below the walk depth of three,
so the census says nothing about those. The archive mirrors the live capture tree, so one recording
can appear under two groups, and the per-group split sits beside every total.

**The bound flags 14 streams and the spine had already refused every one of them.** Twelve are H10
ACC and ECG pairs the spine turned away for an implausible host/device rate near -1e6 ppm, and two
are copies of one Verity PPI stream whose device column spans zero. The conjunction
`flaggedAndAccepted` reads 0 over the whole corpus, so a refusal at ratio ≥ 1 adds no refusal this
corpus needs.

**The harm the row names grades with the recording length.** The spine accepted 6833 of the 6854 axes, and
the worst raw step on an accepted axis reads:

| stratum | streams | worst ratio | the worst stream |
|---|---|---|---|
| axis accepted | 6833 | 4.14e-1 | 2026-07-28 H10 ECG — a 3181 ms step over 8 s on 3 anchors; the spine reported jitter 1617 ms and maxStep 0 ms |
| ≥ 21 anchors (the spine's own median width) | 5221 | 3.95e-1 | 2026-08-17 Verity PPG — a 35854 ms step over 91 s on 33 anchors; jitter 2363 ms, maxStep 2897 ms |
| span ≥ 600 s | 1783 | 1.69e-2 | 2026-08-18 H10 ECG — a 55410 ms step over 3273 s on 852 anchors; jitter 36 ms, maxStep 18993 ms |

Read that table downward. On a three-anchor fragment `maxStepMs` reads 0 ms beside a step covering a
third of the recording. At 33 anchors it reads a twelfth of the raw step. On a recording past ten
minutes it reads a third of a step that covers 1.7 % of the span. The two statistics mislead hardest
where the recording is shortest, which is where the three-anchor floor admits a stream whose running
median has nothing to smooth.

**What this scopes for §4.** The remedy is not a new refusal at ratio ≥ 1, because nothing the spine
admits clears that bound. It is `hostAxis` publishing the ratio beside `ppm` as a diagnostic, plus a
caution that reads the span — which remains the six-bundle spine change the row named, so the row
stays OPEN. A consumer quoting `stackJitterMs` or `maxStepMs` on a stream under ten minutes should
read the ratio first.

## 5 · Box-side verification BEFORE §3/§4 are built (Wren, physical-vigil step; ~15 min, daytime)

After the reflash (confirmed by the product string in §2, not by the USB ID): with one Polar strap
connected on **the Holyiot** (bleak `bluez={'adapter': <index resolved from its address>}`, not on the
Sena), run `btmon -i <that index>` (needs the caps — `sudo`, owner present) and confirm (a) `0xfd1f`
returns status 0x00 — **DONE 2026-09-07 21:34, status 0x00, see header**; (b) `0xff/0x82` events arrive once per connection interval with a monotonic
`anchor_point_us`, (c) the ACL packets of the strap appear on the same stream with kernel timestamps.
Record the first 20 anchors' deltas and the interval the strap negotiated. If (a) fails, the image is
wrong (check `.config`), not the design; if (b) shows anchors but no monotonicity, stop and report.
This is the first measurement of the §4 spread; write the number into this header when it exists.

## 6 · Ordering and ownership

| step | who | gate |
|---|---|---|
| conf line in `vigil-sdc.conf` (after #2349 merges) | Kestrel | docs-ledger (doc-only) |
| magnet reflash of the Holyiot | **owner** | dongle brief §5 tells |
| §5 verification on the Holyiot (by address) | Wren (owner present for `sudo btmon`) | number in this header |
| §3 collector + unit + tests + changeset | Heron | `capture-host/check.sh` |
| §4 consumer + committed twin + verify-fixtures | Magpie | `npm run check` + corpus verify |
| enable on vigil (`radio_clock.enabled: true` + `systemctl enable`) | **owner deploy** | `/api/version` + unit active |

§3 and §4 can proceed in parallel once §5 has confirmed the event shape; neither depends on the Holyiot
being pinned as capture adapter.

## Done when

- [x] `git diff --stat origin/main -- capture-host/capture.py` is **empty** for the collector PR (§0.1) — the
      collector lives in `capture-host/radioclock.py`. `capture.py` names it on two COMMENT lines only
      (`:95`, `:97`, pointing at the journal-priority duplication row) and carries no collector code
      (verified 2026-11-03).
- [x] `radio_clock.enabled` defaults to `false`; `install-services.sh` does not enable the unit unless it is
      true (§0.2) — `radioclock.py:1348` returns on `radio_clock.enabled is false`, and
      `deploy/install-services.sh:95` installs the unit NOT enabled (verified 2026-11-03).
- [x] Collector on a non-Nordic controller exits 0, logs one line, creates no file — test-backed (§0.3):
      `tests/test_radioclock.py:1239` is
      `test_main_exits_0_and_writes_NOTHING_on_every_way_this_box_cannot` (verified 2026-11-03).
- [ ] `verify-fixtures` reports **0 outputs moved** on the corpus after the consumer lands; the committed
      twin reds if either band is mis-assigned (§0.4, §4). **Half landed, and the other half cannot be
      read yet (2026-11-03).** The reader shipped on 2026-11-01 and grew its hole count on 2026-11-02
      (#4273) and its floor statistic on 2026-11-03, and the synthetic twin lives in
      `tests/dex-tests.js` (`DexRadio.RC_COLUMNS`), so a mis-assigned band does red. But **no
      `.src.html` inlines `radio-clock.js`**, so no bundle reads a RADIOCLOCK sidecar and no corpus
      output can move. A `0 outputs moved` reading today would say nothing. Wire the consumer into a
      bundle first; §4 is Magpie's.
- [x] `dex-ingest.js` excludes `_RADIOCLOCK` — `dex-ingest.js:117`, both alternations (verified 2026-11-01).
- [x] §5(a) `0xfd1f` → status 0x00 on the flashed image (2026-09-07 21:34; `probe-fd1f-20260907T213441.btsnoop`).
- [x] §5 spread measured and written into §4.1 with `n` and the delta grid (2026-11-01). The negotiated interval owes a box-side `btmon` read.
- [x] The measured answer is NO: §4.1 records every stream's spread and band. The best reads 12.43 ms, and 0 of 142 streams reach the under-2 ms band.
- [ ] Residue rows in `briefs/RESIDUE.md` for anything surfaced (O2Ring frames, the Sena-vs-Holyiot production decision).
