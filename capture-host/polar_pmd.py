# tepna-capture — polar_pmd.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# Polar Measurement Data (PMD) service: control-point start commands + data-frame decoders for
# ECG / ACC / PPG. This decodes the COMMON, uncompressed frame types fully (ECG type-0 especially —
# the mandatory stream).
#
# WIRE FORMAT, not vendor code. Original interoperability implementation written against the PMD
# specification Polar publishes with its BLE SDK (`NOASSERTION` / `Polar_SDK_License.txt` —
# proprietary, and NOT a dependency of this repo: nothing here links to, vendors, or redistributes
# it). UUIDs, opcodes and frame layouts are protocol facts. See `THIRD-PARTY.md` § Device protocols.
#
# ── STATUS: both caveats this header used to carry are now CLOSED (corrected 2026-08-04) ──────────
# The text here read "UNVERIFIED ON HARDWARE" and named the missing delta decoder as "the one open gap,
# and the only thing that would reopen the SDK question". Both statements outlived their truth by weeks
# and were still being read as current, which is exactly how a settled question gets reopened:
#
#   • COMPRESSED (delta) FRAMES ARE DECODED. `_decode_delta` / `_decode_delta_ex` (below) implement the
#     LSB-first bit-packed reference+deltas layout, `decode_frame` dispatches on the PMD high bit
#     (`frame_type & 0x80`), and `tests/test_polar_pmd.py` pins both with known-answer vectors. Landed
#     in `487407bf` (Verity PPG delta decoder) and hardened in `01b99a3c` (a truncated frame is a GAP,
#     never a guessed sample). So the condition this header set for reopening the Polar-SDK question
#     was met and passed — see `POLAR-SDK-CAPTURE-2026-07-07-BRIEF.md`, closed on that basis.
#   • IT IS VERIFIED ON HARDWARE. The daemon captures nightly on the Vigil box; measured rates match
#     the negotiated ones (ECG 129.94 Hz vs 130, H10 ACC 50.72 vs 50, Verity PPG 55.11 vs 55) and the
#     largest inter-sample gap on every stream equals exactly one sample period
#     (VIGIL-OBSERVED-ERRORS-2026-07-20 §"What was confirmed HEALTHY").
#
# ⚠️ STILL TRUE, and the reason this block is not simply deleted: the start-command TLVs (sample rate /
#    resolution / range) must match what the device's `requestStreamSettings` (control op 0x01) reports
#    for YOUR firmware — query first if a START is rejected. On new firmware or a new device, capture a
#    few frames raw and diff against PSL output before relying on a night.

from __future__ import annotations
import io, math, struct, datetime as _dt
from collections.abc import Mapping
from dataclasses import dataclass

PMD_SERVICE = "fb005c80-02e7-f387-1cad-8acd2d8df0c8"
PMD_CONTROL = "fb005c81-02e7-f387-1cad-8acd2d8df0c8"  # write + indicate
PMD_DATA = "fb005c82-02e7-f387-1cad-8acd2d8df0c8"  # notify

# Measurement types (Polar PMD spec). ECG/PPG on H10/Verity; ACC/GYRO/MAG/PPI on Verity (IMU + onboard
# peak-interval). GYRO=5, MAG=6 per the SDK enum (4 is reserved). PPI (3) is an EVENT stream (per-beat),
# not an evenly-sampled waveform.
ECG, PPG, ACC, PPI, GYRO, MAG = 0x00, 0x01, 0x02, 0x03, 0x05, 0x06

# Control-point ops + a human name per measurement type (for logs / stream labels).
_OP_GET_SETTINGS, _OP_START, _OP_STOP = 0x01, 0x02, 0x03
MEAS_NAME = {ECG: "ecg", PPG: "ppg", ACC: "acc", PPI: "ppi", GYRO: "gyro", MAG: "mag"}

# Measurement types whose samples carry NO device time, PER THE VENDOR. It is a fact about the
# PROTOCOL, which is why it lives here. Polar BLE SDK `documentation/TimeSystemExplained.md` (master
# at 8.3.0, 2026-09-09): a stream whose individual sample time cannot be defined, e.g. PPI or HR,
# carries a sample time that "is either zero or it is missing from the stream". The SDK's own
# `PpiData.kt` parser reads it behind `if (frame.timeStamp != 0uL)`. So a 0 on one of these streams
# is the DOCUMENTED SHAPE of the stream and never an absent measurement: a consumer that reports it
# as EMPTY is right, and one that writes the 0 through as a stamp is wrong (CLAUDE.md §∅).
# `capture.py` keeps its own `_NO_SAMPLE_TIME_BY_DESIGN` because §0.1 of
# RADIO-CLOCK-SIDECAR-2026-09-07-BRIEF holds that file untouched by this unit; the two are held EQUAL
# by `tests/test_capture_runners.py` so they cannot drift apart.
NO_SAMPLE_TIME_BY_DESIGN = frozenset({PPI})

# PMD control-point response status codes (for readable logs / diagnosing a rejected START).
CTRL_STATUS = {
    0x00: "ok",
    0x01: "invalid_op",
    0x02: "invalid_meas",
    0x03: "not_supported",
    0x04: "invalid_length",
    0x05: "invalid_parameter",
    0x06: "already_streaming",
    0x07: "invalid_resolution",
    0x08: "invalid_sample_rate",
    0x09: "invalid_range",
    0x0A: "invalid_mtu",
    0x0B: "invalid_channels",
    0x0C: "invalid_state",
    0x0D: "in_charger",
    -1: "no_response",
}

# ── NOT EVERY CONTROL-POINT NOTIFICATION IS A RESPONSE ───────────────────────────────────────────────
# A response begins 0xF0 and echoes [op, meas, status, more]. The device ALSO pushes unsolicited frames
# on the same characteristic, and they do not: `ONLINE_MEASUREMENT_STOPPED` starts with 0x01 and carries
# the measurement types the device just stopped by itself (charger, battery, mode change, button). It is
# the ONLY signal that a stream died at the device rather than on the link — there is no other.
#
# Reading one as a response desynchronises the whole request/response pairing: the caller returns the
# stop notification as the answer to whatever it just asked, and the real answer is then thrown away by
# the next call's queue drain. So the discriminator has to exist before anything reads the queue.
CTRL_RESPONSE_MARKER = 0xF0
SVC_ONLINE_MEASUREMENT_STOPPED = 0x01


def is_control_response(data: bytes) -> bool:
    """True when `data` is a control-point RESPONSE (0xF0 …) rather than a device-pushed notification.

    Deliberately not `not is_stop_notification(...)`: an unknown future service-to-client opcode is
    neither, and must be treated as "not a response" so it can never be handed back as one."""
    return len(data) >= 2 and data[0] == CTRL_RESPONSE_MARKER


def answers(cmd: bytes, reply: bytes) -> bool:
    """True when `reply` is the device's answer to `cmd`: the same command AND the same measurement type.

    The command byte alone let a late reply for one stream answer for the next one, because the daemon
    sends the same three commands for each stream in turn. A menu of the gyroscope then read as the menu
    of the accelerometer, and a START of one stream confirmed another. The device echoes the type at byte
    2 (`02 09` gave `f0 02 09 00 00` on a Verity Sense, 2026-08-02).

    A command with no type byte (the two status questions) has none to compare."""
    if not is_control_response(reply) or reply[1] != cmd[0]:
        return False
    return len(cmd) < 2 or [b & 0x3F for b in reply[2:3]] == [cmd[1] & 0x3F]


def stopped_measurements(data: bytes) -> list[int] | None:
    """The measurement types in an `ONLINE_MEASUREMENT_STOPPED` push, or None if this is not one.

    An empty list is a real reading — the device said "something stopped" and named nothing — and is
    NOT None, which means "this frame is not a stop notification at all"."""
    if len(data) < 1 or data[0] != SVC_ONLINE_MEASUREMENT_STOPPED:
        return None
    return [b & 0x3F for b in data[1:]]


ALREADY_STREAMING = 0x06
# NO ANSWER IS NOT A REJECTION. A control-point indication can be lost (BlueZ drops notifications that
# share a connection interval — bleak#1343), or the control channel may never have subscribed at all. The
# caller gets no verdict — which must NOT be filed as "bad settings", because that answer tears the stream
# down permanently while the truthful answer is "ask again".
NO_ACK = -1

# A PMD control ACK splits three ways, and the difference is behavioural, not cosmetic:
#   STARTED   — streaming (or already was). Register the stream at the negotiated rate.
#   TRANSIENT — the request was VALID; the device just can't serve it right now. `in_charger` is the one
#               that bites: a Polar on its dock refuses every START, and the caller must NOT interpret
#               that as bad settings. Doing so used to delete the stream's file and unregister its card
#               — and because the BLE link survives charging, nothing re-ran the negotiation, so the
#               streams stayed dead after the sensor came off the dock. Retry instead; never tear down.
#   otherwise — genuinely rejected settings (bad rate/range/channels). Dropping the stream is correct.
STARTED_STATUS = frozenset({0x00, 0x06})  # ok, already_streaming
TRANSIENT_STATUS = frozenset({0x0C, 0x0D})  # invalid_state, in_charger

# ⚠️ THE TWO TRANSIENTS ARE NOT INTERCHANGEABLE, and a caller that treats them as one will be wrong in a
# way that costs recordings. `in_charger` is a DEVICE state — it is true of the whole sensor and every
# stream on it. `invalid_state` is a MEASUREMENT state — this one stream cannot start right now, and it
# says nothing at all about the device. Measured 2026-08-02: a Verity answers `invalid_state` to PPI
# permanently, and because capture.py read any transient as "charging", that per-stream refusal set a
# device-level charging flag, ended the session, and re-negotiated the whole device every ~60 s all
# night. Retry-don't-drop is right for both; "the device is charging" is right for exactly one.
IN_CHARGER = 0x0D
INVALID_STATE = 0x0C


def is_started(status: int) -> bool:
    """True when a START ACK means the stream is live (or was already)."""
    return status in STARTED_STATUS


def is_transient(status: int) -> bool:
    """True when a START ACK reflects a temporary DEVICE STATE, not a bad request — retry, don't drop."""
    return status in TRANSIENT_STATUS


def parse_features(value: bytes) -> set[int]:
    """PMD Control-point READ → the set of measurement types the device supports. Response is a
    control-feature flag (0x0F) then a little-endian bitmask; bit i set ⇒ measurement type i supported."""
    if not value:
        return set()
    bits = value[1:] if value[0] == 0x0F else value
    return {byte_i * 8 + bit for byte_i, b in enumerate(bits) for bit in range(8) if (b >> bit) & 1}


# PMD setting ids — the same axes Polar Sensor Logger exposes in its per-stream dialog.
SETTING_NAME = {0x00: "rate_hz", 0x01: "resolution_bits", 0x02: "range", 0x04: "channels"}
SETTING_FACTOR = 0x05
# Value widths that are not the default u16, per the vendor SDK (`PmdSetting.typeToFieldSize`, read
# 2026-12-22). One wrong width puts the scan off the block edge, so every later block is misread too.
_SETTING_WIDTH = {
    0x03: 4,  # RANGE_MILLIUNIT
    0x04: 1,  # CHANNELS
    SETTING_FACTOR: 4,
    0x06: 16,  # SECURITY
    0x07: 1,  # DERIVED_MEASUREMENT_METHOD
    0x08: 1,  # SOURCE_MEASUREMENT_TYPE
    0x0A: 4,  # SOURCE_MEASUREMENT_RANGE
    0x0B: 4,  # DERIVED_MEASUREMENT_TIME_WINDOW
    0x0C: 1,  # DERIVED_MEASUREMENT_SETTINGS_GROUP_ID
}


def _tlv_blocks(buf: bytes, start: int, accept=None) -> "list[tuple[int, int, list[int]]]":
    """The ONE tokenizer of a PMD settings block: `(setting_id, declared count, values that arrived)`.

    A block is `id, count, count x value`, little-endian, with the widths of `_SETTING_WIDTH`.
    `accept(id, count)` may end the scan: the first block it refuses, and everything after it, is dropped.
    A value cut off by the end of `buf` ends the scan, because the bytes left over are part of that value
    and never the header of another block. The scan is a bounded `for`, never a hand-advanced `while`
    index, so a mutated step cannot hang it."""
    out: list[tuple[int, int, list[int]]] = []
    i = start
    for _ in range(len(buf)):
        if i + 2 > len(buf):
            break
        sid, count = buf[i], buf[i + 1]
        if accept is not None and not accept(sid, count):
            break
        i += 2
        width = _SETTING_WIDTH.get(sid, 2)
        whole = min(count, (len(buf) - i) // width)
        out.append(
            (sid, count, [int.from_bytes(buf[k : k + width], "little") for k in range(i, i + whole * width, width)])
        )
        i += count * width  # the DECLARED count, so a cut value takes the scan past the end
    return out


def tlv_settings(buf: bytes, start: int, accept=None) -> "list[tuple[int, list[int]]]":
    """The settings of `buf` from `start` as `(setting_id, values)` per block, in order: `_tlv_blocks`
    without the declared counts. A cut block carries the values that arrived."""
    return [(sid, vals) for sid, _count, vals in _tlv_blocks(buf, start, accept)]


def get_settings_cmd(meas: int) -> bytes:
    """Control-point write asking the device to report the stream settings it supports for `meas`."""
    return bytes([_OP_GET_SETTINGS, meas])


def stop_cmd(meas: int) -> bytes:
    """Control-point STOP — clears any stale stream left running from a prior session (BLE PMD state
    persists across BleakClient reconnects, so a fresh START returns 'already_streaming' as a no-op).

    ⚠️ STOP IS NOT SYMMETRIC WITH START, and the device is emphatic about it. START carries the
    recording-type bit (`as_offline`); STOP does NOT — there is exactly one STOP per measurement type
    and it takes the BARE type. Measured 2026-08-02: sending `03 82` (stop, ACC | 0x80) to a real
    Verity is rejected at the GATT layer with `Unlikely Error (0x0E)` — not a control-point ACK with an
    error status, an outright protocol refusal. The SDK agrees (BlePMDClient.kt:475,
    `stopMeasurement(type) -> byteArrayOf(type.numVal)`); the symmetry was an inference, and the
    hardware disproved it before any of this shipped."""
    return bytes([_OP_STOP, meas])


# ── OFFLINE RECORDING (record to the device's own flash) ────────────────────────────────────────────
#
# The Verity's onboard recording is NOT PS-FTP — it is the ordinary control-point START/STOP with ONE
# BIT set on the measurement-type byte. From the SDK (BDBleApiImpl.kt:2011 →
# `client.startMeasurement(type, settings, PmdRecordingType.OFFLINE, secret)`), and PmdRecordingType.kt
# is the entire encoding:
#     enum class PmdRecordingType(val numVal: UByte) { ONLINE(0u), OFFLINE(1u);
#         fun asBitField(): UByte = (this.numVal.toUInt() shl 7).toUByte() }   // OFFLINE => 0x80
# So the same negotiated START command that drives a live stream records to flash instead, and the
# settings payload is unchanged. See POLAR-ONBOARD-BACKUP-2026-08-01-BRIEF §4a.
#
# ⚠️ ONE DATA TYPE CANNOT BE BOTH (brief §2). Starting an offline recording of PPG means there is no
# live PPG — `ERROR_ALREADY_IN_STATE`. HR is the documented exception, and it rides the Heart Rate
# Service rather than PMD, so it is not expressible here at all.
OFFLINE_BIT = 0x80


def as_offline(cmd: bytes) -> bytes:
    """Retarget a control-point START/STOP at the device's flash instead of the live link.

    Pure and total: it sets bit 7 of the measurement-type byte (cmd[1]) and touches nothing else, so a
    command built by `build_start`/`START`/`stop_cmd` keeps its negotiated settings verbatim."""
    if len(cmd) < 2:
        raise ValueError("not a control-point measurement command")
    return bytes([cmd[0], cmd[1] | OFFLINE_BIT]) + cmd[2:]


def is_offline_cmd(cmd: bytes) -> bool:
    """True when a control-point command targets onboard recording rather than the live stream."""
    return len(cmd) >= 2 and bool(cmd[1] & OFFLINE_BIT)


def meas_of(cmd: bytes) -> int:
    """The measurement type a control-point command targets, with the recording-type bit stripped."""
    if len(cmd) < 2:
        raise ValueError("not a control-point measurement command")
    return cmd[1] & ~OFFLINE_BIT


# ── measurement status (command 5) — what is the device ACTUALLY doing right now? ───────────────────
#
# The only honest way to confirm a recording started: ask the device, rather than trusting the ACK.
# Response layout mirrors the other control-point replies ([0xF0, op, ...]); each measurement byte
# carries the type in its low bits and the ACTIVE STATE in its top two (PmdActiveMeasurement.kt:
# `MEASUREMENT_BIT_MASK = 0xC0`, value `shr 6`).
_OP_STATUS = 0x05
NO_MEASUREMENT, ONLINE_ACTIVE, OFFLINE_ACTIVE, ONLINE_AND_OFFLINE = 0, 1, 2, 3
ACTIVE_NAME = {
    NO_MEASUREMENT: "none",
    ONLINE_ACTIVE: "online",
    OFFLINE_ACTIVE: "offline",
    ONLINE_AND_OFFLINE: "online+offline",
}


def status_cmd() -> bytes:
    """Control-point write asking which measurements are active, online and/or offline."""
    return bytes([_OP_STATUS])


def parse_status_response(value: bytes) -> dict[int, int]:
    """Parse a control-point status reply → {measurement type: active state}.

    Tolerates the two framings the control point uses — a bare payload, and the `0xF0` envelope —
    because reading the envelope wrong would report every stream as inactive, which is exactly the
    false "it did not start" this command exists to rule out.

    ⚠️ THE ENVELOPE IS 5 BYTES AND THE STATUS IS BYTE 3. This read `body[3:]`, i.e. it began parsing AT
    the status byte, and it never looked at the status at all. Two consequences, both measured on an
    H10 2026-08-10:

      · An ERROR reply became DATA. The H10 does not implement op 5 and answers `f0 05 00 01` —
        `ERROR_INVALID_OP_CODE`. The old code returned `body = b"\\x01"`, read `0x01 & 0x3F = 1 = PPG`,
        and reported `{ppg: "none"}` — a measurement state, for a stream this device does not have, out
        of an error code. `is_recording()` consumes exactly this dict.
      · A SUCCESS reply gained a phantom. Parsing from index 3 reads the status byte `0x00` as
        `meas 0 = ECG, state = none`, so every enveloped reply carried an ECG entry it never contained.

    The layout is from the SDK, not inferred: `PmdControlPointResponse.kt` —
    `responseCode=data[0]  opCode=data[1]  measurementType=data[2]  status=data[3]`, and
    `parameters = data.copyOfRange(5, size)` **only when status == SUCCESS**; on any error the SDK
    leaves parameters EMPTY. Same header `parse_settings_response` was already verified against on
    hardware ([0xF0, op, meas, status, moreFlag, …]).

    An error therefore yields `{}` — "the device did not tell us", which `is_recording` already reads
    as not-recording. That is the honest direction: the alternative invents activity from an error."""
    if not value:
        return {}
    body = value
    if body[0] == 0xF0:
        if len(body) < 4 or body[3] != 0x00:  # not SUCCESS ⇒ the reply carries no parameters
            return {}
        body = body[5:]  # [0xF0, op, meas, status, moreFlag, <payload>]
    out: dict[int, int] = {}
    for b in body:
        meas, state = b & 0x3F, (b & 0xC0) >> 6
        if meas in MEAS_NAME:
            out[meas] = state
    return out


def is_recording(status: dict[int, int], meas: int) -> bool:
    """True when `meas` is recording to flash (whether or not it is also streaming live)."""
    return status.get(meas, NO_MEASUREMENT) in (OFFLINE_ACTIVE, ONLINE_AND_OFFLINE)


# ── SDK MODE — the same hardware, with a much larger settings menu ──────────────────────────────────
#
# SDK mode is not a measurement; it is a DEVICE MODE, started and stopped with the ordinary START/STOP
# opcodes against the reserved type `0x09`. Measured on a Verity Sense (`POLAR-VERITY-DEVICE-SURFACE`
# §4, `POLAR-PMD-COMMAND-SURFACE` §2.2a) — what changes is what `get_settings_cmd` then ANSWERS:
#
#     stream   normal            in SDK mode
#     PPG      55                28 / 44 / 55 / 135 / 176
#     ACC      52                26 / 52 / 104 / 208 / 416, ±2/4/8/16 G
#     GYRO     52                26 / 52 / 104 / 208 / 416, ±250…2000 dps
#
# ⚠️ FOUR PROPERTIES, EACH WITH ITS OWN WAY OF WASTING A NIGHT:
#
# 1. **It does not survive a power cycle, and the device is the only authority on whether it is on.**
#    So it must be re-entered on EVERY connect and confirmed with `sdk_mode_status_cmd()` — never
#    assumed from the fact that the command was sent. Same discipline the clock needed: the Verity
#    accepts `SET_LOCAL_TIME`, echoes it back, and stamps samples from a different clock entirely
#    (`POLAR-PMD-COMMAND-SURFACE` §2.1). An ACK is not a state.
# 2. **Every stream must be STOPPED first**, or the device answers `ERROR_INVALID_STATE` (0x0C) and
#    stays in normal mode. ⚠️ 0x0C is in `TRANSIENT_STATUS`, so a caller that only asks `is_transient`
#    reads that refusal as "try again later" and records the whole night at 55 Hz believing it asked
#    for 176.
# 3. **Entering it INVALIDATES a settings menu already read.** `capture.py` queries settings and starts
#    from them; SDK mode entered between those two steps leaves the menu stale. Enter FIRST, then query.
#    The mirror-image bug is documented: an OFFLINE start built from the ONLINE menu is answered
#    `invalid_sample_rate` (`POLAR-VERITY-DEVICE-SURFACE` §4).
# 4. **Offline recording stays capped at 13/26/52 Hz regardless**, so SDK mode buys nothing on flash.
#
# `0x09` is deliberately absent from `MEAS_NAME` — it is a mode, and `webmon` decides what is capturable
# with `not str(x).startswith("0x")`, so naming it there would offer it to the user as a stream
# (gate-locked by `test_capability_flags_are_not_offered_as_streams`).
SDK_MODE = 0x09
_OP_SDK_STATUS = 0x06


def sdk_mode_cmd(on: bool) -> bytes:
    """START (`02 09`) or STOP (`03 09`) SDK mode. Measured; `POLAR-VERITY-DEVICE-SURFACE` §4."""
    return bytes([_OP_START if on else _OP_STOP, SDK_MODE])


def sdk_mode_status_cmd() -> bytes:
    """Control-point write asking whether SDK mode is currently on."""
    return bytes([_OP_SDK_STATUS])


def parse_sdk_mode_status(value: bytes) -> bool | None:
    """Is SDK mode on? `True`/`False`, or **`None` when the reply does not say**.

    ⚠️ `None` IS NOT `False`, and collapsing the two is how this fails silently. A device that never
    answered, answered an error, or answered a shape we do not recognise has told us nothing — calling
    that "off" makes a caller re-send the enter command every cycle to a device already in SDK mode, and
    publishes `sdk_mode: false` in status while the negotiated rates say otherwise. The reply does not
    fit the usual envelope (`POLAR-PMD-COMMAND-SURFACE` §3.2): a real one is `f0 06 09 00 00 <flag>`,
    and the flag is the LAST byte. A reply shorter than those six bytes carries no flag, so it is `None`."""
    if len(value) < 6 or value[0] != 0xF0 or value[1] != _OP_SDK_STATUS:
        return None
    if value[3] != 0x00:  # a non-zero status is an error, not an answer
        return None
    return bool(value[-1])


def is_settings_response(value: bytes) -> bool:
    """Did a GET_SETTINGS reply ARRIVE and parse as one? — the question `parse_settings_response_ex`
    cannot answer through its return value (§∅).

    Both of its maps come back empty for two different facts: a device that answered a SUCCESS
    envelope carrying no settings body, and nothing arriving at all. `capture._ctrl` returns `b""`
    on a read timeout, on a write that never left the host, and on a frame that answers another
    opcode. A caller that reads those as one value reports an UNREAD menu as a measured empty one,
    which capture.py did for every stream carrying no `rates` config (row
    `2026-11-29-an-unread-settings-reply-is-silent-on-an-unconfigured-stream`).

    This is the parser's OWN header guard and never a second copy of it: `parse_settings_response_ex`
    calls this function, so the two cannot drift. It answers whether the reply was PARSEABLE, never
    whether the menu it carries holds anything — an empty menu from a device that answered is a
    measurement, and it reads `True` here."""
    return len(value) >= 5 and value[0] == 0xF0 and value[3] == 0x00


def settings_menu_is_part(value: bytes) -> bool:
    """True when a settings reply ARRIVED and its `more` flag says that another frame follows.

    The vendor SDK reads frames until the flag is 0. This daemon reads one, so each value in it is really
    offered, and a value that is NOT in it can still be offered by the device."""
    return is_settings_response(value) and value[4] != 0


def parse_settings_response_ex(value: bytes) -> tuple[dict[int, list[int]], dict[int, int]]:
    """`(settings, cut)` — the values that ARRIVED, and `{setting_id: declared_count}` for each setting
    whose value list came back shorter than the count the device declared for it.

    Layout (verified on a Verity Sense 2026-07-16): [0xF0, op, meas, status, moreFlag, <setting_id,
    count(u8), value×count> ...]. Value widths are `_SETTING_WIDTH`, u16 by default. Both maps are
    empty on an error or a short header.

    `cut` IS THE ANSWER; THE SHORT LIST IS NOT. The device states a count before its values, and a
    reply cut by a dropped packet or a short MTU delivers fewer. This parser read that count, stopped
    on it and then discarded it, so a menu cut from five rates to two published as the device's whole
    menu — `chosen_rate` negotiates from it, and capture.py logs it as what the device offers. The
    sibling `_parse_directory_ex` in polar_psftp returns a `truncated` flag for the same cut, and this
    parser had no such channel (§∅).

    The walk is `_tlv_blocks`, the same one the START reply and the .REC header use. This parser had its
    own copy with its own width rule, so a 4-byte setting put it off the block edge: the menu lost its
    rate or its channel count, and gained a setting the device never sent."""
    if not is_settings_response(value):
        return {}, {}
    out: dict[int, list[int]] = {}
    cut: dict[int, int] = {}
    for sid, count, vals in _tlv_blocks(value, 5):  # 5 skips [0xF0, op, meas, status, moreFlag]
        out[sid] = vals
        if len(vals) < count:
            cut[sid] = count
    return out, cut


def parse_settings_response(value: bytes) -> dict[int, list[int]]:
    """Parse a control-point response to get_settings → {setting_id: [offered values]}. Empty on
    error/short. A caller that must REPORT a cut menu takes `parse_settings_response_ex` — this
    signature cannot tell it the reply ended early."""
    return parse_settings_response_ex(value)[0]


# Default stream settings as control-point START commands (op 0x02). TLV = [setting_id, count, value...].
# setting_id: 0x00=SAMPLE_RATE, 0x01=RESOLUTION, 0x02=RANGE, 0x04=CHANNELS.
# Value width matters: SAMPLE_RATE/RESOLUTION/RANGE are u16; CHANNELS is u8 (a trailing u16 byte makes
# the Verity reject START with 0x05 ERROR_INVALID_PARAMETER — verified on hardware 2026-07-16). Pass a
# 3-tuple (setting_id, value, width_bytes) to override the default u16.
def _start_cmd(meas: int, *tlvs) -> bytes:
    body = bytearray([0x02, meas])
    for tlv in tlvs:
        setting_id, value = tlv[0], tlv[1]
        width = tlv[2] if len(tlv) > 2 else 2
        body += bytes([setting_id, 0x01])
        body += struct.pack("<B", value) if width == 1 else struct.pack("<H", value)
    return bytes(body)


START = {
    # H10 ECG: 130 Hz, 14-bit.
    ECG: _start_cmd(ECG, (0x00, 130), (0x01, 14)),
    # Verity PPG: 55 Hz / 22-bit / 4 channels (3 LEDs + ambient). CHANNELS (0x04) is MANDATORY and its
    # value is a SINGLE byte — omit it → 0x0B ERROR_INVALID_NUMBER_OF_CHANNELS; send it as u16 → 0x05
    # ERROR_INVALID_PARAMETER. `04 01 04` (u8) is what the Verity accepts (verified on hardware; data flows).
    PPG: _start_cmd(PPG, (0x00, 55), (0x01, 22), (0x04, 4, 1)),
    # ACC: 200 Hz, 16-bit, ±8G, 3 channels (channels u8, same rule as PPG).
    ACC: _start_cmd(ACC, (0x00, 200), (0x01, 16), (0x02, 8), (0x04, 3, 1)),
    # GYRO (Verity): 52 Hz, 16-bit, ±2000 dps, 3 channels. MAG: 50 Hz, 16-bit, 3 channels (range is
    # negotiated). PPI: an event stream — no settings, START is just [op, meas]. These are FALLBACKS;
    # capture.py first asks the device (get_settings) and calls build_start() so real firmware values win.
    GYRO: _start_cmd(GYRO, (0x00, 52), (0x01, 16), (0x02, 2000), (0x04, 3, 1)),
    MAG: _start_cmd(MAG, (0x00, 50), (0x01, 16), (0x04, 3, 1)),
    PPI: _start_cmd(PPI),
}
SAMPLE_HZ = {ECG: 130, PPG: 55, ACC: 200, GYRO: 52, MAG: 50, PPI: 0}  # PPI irregular (0 → per-beat, not back-timed)

# PROJECT-CHOSEN sample rates, used when the device offers them (else max). Picked for what the suite
# actually computes, not for the highest number the hardware can do — every extra Hz is disk, BLE airtime
# and battery for a night that is already ~1.2 GB.
#   ACC 50  — actigraphy convention, and ample for everything MotionDex plans: body position (gravity, a
#             sub-Hz signal), activity counts, and thoraco-abdominal respiratory effort (0.1-0.5 Hz).
#             Leaves headroom for gait/step harmonics (~10 Hz). NOTE the old value here was 52, which the
#             H10 does not offer (it lists 25/50/100/200) — so it fell through to max() and ran at 200 Hz,
#             369 MB/night, 30 % of everything the box wrote. 50 Hz costs 90 MB.
#   MAG 20  — heading changes slowly in bed and body POSITION comes from the ACC gravity vector, not the
#             magnetometer; 20 Hz is still well above what any of it needs. 96 MB -> 38 MB.
#   ECG 130 / GYRO 52 — the only rate those devices offer; listed for completeness.
#   PPG 55  — ⚠️ NOT the only rate, and this line used to claim it was. The Verity offers
#             28 / 44 / 55 / 135 / 176 **in SDK mode** — the SDK-MODE block above has said so all
#             along, the two contradicted each other, and this was the one being read.
#             55 stays the DEFAULT because it is all a normal-mode menu lists, and `chosen_rate`
#             degrades to the nearest offered rate, so a device without SDK mode still lands here.
#             ⚠️ It is a floor with a cost, and PAT is where the cost shows. At 55 Hz one sample is
#             18.14 ms. Measured on the 2026-08-11 box night, the systolic-foot scatter between the
#             THREE co-located LEDs of ONE device — same clock, same pulse, so this is detection error
#             alone — was 22.8-24.2 ms IQR (sigma ~12.7 ms), almost exactly one sample period, even
#             though `refineFeet` already interpolates sub-sample and the intersecting-tangent method
#             it uses is the most accurate in the literature. The same night's PPG beat detection found
#             20,911 beats against the ECG's 31,615: a third never came out.
#             Raising a device is a per-device `rates.ppg` + `sdk_mode: true` CONFIG choice, not a
#             change here — it costs ~3.2x the PPG volume at 176 Hz, and it only helps a device that
#             actually enters SDK mode. ⚠️ Confirm from the RECORDED fs, never from the ACK: SDK-MODE
#             trap 2 is that the refusal 0x0C sits in TRANSIENT_STATUS, so a caller that only asks
#             `is_transient` records the whole night at 55 believing it asked for 176.
_PREF_RATE = {ECG: 130, PPG: 55, ACC: 50, GYRO: 52, MAG: 20}


def chosen_rate(meas: int, settings: dict[int, list[int]], prefer: int | None = None) -> int:
    """The sample rate build_start() will select for this meas (for back-timing + ring sizing).

    `prefer` is a user choice (config `devices[].rates`). It is HONOURED ONLY IF THE DEVICE OFFERS IT —
    an unsupported rate would be rejected at START and leave a permanently idle stream, so an
    unofferable choice degrades to the NEAREST rate the device does offer rather than breaking capture.

    ⚠️ NEAREST, NOT MAX. This fell back to `max(rates)`, i.e. the most EXPENSIVE entry on the menu, for
    any target the device does not list. A project preference is not a device capability: `_PREF_RATE`
    asks ACC for 50 and a Verity Sense offers [26, 52, 104, 208, 416], so the nearest sane answer is 52
    and the old code chose 416 — eight times the rate, ~20 MB/h instead of ~2.5, for a stream whose
    consumer is a 4 Hz motion grid that cannot use anything above ~52. Measured on the box 2026-08-10:
    the Verity streamed ACC at 416 Hz for ten hours purely because its menu has no 50 in it.

    Ties go to the LOWER rate: cheaper in battery, radio and disk, and nothing in this suite needs the
    headroom. "The device does not offer what we asked for" means "pick the closest thing it does",
    never "pick the biggest".

    An EMPTY menu is a different case and returns `SAMPLE_HZ` — but read what that number IS. With no
    settings `build_start` returns `START[meas]`, and every entry of that table carries an explicit
    rate TLV equal to `SAMPLE_HZ[meas]`, so this is the rate the START ASKS FOR and not a rate the
    device has agreed to. It can be refused: `START[ACC]` asks 200 Hz, and a Verity Sense in normal
    mode offers [52] alone. Returning the CONFIGURED value here would be just as false, so the number
    stays and the honesty is owed at the reporting site — capture.py says the menu went unread rather
    than calling it a device refusal (residue 2026-10-20-an-unread-rate-menu-reads-as-a-refusal)."""
    rates = settings.get(0x00) or []
    if not rates:
        return SAMPLE_HZ.get(meas, 0)
    target = prefer if prefer is not None else _PREF_RATE.get(meas)
    if target is None:
        return max(rates)  # no preference expressed for this measurement at all
    if target in rates:
        return target
    return min(rates, key=lambda r: (abs(r - target), r))


def build_start(meas: int, settings: dict[int, list[int]], prefer: int | None = None) -> bytes | None:
    """Build a START from the device's OWN reported settings (get_settings): preferred-or-nearest rate,
    first offered resolution/range, and the device-reported channel count. Only settings the device
    actually reports are included — so ECG (no channels/range) gets none. Falls back to the fixed table."""
    if not settings:
        return START.get(meas)
    tlvs: list[tuple] = []
    if settings.get(0x00):
        tlvs.append((0x00, chosen_rate(meas, settings, prefer)))
    if settings.get(0x01):
        tlvs.append((0x01, settings[0x01][0]))
    if settings.get(0x02):
        tlvs.append((0x02, settings[0x02][0]))
    if settings.get(0x04):
        tlvs.append((0x04, settings[0x04][0], 1))  # device-reported channel count (u8)
    return _start_cmd(meas, *tlvs)


@dataclass
class Sample:
    phone: _dt.datetime  # host arrival time for THIS sample (local civil), back-timed within the frame
    sensor_ns: int | None  # Polar ns (since 2000-01-01) for this sample; None = no device time
    t_ms: float | None  # PSL "timestamp [ms]" = sensor_ns / 1e6; None with sensor_ns
    values: tuple  # ecg:(uv,) | acc/gyro/mag:(x,y,z) | ppg:(c0,c1,c2,ambient) | ppi:(hr,pp_ms,err_ms,flags)


# PMD payloads carry RAW signed integers for GYRO/MAG. The device tells us its full-scale RANGE
# (setting 0x02) and RESOLUTION (0x01) during negotiation, and one raw LSB is range / 2^(bits-1) of the
# physical unit. Applying it is NOT optional: with range=2000 the Verity's raw gyro reaches 6000, i.e.
# OUTSIDE its own ±2000 dps configuration, and a resting arm reads a impossible 47 dps instead of the
# real ~2.9 dps zero-bias (measured over a full night, 2026-07-19).
#
# ⚠️ ACC IS THE EXCEPTION AND MUST NOT BE SCALED — Polar delivers it already in mg. Verified: per-sample
# gravity magnitude is 1000.9 mg on a resting H10 (it must read 1 g). Scaling it "for consistency" with
# GYRO/MAG breaks the one IMU stream that was always correct. ECG (µV) and PPG (raw counts) likewise
# pass through untouched.
DEFAULT_RANGE = {GYRO: 2000, MAG: 50}  # dps / gauss — the Verity's own offer; used when settings are absent
DEFAULT_RESOLUTION_BITS = 16
SCALE_UNIT = {GYRO: "dps", MAG: "gauss"}  # the physical unit one scaled LSB carries, for the source string

# ∅ A FACTOR THIS TABLE GUESSED IS NOT A FACTOR THE DEVICE REPORTED, and a `[dps]` column records
# neither. The stored corpus carries GYRO files at BOTH 61.035 and 7.629 mdps per LSB (420 and 275 of
# 695 judged box files, row 2026-12-09-no-polar-range-over-2-to-the-15-explains-the-vendor-gyro-step),
# so two ranges really do occur and a guess of 2000 over a 250 dps session is wrong by eight. The same
# lesson as `start_for_reply` above: an unanswered settings query is not an empty menu.
SCALE_NATIVE = "native: Polar delivers this stream in physical units"


def start_for_reply(meas: int, reply: bytes | None) -> tuple[bytes | None, str]:
    """`(START command or None, how it was chosen)` from a get_settings reply that may be UNANSWERED.

    ∅ AN UNANSWERED SETTINGS QUERY IS NOT AN EMPTY MENU. Both probes wrote
    `parse_settings_response(await cp.send(...) or b"")`, so a query the device never answered parsed
    to `{}`, `build_start({})` returned the fixed table, and the run published a START command with
    nothing to say that the device had not been asked successfully. The command stays the same — the
    fixed table is still the right fallback — and the second value says which of the three cases chose it.
    """
    if reply is None:
        return START.get(meas), "fixed table: the settings query got no reply"
    settings = parse_settings_response(reply)
    built = build_start(meas, settings)
    if built is None:
        return START.get(meas), "fixed table: the answered settings built no start"
    if not settings:
        return built, "fixed table: the device answered with no settings menu"
    return built, "negotiated from the settings the device answered"


def start_reply_factor(reply: bytes) -> float | None:
    """The raw-to-physical factor the DEVICE states in its START reply, or None when it states none.

    The device answers a START with `[0xF0, op, meas, status, more]` and then settings blocks, and the
    vendor SDK reads block 0x05 of that reply as an IEEE-754 float. It multiplies every raw gyro and
    magnetometer count by that float (`PmdSetting.updateSelectedFromStartResponse`, `GyrData`, read
    2026-12-18). This daemon read the status byte and dropped the rest, then derived its own factor as
    range / 2^(bits-1). Row `2026-12-09-no-polar-range-over-2-to-the-15-explains-the-vendor-gyro-step`
    measured a vendor step that no such quotient gives.

    ∅ None covers a refused START, a reply with no block, a block cut short and a value that is not a
    usable factor. None of them is 1.0, which is the SDK's own fallback and a fabricated scale here."""
    # Slices, so a reply too short to hold a field fails the comparison and needs no length test.
    if reply[:2] != bytes([0xF0, _OP_START]) or reply[3:4] != b"\x00":
        return None
    for sid, vals in tlv_settings(reply, 5):
        if sid == SETTING_FACTOR and vals:
            factor = float(struct.unpack("<f", struct.pack("<I", vals[0]))[0])
            return factor if math.isfinite(factor) and factor > 0 else None
    return None


def stated_factor_text(reply: bytes) -> str:
    """What a START reply says about the factor, in the words of the log line.

    Byte 4 of a control-point reply is not zero when the device has more frames to send. The daemon reads
    one frame, so a reply with that mark and no factor is an UNREAD answer, not a device that states none."""
    factor = start_reply_factor(reply)
    if factor is not None:
        return f"{factor:.6g} per LSB, which is not applied"
    if reply[4:5] in (b"", b"\x00"):
        return "no factor"
    return "no factor in its first reply frame, and more frames follow that nothing reads"


def start_range(cmd: bytes | None) -> int | None:
    """The full-scale range that a START command asks for, or None when it names none or there is none.

    Read from the command itself, so it is right for the negotiated command and for the fixed one."""
    if cmd is None:
        return None
    vals = dict(tlv_settings(cmd, 2)).get(0x02)
    return vals[0] if vals else None


def fixed_settings(meas: int) -> dict[int, list[int]]:
    """The settings that the fixed `START[meas]` command itself asks for, `{setting_id: [value]}`.

    The device menu says what the device OFFERS. After the fixed command starts a stream, the menu no
    longer says what the stream runs at: the command names its own rate, resolution and range."""
    return dict(tlv_settings(START[meas], 2))


def axis_scale_source(
    meas: int, settings: dict[int, list[int]] | None = None, asked: dict[int, list[int]] | None = None
) -> tuple[float, str]:
    """`(factor, where the factor came from)` for one PMD stream.

    The factor converts one raw PMD integer to the stream's physical unit — dps for GYRO, gauss for MAG,
    1.0 for every stream Polar already delivers in physical units. `settings` is a
    parse_settings_response() dict; the fixed table above stands in for anything the device left out.

    THE SECOND VALUE IS THE POINT. Our rule is `range / 2^(bits-1)`, and the vendor's own exports of this
    device model quantize at 8.570 mdps per LSB, which no Polar range divides into by that rule. Only one
    publisher can be right, and the question stays open because no stored day carries both forms. A
    reader of a scaled column can at least learn which range and resolution produced it, and whether the
    device said so or this module guessed — which is what the open row asks for first.

    `asked` is `fixed_settings(meas)` when the fixed command started the stream. Its values win over the
    menu, because the menu can list 250 dps while the command sets 2000."""
    if meas not in DEFAULT_RANGE:
        return 1.0, SCALE_NATIVE
    asked = asked or {}
    s = {**(settings or {}), **asked}
    rng = (s.get(0x02) or [0])[0]
    bits = (s.get(0x01) or [0])[0]
    guessed = []
    if not rng:
        rng = DEFAULT_RANGE[meas]
        guessed.append("range")
    if not bits:
        bits = DEFAULT_RESOLUTION_BITS
        guessed.append("resolution")
    factor = rng / float(1 << (bits - 1))
    read = f"range={rng} {SCALE_UNIT[meas]}, resolution={bits} bits"
    if 0x02 in asked:
        return factor, f"asked by the fixed START command: {read}"
    if guessed:
        return factor, f"fixed table for {' and '.join(guessed)} — the settings reply named none; {read}"
    return factor, f"device-reported: {read}"


def axis_scale(meas: int, settings: dict[int, list[int]] | None = None) -> float:
    """The factor of `axis_scale_source`, for a caller that only multiplies by it.

    Prefer `axis_scale_source` wherever the factor reaches a log, a record or a reader: this form cannot
    say whether the device reported the range or whether the fixed table guessed it."""
    return axis_scale_source(meas, settings)[0]


def _i24(b: bytes, o: int) -> int:
    v = b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)
    return v - (1 << 24) if v & 0x800000 else v


def _decode_delta(payload: bytes, channels: int, ref_bits: int) -> list[tuple]:
    """Polar PMD compressed/delta frame — see _decode_delta_ex. Returns only the samples, so every
    existing caller and known-answer test is unaffected."""
    return _decode_delta_ex(payload, channels, ref_bits)[0]


def _decode_delta_ex(payload: bytes, channels: int, ref_bits: int) -> tuple[list[tuple], bool]:
    """Polar PMD compressed/delta frame (frame_type high bit 0x80). Layout: one full reference sample
    (`channels` × `ref_bits` signed, LSB-first) then repeated blocks — [deltaSize:u8][sampleCount:u8]
    followed by sampleCount×channels deltas of `deltaSize` bits (signed), each accumulated onto the
    running sample. Bit-packed LSB-first (Polar convention). Verified against real Verity PPG frames.

    Returns `(samples, truncated)`. **`truncated` is a Clock-Contract obligation, not diagnostics.**
    Every `break`/early-`return` below abandons a frame PART-WAY, and `decode_frame` back-times from
    `last_ns` — the stamp of the frame's LAST sample, which in that case was never decoded. The
    survivors would therefore be stamped as if they were the frame's tail: measured on a synthetic
    10-sample ACC frame truncated to 5, every survivor lands **96.2 ms late** at 52 Hz, and the error
    grows with how much of the frame was lost. Real samples at fabricated times is exactly what the
    Clock Contract forbids, so decode_frame drops such a frame instead of placing it wrongly.

    True ONLY when samples were decoded AND the frame ended early — a frame that yields nothing is
    already a gap and needs no special handling."""
    stream = io.BytesIO(payload)  # it only goes forward, so the loop below ends on every payload

    def read(n: int, nbits: int) -> list[int] | None:  # the next n signed numbers; None: the frame ends first
        need = (n * nbits + 7) // 8
        raw = stream.read(need)
        if len(raw) < need:
            return None
        word, sign = int.from_bytes(raw, "little"), 1 << (nbits - 1)
        return [((word >> at) & (2 * sign - 1) ^ sign) - sign for at in range(0, n * nbits, nbits)]

    limit = 1 << (ref_bits - 1)  # a decoded sample can never exceed its own ADC resolution (see below)
    cur = read(channels, ref_bits)
    if cur is None:  # truncated frame: not even one full reference sample
        return [], False  # (VIGIL-DEEP-ANALYSIS §2C) — never IndexError into the callback
    out: list[tuple] = [tuple(cur)]
    # Each block HEADER is byte-aligned; a block's deltas (count × channels × deltaSize bits) need not end
    # on a byte boundary, so `read` takes whole bytes and drops the padding. Without this the next
    # deltaSize/count come from a mid-byte offset, read as garbage (usually 0) and lose the rest of the frame.
    # It only bites when channels × deltaSize is no multiple of 8: 4-channel PPG stayed aligned, while every
    # 3-channel stream lost most of each frame — measured 2026-07-18 on real Verity frames as ACC 67%,
    # GYRO 38%, MAG 32% of nominal, all restored to ~100% by this alignment (PPG unchanged).
    while len(head := stream.read(2)) == 2:
        delta_size, count = head
        # deltaSize > ref_bits is IMPOSSIBLE for valid data — Polar delta-compresses toward SMALL steps,
        # so a delta is never wider than the reference sample it refines. A larger value means the header
        # was misread (a corrupt/misaligned Verity frame), and reading e.g. a 200-bit "delta" is exactly
        # what produced the sparse 1e38 float-garbage rows downstream (0.41% of MAG, measured 2026-07-18).
        if delta_size == 0 or count == 0 or delta_size > ref_bits:
            return out, True
        deltas = read(count * channels, delta_size)
        if deltas is None:
            return out, True  # truncated block — stop, don't fabricate
        for at in range(0, count * channels, channels):
            cur = [c + deltas[at + ch] for ch, c in enumerate(cur)]
            # A running sample outside its own ref_bits range is physically impossible (the device's ADC
            # cannot output it), so it is corruption, not signal. Stop here rather than emit a garbage row
            # — a downstream node with no outlier clamp otherwise blows up (MotionDex movement index 1.5e34).
            if any(c < -limit or c >= limit for c in cur):
                return out, True
            out.append(tuple(cur))
    # Up to 7 bits of padding end a whole frame. One whole byte left is the cut header of a block that did
    # not arrive, and the frame stamp belongs to the last sample of that block. The four Verity frames
    # recorded in tests/test_pmd_delta.py end 0, 0, 2 and 4 bits after their last block.
    return out, len(head) == 1


def _whole_delta(meas: int, payload: bytes, channels: int, ref_bits: int) -> list[tuple]:
    """The decoded samples of a delta frame that decoded WHOLE; a part-decoded frame raises.

    A PART-DECODED DELTA FRAME IS A GAP, NEVER A GUESS (VIGIL-HARDENING-III §1). decode_frame back-times
    from `last_ns`, the stamp of the frame's LAST sample — which a truncated frame never
    decoded. Emitting the survivors would stamp them as if they were the frame's tail: measured on a
    10-sample ACC frame truncated to 5, every survivor lands 96.2 ms late at 52 Hz, and the error
    scales with how much was lost. Their VALUES are right and their TIMES would be fabricated, which
    the Clock Contract forbids outright ("a dropped packet is a GAP, never fabricated rows"), and
    unplaceable is exactly what they are: the frame's true sample count is not recoverable once a
    block header is corrupt. Raise so on_pmd records it in `last_error` and drops the frame — the
    established visible channel — rather than letting a silent partial frame skew the timeline."""
    raw, truncated = _decode_delta_ex(payload, channels, ref_bits)
    if truncated:
        raise ValueError(
            f"PMD meas={meas} delta frame truncated after {len(raw)} sample(s) — dropped "
            f"(its true length is unknowable, so the survivors cannot be placed in time)"
        )
    return raw


class FrameTypeRefused(ValueError):
    """A frame whose type has no reader here. It carries `meas` and `frame_type`, because each frame of a
    refused type is lost: the caller must tell this from one damaged frame."""

    def __init__(self, meas: int, frame_type: int):
        super().__init__(f"PMD meas={meas} frame_type={frame_type:#04x} not decoded (see SDK).")
        self.meas = meas
        self.frame_type = frame_type


def refused_step(refused: "dict[str, dict] | None", exc: FrameTypeRefused) -> "dict[str, dict]":
    """The refused-frame record of one device with this frame added: `{stream: {"type", "frames"}}`. PURE.
    The count is never cleared by a good frame: a stream that alternates between two types loses the
    refused half all night."""
    stream = MEAS_NAME.get(exc.meas, f"meas {exc.meas}")
    before = (refused or {}).get(stream) or {"frames": 0}
    return {**(refused or {}), stream: {"type": f"{exc.frame_type:#04x}", "frames": before["frames"] + 1}}


def _sample_offsets(meas: int, payload: bytes, size: int) -> range:
    """The offset of each sample of an UNCOMPRESSED frame; a frame that ends inside a sample raises.

    The stamp of a frame is the time of its LAST sample. When that sample is cut, the samples before it
    have no certain time, which is the case `_whole_delta` refuses for a compressed frame."""
    if len(payload) % size:
        raise ValueError(
            f"PMD meas={meas} frame ends inside a sample ({len(payload)} bytes, {size} for each sample) — "
            f"dropped (the stamp belongs to the lost sample, so the others cannot be placed in time)"
        )
    return range(0, len(payload), size)


# The slowest step of a device that `decode_frame` takes as its rate, as a share of the nominal step. The
# slowest rate measured here is 0.6 % under nominal (Verity ACC 51.672 and GYRO 51.684 against 52 Hz). A
# wider limit takes a loss for a slow device: at 1.1, 5 lost samples before an ECG frame of 73 moved its
# first sample 38 ms early and left no gap in the stamps. One lost sample in 73 is 1.4 % and still passes.
STEP_MAX_RATIO = 1.02


def decode_frame(
    data: bytes,
    arrival: _dt.datetime,
    fs: float | None = None,
    prev_last_ns: int | None = None,
    scale: float | None = None,
):
    """Parse one PMD data notification → (meas_type, [Sample,...]). arrival = host time the notification
    fired. `fs` = the ACTUAL negotiated sample rate (falls back to SAMPLE_HZ); needed because ACC differs
    per device (Verity 52 Hz vs H10 200 Hz) and back-timing must match reality.

    `prev_last_ns` = the PREVIOUS frame's device timestamp for THIS measurement type (None on the first
    frame after a connect). When supplied, the back-timing step is derived from the device's own clock
    instead of `fs` — see the comment at the step calculation for why that matters.
    `scale` = physical-units factor (see axis_scale); defaults to the device-class default for `meas`."""
    if len(data) < 10:
        return None, []
    # Mask to the type field. Bit 7 is the recording-type flag (0 online, 1 offline) and bit 6 is
    # unassigned, so a raw compare fails to match a type the moment either is set — we would raise on a
    # frame the vendor decodes fine. Polar's own SDK masks with 0x3F before matching; nothing in our
    # captures has set the high bits yet, which is exactly why this has never been noticed.
    meas = data[0] & 0x3F
    last_ns = struct.unpack_from("<Q", data, 1)[0]  # ns since 2000-01-01 of the LAST sample in the frame
    frame_type = data[9]
    payload = data[10:]

    raw: list[tuple] = []
    delta = bool(frame_type & 0x80)  # PMD high bit = compressed/delta frame
    base = frame_type & 0x7F
    # EACH TYPE IS MATCHED EXACTLY, compressed or not. The vendor SDK has five shapes for compressed PPG
    # (types 0, 7, 8, 10 and 13), reads compressed ACC type 0 in G and type 1 in milli-G, and refuses each
    # compressed ECG frame. One reader for all of them returned plausible, wrong numbers. The frame census
    # of one night (board #15333) shows ECG 0x00, PPG 0x80, ACC 0x01 and 0x81, and each has its reader here.
    if meas == ECG and frame_type == 0:
        for o in _sample_offsets(meas, payload, 3):
            raw.append((_i24(payload, o),))
    elif meas == PPG and frame_type == 0x80:  # Verity streams delta PPG (3 LEDs + ambient)
        raw = _whole_delta(meas, payload, channels=4, ref_bits=24)
    elif meas == PPG and frame_type == 0:
        for o in _sample_offsets(meas, payload, 12):  # uncompressed: 3 channels + ambient, int24 each
            raw.append((_i24(payload, o), _i24(payload, o + 3), _i24(payload, o + 6), _i24(payload, o + 9)))
    elif meas == ACC and frame_type == 0x81:  # milli-G
        raw = _whole_delta(meas, payload, channels=3, ref_bits=16)
    elif meas == ACC and frame_type == 1:
        for o in _sample_offsets(meas, payload, 6):  # int16 x,y,z (mg)
            raw.append(struct.unpack_from("<hhh", payload, o))
    # FRAME TYPE 0 ONLY, and the `base == 0` is the whole point. Both of these types have a defined
    # type-1 compressed frame with a DIFFERENT shape — GYRO type 1 is 3 channels x 32-bit IEEE-754
    # float, MAG type 1 is FOUR channels x 16-bit (x, y, z in milligauss plus a calibration-status
    # word). Decoding either as 3 x 16-bit signed does not fail; it returns plausible, wrong numbers.
    # This Verity only emits type 0 today, so the branch below is unreachable in practice and its
    # absence would be invisible until a firmware update — which is precisely the kind of silent
    # mis-decode this file has already been bitten by (the ACC/GYRO/MAG byte-alignment bug, fixed
    # 2026-07-18, was the same shape: right-looking output from a wrong reader).
    elif meas in (GYRO, MAG) and delta and base == 0:  # Verity IMU streams delta frames (like PPG/ACC)
        raw = _whole_delta(meas, payload, channels=3, ref_bits=16)
    elif meas in (GYRO, MAG) and base == 0:
        for o in _sample_offsets(meas, payload, 6):  # int16 x,y,z (gyro dps / mag gauss, raw)
            raw.append(struct.unpack_from("<hhh", payload, o))
    elif meas == PPI and frame_type == 0:
        # Type 0 only: a frame the device marked compressed (0x80) refuses, as the vendor SDK does. The
        # census of 2026-12-12 read type 0 on all 400 PPI frames, so this refuses no beat on that box.
        # PPI event frame — one entry per detected beat: HR(u8), ppInMs(u16 LE), ppErrMs(u16 LE),
        # flags(u8: bit0 blocker, bit1 skinContact, bit2 skinContactSupported). NOT back-timed.
        for o in range(0, len(payload) - 5, 6):
            raw.append(
                (
                    payload[o],
                    payload[o + 1] | (payload[o + 2] << 8),
                    payload[o + 3] | (payload[o + 4] << 8),
                    payload[o + 5],
                )
            )
    else:
        raise FrameTypeRefused(meas, frame_type)

    n = len(raw)
    out: list[Sample] = []
    ppi = meas == PPI  # PPI entries are per-beat events, not evenly spaced

    # BACK-TIMING STEP. The negotiated rate is a LABEL, not the hardware's real rate: each Verity sensor
    # die free-runs on its own oscillator. Measured over a full night (2026-07-19): MAG 20.516 Hz against
    # a nominal 20 (+2.6 %), GYRO 51.684 vs 52, ACC 51.672 vs 52, PPG 55.132 vs 55 — while the H10's ECG
    # holds 130 Hz to within tens of ppm (modal step 7 692 672 ns = 129.9938 Hz, -47 ppm; per-file mean
    # rate 129.887-130.088 across 50 files of the vendor's own PSL decode — H10-ECG-RATE-CORPUS-CHECK
    # 2026-08-04 §2). The CONTRAST is what this argument needs and it is intact either way: -0.005 % for
    # ECG against +2.6 % for MAG, three orders apart. Do NOT read "130.0000" here as an exact integer —
    # that figure was our own nominal read back (DEVICE-RATE-TRUTH §4.1), and no constant below changes
    # on account of the correction. Stepping back by the NOMINAL interval therefore mis-places every
    # sample in the frame, worst at its start, and the SIGN of the error decides whether anyone
    # notices: where the true rate is FASTER the frame over-reaches into its predecessor (MAG: 678
    # backwards timestamps in one night, down to -112 ms), where it is SLOWER it leaves a silent gap
    # (GYRO/ACC: 22 ms, no backwards stamp, looks perfectly clean). So derive the step from the
    # device's OWN clock — the previous frame's
    # last sample and this frame's are exactly `n` intervals apart — and fall back to nominal only when
    # that is unavailable or implausible.
    if ppi:
        step_ns: float | None = None  # per-beat events are never back-timed, so no step exists
    else:
        step_ns = 1e9 / (fs or SAMPLE_HZ[meas])
        if prev_last_ns is not None and raw:
            est = (last_ns - prev_last_ns) / n
            # Taken when 0 < est <= STEP_MAX_RATIO x nominal. A dropped frame or a restart inflates est past
            # that, so nominal stays and the stamps show the gap. Any amount FASTER: frames arrived closer
            # together than nominal (a burst or a BLE retransmit), and stepping back by the larger nominal
            # interval would reach past the previous frame's last sample and emit a backwards stamp. Clamp: a
            # frame may never start before its predecessor ended. This fabricates nothing — it only
            # refuses to over-reach. (It cannot rescue a frame whose own last_ns regressed: an
            # out-of-order notification carries an earlier device stamp, and we report the device
            # faithfully rather than invent a monotonic one. Observed once in ~80 k real MAG samples,
            # 2026-07-19.) est <= 0 is no step at all, so nominal stays.
            if 0 < est <= STEP_MAX_RATIO * step_ns:
                step_ns = est

    if scale is None:
        scale = axis_scale(meas)
    # §∅: a zero stamp is "missing" on every stream, not 2000-01-01. By design on PPI; on the others the
    # device sends it now and then, and back-timing from it wrote NEGATIVE stamps. The samples and their
    # host time stay, and the device column is empty.
    no_time = last_ns == 0
    for i, vals in enumerate(raw):
        # Subtract an INTEGER offset — never pull last_ns through float arithmetic. Polar ns-since-2000
        # is ~8.4e17, far past float64's 2^53 exact-integer limit, so `last_ns - back*step_ns` in floats
        # silently rounds the frame stamp to the nearest 128 ns (caught by the last-sample identity test).
        # 128, not 64: ns-since-2000 crossed 2^59 on 2018-04-07, so the double ULP has been 128 ns since
        # then and stays there until 2054. MEASURED in Polar's own output — 98.7 % of Polar Sensor
        # Logger's per-sample stamps are ≡ 0 mod 128 (its SDK does this arithmetic in float64), and the
        # 1.3 % that are not are exactly 1/73, the frame-last sample the SDK passes through unrounded.
        if step_ns is None:
            sns, phone = last_ns, arrival
        else:
            back = n - 1 - i
            sns = last_ns - int(round(back * step_ns))
            phone = arrival - _dt.timedelta(seconds=back * step_ns / 1e9)
        if scale != 1.0 and not ppi:  # never scale PPI — its tuple is hr/ms/ms/flags
            vals = tuple(v * scale for v in vals)
        out.append(
            Sample(
                phone=phone,
                sensor_ns=None if no_time else sns,
                t_ms=None if no_time else sns / 1e6,
                values=vals,
            )
        )
    return meas, out


# ── the frame probe's knobs ─────────────────────────────────────────────────────────────────────────
PROBE_FRAMES_DEFAULT = 400  # frames per measurement; the shipped cap, and the one a bad value takes


def probe_knobs(pcfg: dict, env: Mapping[str, str]) -> tuple[str | None, int]:
    """Read the PMD frame probe's output path and its per-measurement frame cap. PURE.

    The box config wins and the environment stays as the fallback (row
    `2026-12-12-pmd-frame-probe-reads-the-environment-alone`). A session owns `config.yaml` on the
    box and owns no unit file there, so a config write arms a one-night census at the next restart,
    where the environment form costs a tracked unit edit, a merge and a deploy wait.

    An absent, blank or non-string `path` reads as OFF, at both layers. A `max_frames` that is not a
    finite number of 1 or more falls through to the environment and then to `PROBE_FRAMES_DEFAULT`: a cap nobody
    chose is worse than the shipped one. A blank environment value reads as absent, so a unit file
    that exports an empty string arms nothing.

    Returns `(path or None, frames)`.
    """
    path = None
    for raw in (pcfg.get("path"), env.get("PMD_FRAME_PROBE")):
        if isinstance(raw, str) and raw.strip():
            path = raw
            break
    frames = None
    cand = pcfg.get("max_frames")
    if isinstance(cand, (int, float)) and not isinstance(cand, bool) and 1 <= cand < math.inf:
        frames = int(cand)
    if frames is None:
        # No default on the `get`: `str(None)` is "None", which `int` refuses exactly as a typo does,
        # so one refusal path covers an absent variable and an unusable one.
        try:
            env_n = int(str(env.get("PMD_FRAME_PROBE_N")).strip())
        except ValueError:
            env_n = 0
        if env_n >= 1:
            frames = env_n
    return path, PROBE_FRAMES_DEFAULT if frames is None else frames
