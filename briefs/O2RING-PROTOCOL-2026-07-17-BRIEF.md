<!--
  O2RING-PROTOCOL-2026-07-17-BRIEF.md — Tepna
  Copyright 2026 Michal Planicka
  SPDX-License-Identifier: Apache-2.0
-->

**Status:** REFERENCE (living — protocol reverse-engineering, validated on hardware. **Substantially extended 2026-09-02** from the vendor SDK + the MIT reverse-engineering reference, with every borrowed claim re-checked against our own corpus where it could be: §3a AES on branch `2D010001` · §3c the 33-opcode map and the `GET_INFO` branch-code correction · byte `[14]` decoded · §5 the full trailer map, re-verified on 30 stored files · §9a the timezone byte and the measured floating-epoch result. Three stale claims corrected: "no AES anywhere", the auth timestamp shift form, and "nonzero status ⇒ suspect sample". See **Sources** at the end for what came from where) · **Residue:** 2026-09-02-oxyii-branchcode-named-firmware, 2026-09-02-oxyii-timezone-hardcoded, 2026-09-02-oxyii-autortswitch-unexamined, 2026-09-02-oxyii-acks-unparsed · **Created:** 2026-07-17

> ### ⚠️ The 125.738 Hz calibration below is a REAL FIT AND NOT A TIMEBASE (noted 2026-08-02)
> §"Rate: 125.738 Hz measured" stands as a measurement — a genuine fit over 12 sessions / 2 616 483
> samples — and is **not** retracted. What it cannot do is serve as a **clock**. The device sends no
> per-sample timestamp, so any constant used to synthesise one yields a *drawn* axis whose apparent ppm
> is the error in that constant. The same section already records a per-session spread of
> **125.59–125.88 Hz**, and a delivered rate that varies per session cannot be represented by one
> number: measured against the host clock, a fragment written at 125.738 Hz reads **+783 ppm** while a
> fragment of the same night written at ~128.024 Hz reads **+92 ppm**.
> **Do not respond by re-calibrating the constant** — a better constant makes the drawn axis more
> plausible without making it a measurement. See `WEARABLE-HOST-AXIS-FOLLOWUPS-2026-08-02-BRIEF.md` §F1
> (provenance is computed and declared via `quality.timingSource`) and
> `O2RING-SYNTHESISED-AXIS-2026-08-02-BRIEF.md` §6.

# Wellue O2Ring-S (T8520 / "OxyII") — BLE protocol & capabilities

Reverse-engineered + hardware-validated reference for the **Wellue O2Ring-S** finger pulse-oximeter as
used by the Tepna capture box (`capture-host/`, out-of-suite). Covers the BLE service, the live protocol,
the **stored-session file download** (the `.dat` the ViHealth app syncs on removal), the on-flash file
format, the device's operational quirks, and the on-hardware validation. Primary external reference:
[github.com/nglessner/o2ring-s-protocol](https://github.com/nglessner/o2ring-s-protocol). Code:
`capture-host/oxyii.py` (protocol) · `capture-host/pull_session.py` (stored-file puller) ·
`capture-host/capture.py` `run_oxyii` (live) · `capture-host/viatom.py` (legacy fallback, see §1).

## 1 · Device identity — it is NOT the legacy Viatom
The unit advertises as **`S8-AW <n>`** (e.g. `S8-AW 2100`) and speaks the **"OxyII"** protocol on a
**dedicated service**, *not* the legacy Viatom protocol. Every legacy tool (and `viatom.py`, service
`14839ac4…`) connects but gets **zero data** — the wrong service. OxyII lives on:
- **Service** `e8fb0001-a14b-98f9-831b-4e2941d01248`
- **Write**   `e8fb0002-…` (write-**without**-response)
- **Notify**  `e8fb0003-…`

The BLE **address is Random-Static** and rotates on factory reset (and occasionally otherwise) — resolve
**by name**, don't hardcode the MAC. The ring needs no bonding and no pairing.

## 2 · Frame envelope (shared by live + file transfer)
```
[0xA5][cmd][~cmd][flag][seq][len_lo][len_hi][payload…][crc8]
```
- `~cmd` = one's-complement of `cmd` (a cheap integrity byte, validated on decode).
- `flag` 0x00 host→device request, 0x01 device→host response. **The vendor calls it `pkgType`, and on a
  reply it is the STATUS byte, not merely a direction bit: every ack-only command treats `1` as success
  and anything else as failure** (SET_UTC_TIME · RESET · FACTORY_RESET · BURN_FACTORY_INFO · DELETE_FILE ·
  SET_CONFIG · AUTO_RT_SWITCH all branch on it). `seq` is `pkgNo`. Our `decode()` returns both without
  interpreting them — a failed ack is currently indistinguishable from a successful one.
- `len` little-endian u16 payload length. Big frames are split across multiple notifications → reassemble
  until a full declared frame is buffered (`oxyii.Reassembler`).
- The vendor's own frame parser also accepts a **`0x55` lead byte** on a separate branch. We have never
  seen one from this device and do not handle it; recorded so an unexplained `0x55` is recognised rather
  than treated as corruption.
- **CRC-8, poly 0x07, init 0, no reflection/xorout** over all bytes except the trailing CRC.
  ⚠️ **This is the only integrity mechanism, and on branch `2D010002` it is the only cryptography of any
  kind — but "no AES anywhere" is FIRMWARE-CONDITIONAL and was stated unconditionally here until
  2026-09-02.** Branch `2D010001` negotiates an AES-128-ECB session key from the `0xFF` reply and
  enciphers every payload thereafter (§3a). 🔴 **A passing CRC therefore does not mean a readable
  payload**: only the *payload* is enciphered, so the envelope and CRC stay valid, `decode()` accepts the
  frame, and `parse_live` reads ciphertext as fields — **fabricated SpO₂/HR with every structural check
  green**. That is why the §3a guard is not redundant with the CRC.

## 3 · Live protocol (real-time SpO₂ / pulse)
Flow: **connect → auth (0xFF) → setup (0x10) → poll (0x04) ~1/s**.
- **AUTH `0xFF`** — 16-byte XOR-keyed payload. Key = a MD5(`"lepucloud"`) salt (first 8 bytes at
  even indices) + 4 ASCII serial bytes (`"0000"` is the portable default) + a **4-byte little-endian
  uint32 timestamp**, all XOR'd with the full MD5(`"lepucloud"`).
  ⚠️ **This line read `(ts>>0,1,2,3)&0xFF — a faithful, deliberately-odd port of the vendor code` until
  2026-09-02, and that was REFUTED on 2026-08-30 by a USB capture** — see `oxyii.auth_payload`'s
  docstring, which the brief was contradicting. The shift form predicts 14 distinct values of `key[13]`
  over a 27 s window; LE predicts a constant, and the capture observed `key[13:15]` constant at
  `2e 94 6a`, which decodes as an LE epoch to the exact minutes the capture was running. The ring never
  strictly validated the field — it tolerates it as a loose nonce — which is why a real encoding bug sat
  behind a working link and a confident docstring.
  **"No reply" is also branch-conditional:** on `2D010002` there is none; on `2D010001` there is (§3a).
- **`0x10` is NOT an opaque "setup" — it is `AUTO_RT_SWITCH`, and our payload `0x00` DISABLES four
  device-push streams.** The byte is a bitfield: `bit0` param · `bit1` wave · `bit2` ppg · `bit3` acc, so
  `0x0F` would enable all four and `0x00` turns them all off. Both this brief and the public
  reverse-engineering reference recorded it as "purpose unknown"; the vendor exposes it as
  `oxyAutoSwitch(model, autoParam, autoWave, autoPpg, autoAcc)`. **We have been disabling a push mode we
  never knew existed** — every sample we hold was obtained by polling instead. Whether pushed streams are
  preferable is untested; the point is that the choice was never made.
- **LIVE `0x04`** — empty payload; the device replies with a 24-byte header. Offsets:
  `[5]` contact · `[6]` SpO₂ (%) · `[7]` motion · `[8]` HR (bpm) · `[13]` battery (%).
  **contact:** `0x00` no finger / lead-off · `0x01` normal · `0x02` probe unplugged · `0x03` sensor/probe
  fault. SpO₂/HR are `None` off-finger. ⚠️ **CORRECTED 2026-09-06 — vendor SDK sources show the byte is a
  four-state probe condition, not a file-state flag; the earlier `0x03` "file-open" reading was wrong.**
  Scope: OxyII family (O2Ring S / S8-AW / SF / SP; NOT the gen-1 O2Ring protocol).

  **⚠️ LAYOUT CORRECTED 2026-07-18 against the vendor's own parser.** The offsets above were derived by
  correlating 244 real frames against known physiology. SpO₂ and PR were right; three others were not,
  and one of them was a live data bug. Source: `viatom-develop/LepuDemo` ships the official
  `lepu-blepro` SDK as an AAR whose OxyII parser (`TAG="OxyIIBleInterface"`) maps bytes into the public
  `oxy2.RtParam` DTO. Its offset base is identical to ours (it parses `copyOfRange(payload, 0, 20)` of
  the same payload our `decode()` returns). The verified mapping:

  | byte | field | note |
  |---|---|---|
  | `[0:4]` u32 LE | **duration (s)** | *not* a frame counter — see below |
  | `[4]` | runStatus | |
  | `[5]` | sensorState (contact) | ✓ as before |
  | `[6]` | SpO₂ % | ✓ as before |
  | `[7]` | **perfusion index**, `value/10` % | was mislabelled *motion* |
  | `[8:10]` u16 LE | pulse rate | `[9]` is the HIGH byte, not padding |
  | `[10] & 0x01` | flag | `199`/`0xC7` was never a constant; only bit 0 is read |
  | `[11]` | **motion** | was the unidentified byte |
  | `[12]` | batteryState | `0` = not charging |
  | `[13]` | battery % | ✓ as before |
  | `[14]` | **four 2-bit alarm states** — decoded 2026-09-02, see below | on the wire; **vendor SDK sources show the RtParam EXPOSES all four** (corrected 2026-09-06 — an earlier note here said the DTO discards them) |

  **`[14]` is fully decoded (2026-09-02).** Four 2-bit fields sharing one enum — `0` condition not met ·
  `1` condition met · `2` **condition met but the device deliberately does not sound the alarm**:

  | bits | field | vendor gloss |
  |---|---|---|
  | `[14] & 0x03` | `invalidIvState` | invalid-value alarm |
  | `([14] >> 2) & 0x03` | `spo2IvState` | SpO₂ alarm |
  | `([14] >> 4) & 0x03` | `hrIvState` | HR alarm |
  | `([14] >> 6) & 0x03` | `vectorIvState` | motion alarm |

  The old note — *"SDK parses them; not exposed in `RtParam`"* — was **correct**: they are present on the
  wire and thrown away by the vendor's public DTO. Value `2` is the interesting one: it distinguishes
  *"the ring judged this sample alarming"* from *"the ring told the user"*, which is a quality signal no
  other field carries. Not yet parsed by `oxyii.py`.

  The same source confirms every other row above: `pi = [7]/10.0`, `pr = u16LE([8:10])`, `flag = [10]&1`
  (bit 0 is the **pulse-beep** flag), `motion = [11]`, plus enums for `runStatus` (0 prep · 1 measurement-
  prep · 2 measuring · 3 done) and `sensorState` (0 no finger · 1 normal · 2 probe pulled out · 3 sensor
  or probe fault). Our `[7]`/`[11]` swap and the `[0:4]`-is-duration finding both stand.

  **`[7]`/`[11]` were SWAPPED, and it was not cosmetic.** `[7]` was written into the SpO₂ CSV's
  `Motion` column, and OxyDex excludes artifact samples with `r.motion === 0`. Two independent
  measurements settle it: over a real 5288-row night `[7]` is non-zero in **99.9 %** of frames
  (mean 13.6 ⇒ PI 1.36 %, range 0–18.3 %) — a perfusion index is continuously non-zero, a sleeping
  subject's motion is not; and the vendor's **own ViHealth exports** have a Motion column that is
  **99.4–99.8 % zero** (max 18–62), exactly how `[11]` behaves (0 in 249/271 frames). So on
  Vigil-captured files that filter was keeping ~0.1 % of samples. **Files written before this fix carry
  PI in the Motion column.**

  **`[0:4]` is the session duration, not a frame counter.** The old `frame_gap()` read `[0]` as a
  sequence counter and reported phantom loss — 9 warnings in one evening, one claiming *"111 live
  frames dropped"*, which was simply a session starting. Our own data refutes the counter reading
  outright: **2736 consecutive frames read `[0] = 0`** while the ring sat idle. Replaced by
  `session_restarted()` (duration going *backwards* = a new session). The ring exposes no
  frame-sequence field, so we now report **nothing** rather than a fabricated zero.

  This is why byte `[11]` never needed the desaturation experiment: it is **motion**, not the
  vibration/alert flag hypothesised. The legacy *vibration* byte is real but lives in the **file
  record**, not the live frame — `MackeyStingray/o2r` `o2file.py` shows the 5-byte VLD record as
  `spo2, heartrate, oximetry_invalid, motion, vibration`. Do not cross-apply offsets between
  generations: the legacy `0xAA/0x55` live protocol has `[10]` = PI/signal-strength and `[11]` =
  finger-present, and gen-1 `RtWave` is a third layout again.

### 3a · AES-128 session encryption on branch `2D010001` (added 2026-09-02 — NOT on any ring we own)
Every ring in this project is branch **`2D010002`** and **never answers `0xFF`**, so everything above is
the whole story for our hardware. A ring on branch **`2D010001`** answers, and then speaks ciphertext:

- the `0xFF` reply is ~20 bytes; **cyclic-XOR it with MD5(`"lepucloud"`)** (`dec[i] = payload[i] ^
  MD5[i % 16]`) → `dec[0]` = type (**`0x01` = AES**) · `dec[1]` = key length (16) · `dec[4:20]` = the
  **AES-128 key**.
- from then on **every request and reply PAYLOAD is AES-128-ECB** (PKCS7 padding; identical to PKCS5 at a
  16-byte block — do not "fix" one to match the other). The `0xFF` command itself, the envelope and the
  CRC stay plaintext.
- ⚠️ **NEGOTIATION IS PER-CONNECT, NOT PAIRING-TIME (corrected 2026-09-06).** Vendor SDK sources show the
  `0xFF` AUTH is attempted on **every** connect under a ~1 s deadline, with encryption decided from that
  reply and a plaintext fallback when none arrives — so "pairing-time" below describes an observation,
  not the mechanism. Tepna sends AUTH per connect but does not yet read the reply; wiring that is a
  follow-up. Scope: OxyII family (O2Ring S / S8-AW / SF / SP; NOT the gen-1 O2Ring protocol).
- **A reply is not proof of encryption.** On one such ring, the same physical device answered ~20 bytes on
  the first connect and **16 bytes on later connects**, and those 16-byte sessions worked completely
  in plaintext — serial, firmware, file list, four file pulls. 16 B is exactly the length of the auth
  payload we send, so an *echo* is the likely reading — **inferred, not measured**. Key on *"too short to
  carry a key blob"*, never on *"a reply arrived"*: the latter rule was drafted here on 2026-09-02 and
  **falsified by the first real capture**, which it would have refused the connects that pulled every file.
- 🔴 **The key blob appears ONLY on the PAIRING connect, and that reproduces across two independent runs**
  (added 2026-09-03 from the preserved Discussion #180 logs — see *Sources*). Both the "Success!" log and
  the full-night log show the identical shape, in order:

  | connect | observed |
  |---|---|
  | 1st (pairing) | `session key negotiated (AES-128-ECB enabled)` → `device info … (encrypted=1)` → `paired:` → disconnect |
  | every later one | `OP_AUTH response too short (16 bytes, want >= 20)`, then `no OP_AUTH reply` → `(encrypted=0)` |

  Across both logs: **`encrypted=1` twice — both the pairing connect — and `encrypted=0` six times.**
  Note the later connects log **both** an over-short reply and then a no-reply, which reads as the client
  retrying rather than as two separate outcomes.

  **Practical consequence, and it is the one that matters for us:** a ring already paired to a host does
  not present a key blob, so a client connecting to it sees *too short* or *nothing* and proceeds in
  plaintext — which is why our BLE path would work against `2D010001` hardware today despite having no
  cipher. The AES negotiation is a **pairing-time** event, not a per-connection one.

  ⚠️ **This is a property of a client-ring PAIR, not of the ring alone.** The logs cannot separate "the
  ring only offers a key at pairing" from "the client only asks for one at pairing" — both produce this
  trace exactly. Do not design as though the ring is the actor until someone captures the wire. It is a
  reproducible observation with a mechanism that is still inferred.
- so the decision table is: **≥20 B and type/key_len understood → AES · no reply, or too short → plaintext
  legacy · ≥20 B but not understood → REFUSE and emit nothing.** The refusal is the floor and outlives any
  firmware revision; the cipher is the feature.

⚠️ **Evidence boundary, and it matters.** The protocol is confirmed **on hardware** — a third party ran an
independent implementation against a `2D010001` / firmware 1.13.1.0 ring on 2026-09-02 and got correct
pairing, serial, firmware string and session logging. **Our** implementation has never executed against
such a ring, because we own none. "Verified" here means the protocol, not our code. The public
implementation is also **not independent corroboration of the derivation** — it was written after our
analysis was posted, so it and our code are two expressions of one reading of the vendor SDK.

### 3b · The `0x04` body is ALSO a ~125 Hz PPG waveform (decoded 2026-07-18)
Every `0x04` reply carries **more than the 24-byte header** — the rest is the ring's raw plethysmograph.
This is why `oxyii.Reassembler` exists (the frames span many BLE notifications). Layout, decoded off 90
real frames (all matched; concatenated bodies gap-free, boundary jumps 0–8; header HR/SpO₂ cross-checked
against the paired ECG at 49 bpm) — see `oxyii.parse_ppg`:

| Bytes | Meaning |
|---|---|
| `[0:20]` | status header (§3 above, `parse_live`) — **the vendor's own split is `[0:20]`, not `[0:24]`** |
| `[20:24]` | **running sample OFFSET, `u32` LE** — added 2026-09-02. Not padding, and not zeros: the vendor parses `0x04` as `RtParam(payload[0:20])` + `RtWave(payload[20:])`, where the wave block is `{u32 offset, u16 size, samples}`. The public RE reference calls `[14..23]` "zeros padding"; the last four of those are this counter. **It is a second, independent dropped-sample check** alongside the `126 × frames − samples` identity below — and unlike that identity it works on a single frame pair. ⚠️ **This row said *"Not yet read by `oxyii.parse_ppg`"* for one commit (#2124) and that was WRONG:** `oxyii.ppg_stream_offset` has read `[20:24]` since 2026-08-05, `capture.py:3624` calls it, `writers.py` records it, and `test_oxyii.py` pins it four ways — including that `0` is a reading and absence is `None`. Our code had the field, cited the vendor's `RtWave.offset` by name, and argued why it earns a column, all before this harvest. The false claim came from reading an external report's *"not in our brief"* as *"not in our code"* without grepping. |
| `[24:26]` | sample count `N` — **`u16` LE** (PR #212). Frames seen so far carry `[25] = 0`, so an earlier `u8` read at `[24]` agreed by accident; it breaks silently above 255 samples/frame. `len(payload) == 24 + 2 + N` holds on every frame. ✓ agrees with the vendor's `size` field. |
| `[26:26+N]` | `N` **unsigned 8-bit** optical samples, **single channel** |

- **Single channel, not interleaved LEDs** — even/odd samples are near-identical.
- **`N` is EXACTLY 126, and that is a LOCK** — measured 2026-08-03 over 90 captured sessions: median
  125.997 samples per status frame, 0.003 off the integer (`O2RING-FRAME-SAMPLE-LOCK-2026-08-03-BRIEF`).
  Two consequences. **(1) The two streams are ONE clock** — status frames and PPG samples are counted off
  a single oscillator at a fixed ratio, so comparing their rates measures a hardware constant. A second
  stream is *not* a second clock; no ppm, absolute rate or independent timebase can be recovered that way.
  **(2) Sample loss becomes COUNTABLE rather than inferred** — `126 × frames − samples` is an exact count
  of dropped samples with no rate assumption, where `O2PPG_GAP_MIN_S` infers loss from arrival timing.
  Confirmed independently by the host column's re-anchor cadence, which falls every 126 samples = 1.00 s.
- **Rate: 125.738 Hz measured**, not the ~100 Hz the upstream reference states, and not the round 125.0
  first guessed (which was 0.59 % low ⇒ ~212 s of divergence over a 10 h night between the phone-timestamp
  column and the synthesized relative-ms column). Calibrated over 12 sessions / 5.8 h / 2 616 483 samples,
  per-session spread 125.59–125.88 Hz. Short-window swings (~84–147 Hz) are BLE delivery jitter, not ADC
  drift. Overridable per unit via `o2ring.ppg_fs` (`settings_schema.py`, range 100–200).
> ### 🔴 CORRECTION 2026-10-04 — `156` IS THE RING'S OWN BEAT MARKER, NOT A MISSING-SAMPLE SENTINEL
>
> §156 below is kept as written, with this banner as the correction, per the house rule against
> rewriting a record in place. What it got right is the detection rule (in-band, isolation not value);
> what it got wrong is the SEMANTICS, and the wrong semantics is what made a consumer treat a detected
> BEAT as absent data.
>
> **Settled by the device's own flag, not by inference.** Wren, 2026-10-04: across three nights,
> **304/304 PLETHA `156`s carry `beat=1`, and every `beat=1` sits on a `156`** — a 2×2 with both
> off-diagonals empty. Rate 48–53/min against a pulse rate of 48–60. Cross-stream alignment to
> `_PPG.txt` was tried FIRST and is **not identifiable**: PLETHA is a separately beat-marked waveform
> with its own `156`s and no device clock, so it is not a subsequence of the PPG stream. The flag
> decides it; the alignment could not have.
>
> **Corroborating, from the PPG stream itself** (`ppgdex-dsp.js`, measured): 20,274 `156` rows a night,
> **99 %** isolated from the local trend, at 48–53/min; the isolated subset's median interval is 1152 ms
> = 52.1 bpm with 97.7 % of intervals inside 0.5–2× the median — a beat train, not a dropout pattern.
> `capture.py`'s reading (a beat marker) was right and this section's was wrong.
>
> **Consequences, and the first is a bug this section caused.** A consumer that treats `156` as a gap
> punches ~7 % of holes into valid signal and, worse, discards a free same-device fiducial: the rows are
> now published as POSITIONS (`markO2BeatMarkers` → `beatMarkerSec`) and PpgDex reports agreement
> between its own detected feet and the device's beats (`validateBeats`, export field `deviceBeats`,
> oracle `tools/oracle-ppg-device-beats.mjs`).
>
> ⚠️ **The marker records the firmware's DETECTION instant, so it carries a fixed lag** — ~184–200 ms
> after our own foot, MAD 8 ms = one ADC sample at the 125.000 Hz crystal. That lag is a DEVICE
> PROPERTY: sound for intervals (PPI/HRV) and for detector-timing VARIABILITY, **never for absolute
> PAT**, and never to be read as disagreement. And it is the SAME sensor and SAME stream — a second
> ESTIMATOR, not a second sensor (`R5-HR-TRIPLET-REFERENCE` §4, standing), so it is not a fourth corner
> for the σ work.
>
> The name `O2_PPG_INVALID` is retired; `markO2Sentinels` survives as a back-compat alias only.

- **`156` (0x9C) is `PPG_INVALID` — the device's MISSING-SAMPLE SENTINEL, not noise** (PR #212; an earlier
  revision of this section wrongly called it a scattered spike *"not a fixed marker"*). ⚠️ **The
  SEMANTICS here are superseded — see the 2026-10-04 banner above; `156` is a detected beat.** The vendor
  interpolates it away; **we return it raw and named**, because fabricating a measurement over known-missing
  data is worse. A consumer must treat a sentinel as a **gap**, never median-fill it. No on-box DSP
  (HEALTH-BOX-VISION §4).
  - **It is IN-BAND** — 156 is a legal signal value, so it cannot be rejected on value alone. Measured on
    the 90 s probe: 156 occurs **61×** while every neighbouring value (152–160) occurs **2–10×** (~8×
    over-represented). Two independent estimates agree — excess-over-neighbours ⇒ ~55 sentinels;
    isolation test (|156 − mean of 4 neighbours| > 25) ⇒ **57 isolated vs 4 fitting the local trend**.
    So **~93 % sentinel, ~7 % legitimate**. Reject on `value === 156` **AND** isolation; a trend-consistent
    156 is real data.
  - With sentinels excluded, genuine impulsive noise is **0.04 %** of samples (mean step 0.82 LSB) — i.e.
    there is **no spike problem**, and no despiker is warranted.
- **The stream is INVERTED relative to the vendor's display** — their transform is `127 − sample`, so
  systolic peaks are **minima** in our raw bytes (PR #212). Consumers that assume peaks-are-maxima must
  orient first (PpgDex's `orient()` infers polarity from derivative skewness and handles this — verified).
  Inversion does not change any dispersion statistic (SD is identical either way).
- **Clock Contract:** samples are back-timed from the frame's **host arrival** across the fs grid. The ring's
  RTC free-runs (§9, ~+151 s) and must **never** stamp the waveform. A dropped frame is a gap, never
  fabricated samples.
- **Validated on ONE unit** (`S8-AW 2100`, Random-Static MAC). Treat the rate as unit-specific until a
  second ring is measured.

⚠️ The waveform exists **only in live BLE traffic** — the onboard `.dat` (§5) is 1 Hz only, no waveform.

### 3c · The opcode map — 33 commands, we implement 13 (added 2026-09-02)
Two families share the envelope: a real-time family `0x00–0x14` and a device/file family `0xE0–0xFF`.
Ticks are what `oxyii.py` implements today.

| cmd | name | ours | note |
|---|---|---|---|
| `0x00` / `0x01` | GET_CONFIG / SET_CONFIG | ✅ | ranges in §6 |
| `0x02` | **RT_PARAM** (polled) | ❌ | **≥ 80-byte reply carries ON-DEVICE SLEEP STAGING** — see below |
| `0x03` | RT_WAVE | ❌ | the wave half alone |
| `0x04` | **RT_DATA** = param + wave | ✅ `OP_LIVE` | §3 / §3b |
| `0x05` | **RT_PPG** | ✅ `OP_RT_PPG` | request payload `{0x07, 0x01}` — matches ours exactly |
| `0x06`–`0x09` | **stored raw-PPG file family** — list / start / data / end | ❌ | ⚠️ **NOT duplicates of `0xF1`–`0xF4` (corrected 2026-09-06).** Vendor SDK sources show a distinct family for the stored raw-PPG files: `0x06` list · `0x07` start (16-byte name + `u32 0`) · `0x08` data (`u32` offset) · `0x09` end. The file **type selects the family**; it is not a field on the wire |
| `0x10` | **AUTO_RT_SWITCH** | ⚠️ `OP_SETUP` | corrected 2026-09-06: we send **`0x08` = `RT_PUSH_ACC`** when `acc` is in the device's streams, and `0x00` (disable all four) otherwise — `capture.py` `_push` |
| `0x11`–`0x13` | auto RT_PARAM / RT_WAVE / RT_PPG | ❌ | the pushed counterparts of `0x02`/`0x03`/`0x05` |
| `0x14` | **AUTO_RT_ACC** | ✅ | 3-axis accelerometer, `{u16 size, then 6 B/sample: i16 x, y, z}` — **in production since 2026-09-03**, written to `_ACCRAW.txt` (corrected 2026-09-06; this row read ❌) |
| `0xC0` | SET_UTC_TIME (8 B) | ✅ | byte `[7]` decoded — §9 |
| `0xEC` | SET_UTC_TIME (7 B) | ❌ | same but no timezone byte |
| `0xE0` | ECHO | ❌ | a liveness probe we do not use |
| `0xE1` | GET_INFO | ✅ | layout corrected — see below |
| `0xE2` | RESET (soft) | ❌ | |
| `0xE3` · `0xEE` · `0xEA` | FACTORY_RESET · FACTORY_RESET_ALL · BURN_FACTORY_INFO | ❌ | **destructive — do not probe** |
| `0xE4` | GET_BATTERY | ✅ | reply `{state, percent, u16 LE millivolts}`; state `0` none · `1` charging · `2` complete · `3` low |
| `0xE5` · `0xE6` · `0xE7` | *unnamed* | ❌ | request builders exist with no response handler and no name |
| `0xF1`–`0xF4` | LIST / START / DATA / END | ✅ | §4 |
| `0xF5` | *unnamed* — 16-B name + u32 + u32 | ❌ | shape suggests a resumable read-start (**inferred**) |
| `0xF6` · `0xF7` | *unnamed* | ❌ | |
| `0xF8` | **DELETE_FILE** | ❌ | |
| `0xFF` | AUTH | ✅ | §3 / §3a |

**How the 13 are actually implemented — and the gap the table exposes** (added 2026-09-02):

| cmd | builder | reply parser | note |
|---|---|---|---|
| `0xFF` | `auth_frame` → `auth_payload` | — | no reply on `2D010002` |
| `0x10` | `setup_frame` (hardcoded `b"\x00"`) | **none** | ack ignored |
| `0x04` | `live_frame` | `parse_live` · `parse_ppg` · `ppg_sample_count` · `ppg_stream_offset` | the fully-parsed one |
| `0x05` | `rt_ppg_frame` | `parse_rt_ppg` | signed 24-bit channels |
| `0xC0` | `set_time_frame` | **none** | ack ignored |
| `0xF1` | `file_list_frame` | `parse_file_list` | |
| `0xF2` | `file_start_frame` | **none** | size read inline in `pull_session` |
| `0xF3` | `file_data_frame` | — | raw chunk |
| `0xF4` | `file_end_frame` | **none** | ack ignored |
| `0x00` | `config_frame` | `parse_config` | |
| `0x01` | `set_config_frame` | **none** | ack ignored |
| `0xE1` | `info_frame` | `parse_get_info` | returns `branchCode` as `"firmware"` (R18) |
| `0xE4` | `battery_frame` | `parse_battery` | |

🔴 **Five of the thirteen have no reply parser at all, and every one of them is ack-only** — `0x10`,
`0xC0`, `0xF2`, `0xF4`, `0x01`. We send the command and never look at the answer, which is exactly where
the vendor puts success/failure (`pkgType == 1`, §2). **A rejected `SET_CONFIG` or a rejected
`SET_UTC_TIME` is currently indistinguishable from an accepted one** — so a ring running on a wrong clock
would look identical to one that took the update. Logged as R21.

**The ring computes sleep staging on-device, and `0x04` structurally cannot deliver it.** A `RT_PARAM`
reply of ≥ 80 bytes carries `startTimestamp`/`endTimestamp` (u32 each), `awakeDuration`, `deepDuration`,
`lightDuration`, `totalDuration` (u32 each), `wakeCount`, a "quiet" value, and `sleepState`
(`0` awake · `1` light · `2` deep). Because `0x04` hands its parser only `payload[0:20]` (§3b), these are
reachable **only by polling `0x02` directly** — which we have never done. Worth knowing before anyone
builds staging from our own features: the device already ships an opinion, and it is free to ask for.

**`GET_INFO` `0xE1` — the field we call "firmware" is the vendor's `branchCode`.** `payload[9:17]`, the
8 ASCII characters `2D010002`, is a **branch code**; the firmware *version* is a separate dotted string
built from bytes `[4].[3].[2].[1]`, with `hwV = [0]` and a bootloader version from `[8]..[5]`. The two
coexist — the ring in §3a is branch `2D010001` **and** firmware `1.13.1.0`. `oxyii.parse_get_info`
returns the branch code under the key `"firmware"` and does not expose the real version at all, so a log
line reading `firmware 2D010002` cannot be compared against a vendor-reported version string. Also in
that reply and unread by us: `fileV = [17]`, `deviceType = u16LE([20:22])`, `protocolV = "[22].[23]"`,
`protocolMaxLen = u16LE([31:33])`, and a 6-byte clock at `[24:30]` (u16 LE year, then month, day, hour,
minute, second). The public RE reference's map of this reply is wrong in five places, including calling
`[9:17]` the firmware version — **do not import it.**

## 4 · Stored-session file download (the `.dat`) — §3-derived, hardware-verified
The ring records **every wearing period to onboard flash** (its backstop). Four opcodes, same envelope:

| Opcode | Name | Payload | Reply |
|--------|------|---------|-------|
| `0xF1` | LIST  | empty | count byte + N×16-byte slots: `YYYYMMDDhhmmss` (14 ASCII) + 2 zero pad |
| `0xF2` | START | 20 B: 14-B ASCII ts + 2 zero + **4-B LE file-type** | 4-B LE file **size** + metadata |
| `0xF3` | DATA  | 4-B LE **offset** | ≤ 512 B chunk (loop, offset += len, until size) |
| `0xF4` | END   | empty | ack — **required** before opening another file |

**Verified on hardware:** `file-type = 0` works.

⚠️ **CORRECTED 2026-07-18 — the "needs ATT MTU ≥ 517" claim above was WRONG and cost a long
misdiagnosis.** The real negotiated MTU on this host is **247**, and transfers work perfectly at 247
(an 8 h / 86 506 B session pulled clean). Two separate mistakes produced the myth: (a) `pull_session.py`
printed `mtu_size` immediately after connect, but on BlueZ bleak returns a **placeholder 23** until a
characteristic is acquired — so it *always* logged `MTU=23 ⚠ <517`, regardless of reality; (b) the actual
failure was a **timeout**, not MTU. `_wait()` allowed 6 s while the ring takes **~4.1 s** to answer
`FILE_LIST` (measured), so any radio contention tipped it over and produced a bare `TimeoutError()` that
read like a dead device. Timeout is now 20 s and the MTU is acquired before it is reported. **Do not
re-introduce an MTU≥517 precondition.**

## 5 · On-flash file format ("Format A")
```
[Header  10 B:  01 03 00 00 00 00 00 00 04 00 ]
[Samples  3 B × N, one per SECOND:  SpO₂(0–100)  HR(bpm)  status ]
[Trailer 48 B at file_end−48:  averages · desat counts · "O₂ Score ×10" at offset 42 ]
```
So `N = (filesize − 10 − 48) / 3` seconds. A 10-h night ≈ 36 000 samples ≈ 108 KB.

**Header and trailer fully mapped, and re-verified on our own 30 stored `.dat` files (2026-09-02).**
Header: `[0]` fileVersion · `[1]` fileType · **`[8:10]` u16 LE `deviceModel`** — all 30 of our files carry
the identical header `01 03 00 00 00 00 00 00 04 00`, i.e. deviceModel = 4. The public RE reference reads
those two bytes as *"the sample interval, possibly tenths-of-a-second"*; **the interval is in the
trailer**, and ours reads 1 s on every file. Trailer, at `T = filesize − 48`:

| offset | size | field | |
|---|---|---|---|
| `T+0` | u32 | `checkSum` | |
| `T+4` | u32 | `magic` | the `48 12 5a da` anchor `oxyii` already keys on |
| `T+8` | u32 | **`startTime`** | epoch seconds — see §9, this is the important one |
| `T+12` | u32 | `size` | sample count — **matches `(len−58)/3` on 30/30 of our files** |
| `T+16` | u8 | `interval` | seconds per sample (1 on all 30); `recordingTime = size × interval` |
| `T+17` · `T+18` | u8 | `channelType` · `channelBytes` | pairing **inferred** from read order |
| `T+32` | u16 | **`asleepTime`** | the RE reference marks this "reserved (zero)" |
| `T+34` · `T+35` | u8 | `avgSpo2` · `minSpo2` | |
| `T+36` · `T+37` | u8 | `dropsTimes3Percent` · `dropsTimes4Percent` | |
| `T+38` | u8 | **`percentLessThan90`** | also marked "reserved" upstream |
| `T+39` | u16 | `durationTime90Percent` | |
| `T+41` | u8 | `dropsTimes90Percent` | |
| `T+42` | u8 | `o2Score` | ✓ as this brief already had it |
| `T+43` | u32 | **`stepCounter`** | also marked "reserved" upstream |
| `T+47` | u8 | `avgHr` | |

🔴 **The third sample byte is NOT an opaque "status", and "nonzero ⇒ suspect" is wrong.** It is
`motion = ([2] & 0x3F) × 2`, plus `bit6` = HR-alarm and `bit7` = SpO₂-alarm. Measured across one of our
files (25 243 samples): nonzero in **317** of them (1.3 %), **bit6 and bit7 zero throughout**, and
`max((b & 0x3F) × 2) = 94`. So the 1.3 % is ordinary movement on good samples — discarding them as
suspect would throw away valid data. ⚠️ Note the **×2 scaling**, which the live `[11]` motion does not
have: do not compare stored and live motion without it.

⚠️ **10 h is a HARD CAP, not just a typical night (established 2026-07-18).** The ring stops a session at
**36 000 samples / 108 058 B** and does not roll over. This is not academic: when the capture-host slept
04:44→08:20, the onboard `.dat` recovered 2.48 h of the 3.6 h gap and the remaining **1.12 h simply did
not exist** — the session had hit the cap at 07:13. So the ring is a backstop for gaps **up to 10 h from
the session start**, not an unconditional one. A session shorter than the cap is unaffected (a 2026-07-18
07:16→15:16 wearing pulled complete at 8.00 h / 28 816 samples, 100 % valid). `pull_session.py`
saves the raw bytes verbatim as `Wellue_O2Ring-S_<ts>_STORED.dat` + a `.meta.json` sanity record
(bytes, header, format_a flag, sample count, trailer). Header `01 03…` confirms Format A on decode.

## 6 · Operational quirks (the ones that cost hours — READ before automating)
⚠️ **CORRECTED 2026-09-06 — the advertising claim below is wrong and the harvest design rests on the
corrected line.** Measured externally: the ring **advertises the same on and off finger**, and simply
**powers off ~120 s after doff**; once powered off the **button is dead**, so nothing can wake it. The
harvest window is therefore that ~120 s, not a wear state. Scope: OxyII family (O2Ring S / S8-AW / SF / SP; NOT the gen-1 O2Ring protocol).

- ~~**Advertises ONLY when worn (finger-in).**~~ NOT while idle, NOT on the USB charger, NOT just after
  removal. To connect for a download you must physically **wear it**.
  ⚠️ **This may be an artefact of how we scan, and there is a one-command test we have never run.**
  The public RE reference reports **two advertising modes on this device class**: a recording mode
  advertising as `T8520_<last4>` with manufacturer ID **`0x036F`** and a stripped GATT layout where the
  OxyII service is not reliably discoverable, and a sync mode advertising as **`S8-AW`** with manufacturer
  ID **`0xF34E`** — and it reports that *pressing the button* is enough to wake it, no wearing required.
  We resolve **by name**, so a ring advertising under the other name in the other mode would be invisible
  to us and read as "not advertising". **Test: press the button and scan for manufacturer ID `0xF34E`.**
  Until someone runs it, treat the rule above as *our observed behaviour with our scanner*, not as a
  property of the device. *(The instrument for that test exists as of 2026-09-05 —
  `capture-host/probe_ring_adv.py`, which records every sighting's raw manufacturer/service payload
  against an operator label and tags the two ids above as hypotheses; the runbook is in
  `O2RING-AUTONOMOUS-HARVEST-2026-08-26-BRIEF.md`'s preamble. Still unrun.)*
- **BUT an ESTABLISHED link SURVIVES removal — that is the download window (2026-07-18).** On taking the
  ring off, `contact` goes to "no finger" and `worn=False`, yet the BLE connection stays up (the ring keeps
  showing its Bluetooth symbol). Since the session is finalised on removal, the moment right after taking
  it off is the *ideal* time to pull: the just-ended session is complete AND still reachable. Verified by
  pulling the 07:16→15:16 session seconds after removal. Wait too long and it powers down, and then you
  must wear it again to re-advertise.
- **It never PUSHES.** There is no auto-upload: the ring only serves files when a client asks. What the
  ViHealth app does "on removal" is the phone pulling. Any automation must poll deliberately.
- **The phone ViHealth app auto-grabs the single BLE link.** A BLE peripheral holds ONE connection — if
  the phone/app has it, nothing else can connect. **Close the app** (or phone Bluetooth off) to let the
  box connect.
- **One link, period** — the capture daemon and the puller can't both hold the ring; stop the daemon
  (`fuser -k 8760/tcp`) before `pull_session.py`.
- **Short advertising burst** — the ring advertises briefly then sleeps; a fixed-timeout `discover()`
  finds it but misses the connect window. Use an **early-exit scan**
  (`BleakScanner.find_device_by_filter`) that connects on first sight (`pull_session.py`).
- **`_HR.txt`/onboard-HR is not exposed the same way** — the honest HR is in the live 0x04 header and the
  stored `.dat`, both above.

## 7 · Capabilities summary
- **Live:** SpO₂, pulse, motion, battery, finger-contact, ~1 Hz. Feeds the daemon's ViHealth-CSV writer
  (`Spo2CsvWriter`) that OxyDex already parses — no new parser branch.
- **Onboard download:** full recorded sessions (SpO₂ + HR @1 Hz + status + a session O₂-score trailer),
  pulled without the phone. This is the same record the vendor app produces.
- **Not available on this unit:** **PPI** (peak-interval) — the live 0x04 header has no reliable IBI, and
  there is no separate PPI stream (cf. the Verity's dead PPI in `CAPTURE-HOST-FOLLOWUPS-II §V3`). Beat
  intervals, if wanted, come from a raw-PPG device, not this ring.

## 8 · Hardware validation (2026-07-17)
- Pulled **4 stored sessions**, incl. a **10 h night**: mean SpO₂ **96.3 %**, HR **50**, min SpO₂ 86 %,
  O₂-score **9.2/10**, 35 955/36 000 valid — a clean, plausible nocturnal-oximetry record.
- **Stored `.dat` vs the daemon's live SpO₂ CSV**, ~6.2 h overlap: **SpO₂ MAE 0.76 %** (bias +0.01 %,
  85 % within ±1 %), **HR MAE 2.42 bpm** (bias +0.08). The live `oxyii` capture faithfully reproduces the
  ring's own recording — validating both the live decode and the file decode against each other.

## 9 · Clock Contract implication (⚠️ carry this forward)
The comparison's best alignment needed a **+151 s (~2.5 min) shift**: the ring's **onboard clock is not
NTP-synced** and drifts from the host. Consequences under CLAUDE.md §🔒:
- The **live** path stamps with the **host's NTP wall clock** (`_now()`, monotonic-anchored) — correct
  and Clock-Contract-compliant.
- The **stored `.dat`** timestamps are on the **ring's own unsynced clock** → they need a per-download
  **offset correction** (estimated by aligning against a same-window NTP-stamped signal) before the `.dat`
  can be fused with ECG/PPG/etc. Treat onboard-`.dat` time as *approximate* until corrected.

### 9a · `SET_UTC_TIME` byte `[7]` is a timezone, and the stored epoch is FLOATING (measured 2026-09-02)
The 8th byte of the `0xC0` payload — which `oxyii.set_time_frame` hardcodes as `0xCE` and this brief
called *"the vendor tail byte"*, while the public RE reference calls it *"unknown … treat as unused"* —
is the **timezone offset in tenths of an hour, signed**. `0xCE` = −50 = **UTC−5**. That is US Eastern
*standard* time; this capture-host runs `America/New_York`, so the constant is right in winter, one hour
out in summer, and wrong for anyone else. It is hardcoded rather than derived from the host.

🟢 **But it does not corrupt our stored timestamps, and that is measured rather than assumed.** Across
six stored `.dat` files, the trailer's `startTime` (u32 at `T+8`), read as **UTC**, equals the filename's
local wall-clock stamp **exactly — +0.00 h on all six**. If the ring applied the offset we send, the
delta would be ±5 h. So:

> **`startTime` is a floating wall-clock epoch — local civil time encoded as if it were UTC — which is
> precisely the Clock Contract's canonical `tMs` form (CLAUDE.md §🔒.1), in seconds.**

Read it with `getUTC*` / `datetime.utcfromtimestamp` and do **not** apply a timezone. The vendor SDK's
`startTime` handling adds `getTimeZoneOffset()` on **read**, in the phone app — that is the app
converting a floating stamp to a real instant using the phone's zone, not the ring writing one. The drift
correction above still applies; what changes is that there is no zone conversion to get wrong on top of
it. This also explains a puzzle in the public reference, which reads `T+10..11` as *"a u16 counter that
increments occasionally — once across twenty-two hours"*: those are the **high two bytes of the u32
epoch**, and the high half of a Unix-second counter ticks once every ~18.2 h.

## Sources, and what each one is good for (added 2026-09-02)
Everything above marked *measured* is ours — our captures, our corpus, our fits. Where a fact came from
outside, it came from one of two places, and they are not interchangeable:

- **`nglessner/o2ring-s-protocol`** (MIT, cited in §1 since 2026-07-17) — an independent
  reverse-engineering reference with a working Python implementation, verified on hardware. Good on
  observed behaviour and the file-transfer flow. ⚠️ **Its `GET_INFO` map is wrong in five places** (§3c),
  it calls `0x05` "history?" and `0x10` "purpose unknown", and it reads the trailer epoch's high bytes as
  a mystery counter (§9a). Take its observations; check its interpretations.
- **The Discussion #180 logs, PRESERVED LOCALLY** at
  the `…-discussion-180/` attachment folder under the corpus `uploads/` root (the directory keeps
its on-disk name, which still carries the project's; renaming it is the owner's call) (five attachments + a README, saved
  2026-09-03 because the thread is closed and GitHub user-attachments is not a durable store). These are
  the only hardware evidence anyone has for branch `2D010001`, and they are third-party and public.
  ⚠️ **They contain NO raw `0xFF` exchange and no key blob** — checked, not assumed: they are ESP-IDF
  *console* lines, and every hex dump in them (352 and 512 lines) belongs to `as11_ble`, the CPAP. So any
  fixture encoding the key-blob layout remains **SDK-derived**, and must keep saying so even once real
  bytes exist, with the capture noted beside it.
- **The vendor's own SDK**, shipped as a compiled library in `viatom-develop/LepuDemo` (**no licence
  declared**), plus that repo's README and sample activity. This is where the opcode names, byte `[14]`,
  the trailer field names and the timezone byte come from. What is recorded here is **protocol facts** —
  offsets, bit masks, opcode numbers, field names, arithmetic — needed to interoperate with hardware we
  own. **No vendor code, structure or source text is reproduced here or in `capture-host/`,** and none
  should be: re-implement the layout, as `oxyii.py` already does for the fields we knew first.

**Where the two disagree, prefer whichever we have re-measured** — several claims above were confirmed
against our own 30 stored files and 6 trailer timestamps precisely so that this brief does not rest on
either upstream alone.

## Related
- [`CAPTURE-HOST-FOLLOWUPS-II-2026-07-16-BRIEF.md`](CAPTURE-HOST-FOLLOWUPS-II-2026-07-16-BRIEF.md) — the capture bring-up (O2Ring OxyII live path landed there).
- [`CAPTURE-HOST-2026-06-29-BRIEF.md`](CAPTURE-HOST-2026-06-29-BRIEF.md) — the Health Box / capture architecture.
- [`POLAR-SDK-CAPTURE-2026-07-07-BRIEF.md`](POLAR-SDK-CAPTURE-2026-07-07-BRIEF.md) — the sibling reverse-engineering note (Polar PMD).
