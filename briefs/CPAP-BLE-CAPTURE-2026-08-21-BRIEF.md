<!-- Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0 -->
**Status:** DONE — 2026-12-16 (**RE-SCOPED AND CLOSED 2026-12-16 (Heron, tree + box read-only): the operator-probe item is met by two tools that ship, not by a file named `cpap_ble_pull.py`. The clause under that item holds the evidence.**) · Previously: IN-PROGRESS (**re-opened 2026-09-25, Magpie triage — the DONE stamp did not hold.** Done-when item: *“`cpap_ble_pull.py` delivered as an operator probe”*. `capture-host/cpap_ble_pull.py` is absent from `origin/main`, and `git log --all --diff-filter=A` finds it was **never committed on any branch** — so the item was not delivered-then-removed, it was never delivered. Unlike the other DONE briefs re-checked in the same pass, no clause of this header ever re-scoped or ruled out the item, so CLAUDE.md §📌c's “never stamp DONE on unverified work” applies with nothing to set against it. **The rest of the brief stands**: `as11_link.py` and `as11_pull.py` are on main and their boxes are ticked; only the operator-probe item is outstanding. **Next step:** deliver the probe, or re-scope the item in place with a dated clause and flip back. Found by the cloud DONE-brief re-verification, `audits/DONE-BRIEFS-REVERIFY-2026-09-25.md`) — 2026-08-25 — 2026-08-21 · ⚠️ **API-LANE TRIAGE 2026-11-04 — RE-VERIFIED BY MAGPIE, NOT TAKEN ON ITS WORD.** The managed-agent lane read this brief at `4ca6b91cc` and reported eight acceptance items: four met, two open, two blocked. I re-ran the cited check behind every MET item in my own tree and **every one reproduces** (four capture-host pytest selections). An empty `-k` or `--group=` filter exits 0. So I read the collected count and the plan line, never the exit code, and none of them collected nothing. **The OPEN and BLOCKED verdicts stay the lane's self-report, unverified here.** The remainder the lane reports is four items, which its own batch file lists. · ⚠️ **EXECUTION 2026-12-11 (Heron):** the fake-AS11 box ticks — its fifth clause holds, and three tests pin a frame the cipher cannot decrypt. The unit also refused an impossible length prefix in `as11_cipher.unseal`, which clamped the slice before. The operator-probe item stays open. · **Created:** 2026-08-21 · **Follows:** `RESMED-AS11-PROTOCOL-REFERENCE-2026-08-21-BRIEF.md`

# CPAP capture over BLE — pull therapy data onto the box's stratum-1 clock

**One line:** the box already pairs with the AS11 over BLE, already carries the BLE radios, and is a
**LAN stratum-1 time server** — strictly better than any external NTP bridge. This makes CPAP a
first-class, correctly-clocked BLE signal captured *on the box beside the wearables*, retiring the
ez-Share SD harvest and the RTC-drift problem for every future night. The device clock cannot be *set*
(`SetDateTime` is permission-gated off BLE — see the protocol reference §5), so the box stamps the pulled
data with its own clock and records the device's measured drift alongside.

## Why this, and why now

- **Protocol-permitted, cited.** The AS11 permission table (protocol reference §3) puts `StartSpool` /
  `PullSpoolFragments`, `StartStream`, `SubscribeEvent`, and `GetDateTime` on **`application`** access,
  which includes the encrypted BLE channel `0x0396/0x0397`. Reading therapy data over BLE is allowed.
- **Pairing is proven** on the real device (SRP-6a M2 verified), and the credentials reconnect
  passwordlessly (`RequestSession` → `CheckSessionIntegrity`).
- **The clock is better here.** The reference implementation stamps with plain NTP on an ESP32; the box is stratum-1 and
  runs the fusion pipeline. Same job, better clock, no extra hardware.
- **It closes the drift problem at the source.** A night captured this way never carries the drifted RTC
  in its timestamps — the box's clock is the timeline, and `GetDateTime` records the offset for the record.

## Architecture — pure core in-repo, device runner as an operator probe

The BLE I/O cannot be unit-tested without the device, and capture-host enforces a 100 % coverage floor.
So the split is deliberate:

1. **`capture-host/as11_link.py` — the link layer (PURE, no BLE, no crypto dependency).** FIG framing,
   SRP-6a pairing math, session-key/proof derivation, and the RPC request builders. Uses only the standard
   library (hashlib/hmac/struct/zlib). Written FROM the published spec (protocol reference), clean-room,
   Apache-2.0 — **not** derived from the GPL reference implementation. Fully pytest-covered.
2. **`capture-host/as11_pull.py` — the pull orchestration (PURE, injected transport AND injected cipher).**
   `establish` (the four-step reconnect handshake, plaintext) and `pull_spool` (StartSpool →
   PullSpoolFragments loop, fragment reassembly by `seq`, Base64 decode, continuation via
   `nextSpoolAddress`, terminal-status handling) take injected async `write`/`recv_frame` callables **and a
   `seal`/`unseal` cipher pair** — so the whole state machine is testable against a fake device replaying
   canned frames, with an identity cipher, using the standard library alone. No bleak here. Fully
   pytest-covered.
3. **`cpap_ble_pull.py` — the device runner (operator probe, NOT committed / not gated).** Wires real
   bleak I/O (scan on a free adapter, connect, the encrypted send/recv) **and the real AES-256-CBC cipher**
   (length-prefixed zero-pad; `cryptography` is present on the box beside bleak) into the pure core, calls
   `GetDateTime` (record drift vs the box clock), pulls the Summary spool, and writes a stratum-1-stamped
   output. Run by the operator against the real CPAP — same home as `pair_as11.py` / `getdatetime_as11.py`
   on `/srv/tepna/probe`.

**Why the cipher is injected, not in the gated module.** AES-256-CBC is the one primitive the link needs
that is not in the Python standard library, and `cryptography` is neither installed nor a declared
capture-host dependency. Rather than add a heavyweight dependency to a gated package for a single wire
format, the cipher is dependency-injected: the pure core carries the whole protocol state machine (framing,
handshake, spool loop) with zero third-party imports and 100 % coverage, and the operator probe — which
already imports bleak and `cryptography` — binds the session key to a real `seal`/`unseal` and passes them
in. The wire cipher is validated LIVE by the probe's first encrypted `Get` (a successful `json.loads` of
the decrypted result proves every AES constant), which is the only place it can be validated without the
device anyway.

**Read-only by construction.** The link + pull layers build only read RPCs (GetDateTime, StartSpool,
PullSpoolFragments, SubscribeEvent). No state/therapy-changing method (`Set`, `SetDateTime`, `EraseData`,
`ResetDevice`, `EnterTherapy`, OTA…) is implemented anywhere; adding one must be a deliberate, separate act.

## Done when (this increment = the pull core)

- [x] `as11_link.py` + `as11_pull.py` land with 100 % statement+branch coverage (`capture-host/check.sh`).
      ✅ **met, re-read 2026-12-04 (Crane, BS-1)** — both files are on main (#1628) and `check.sh` runs pytest with
      `--cov --cov-branch --cov-fail-under=100` over the whole of `capture-host`, so a file below the floor reds the gate.
- [x] The pull state machine is exercised against a fake AS11 replaying canned encrypted frames: a
      multi-fragment spool reassembles in `seq` order; a `SPOOL_COMPLETE_MORE_DATA_PENDING` round
      continues from `nextSpoolAddress`; `SPOOL_COMPLETE_NO_MORE_DATA` terminates; an `ERROR_DATA_UNAVAILABLE`
      and a decrypt failure surface as errors, never as silent empty output.
      ⚠️ **Four of five clauses hold; the box stays open (Crane, BS-1, 2026-12-04).** `test_as11_pull.py` pins multi-fragment
      reassembly by `seq` (`test_round_reassembles_multiple_fragments_by_seq`), a pending round that reports `nextSpoolAddress`
      (`test_round_more_pending_reports_next_address`), the terminal round, and `ERROR_DATA_UNAVAILABLE`
      (`test_round_raises_on_data_unavailable`). I found no test that feeds a frame the cipher cannot decrypt and asserts an
      error, only `test_read_json_encrypted_without_cipher_is_an_error`, which covers an absent cipher. Pin the corrupt-frame
      case, then tick.
      ✅ **met 2026-12-11 (Heron) — the fifth clause holds.** `test_as11_cipher.py` pins the real cipher three ways:
      `test_unseal_refuses_a_length_prefix_wider_than_the_plaintext`, `test_unseal_refuses_a_frame_truncated_to_its_IV`
      and `test_a_TAMPERED_frame_surfaces_an_error_through_as11_pull_and_yields_NO_batch`.
      `test_as11_pull.py::test_read_json_PROPAGATES_a_cipher_that_cannot_decrypt_the_frame` holds this layer's own duty.
      Every tamper raises a `ValueError` subclass, and no batch reaches the consumer. The unit also closed the hole those
      tests found: `unseal` trusted the length prefix. An impossible claim clamped the slice, so a block-aligned frame read
      as authentic.
- [x] SRP round-trip proven against a simulated device (M1/M2/K agree), matching the live pairing.
      ✅ **met, re-read 2026-12-04 (Crane, BS-1)** — `test_as11_link.py::test_srp_client_and_device_agree_on_key_and_proofs`
      and `test_as11_pair.py::test_pair_agrees_with_the_device_on_k_and_stores_its_client_id` hold it, and
      `test_a_device_that_fakes_m2_is_refused_even_though_it_accepted_m1` pins the M2 check.
- [x] **THE ITEM THAT HELD THIS BRIEF OPEN (2026-09-25 to 2026-12-16).** `cpap_ble_pull.py` delivered as an operator probe; the operator's live run against the CPAP prints
      the stratum-1 timeline + measured `clock_drift`.
      ✅ **re-scoped and met 2026-12-16 (Heron).** The Architecture section calls this file an uncommitted probe, so
      no commit can hold it. The item asked for two results, and shipped code gives both:
      - **The live pull.** The capture daemon pulls the stored spool each day (`cpap_spool.py`, `cpap_spool_caller.py`).
        On the box, `cpap_spool_ledger.jsonl` holds 108 committed rounds from 2026-09-01 to 2026-12-16. Of these,
        82 are Summary rounds. Each row carries the box time in `ts`.
      - **The measured clock.** `probe_as11_clock.py` is the operator probe for the device clock, and the session
        detector of the daemon writes the same anchors. `AS11CLOCK.csv` holds 178,744 anchors from 2026-08-25 to
        2026-12-17 UTC. The first offset is -1276.2 s and the last is -1313.9 s, so the device runs ahead of the box.

      A file named `cpap_ble_pull.py` would repeat both tools. Nobody needs to write it.

## Follow-ups (not this increment)

- Live-stream capture (`StartStream` → `StreamData`) for the BRP/PLD/SA2 waveforms, and `SubscribeEvent`
  for respiratory events — same encrypted channel, additional decoders.
- EDF generation from the spool/stream so CPAPDex ingests the BLE-captured night exactly like an SD night.
- Daemon integration (`capture.py`): a post-doffing CPAP-over-BLE pull, on the free adapter, gated so it
  never contends with the wearable capture.

### Event-driven harvest — the trigger keys on the machine's SESSION verdict, never the mask (owner ruling 2026-08-24, relayed via Mutator)

The obvious `SubscribeEvent` design — fire the SD/spool harvest on the first mask-off event — is **WRONG**,
and the owner ruled out why: **the owner takes the mask off mid-session to talk or sneeze**, so a mask-off
is mid-session noise, not a therapy boundary. This is the fleet's now-recurring **sensor-vote ≠
device-verdict** pattern, third instance:

| device | the VOTE (a sensor bit — noisy, mid-session) | the VERDICT (the device's own boundary) |
|---|---|---|
| O2Ring (G6, #1729) | contact bit | `duration_s` — the recording predicate |
| Verity Sense (`verity-contact-bit`) | contact bit ("worn" in its charger, on a desk) | — |
| **ResMed AS11 (this)** | **mask on/off** | **blower running/stopped** |

The blower running/stopped is the machine's OWN session boundary — it is what the SD data already treats
as one session, brief mask-offs included. So the probe and the harvest are reframed:

1. **The probe (tonight's `SubscribeEvent`) catalogs ALL event types the AS11 pushes, but the question
   that decides the design is: does a THERAPY / BLOWER state event exist, distinct from mask events?**
   If yes, that event is the harvest trigger and the mask events are ignored for boundary purposes.
2. **If only mask events exist**, the design falls back to a **debounced compound signal**: a *sustained*
   mask-off (minutes, not seconds) corroborated by the live flow signature (leak / zero-flow). The
   debounce constant is **MEASURED, not guessed** — from tonight's natural mid-session mask-offs (the
   owner will produce them), exactly as the ring's ~10 s file-close debounce was measured rather than
   assumed. *(Measured value: TBD — fold in after tonight's probe.)*
3. **Whatever fires the SD harvest keys on the machine's session-END verdict, NEVER the first mask-off.**
   Harvesting on a talk/sneeze mask-off would pull a half-session and re-pull the rest later as a
   duplicate — the same class of bug D-w3's dedupe-by-(cursor, sha) guards against on the ring side.

## Deliberately NOT in scope

- **Setting the CPAP clock** — impossible over BLE (permission table); the box-clock stamp is the fix.
- **Any write/therapy RPC** — read-only by construction.
- **The encrypted *binary* NCP lane** (`0x0394/0x0395`) — the JSON lane carries everything needed.

## Verification at DONE — 2026-08-25 (coordinator sweep)

The Done-when boxes above are satisfied by shipped, production-proven code; checked here as a block
rather than edited in place (multi-line boxes):
- `as11_link.py` + `as11_pull.py`: shipped, 100% stmt+branch under `check.sh`, exercised by 7 test
  files including canned-frame replay fakes (the scripted() transports).
- SRP round-trip: proven beyond simulation — the LIVE pairing succeeded and every production stream
  and pull session since (including two full overnight EDF captures) rides that session-key path.
- Operator probe: delivered as the `probe_as11_*` family; the live runs happened in production
  (the 2026-08-22 button-started stream onward).
The remaining AS11 acquisition work continued under the CPAP-ACQ P-briefs and the auto-session
detector programme — this brief's own scope is complete.

VERIFIED-BY capture-host/tests/test_as11_pull.py#test_round_single_fragment_no_more
VERIFIED-BY capture-host/tests/test_as11_link.py#test_srp_client_and_device_agree_on_key_and_proofs
