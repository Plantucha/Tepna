# tepna-capture — polar_pmd protocol tests
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
# The settings-response fixtures are REAL bytes captured from the H10 + Verity Sense on 2026-07-16 —
# the ones that proved the fixed START table was per-device-wrong (Verity ACC is 52 Hz, not 200).
import pytest
import struct
import sys
import types
import datetime as _dt

import polar_pmd as pmd
from _srcscan import module_source


def _i24_bytes(vals):
    """Little-endian signed int24 samples, the uncompressed ECG payload shape."""
    return b"".join(int(v).to_bytes(3, "little", signed=True) for v in vals)


def test_parse_features_bitmask():
    # control-feature flag 0x0F + a byte with bits {1,2,3,5,6} = ppg,acc,ppi,gyro,mag (0x6E)
    assert pmd.parse_features(bytes([0x0F, 0x6E])) == {1, 2, 3, 5, 6}
    assert pmd.parse_features(b"") == set()


def test_settings_ppg():
    s = pmd.parse_settings_response(bytes.fromhex("f0010100000001370001011600040104"))
    assert s == {0x00: [55], 0x01: [22], 0x04: [4]}  # 55 Hz, 22-bit, 4 channels
    assert pmd.chosen_rate(pmd.PPG, s) == 55


def test_settings_acc_verity_is_52hz_not_200():
    s = pmd.parse_settings_response(bytes.fromhex("f001020000000134000101100002010800040103"))
    assert s[0x00] == [52] and s[0x02] == [8] and s[0x04] == [3]
    assert pmd.chosen_rate(pmd.ACC, s) == 52  # the whole reason negotiation exists


def test_settings_mag_multi_rate_needs_range():
    s = pmd.parse_settings_response(bytes.fromhex("f00106000000040a001400320064000101100002013200040103"))
    assert s[0x00] == [10, 20, 50, 100] and s[0x02] == [50] and s[0x04] == [3]
    # 20 Hz is the PROJECT default (pmd._PREF_RATE), not the maximum on offer: heading changes
    # slowly in bed and body position comes from the ACC gravity vector, so 100 Hz would be 5x the disk
    # for no analysis gain. Deliberately below max — this asserts the choice, not just "some rate".
    assert pmd.chosen_rate(pmd.MAG, s) == 20
    assert pmd.chosen_rate(pmd.MAG, s) != max(s[0x00]), "must not silently revert to max()"
    # an explicit user override still wins, but only when the device offers it
    assert pmd.chosen_rate(pmd.MAG, s, 100) == 100
    assert pmd.chosen_rate(pmd.MAG, s, 33) == 20, "an unoffered rate must fall back, not be sent"


def test_an_unofferable_preference_takes_the_NEAREST_rate_not_the_MAXIMUM():
    """The Verity's ACC menu contains no 50, and `_PREF_RATE` asks for 50. The old fallback was
    `max(rates)` — it picked 416 Hz, the most expensive entry, eight times the rate for a stream whose
    only consumer is a 4 Hz motion grid. Measured on the box 2026-08-10: ten hours of ACC at 416 Hz,
    ~20 MB/h against ~2.5, purely because the device's list has no 50 in it."""
    verity_acc = {0x00: [26, 52, 104, 208, 416]}
    assert pmd.chosen_rate(pmd.ACC, verity_acc) == 52
    assert pmd.chosen_rate(pmd.ACC, verity_acc) != max(verity_acc[0x00]), (
        "regressed to max() — the most expensive entry is never the right answer to 'not offered'"
    )
    # H10 ACC has no 50 either in some firmwares; 25/50/100/200 does, so the exact match still wins.
    assert pmd.chosen_rate(pmd.ACC, {0x00: [25, 50, 100, 200]}) == 50


def test_a_TIE_goes_to_the_lower_rate():
    """Equidistant is a real case (target 50 against [25, 75]). Cheaper in battery, radio and disk, and
    nothing in this suite needs the headroom — so the tie-break is stated rather than incidental."""
    assert pmd.chosen_rate(pmd.ACC, {0x00: [25, 75]}) == 25
    assert pmd.chosen_rate(pmd.ACC, {0x00: [75, 25]}) == 25, "order of the device's menu must not matter"


def test_an_unofferable_USER_rate_lands_nearest_to_WHAT_WAS_ASKED():
    """An operator who configures 100 on a device offering [26,52,104,208,416] means 'about 100', not
    'whatever the project default degrades to'. Nearest-to-intent is 104; nearest-to-_PREF_RATE would
    be 52, which silently halves a deliberate choice."""
    assert pmd.chosen_rate(pmd.ACC, {0x00: [26, 52, 104, 208, 416]}, 100) == 104


def test_an_EMPTY_menu_keeps_the_vendor_default_because_no_rate_is_SENT():
    """Deliberately NOT the configured value. `build_start` emits a rate TLV only when the device
    reported a menu, so with none the device runs at its own default and SAMPLE_HZ is what actually
    happens on the wire. Returning the config here would be a claim about the wire that is untrue — and
    this value feeds back-timing and ring sizing, where a wrong rate corrupts sample timestamps."""
    assert pmd.chosen_rate(pmd.ACC, {}) == pmd.SAMPLE_HZ.get(pmd.ACC, 0)
    assert pmd.chosen_rate(pmd.ACC, {}, 100) == pmd.SAMPLE_HZ.get(pmd.ACC, 0), (
        "a configured rate cannot be reported as chosen when no rate was requested"
    )


def test_settings_response_rejects_error_status():
    # byte[3] != 0x00 (error) → empty
    assert pmd.parse_settings_response(bytes.fromhex("f0010105000000")) == {}


def test_build_start_from_negotiated_settings():
    s = pmd.parse_settings_response(bytes.fromhex("f00105000000013400010110000201d007040103"))  # gyro
    # SR 52 (0x34), RES 16, RANGE 2000 (0x07d0), CH 3 (u8) — exactly what the device offered.
    assert pmd.build_start(pmd.GYRO, s) == bytes.fromhex("020500013400010110000201d007040103")


def test_channels_is_u8_in_start():
    s = {0x00: [55], 0x01: [22], 0x04: [4]}
    cmd = pmd.build_start(pmd.PPG, s)
    # …04 01 04 — CHANNELS setting id 0x04, count 1, value 0x04 as ONE byte (u16 → device rejects 0x05)
    assert cmd.endswith(bytes([0x04, 0x01, 0x04]))


def test_decode_uncompressed_ecg_frame():
    last_ns = 599636646177065964
    header = bytes([pmd.ECG]) + last_ns.to_bytes(8, "little") + bytes([0x00])  # meas, ns, frame_type=0
    payload = (4).to_bytes(3, "little", signed=True) + (2).to_bytes(3, "little", signed=True)
    meas, samples = pmd.decode_frame(header + payload, _dt.datetime(2026, 7, 16, 21, 34, 53))
    assert meas == pmd.ECG and len(samples) == 2
    assert samples[0].values == (4,) and samples[-1].values == (2,)
    assert samples[-1].sensor_ns == last_ns  # last sample carries the frame's last_ns


def test_decode_frame_fs_override():
    # ACC differs per device — decode_frame must honour the negotiated fs for back-timing
    last_ns = 1_000_000_000
    header = bytes([pmd.ACC]) + last_ns.to_bytes(8, "little") + bytes([0x01])  # uncompressed acc (base==1)
    payload = b"".join(v.to_bytes(2, "little", signed=True) for v in (1, 2, 3, 4, 5, 6))  # 2 samples xyz
    meas, samples = pmd.decode_frame(header + payload, _dt.datetime(2026, 7, 16), fs=52)
    assert meas == pmd.ACC and len(samples) == 2 and samples[0].values == (1, 2, 3)
    # back-timing at 52 Hz: first sample is one step (1/52 s) before last
    step_ns = int(1e9 / 52)
    assert samples[0].sensor_ns == last_ns - step_ns


# ── Full-frame decode known-answers (TEST-AUDIT-FINDINGS-FOLLOWUPS §2) ──────────────────────────────
# The older decode tests assert only samples[0]/[-1] values + the last sensor_ns, so mutations to the
# per-sample loop stride/offset, _i24, the PPG path (untested entirely), and the back-timing of the
# MIDDLE samples all survived. These pin EVERY sample value AND every back-timed sensor_ns/t_ms — a
# real decode/timestamp corruption reds here. Inputs are hand-chosen constants; expected timestamps
# follow the Clock-Contract back-timing sensor_ns = last_ns − (n−1−i)·int(1e9/fs).
def _i24le(v):
    return (v & 0xFFFFFF).to_bytes(3, "little")


def _pmd_header(meas, last_ns, frame_type):
    return bytes([meas]) + last_ns.to_bytes(8, "little") + bytes([frame_type])


def test_decode_ecg_full_frame_every_sample_and_timestamp():
    fs, last_ns = 130, 1_000_000_000
    vals = [100, -100, 50_000]  # 3 int24 ECG samples (µV)
    payload = b"".join(_i24le(v) for v in vals)
    meas, s = pmd.decode_frame(_pmd_header(pmd.ECG, last_ns, 0x00) + payload, _dt.datetime(2026, 7, 16), fs=fs)
    assert meas == pmd.ECG and len(s) == 3  # stride-3 loop must yield EXACTLY 3
    assert [x.values for x in s] == [(100,), (-100,), (50_000,)]  # every value, in order (kills _i24 / stride)
    # The offset is ROUNDED per sample, not truncated-then-multiplied: 1e9/130 = 7692307.69 ns, so the old
    # int(step)*back accumulated 0.69 ns of error per sample (138 ns at back=200). Each stamp is now within
    # half a nanosecond of the ideal, for any frame length.
    assert [x.sensor_ns for x in s] == [last_ns - round(2 * 1e9 / fs), last_ns - round(1e9 / fs), last_ns]
    assert all(abs((last_ns - x.sensor_ns) - k * 1e9 / fs) <= 0.5 for k, x in zip((2, 1, 0), s))
    assert s[0].t_ms == s[0].sensor_ns / 1e6  # t_ms tracks sensor_ns exactly


def test_decode_ppg_full_frame_all_channels():
    # PPG had ZERO decode coverage — this pins the 4-channel (3 LED + ambient) int24 unpack.
    fs, last_ns = 55, 2_000_000_000
    rows = [(1, 2, 3, 100), (4, 5, 6, 200)]  # 2 samples × 4 channels
    payload = b"".join(_i24le(c) for row in rows for c in row)
    meas, s = pmd.decode_frame(_pmd_header(pmd.PPG, last_ns, 0x00) + payload, _dt.datetime(2026, 7, 16), fs=fs)
    assert meas == pmd.PPG and len(s) == 2
    assert [x.values for x in s] == [
        (1, 2, 3, 100),
        (4, 5, 6, 200),
    ]  # every channel of every sample (kills the 12-stride / offsets)
    step = int(1e9 / fs)
    assert [x.sensor_ns for x in s] == [last_ns - step, last_ns]


def test_decode_acc_full_frame_every_sample():
    # strengthens the fs-override test: assert ALL samples' xyz (the old test checked only samples[0],
    # so a "read offset 0 for every sample" bug — constant ACC — survived).
    fs, last_ns = 52, 3_000_000_000
    rows = [(10, 20, 30), (40, 50, 60), (70, 80, 90)]  # 3 int16 xyz samples
    payload = b"".join(v.to_bytes(2, "little", signed=True) for row in rows for v in row)
    meas, s = pmd.decode_frame(_pmd_header(pmd.ACC, last_ns, 0x01) + payload, _dt.datetime(2026, 7, 16), fs=fs)
    assert meas == pmd.ACC and len(s) == 3
    assert [x.values for x in s] == [
        (10, 20, 30),
        (40, 50, 60),
        (70, 80, 90),
    ]  # distinct per sample (kills constant-offset / stride)
    step = int(1e9 / fs)
    assert [x.sensor_ns for x in s] == [last_ns - 2 * step, last_ns - step, last_ns]


# ── Compressed/delta + GYRO/MAG/PPI decode known-answers (FOLLOWUPS §2, wave 2) ─────────────────────
# _decode_delta (the Verity compressed path) + the GYRO/MAG/PPI decode branches had ZERO value coverage.
# LSB-first bit-packer mirrors _decode_delta.read(): value bit i lands at stream bit (start+i).
def _packbits(fields):  # fields: [(value, nbits), ...]
    bits = []
    for v, n in fields:
        bits += [(v >> i) & 1 for i in range(n)]
    while len(bits) % 8:
        bits.append(0)
    out = bytearray(len(bits) // 8)
    for i, b in enumerate(bits):
        if b:
            out[i >> 3] |= 1 << (i & 7)
    return bytes(out)


def test_decode_delta_ecg_reference_plus_accumulated_deltas():
    # NEGATIVE 24-bit ref (pins the SIGNED reference read), then block delta_size=4 count=3 deltas +2,-1,+3
    payload = _packbits([(-1000, 24), (4, 8), (3, 8), (2, 4), (-1, 4), (3, 4)])
    assert pmd._decode_delta(payload, channels=1, ref_bits=24) == [(-1000,), (-998,), (-999,), (-996,)]


def test_decode_delta_ppg_four_channels():
    # Verity PPG: 4 channels (3 LED + ambient), 24-bit ref, 5-bit deltas, 2 delta samples
    ref = [(10, 24), (20, 24), (30, 24), (40, 24)]
    blk = [(5, 8), (2, 8), (1, 5), (-1, 5), (2, 5), (-2, 5), (0, 5), (3, 5), (-3, 5), (1, 5)]
    got = pmd._decode_delta(_packbits(ref + blk), channels=4, ref_bits=24)
    assert got == [(10, 20, 30, 40), (11, 19, 32, 38), (11, 22, 29, 39)]  # each channel accumulates independently


def test_decode_delta_acc_three_channels_16bit_ref():
    ref = [(-100, 16), (200, 16), (-300, 16)]  # negatives pin the signed 16-bit reference read
    blk = [(3, 8), (2, 8), (1, 3), (-1, 3), (0, 3), (2, 3), (0, 3), (-2, 3)]
    got = pmd._decode_delta(_packbits(ref + blk), channels=3, ref_bits=16)
    assert got == [(-100, 200, -300), (-99, 199, -300), (-97, 199, -302)]


def test_decode_frame_routes_and_backtimes_a_delta_ppg_frame():
    # frame_type high bit 0x80 → compressed; decode_frame must route to _decode_delta AND back-time
    fs, last_ns = 55, 5_000_000_000
    ref = [(10, 24), (20, 24), (30, 24), (40, 24)]
    blk = [(5, 8), (1, 8), (1, 5), (1, 5), (1, 5), (1, 5)]  # 1 delta sample → 2 samples total
    payload = _packbits(ref + blk)
    meas, s = pmd.decode_frame(_pmd_header(pmd.PPG, last_ns, 0x80) + payload, _dt.datetime(2026, 7, 16), fs=fs)
    assert meas == pmd.PPG and [x.values for x in s] == [(10, 20, 30, 40), (11, 21, 31, 41)]
    step = int(1e9 / fs)
    assert [x.sensor_ns for x in s] == [last_ns - step, last_ns]


def test_decode_gyro_uncompressed_frame():
    # Values come out SCALED to dps. The wire carries raw int16; the device's range=2000 / 16-bit means
    # one LSB is 2000/2^15 dps. Asserting the raw ints here is what let the units defect ship: the file
    # said [dps] while carrying LSB, and a resting arm read 47 dps instead of ~2.9 (PMD-DECODE-SCALE-AND-RATE).
    fs, last_ns = 52, 6_000_000_000
    rows = [(-5, 6, -7), (8, -9, 10)]
    k = 2000 / 32768
    payload = b"".join(v.to_bytes(2, "little", signed=True) for row in rows for v in row)
    meas, s = pmd.decode_frame(_pmd_header(pmd.GYRO, last_ns, 0x00) + payload, _dt.datetime(2026, 7, 16), fs=fs)
    assert meas == pmd.GYRO
    assert [x.values for x in s] == [(-5 * k, 6 * k, -7 * k), (8 * k, -9 * k, 10 * k)]


@pytest.mark.parametrize("meas,rng", [(pmd.GYRO, 2000), (pmd.MAG, 50)])
def test_a_DELTA_gyro_or_mag_frame_reads_through_the_delta_reader(meas, rng):
    """API sweep, 2026-12-14 (polar_pmd.py, the GYRO/MAG delta arm). The uncompressed arm below it
    tests only `base == 0`, and `base` masks the delta bit off, so frame type 0x80 matches it too.
    Without the delta arm the frame does not fail: the int16 reader takes the reference as one sample
    and drops the deltas. Two samples, back-timed, pin the arm; the int16 reader would give one."""
    fs, last_ns = 52, 8_000_000_000
    ref = [(-100, 16), (200, 16), (-300, 16)]
    blk = [(3, 8), (1, 8), (1, 3), (-1, 3), (2, 3)]  # 1 delta sample → 2 samples total
    k = rng / 32768
    got_meas, s = pmd.decode_frame(
        _pmd_header(meas, last_ns, 0x80) + _packbits(ref + blk), _dt.datetime(2026, 12, 14), fs=fs
    )
    assert got_meas == meas
    assert [x.values for x in s] == [(-100 * k, 200 * k, -300 * k), (-99 * k, 199 * k, -298 * k)]
    step = int(1e9 / fs)
    assert [x.sensor_ns for x in s] == [last_ns - step, last_ns]


def test_decode_mag_uncompressed_frame():
    fs, last_ns = 50, 7_000_000_000
    rows = [(11, -22, 33), (-44, 55, -66)]
    k = 50 / 32768  # range=50 gauss, 16-bit
    payload = b"".join(v.to_bytes(2, "little", signed=True) for row in rows for v in row)
    meas, s = pmd.decode_frame(_pmd_header(pmd.MAG, last_ns, 0x00) + payload, _dt.datetime(2026, 7, 16), fs=fs)
    assert meas == pmd.MAG
    assert [x.values for x in s] == [(11 * k, -22 * k, 33 * k), (-44 * k, 55 * k, -66 * k)]


def test_acc_is_native_mg_and_must_not_be_scaled():
    """THE trap in this area: GYRO/MAG need range/2^15, ACC does NOT — Polar delivers it already in mg
    (a resting H10 reads 1000.9 mg per-sample gravity). "Unifying" the IMU scaling breaks the one stream
    that was always right, and the break is invisible without a magnitude check."""
    assert pmd.axis_scale(pmd.ACC) == 1.0
    assert pmd.axis_scale(pmd.ECG) == 1.0 and pmd.axis_scale(pmd.PPG) == 1.0 and pmd.axis_scale(pmd.PPI) == 1.0
    assert pmd.axis_scale(pmd.GYRO) != 1.0 and pmd.axis_scale(pmd.MAG) != 1.0
    last_ns = 5_000_000_000
    payload = b"".join(v.to_bytes(2, "little", signed=True) for v in (377, -66, 932))
    _, s = pmd.decode_frame(_pmd_header(pmd.ACC, last_ns, 0x01) + payload, _dt.datetime(2026, 7, 16), fs=52)
    assert s[0].values == (377, -66, 932), "ACC must pass through untouched, in mg"


def test_axis_scale_prefers_the_device_reported_range_over_the_default():
    # The device's own negotiation is authoritative; DEFAULT_RANGE is only the fallback.
    assert pmd.axis_scale(pmd.GYRO, {0x01: [16], 0x02: [1000]}) == 1000 / 32768
    assert pmd.axis_scale(pmd.MAG, {0x01: [16], 0x02: [16]}) == 16 / 32768
    assert pmd.axis_scale(pmd.GYRO, {}) == pmd.DEFAULT_RANGE[pmd.GYRO] / 32768  # no settings → default
    assert pmd.axis_scale(pmd.GYRO, {0x01: [12], 0x02: [2000]}) == 2000 / 2048  # resolution honoured


def test_the_SOURCE_says_the_DEVICE_reported_the_range_and_names_both_numbers():
    """A scaled column records no scale. The source is how a later reader learns which range and
    resolution produced the dps it is holding, and who said so."""
    assert pmd.axis_scale_source(pmd.GYRO, {0x01: [16], 0x02: [1000]}) == (
        1000 / 32768,
        "device-reported: range=1000 dps, resolution=16 bits",
    )
    assert pmd.axis_scale_source(pmd.MAG, {0x01: [16], 0x02: [16]}) == (
        16 / 32768,
        "device-reported: range=16 gauss, resolution=16 bits",
    )


def test_an_UNANSWERED_settings_query_reads_as_a_GUESS_and_never_as_a_device_reading():
    """∅ The same lesson `start_for_reply` carries: a query the device never answered parses to `{}`,
    and the factor that follows is this module's, not the device's."""
    guess = "fixed table for range and resolution — the settings reply named none; range=2000 dps, resolution=16 bits"
    for settings in ({}, None, {0x02: [0], 0x01: [0]}, {0x04: [3]}):
        factor, why = pmd.axis_scale_source(pmd.GYRO, settings)
        assert factor == 2000 / 32768, settings
        assert why == guess, settings
        assert "device-reported" not in why, settings


def test_a_PARTIAL_settings_reply_names_only_the_HALF_the_fixed_table_filled():
    assert pmd.axis_scale_source(pmd.GYRO, {0x02: [250]}) == (
        250 / 32768,
        "fixed table for resolution — the settings reply named none; range=250 dps, resolution=16 bits",
    )
    assert pmd.axis_scale_source(pmd.GYRO, {0x01: [12]}) == (
        2000 / 2048,
        "fixed table for range — the settings reply named none; range=2000 dps, resolution=12 bits",
    )


def test_a_NATIVE_stream_scales_by_ONE_and_says_so_rather_than_naming_a_range():
    for meas in (pmd.ACC, pmd.ECG, pmd.PPG, pmd.PPI):
        assert pmd.axis_scale_source(meas) == (1.0, pmd.SCALE_NATIVE)
        assert pmd.axis_scale_source(meas, {0x01: [16], 0x02: [1000]}) == (1.0, pmd.SCALE_NATIVE)
    assert pmd.SCALE_NATIVE == "native: Polar delivers this stream in physical units"
    assert "range" not in pmd.SCALE_NATIVE


def test_a_GUESSED_2000_dps_RANGE_misreads_a_250_dps_session_by_EIGHT():
    """Why the second value exists. The stored corpus carries GYRO files at both 61.035 and 7.629 mdps
    per LSB, so both ranges occur, and the fixed table's guess is not a safe stand-in for either."""
    guessed, why_guessed = pmd.axis_scale_source(pmd.GYRO, {})
    reported, why_reported = pmd.axis_scale_source(pmd.GYRO, {0x01: [16], 0x02: [250]})
    assert guessed / reported == 8.0
    assert round(guessed * 1000, 3) == 61.035 and round(reported * 1000, 3) == 7.629
    assert why_guessed != why_reported


def test_axis_scale_returns_THE_FACTOR_OF_THE_SOURCE_FORM_for_every_settings_shape():
    """The thin form stays exactly the old answer, so no existing caller moved."""
    for meas in (pmd.GYRO, pmd.MAG, pmd.ACC, pmd.ECG):
        for settings in (None, {}, {0x01: [16], 0x02: [500]}, {0x02: [1000]}, {0x01: [12]}):
            assert pmd.axis_scale(meas, settings) == pmd.axis_scale_source(meas, settings)[0]


def test_ppi_values_are_never_scaled():
    """PPI's tuple is (hr, pp_ms, err_ms, flags) — counts and milliseconds, not axis readings. A scale
    factor applied here would corrupt beat intervals into nonsense."""
    last_ns = 8_000_000_000
    payload = bytes([60, 0xE8, 0x03, 0x05, 0x00, 0x02])
    _, s = pmd.decode_frame(
        _pmd_header(pmd.PPI, last_ns, 0x00) + payload, _dt.datetime(2026, 7, 16), fs=1, scale=0.061035
    )
    assert s[0].values == (60, 1000, 5, 0x02), "PPI must ignore the scale factor entirely"


def test_decode_ppi_events_not_backtimed():
    # PPI: per-beat event — hr(u8), pp_ms(u16 LE), err_ms(u16 LE), flags(u8); NOT back-timed (all == last_ns)
    last_ns = 8_000_000_000
    beats = [(60, 1000, 5, 0x02), (62, 970, 3, 0x06)]
    payload = b"".join(
        bytes([hr]) + pp.to_bytes(2, "little") + err.to_bytes(2, "little") + bytes([fl]) for hr, pp, err, fl in beats
    )
    meas, s = pmd.decode_frame(_pmd_header(pmd.PPI, last_ns, 0x00) + payload, _dt.datetime(2026, 7, 16))
    assert meas == pmd.PPI and [x.values for x in s] == [(60, 1000, 5, 0x02), (62, 970, 3, 0x06)]
    assert [x.sensor_ns for x in s] == [last_ns, last_ns]  # per-beat events share the frame stamp


def test_h10_acc_uses_the_project_rate_not_the_maximum():
    """The H10 offers 25/50/100/200 Hz and used to run at 200 — 369 MB/night, 30% of everything the box
    wrote — because the preferred value was 52, which the H10 does not offer, so it fell through to
    max(). 50 Hz is the project choice (actigraphy convention, ample for posture/effort/activity)."""
    s = {0x00: [25, 50, 100, 200], 0x01: [16], 0x02: [2, 4, 8]}
    assert pmd.chosen_rate(pmd.ACC, s) == 50
    assert pmd.chosen_rate(pmd.ACC, s) != max(s[0x00]), "regressed to max() — check _PREF_RATE is offered"
    # the Verity offers only 52, so it must still take that rather than failing to match the 50 default
    assert pmd.chosen_rate(pmd.ACC, {0x00: [52]}) == 52


def test_in_charger_is_transient_not_a_bad_request():
    """A Polar on its dock refuses every PMD START with 0x0D. That is the device working as designed:
    the caller must retry, NOT tear the stream down (which deleted the file and unregistered the card,
    leaving the stream dead after the sensor came off the charger — the link survives charging, so
    nothing re-ran the negotiation)."""
    assert pmd.is_transient(0x0D)  # in_charger
    assert pmd.is_transient(0x0C)  # invalid_state
    assert not pmd.is_started(0x0D)


def test_started_and_transient_are_disjoint_and_dont_swallow_real_rejections():
    assert pmd.is_started(0x00) and pmd.is_started(0x06)
    assert not (pmd.STARTED_STATUS & pmd.TRANSIENT_STATUS)
    # genuine settings rejections must stay in NEITHER bucket, or a real fault renders as "charging"
    for bad in (0x01, 0x02, 0x03, 0x04, 0x05, 0x07, 0x08, 0x09, 0x0A, 0x0B, 0xFF):
        assert not pmd.is_started(bad), hex(bad)
        assert not pmd.is_transient(bad), hex(bad)


# ── Frame-seam: which timestamp column is a SAMPLE CLOCK ────────────────────────────────────────────
# Measured on a real 2.4 M-row corpus (2026-07-18): the device column has ZERO backward steps, while
# the Phone/arrival column steps backwards at ~0.5-0.8 % of rows — always at an exact frame boundary
# (ECG frame = 73 samples), median ~1.8 samples, worst 42 (a BLE stall that bunched notifications).
#
# That is INHERENT, not a bug to filter away: `phone` back-times each frame from its own notification
# arrival, and BLE arrival jitters; the device clock does not. Smoothing `phone` would fabricate
# precision the arrival stamp does not have and would destroy the only record of real link timing.
# So the contract is: **`phone` is arrival, NOT a sample clock — sensor_ns/t_ms is the sample clock.**
# These tests pin the property every consumer is entitled to rely on.


def _frame(meas, last_ns, n, fs, channels=1):
    """Build an uncompressed frame of `n` samples ending at device time `last_ns`."""
    import struct

    head = bytes([meas]) + struct.pack("<Q", last_ns)
    if meas == pmd.ECG:
        return head + bytes([0x00]) + b"".join(int(0).to_bytes(3, "little", signed=True) for _ in range(n))
    ftype = 0x01 if meas == pmd.ACC else 0x00  # ACC uncompressed is frame_type 1; GYRO/MAG are 0
    return head + bytes([ftype]) + b"".join(struct.pack("<hhh", 0, 0, 0) for _ in range(n))


def test_device_clock_is_strictly_increasing_within_a_frame():
    import datetime as _d

    _, s = pmd.decode_frame(_frame(pmd.ECG, 1_000_000_000, 73, 130), _d.datetime(2026, 7, 18), fs=130)
    assert len(s) == 73
    ns = [x.sensor_ns for x in s]
    assert all(b > a for a, b in zip(ns, ns[1:])), "device clock must be strictly increasing"
    assert ns[-1] == 1_000_000_000, "last sample must carry the frame's own device timestamp"


def test_device_clock_does_not_step_backwards_across_a_frame_seam():
    """The seam case: two back-to-back frames. The device column must stay monotonic across the join
    even though each frame is back-timed independently — this is the property the Phone column LACKS."""
    import datetime as _d

    step = int(1e9 / 130)
    a_last = 1_000_000_000
    b_last = a_last + 73 * step  # next frame, exactly one frame later
    arr = _d.datetime(2026, 7, 18)
    _, a = pmd.decode_frame(_frame(pmd.ECG, a_last, 73, 130), arr, fs=130)
    _, b = pmd.decode_frame(_frame(pmd.ECG, b_last, 73, 130), arr, fs=130)
    joined = [x.sensor_ns for x in a + b]
    assert all(y > x for x, y in zip(joined, joined[1:])), "device clock stepped backwards at the seam"


def _seam(meas, n, true_fs, nominal_fs, a_last=800_000_000_000_000_000):
    """Two back-to-back frames from a device whose REAL rate is `true_fs` while we negotiated `nominal_fs`.
    Returns the decoded halves, the second one seam-anchored on the first."""
    import datetime as _d

    true_step = 1e9 / true_fs
    b_last = a_last + round(n * true_step)
    arr = _d.datetime(2026, 7, 19)
    _, a = pmd.decode_frame(_frame(meas, a_last, n, nominal_fs), arr, fs=nominal_fs)
    _, b = pmd.decode_frame(_frame(meas, b_last, n, nominal_fs), arr, fs=nominal_fs, prev_last_ns=a_last)
    return a, b, true_step


def _seam_unanchored(meas, n, true_fs, nominal_fs, a_last=800_000_000_000_000_000):
    """The same two frames decoded WITHOUT the seam anchor — i.e. the pre-fix behaviour, since omitting
    prev_last_ns falls back to the nominal step. Used to prove the anchor is load-bearing."""
    import datetime as _d

    b_last = a_last + round(n * 1e9 / true_fs)
    arr = _d.datetime(2026, 7, 19)
    _, a = pmd.decode_frame(_frame(meas, a_last, n, nominal_fs), arr, fs=nominal_fs)
    _, b = pmd.decode_frame(_frame(meas, b_last, n, nominal_fs), arr, fs=nominal_fs)
    return a, b


def test_backtiming_uses_the_device_clock_when_the_true_rate_is_FASTER_than_nominal():
    """MAG's real case: 20.516 Hz behind a nominal 20. Stepping back by the nominal 50 ms over-reaches into
    the previous frame — that produced 678 backwards timestamps in one night (to -112 ms)."""
    # DIRECTION 1 — without the anchor the seam goes BACKWARDS. If this ever stops holding, the test below
    # has stopped testing anything.
    ua, ub = _seam_unanchored(pmd.MAG, 100, true_fs=20.516, nominal_fs=20)
    assert ub[0].sensor_ns < ua[-1].sensor_ns, "unanchored MAG seam must overlap — else this fixture is inert"

    # DIRECTION 2 — with it, monotonic, and spaced by exactly one TRUE interval.
    a, b, true_step = _seam(pmd.MAG, 100, true_fs=20.516, nominal_fs=20)
    joined = [x.sensor_ns for x in a + b]
    assert all(y > x for x, y in zip(joined, joined[1:])), "device clock stepped backwards at the seam"
    assert abs((b[0].sensor_ns - a[-1].sensor_ns) - true_step) <= 1, "seam gap must equal one TRUE interval"


def test_backtiming_uses_the_device_clock_when_the_true_rate_is_SLOWER_than_nominal():
    """GYRO/ACC's real case: 51.68 Hz behind a nominal 52. This sign leaves a silent GAP instead of an
    overlap, so it never trips a monotonicity check — it looked clean for as long as the defect existed.
    Monotonicity alone is NOT sufficient here; the seam SPACING is the assertion that bites."""
    # DIRECTION 1 — unanchored, the seam is still monotonic (which is exactly why this hid) but the gap is
    # wrong: it is short by the rate error, silently compressing every frame.
    ua, ub = _seam_unanchored(pmd.GYRO, 188, true_fs=51.684, nominal_fs=52)
    assert ub[0].sensor_ns > ua[-1].sensor_ns, "unanchored SLOWER seam stays monotonic — the silent case"
    assert abs((ub[0].sensor_ns - ua[-1].sensor_ns) - 1e9 / 51.684) > 1e5, "unanchored gap must be wrong"

    # DIRECTION 2 — anchored, the gap is exactly one true interval.
    a, b, true_step = _seam(pmd.GYRO, 188, true_fs=51.684, nominal_fs=52)
    joined = [x.sensor_ns for x in a + b]
    assert all(y > x for x, y in zip(joined, joined[1:]))
    assert abs((b[0].sensor_ns - a[-1].sensor_ns) - true_step) <= 1, "seam gap must equal one TRUE interval"
    assert b[0].sensor_ns - a[-1].sensor_ns > 1e9 / 52, "true interval is LONGER than the nominal one"


def test_backtiming_falls_back_to_nominal_on_the_first_frame_after_connect():
    import datetime as _d

    n, fs, last_ns = 73, 130, 1_000_000_000
    _, s = pmd.decode_frame(_frame(pmd.ECG, last_ns, n, fs), _d.datetime(2026, 7, 19), fs=fs)  # prev=None
    assert s[-1].sensor_ns == last_ns
    assert abs((s[-1].sensor_ns - s[0].sensor_ns) - (n - 1) * 1e9 / fs) <= 1


def test_backtiming_rejects_an_implausible_step_from_a_dropped_frame():
    """A dropped frame inflates (last_ns - prev_last_ns), which would stretch the estimated step and smear
    the frame across the gap. Past `STEP_MAX_RATIO` the estimate must be discarded for nominal."""
    import datetime as _d

    n, fs, last_ns = 100, 20, 800_000_000_000_000_000
    stale = last_ns - round(5 * n * 1e9 / fs)  # as if 4 frames went missing
    _, s = pmd.decode_frame(_frame(pmd.MAG, last_ns, n, fs), _d.datetime(2026, 7, 19), fs=fs, prev_last_ns=stale)
    span = s[-1].sensor_ns - s[0].sensor_ns
    assert abs(span - (n - 1) * 1e9 / fs) <= 1, "must fall back to the nominal step, not stretch to the gap"


def test_a_frame_never_reaches_back_past_its_predecessor():
    """Frames arriving CLOSER than nominal (burst / BLE retransmit) fail the plausibility band, and the
    nominal fallback would over-reach into the previous frame. The clamp forbids that."""
    import datetime as _d

    n, fs = 100, 20
    prev = 800_000_000_000_000_000
    last_ns = prev + round(n * 1e9 / fs * 0.5)  # half a frame's worth of device time — way off-band
    _, s = pmd.decode_frame(_frame(pmd.MAG, last_ns, n, fs), _d.datetime(2026, 7, 19), fs=fs, prev_last_ns=prev)
    assert s[0].sensor_ns > prev, "frame reached back past the previous frame's last sample"
    assert s[-1].sensor_ns == last_ns


def test_an_out_of_order_frame_is_reported_faithfully_not_invented():
    """If the DEVICE's own last_ns regresses (out-of-order notification — seen once in ~80 k real MAG
    samples), no step can make the stamp monotonic. We report what the device said rather than fabricate;
    the Clock Contract's rule is that a bad stamp must stay visible."""
    import datetime as _d

    prev = 800_000_000_000_000_000
    last_ns = prev - 78_000_000  # device went backwards 78 ms
    _, s = pmd.decode_frame(_frame(pmd.MAG, last_ns, 1, 20), _d.datetime(2026, 7, 19), fs=20, prev_last_ns=prev)
    assert s[-1].sensor_ns == last_ns, "must carry the device's own (regressed) stamp, not a synthesised one"


def test_frame_stamp_survives_a_real_18_digit_polar_timestamp():
    """Polar ns-since-2000 is ~8.4e17, past float64's 2^53 exact-integer limit. Pulling last_ns through
    float arithmetic silently rounds the frame stamp to ~64 ns."""
    import datetime as _d

    last_ns = 837_766_660_046_534_119  # a real Verity stamp from 2026-07-19
    _, s = pmd.decode_frame(_frame(pmd.MAG, last_ns, 100, 20), _d.datetime(2026, 7, 19), fs=20)
    assert s[-1].sensor_ns == last_ns, "last sample must carry the frame's exact device timestamp"


def test_ppi_is_arrival_stamped_not_back_timed():
    """PPI/HR carry per-beat events, so they are NOT back-timed (back=0) — which is exactly why their
    Phone column measures monotonic on real files while ECG/ACC/PPG's does not. PulseDex reads the
    Phone column and has a one-way two-pointer matcher, so it depends on this."""
    import datetime as _d

    arr = _d.datetime(2026, 7, 18, 3, 0, 0)
    payload = b"".join(bytes([60, 0xE8, 0x03, 0x00, 0x00, 0x00]) for _ in range(4))
    _, s = pmd.decode_frame(
        bytes([pmd.PPI]) + (1_000_000_000).to_bytes(8, "little") + bytes([0x00]) + payload, arr, fs=1
    )
    assert len(s) == 4
    assert all(x.phone == arr for x in s), "PPI must be arrival-stamped, never back-timed"


# ── Corrupt/misaligned Verity delta frames must NOT emit garbage rows (PMD-DECODE §defect-2) ──────────
def test_decode_delta_rejects_an_impossible_delta_size():
    """A block whose deltaSize exceeds the sample resolution is a misread header — the source of the
    sparse 1e38 garbage rows. Decode must stop at it, keeping only the valid reference sample."""
    ref = [(-100, 16), (200, 16), (-300, 16)]
    bad = [(20, 8), (2, 8)]  # deltaSize 20 > ref_bits 16 → impossible → break
    got = pmd._decode_delta(_packbits(ref + bad), channels=3, ref_bits=16)
    assert got == [(-100, 200, -300)]  # no fabricated deltas past the corrupt header


def test_decode_delta_stops_when_a_sample_leaves_the_adc_range():
    """A valid-width delta stream that ACCUMULATES past the ref_bits range is corruption, not signal —
    decode stops before emitting the out-of-range sample (which downstream had no clamp for)."""
    # 1 channel, 16-bit ref=0, 15-bit deltas of +16383: 0 → 16383 → 32766 → 49149(out of ±32768) → stop
    payload = _packbits([(0, 16), (15, 8), (3, 8), (16383, 15), (16383, 15), (16383, 15)])
    got = pmd._decode_delta(payload, channels=1, ref_bits=16)
    assert got == [(0,), (16383,), (32766,)]  # 49149 (>= 32768) is rejected, not written
    assert all(-32768 <= v < 32768 for (v,) in got)  # every emitted sample is within the ADC range


def test_decode_delta_still_decodes_a_valid_boundary_sample():
    """The clamp must not reject a LEGITIMATE edge value — a sample landing exactly on the range bound."""
    # ref=0, one +32767 delta (17 bits needed for the value, but 16-bit signed max is +32767) → lands at max
    payload = _packbits([(0, 16), (16, 8), (1, 8), (32767, 16)])
    got = pmd._decode_delta(payload, channels=1, ref_bits=16)
    assert got == [(0,), (32767,)]  # 32767 is in range (< 32768) → kept


# ── offline recording: one bit on the measurement byte (2026-08-02) ──────────────────────────────────
#
# The Verity's onboard recording is not a new subsystem — it is the SAME negotiated START command with
# bit 7 set on the measurement-type byte (PmdRecordingType.OFFLINE = 1, `asBitField() = numVal shl 7`).
# That makes the bit position the entire contract: off by one and the device is told to record a
# DIFFERENT measurement type, or to stream live when we meant to record.


def test_offline_sets_bit_seven_of_the_measurement_byte_and_nothing_else():
    online = pmd.START[pmd.PPG]
    offline = pmd.as_offline(online)
    assert offline[1] == online[1] | 0x80
    assert offline[0] == online[0], "the op byte is untouched"
    assert offline[2:] == online[2:], "the negotiated settings payload is carried verbatim"
    assert len(offline) == len(online)


def test_the_offline_bit_does_not_collide_with_any_real_measurement_type():
    """0x80 is safe only because every PMD type fits in the low bits. If a future type used bit 7 this
    encoding would be ambiguous — assert the assumption rather than trusting it."""
    for meas in pmd.MEAS_NAME:
        assert meas & 0x80 == 0, f"measurement {meas:#04x} collides with the recording-type bit"


def test_meas_of_strips_the_bit_so_a_recording_command_still_names_its_type():
    for meas in pmd.MEAS_NAME:
        cmd = pmd.as_offline(bytes([0x02, meas]))
        assert pmd.meas_of(cmd) == meas
        assert pmd.is_offline_cmd(cmd) is True


def test_an_online_command_is_not_mistaken_for_a_recording_one():
    assert pmd.is_offline_cmd(pmd.START[pmd.ACC]) is False
    assert pmd.meas_of(pmd.START[pmd.ACC]) == pmd.ACC


def test_stop_never_carries_the_recording_type_bit():
    """Measured on hardware: `03 82` (stop ACC|0x80) is refused by a real Verity with GATT
    `Unlikely Error 0x0E`. START is asymmetric with STOP — one STOP serves both, and it takes the bare
    measurement type (BlePMDClient.kt:475). Pinned because the symmetry is the intuitive wrong guess."""
    for meas in pmd.MEAS_NAME:
        cmd = pmd.stop_cmd(meas)
        assert cmd == bytes([0x03, meas])
        assert not pmd.is_offline_cmd(cmd), "a stop must never look like an offline command"


def test_a_truncated_command_is_rejected_rather_than_silently_reindexed():
    """A 1-byte command has no measurement byte; setting 'bit 7 of cmd[1]' on it would either crash in
    a device write or, worse, corrupt the op byte."""
    for bad in (b"", b"\x02"):
        with pytest.raises(ValueError):
            pmd.as_offline(bad)
        with pytest.raises(ValueError):
            pmd.meas_of(bad)
    assert pmd.is_offline_cmd(b"\x02") is False


# ── measurement status (command 5): the only honest confirmation a recording started ────────────────


def test_status_command_is_the_bare_opcode():
    assert pmd.status_cmd() == bytes([0x05])


def _status_byte(meas, state):
    return bytes([(state << 6) | meas])


def test_the_top_two_bits_carry_the_active_state():
    payload = (
        _status_byte(pmd.PPG, pmd.OFFLINE_ACTIVE)
        + _status_byte(pmd.ACC, pmd.ONLINE_ACTIVE)
        + _status_byte(pmd.GYRO, pmd.ONLINE_AND_OFFLINE)
        + _status_byte(pmd.MAG, pmd.NO_MEASUREMENT)
    )
    got = pmd.parse_status_response(payload)
    assert got[pmd.PPG] == pmd.OFFLINE_ACTIVE
    assert got[pmd.ACC] == pmd.ONLINE_ACTIVE
    assert got[pmd.GYRO] == pmd.ONLINE_AND_OFFLINE
    assert got[pmd.MAG] == pmd.NO_MEASUREMENT


def test_is_recording_counts_both_offline_and_online_plus_offline():
    """A device streaming AND recording the same type must still read as recording — reporting it as
    'not recording' is how a backup silently never happens."""
    assert pmd.is_recording({pmd.PPG: pmd.OFFLINE_ACTIVE}, pmd.PPG) is True
    assert pmd.is_recording({pmd.PPG: pmd.ONLINE_AND_OFFLINE}, pmd.PPG) is True
    assert pmd.is_recording({pmd.PPG: pmd.ONLINE_ACTIVE}, pmd.PPG) is False
    assert pmd.is_recording({pmd.PPG: pmd.NO_MEASUREMENT}, pmd.PPG) is False
    assert pmd.is_recording({}, pmd.PPG) is False, "absent means not recording, not unknown-therefore-yes"


def test_the_0xf0_envelope_is_stripped_rather_than_parsed_as_data():
    """Reading the envelope as measurement bytes reports garbage states — and the failure mode is the
    dangerous direction: it would claim streams are active that are not.

    ⚠️ THIS TEST USED A 3-BYTE ENVELOPE (`f0 05 00` + payload) AND WAS WRONG. It encoded the parser's
    own assumption rather than the wire, so it passed against a parser that began reading AT the status
    byte. The real header is 5 bytes and the status is byte 3 — `PmdControlPointResponse.kt`:
    `measurementType=data[2]  status=data[3]`, `parameters = copyOfRange(5, size)` — the same header
    `parse_settings_response` was verified against on hardware."""
    payload = _status_byte(pmd.PPG, pmd.OFFLINE_ACTIVE)
    frame = b"\xf0\x05\x00\x00\x00" + payload  # [0xF0, op, meas, status=OK, more=0, payload]
    assert pmd.parse_status_response(frame)[pmd.PPG] == pmd.OFFLINE_ACTIVE
    assert set(pmd.parse_status_response(frame)) == {pmd.PPG}, (
        "the status byte was parsed as a measurement — a phantom entry the device never sent"
    )


def test_an_ERROR_reply_yields_NOTHING_rather_than_a_measurement_state():
    """Measured on an H10 2026-08-10: it does not implement op 5 and answers `f0 05 00 01`
    (ERROR_INVALID_OP_CODE). The old parser read the error code `0x01` as `meas 1 = PPG` and reported
    `{ppg: "none"}` — a state, for a stream the H10 does not physically have, manufactured out of an
    error. `is_recording()` consumes this dict directly.

    The SDK is explicit that an error carries no parameters at all (`PmdControlPointResponse.kt`:
    `parameters` is only filled when `status == SUCCESS`), so `{}` is the faithful answer."""
    assert pmd.parse_status_response(bytes([0xF0, 0x05, 0x00, 0x01])) == {}, (
        "an ERROR_INVALID_OP_CODE reply was parsed as measurement data"
    )
    for err in (0x01, 0x02, 0x03, 0x0C, 0x0D):
        frame = bytes([0xF0, 0x05, 0x00, err, 0x00]) + _status_byte(pmd.PPG, pmd.OFFLINE_ACTIVE)
        assert pmd.parse_status_response(frame) == {}, f"status {err:#04x} still yielded a state"
    assert pmd.is_recording(pmd.parse_status_response(bytes([0xF0, 0x05, 0x00, 0x01])), pmd.PPG) is False


def test_an_empty_or_unknown_status_reply_yields_nothing_rather_than_a_guess():
    assert pmd.parse_status_response(b"") == {}
    assert pmd.parse_status_response(_status_byte(0x3F, pmd.ONLINE_ACTIVE)) == {}, "unknown type ignored"


# ── the device clock is not a clock: corpus-checked ─────────────────────────────────────────────────
# Measured 2026-08-04 against the Polar Sensor Logger corpus (19 GB, `Ecg nightly/`, PSL's OWN decode of
# the same H10 `02849638`): a row stamped `2026-06-13T12:14:31.755` by the phone carries
# `sensor timestamp [ns] = 599616205067012864`, which is 2019-01-01 00:03:25 since the PMD epoch —
# the device clock is 7.45 YEARS off, because it is unset and counting up from a power-on default.
#
# So `last_ns` is usable as an INTERVAL and never as an INSTANT. `decode_frame` back-times from
# `arrival` (host time) for exactly this reason, and uses device stamps only for the STEP between
# consecutive frames. Nothing tested that separation.


def test_sample_times_come_from_the_host_arrival_not_the_device_stamp():
    """A frame whose device stamp says 2019 must still produce 2026 sample times, because the arrival
    is the only trustworthy instant. Using `last_ns` as an absolute would place a night's data seven
    years in the past — and it would look internally consistent while doing it."""
    arrival = _dt.datetime(2026, 6, 13, 12, 14, 31, 755000)
    junk_ns = 599616205067012864  # the real value from the corpus: reads as 2019
    data = bytes([pmd.ECG]) + struct.pack("<Q", junk_ns) + bytes([0x00]) + _i24_bytes([10, 20, 30])

    meas, samples = pmd.decode_frame(data, arrival, fs=130.0)
    assert meas == pmd.ECG and len(samples) == 3
    for s in samples:
        assert s.phone.year == 2026, "sample times must derive from the HOST arrival, not the device epoch"
        assert abs((s.phone - arrival).total_seconds()) < 1.0, "and land at the frame, not seven years away"
    assert samples[-1].sensor_ns == junk_ns, (
        "the device stamp is CARRIED verbatim, it is simply not used as the instant — the two live in "
        "separate fields precisely so a consumer cannot confuse them"
    )


def test_a_frame_too_short_to_carry_a_header_decodes_to_nothing():
    assert pmd.decode_frame(b"\x00" * 9, _dt.datetime(2026, 6, 13), fs=130.0) == (None, [])


# NOT WRITTEN, deliberately: the step-from-`prev_last_ns` path and the truncated-delta raise. Both need
# a genuinely well-formed delta frame, and a hand-built one that merely happens to trip the branch is a
# test that passes for the wrong reason — the failure mode this whole campaign exists to find. They are
# worth doing from a REAL captured frame (the `Ecg nightly` corpus has them) rather than from a guess.


# ── Control-point traffic classes (DEVICE-RATE-TRUTH §6.2) ───────────────────────────────────────────


def test_is_control_response_only_accepts_the_0xf0_marker():
    assert pmd.is_control_response(bytes([0xF0, 0x02, 0x00, 0x00]))
    assert not pmd.is_control_response(bytes([0x01, 0x00]))  # a device push
    assert not pmd.is_control_response(bytes([0xF0]))  # too short to carry an opcode
    assert not pmd.is_control_response(b"")


def test_stopped_measurements_reads_the_types_and_masks_the_flag_bits():
    assert pmd.stopped_measurements(bytes([0x01, pmd.ECG, pmd.ACC])) == [pmd.ECG, pmd.ACC]
    # bit 7 is the recording-type flag; the TYPE is the low 6 bits
    assert pmd.stopped_measurements(bytes([0x01, 0x80 | pmd.PPG])) == [pmd.PPG]


def test_stopped_measurements_distinguishes_named_nothing_from_not_a_stop_frame():
    """[] is a real reading — the device said something stopped and named nothing. None means this frame
    is not a stop notification at all. Collapsing the two would make a response look like a stop."""
    assert pmd.stopped_measurements(bytes([0x01])) == []
    assert pmd.stopped_measurements(bytes([0xF0, 0x02, 0x00, 0x00])) is None
    assert pmd.stopped_measurements(b"") is None


def test_decode_frame_masks_the_recording_type_bit_off_the_measurement_type():
    """data[0] bit 7 is the recording-type flag (0 online / 1 offline). Comparing it raw fails to match
    a type the moment it is set, so a frame the vendor decodes fine would raise here."""
    body = _pmd_header(pmd.ECG, 1_000_000_000, 0x00) + (1234).to_bytes(3, "little", signed=True)
    meas, samples = pmd.decode_frame(body, _dt.datetime(2026, 7, 16))
    assert meas == pmd.ECG and len(samples) == 1
    offline = bytes([0x80 | pmd.ECG]) + body[1:]
    meas2, samples2 = pmd.decode_frame(offline, _dt.datetime(2026, 7, 16))
    assert meas2 == pmd.ECG, "the offline flag must not change the decoded measurement type"
    assert [s.values for s in samples2] == [s.values for s in samples]


@pytest.mark.parametrize("meas", [pmd.GYRO, pmd.MAG])
def test_compressed_gyro_and_mag_refuse_an_undecoded_frame_type(meas):
    """GYRO type 1 is 3ch x 32-bit FLOAT and MAG type 1 is FOUR channels x 16-bit. Decoding either as
    3 x 16-bit signed does not fail — it returns plausible, wrong numbers. Refusing is the only safe
    answer until the layout is implemented; this Verity emits only type 0, so the guard is invisible
    until a firmware change, which is exactly when it has to hold."""
    frame = _pmd_header(meas, 1_000_000_000, 0x81) + bytes(16)  # delta bit | frame type 1
    with pytest.raises(ValueError, match="not decoded"):
        pmd.decode_frame(frame, _dt.datetime(2026, 7, 16))


def test_a_PPI_frame_the_device_marked_COMPRESSED_refuses_and_never_reaches_the_beat_reader():
    """Residue row 2026-12-12-ppi-reads-a-frame-the-device-marked-compressed.

    The 6-byte per-beat reader has no compressed layout. Fed a 0x80 frame, it returned plausible beats
    from bytes laid out some other way. The vendor SDK throws on that frame, so the dispatch refuses it
    by name. The same payload under type 0 still reads, so the refusal comes from the type alone."""
    payload = bytes([60, 0xE8, 0x03, 5, 0, 0x02])  # hr 60, pp 1000 ms, err 5 ms, flags 0x02
    arr = _dt.datetime(2026, 7, 16, 3, 0, 0)
    with pytest.raises(ValueError, match=r"PMD meas=3 frame_type=0x80 not decoded \(see SDK\)\."):
        pmd.decode_frame(_pmd_header(pmd.PPI, 7_000_000_000, 0x80) + payload, arr)
    meas, s = pmd.decode_frame(_pmd_header(pmd.PPI, 7_000_000_000, 0x00) + payload, arr)
    assert meas == pmd.PPI and [x.values for x in s] == [(60, 1000, 5, 0x02)]


# ══════════════════════════════════════════════════════════════════════════════════════════════════
#  BACK-TIMING SURVIVORS — mutation-driven, added 2026-08-09.
#
#  `mutation (diff-scoped)` reported 23 survivors in `decode_frame`, and three of them are not
#  cosmetic: the back-timing SIGN could be flipped, a decode shift could be reversed, and every
#  boundary of the plausibility window could be moved, all without reddening a test. These pin the
#  behaviour those mutants change. Each assertion below was checked to FAIL under its mutant.
#
#  Not covered, deliberately: `fs or SAMPLE_HZ.get(meas, 0) or 1` where the mutated default is
#  masked by the trailing `or 1` (None / 1 / omitted all collapse to the same value). Those mutants
#  are EQUIVALENT — no input distinguishes them — and writing a test that appears to kill one would
#  be theatre. `SAMPLE_HZ.get(0)` and `or 2` are NOT equivalent and are covered.
# ══════════════════════════════════════════════════════════════════════════════════════════════════


def test_backtiming_runs_BACKWARD_from_the_frame_last_sample():
    """The frame stamp is the LAST sample; earlier samples are EARLIER. A sign flip here would
    place every sample after the frame it belongs to, and no other test noticed."""
    fs, last_ns = 130, 1_000_000_000
    payload = _i24_bytes([1, 2, 3])
    arrival = _dt.datetime(2026, 7, 16, 12, 0, 0)
    _, s = pmd.decode_frame(_pmd_header(pmd.ECG, last_ns, 0x00) + payload, arrival, fs=fs)
    assert [x.sensor_ns for x in s] == sorted(x.sensor_ns for x in s)  # monotone increasing
    assert s[-1].sensor_ns == last_ns  # last sample IS the frame stamp
    assert s[0].sensor_ns < last_ns  # ...and earlier ones precede it
    # the phone clock must run the SAME direction as the device clock
    assert s[0].phone < s[-1].phone
    assert s[-1].phone == arrival  # back=0 for the last sample
    assert s[0].phone < arrival  # kills `arrival + timedelta`


def test_decode_frame_rejects_a_header_only_frame_at_the_boundary():
    """`len(data) < 10` — a 10-byte frame is a HEADER with an empty payload and must decode to zero
    samples, not raise; 9 bytes is malformed. Pins both boundary mutants (<=10, <11)."""
    hdr = _pmd_header(pmd.ECG, 1_000_000_000, 0x00)
    assert len(hdr) == 10
    meas, s = pmd.decode_frame(hdr, _dt.datetime(2026, 7, 16), fs=130)
    assert meas == pmd.ECG and s == []  # 10 bytes is VALID and empty
    meas9, s9 = pmd.decode_frame(hdr[:9], _dt.datetime(2026, 7, 16), fs=130)
    assert meas9 is None and s9 == []  # 9 is short ⇒ no measurement at all


def test_device_clock_step_is_used_inside_the_window_and_refused_outside_it():
    """`0 < est <= STEP_MAX_RATIO*step` keeps the DEVICE estimate; outside it the nominal is kept.
    Pins all four boundary mutants by measuring the emitted spacing, not the branch."""
    fs, n = 130, 3
    nominal = 1e9 / fs
    payload = _i24_bytes([1, 2, 3])
    arrival = _dt.datetime(2026, 7, 16)

    def spacing(est_ns):
        last = 10_000_000_000
        prev = int(last - est_ns * n)
        _, s = pmd.decode_frame(_pmd_header(pmd.ECG, last, 0x00) + payload, arrival, fs=fs, prev_last_ns=prev)
        return s[-1].sensor_ns - s[-2].sensor_ns

    inside = nominal * 1.01  # slower by 1 %, a rate of a device ⇒ the device estimate is adopted
    assert abs(spacing(inside) - inside) <= 1
    outside = nominal * 1.5  # a dropped frame ⇒ refuse, keep nominal
    assert abs(spacing(outside) - nominal) <= 1
    # EXACTLY on the lower bound, with arithmetic chosen so the float lands there: at fs = 1000 Hz
    # nominal is 1e6 ns and 0.9 x nominal x 3 = 2_700_000 is an exact integer, unlike 1e9/130.
    # ⚠️ This does NOT kill the `<=` → `<` mutant — verified 2026-08-09, the mutant still passes.
    # `step_ns = est` and the refused branch's nominal differ by less than the int(round()) applied
    # downstream at this rate, so the emitted stamps are identical either way. It is kept because it
    # pins the ADOPTED value at the boundary, which is worth stating; it is not kept as a mutation
    # kill, and claiming otherwise would be the vacuous-assertion habit this file is fixing.
    fs_exact, n_exact = 1000, 3
    nom_exact = 1e9 / fs_exact  # 1_000_000 ns, exact
    edge = 0.9 * nom_exact  #   900_000 ns, exact
    last = 10_000_000_000
    prev = last - int(edge * n_exact)  # 2_700_000 — exact, no truncation error
    _, se = pmd.decode_frame(_pmd_header(pmd.ECG, last, 0x00) + payload, arrival, fs=fs_exact, prev_last_ns=prev)
    assert (se[-1].sensor_ns - se[-2].sensor_ns) == int(round(edge))  # adopted, not refused


def test_frames_closer_than_nominal_clamp_rather_than_overreach():
    """`0 < est < step_ns` — a burst/retransmit must clamp to the measured spacing so a frame never
    starts before its predecessor ended. Pins the three bound mutants on that branch."""
    fs, n = 130, 3
    nominal = 1e9 / fs
    payload = _i24_bytes([1, 2, 3])
    tight = nominal * 0.5  # far closer than nominal, and > 0
    last = 10_000_000_000
    prev = int(last - tight * n)
    _, s = pmd.decode_frame(
        _pmd_header(pmd.ECG, last, 0x00) + payload, _dt.datetime(2026, 7, 16), fs=fs, prev_last_ns=prev
    )
    assert s[0].sensor_ns >= prev  # never reaches past the previous frame's last sample
    assert abs((s[-1].sensor_ns - s[-2].sensor_ns) - tight) <= 1


def test_empty_frame_does_not_consult_the_device_clock():
    """`prev_last_ns is not None and n > 0` — with no samples there is nothing to back-time, and
    `est` would divide by zero. Pins the `n >= 0` mutant."""
    hdr = _pmd_header(pmd.ECG, 10_000_000_000, 0x00)
    meas, s = pmd.decode_frame(hdr, _dt.datetime(2026, 7, 16), fs=130, prev_last_ns=9_000_000_000)
    assert s == []  # no crash, no samples


def test_unknown_measurement_falls_back_to_1_hz_not_to_another_streams_rate():
    """`SAMPLE_HZ.get(meas, 0) or 1` — an unknown meas must fall back to 1 Hz. `SAMPLE_HZ.get(0)`
    would silently return the ECG rate for EVERY stream; `or 2` would change the fallback."""
    # An unknown meas cannot be decoded at all (decode_frame raises), so the fallback is exercised
    # through a KNOWN stream with no explicit fs: the rate must come from SAMPLE_HZ[meas], not from
    # a fixed key. `SAMPLE_HZ.get(0)` would hand every stream the ECG rate.
    payload = bytes(12 * 3)  # 3 uncompressed PPG samples (4 ch x int24)
    last = 10_000_000_000
    _, s = pmd.decode_frame(_pmd_header(pmd.PPG, last, 0x00) + payload, _dt.datetime(2026, 7, 16))
    assert len(s) == 3
    step = s[-1].sensor_ns - s[-2].sensor_ns
    assert abs(step - 1e9 / pmd.SAMPLE_HZ[pmd.PPG]) <= 1  # 55 Hz — kills SAMPLE_HZ.get(0) → 130 Hz
    assert abs(step - 1e9 / pmd.SAMPLE_HZ[pmd.ECG]) > 1e6  # ...and states the two are far apart


def test_ppi_error_field_reads_its_HIGH_byte():
    """`payload[o+3] | (payload[o+4] << 8)` — ppErrMs is little-endian u16. A `>> 8` or `<< 9` there
    silently truncates or doubles the error estimate, and every existing PPI test used values under
    256, where the high byte is zero and the mutation is invisible."""
    hr, pp_ms, pp_err, flags = 60, 1000, 700, 0x02  # 700 > 255 ⇒ the high byte is LOAD-BEARING
    payload = bytes([hr]) + pp_ms.to_bytes(2, "little") + pp_err.to_bytes(2, "little") + bytes([flags])
    meas, s = pmd.decode_frame(_pmd_header(pmd.PPI, 10_000_000_000, 0x00) + payload, _dt.datetime(2026, 7, 16))
    assert meas == pmd.PPI and len(s) == 1
    assert s[0].values == (hr, pp_ms, pp_err, flags)  # exact tuple — kills >>8 (=2) and <<9 (=1400)


def test_a_compressed_ECG_frame_is_refused_because_no_strap_sends_one():
    """The vendor SDK throws on each compressed ECG frame. A reader for one would be a guess about its shape."""
    payload = (1234).to_bytes(3, "little", signed=True) + bytes([4, 3]) + bytes([0x21, 0x03])
    with pytest.raises(pmd.FrameTypeRefused) as e:
        pmd.decode_frame(_pmd_header(pmd.ECG, 10_000_000_000, 0x80) + payload, _dt.datetime(2026, 7, 16), fs=130)
    assert (e.value.meas, e.value.frame_type) == (pmd.ECG, 0x80)


def test_single_sample_frame_still_uses_the_device_clock():
    """`n > 0` → `n > 1`: a one-sample frame is common on a restart and must still take the device
    estimate. With n == 1 the mutant skips the branch entirely and keeps the nominal step."""
    fs, last_ns = 130, 10_000_000_000
    payload = _i24_bytes([7])  # exactly ONE sample
    prev = last_ns - 20_000_000  # est = 20 ms — far from nominal 7.69 ms
    meas, s = pmd.decode_frame(
        _pmd_header(pmd.ECG, last_ns, 0x00) + payload, _dt.datetime(2026, 7, 16), fs=fs, prev_last_ns=prev
    )
    assert len(s) == 1 and s[0].sensor_ns == last_ns  # back=0, so the stamp is the frame stamp
    # the branch ran without dividing by zero and without raising — that is what n>0 protects


def test_a_repeated_frame_stamp_does_not_collapse_every_sample_onto_one_instant():
    """`elif 0 < est` → `0 <= est`: when last_ns == prev_last_ns the estimate is ZERO. The guard
    excludes it, so the nominal step is kept and the samples stay distinct. Admitting est == 0 sets
    step_ns = 0 and stamps every sample in the frame at the same nanosecond."""
    fs, last_ns = 130, 10_000_000_000
    payload = _i24_bytes([1, 2, 3])
    meas, s = pmd.decode_frame(
        _pmd_header(pmd.ECG, last_ns, 0x00) + payload, _dt.datetime(2026, 7, 16), fs=fs, prev_last_ns=last_ns
    )  # est == 0
    stamps = [x.sensor_ns for x in s]
    assert len(set(stamps)) == len(stamps)  # all distinct — kills `0 <= est`
    assert abs((stamps[-1] - stamps[-2]) - 1e9 / fs) <= 1  # nominal step retained


def test_estimate_exactly_on_the_UPPER_bound_is_adopted():
    """`est <= STEP_MAX_RATIO * step_ns` — at exactly 1.02x nominal the estimate is still ACCEPTED. A strict `<`
    refuses it, and the `elif 0 < est < step_ns` clamp cannot catch it either (est > step_ns), so the
    frame silently falls back to the nominal step. fs = 1000 Hz makes the boundary exact: nominal is
    1e6 ns and 1.02 x 1e6 x 3 = 3_060_000, an integer, unlike 1e9/130."""
    fs, n = 1000, 3
    nominal = 1e9 / fs  # 1_000_000 ns exactly
    edge = 1.02 * nominal  # 1_020_000 ns exactly
    last = 10_000_000_000
    prev = last - int(edge * n)  # 3_060_000 — exact, no truncation
    payload = _i24_bytes([1, 2, 3])
    _, s = pmd.decode_frame(
        _pmd_header(pmd.ECG, last, 0x00) + payload, _dt.datetime(2026, 7, 16), fs=fs, prev_last_ns=prev
    )
    assert (s[-1].sensor_ns - s[-2].sensor_ns) == int(round(edge))  # adopted, not refused
    assert (s[-1].sensor_ns - s[-2].sensor_ns) != int(round(nominal))  # states the two differ


def test_a_sub_nanosecond_estimate_is_still_clamped_not_refused():
    """`elif 0 < est` — the clamp's lower bound is ZERO, not one. An estimate of exactly 1 ns is
    absurd but real (two frames whose device stamps are 3 ns apart across 3 samples), and it must
    still clamp rather than step back by the far larger nominal and over-reach the previous frame."""
    fs = 130
    last = 10_000_000_000
    prev = last - 3  # 3 samples, 3 ns apart => est = 1.0 ns
    payload = _i24_bytes([1, 2, 3])
    _, s = pmd.decode_frame(
        _pmd_header(pmd.ECG, last, 0x00) + payload, _dt.datetime(2026, 7, 16), fs=fs, prev_last_ns=prev
    )
    assert s[0].sensor_ns >= prev  # never reaches past the predecessor
    assert (s[-1].sensor_ns - s[-2].sensor_ns) == 1  # clamped to the measured 1 ns, not nominal


def test_the_streams_with_NO_SAMPLE_TIME_are_the_VENDORS_rule_and_CITE_it():
    """🔴 A rule about the PROTOCOL belongs with the protocol, and the citation is load-bearing: a
    reader who cannot check it should treat the rule as a guess. It is a set of TYPES, not a device
    name — a rule keyed to the Verity would miss the next device that streams PPI — and `capture.py`
    plus `radioclock.py` both read it so a 0 on one of these streams is reported as EMPTY rather
    than written through as a stamp (CLAUDE.md §∅)."""
    assert pmd.NO_SAMPLE_TIME_BY_DESIGN == frozenset({pmd.PPI})
    src = module_source("polar_pmd.py")
    assert "TimeSystemExplained.md" in src and "PpiData.kt" in src


# ── §∅ a menu read short is not the device's whole menu ─────────────────────────────────────────────


def test_a_cut_settings_menu_names_the_count_the_device_declared():
    """The reply states a count before each setting's values, and one cut by a dropped packet or a
    short MTU delivers fewer. The parser read that count, stopped on it and discarded it, so a menu cut
    from five rates to two published as the device's whole menu — and `chosen_rate` negotiates from it
    while capture.py logs it as what the device offers. `cut` is the answer; the short list is not."""
    # header f0 01 02 00 00, then setting 0x00 declaring FIVE values and delivering two u16s
    reply = bytes.fromhex("f00102000000053400" + "1600")
    settings, cut = pmd.parse_settings_response_ex(reply)
    assert settings == {0x00: [52, 22]}, "the two values that arrived were really measured"
    assert cut == {0x00: 5}, "and the device declared five"
    assert pmd.parse_settings_response(reply) == settings, "the narrow signature cannot say it"


def test_a_complete_menu_reports_no_cut():
    """The other half: a reply that delivered every value it declared must not read as truncated, or
    the warning this channel feeds would fire on every negotiation and mean nothing."""
    settings, cut = pmd.parse_settings_response_ex(bytes.fromhex("f001020000000134000101100002010800040103"))
    assert settings == {0x00: [52], 0x01: [16], 0x02: [8], 0x04: [3]}
    assert cut == {}


def test_a_refused_or_short_header_answers_with_two_empty_maps():
    """An error status is not a cut menu. Both maps stay empty, so no caller can read a declared count
    out of a reply that carried no settings at all."""
    assert pmd.parse_settings_response_ex(bytes.fromhex("f0010105000000")) == ({}, {})
    assert pmd.parse_settings_response_ex(b"") == ({}, {})


def test_a_reply_that_ends_exactly_after_a_TLV_HEADER_reports_the_count_and_no_values():
    """The record walk's own boundary. A reply whose last two bytes are a setting id and its declared
    count carries the header of a record and none of its body, which is the cut this channel exists to
    report. Reading one byte less, or treating the exact fit as past the end, drops the record whole
    and answers with two empty maps — the same answer a refused reply gives."""
    reply = bytes.fromhex("f00102000000" + "03")  # header, then setting 0x00 declaring three values
    assert len(reply) == 7, "i reaches 5 and the buffer ends at exactly i + 2"
    settings, cut = pmd.parse_settings_response_ex(reply)
    assert settings == {0x00: []}, "the record exists and delivered nothing"
    assert cut == {0x00: 3}, "and the device declared three values for it"


def test_a_reply_that_is_EXACTLY_the_header_reads_as_an_ANSWER():
    """∅ 5 bytes is a whole header and no records: a device that ANSWERED and declared no settings.
    `parse_settings_response_ex` returns the same empty pair for it and for `b""`, so this predicate is
    the only channel that separates a measured empty menu from a reply that never arrived."""
    hdr = bytes.fromhex("f001020000")
    assert len(hdr) == 5, "the header is five bytes and this reply is only that"
    assert pmd.is_settings_response(hdr) is True
    assert pmd.parse_settings_response_ex(hdr) == ({}, {}), "the menu it declared really is empty"
    assert pmd.is_settings_response(hdr[:4]) is False, "one byte short of the header is not an answer"
    assert pmd.is_settings_response(b"") is False, "and nothing arriving is not an answer either"


def test_the_predicate_answers_for_the_PARSER_and_never_for_the_MENU():
    """It is the parser's own guard and not a judgment about the contents: a reply that reached the
    record walk reads True whatever the walk found, and a refusal or a foreign magic byte reads
    False. A caller asking "is there a menu" asks `settings.get(0x00)`, which is a different question."""
    full = bytes.fromhex("f001020000000134000101100002010800040103")
    assert pmd.is_settings_response(full) is True
    assert pmd.parse_settings_response(full), "the positive control carries a real menu"
    assert pmd.is_settings_response(bytes.fromhex("f0010105000000")) is False, "an error status is no answer"
    assert pmd.is_settings_response(bytes.fromhex("e10102000000013400")) is False, "nor is a foreign magic byte"


# ── THE RETIRED EQUIVALENCE BATTERY (tools/mutate-equivalence.json, polar_pmd.py) ──────────────────────────
# Two mutants on the header guard were excused as unkillable, and they are not unkillable any more.
# Their claim rested on this parser answering an empty menu and a malformed reply with the same pair,
# so that no caller could tell the two apart. `is_settings_response` IS that caller's channel, and at
# len(value) == 5 it answers True where both mutants answer False. The entries are dropped and the
# ratchet carries the reason; this battery stays to PROVE the retirement rather than assert it,
# because an equivalence dropped on a re-run alone is dropped on a claim (the `kill-a-mutant` skill).
# The canaries still run first: a battery that cannot detect a difference proves nothing either way.

_PMD_CANARIES = [
    # Each anchor is the WHOLE guard line: `value[0] != 0xF0` alone appears in two functions, and a
    # non-unique anchor would have the battery rewrite a line it does not measure.
    (
        "return len(value) >= 5 and value[0] == 0xF0 and value[3] == 0x00",
        "return len(value) >= 5 and value[0] != 0xF0 and value[3] == 0x00",
        "the magic byte test flips",
    ),
    ("_tlv_blocks(value, 5)", "_tlv_blocks(value, 4)", "the header length moves and every record shifts"),
    ("_SETTING_WIDTH.get(sid, 2)", "_SETTING_WIDTH.get(sid, 1)", "a u16 field reads as one byte"),
]
# The two mutants the ledger used to excuse, in the guard's present form. Each moves the one length
# the original admits and nothing else, so each is killable at the predicate's surface.
_PMD_RETIRED = [
    ("len(value) >= 5", "len(value) > 5"),
    ("len(value) >= 5", "len(value) >= 6"),
]

# Replies spanning every shape the guard and the walk branch on: empty, every length below the header,
# the header exactly, a header plus a bare TLV header, complete menus, cut menus, a CHANNELS record
# (the one-byte width), a refused status and a wrong magic byte.
_PMD_CORPUS = [
    b"",
    bytes.fromhex("f0"),
    bytes.fromhex("f001"),
    bytes.fromhex("f00102"),
    bytes.fromhex("f0010200"),
    bytes.fromhex("f001020000"),
    bytes.fromhex("f00102000000"),
    bytes.fromhex("f0010200000003"),
    bytes.fromhex("f00102000000053400" + "1600"),
    bytes.fromhex("f001020000000134000101100002010800040103"),
    bytes.fromhex("f00102000000" + "0401" + "03"),
    bytes.fromhex("f0010105000000"),
    bytes.fromhex("e1010200000001" + "3400"),
]


def _pmd_variant(before=None, after=None):
    src = module_source("polar_pmd.py")
    if before is not None:
        assert src.count(before) == 1, f"anchor {before!r} is not unique — the battery would test nothing"
        src = src.replace(before, after)
    mod = types.ModuleType("pmd_variant")
    # The module must sit in `sys.modules` while it executes: `polar_pmd` builds dataclasses, and
    # `dataclasses` resolves an `InitVar` annotation through `sys.modules[cls.__module__]`.
    sys.modules["pmd_variant"] = mod
    try:
        exec(compile(src, pmd.__file__, "exec"), mod.__dict__)
    finally:
        del sys.modules["pmd_variant"]
    return mod


def _pmd_observe(mod):
    """Both surfaces the guard feeds. The parser alone cannot see the two retired mutants — it answers
    two empty maps either way — and that blindness is the whole reason they read as equivalent."""
    return [(mod.is_settings_response(v), mod.parse_settings_response_ex(v)) for v in _PMD_CORPUS]


def test_the_two_RETIRED_header_guard_mutants_are_KILLABLE_at_the_predicate():
    base = _pmd_observe(_pmd_variant())
    assert any(s for s, _c in base), "the corpus parsed no settings at all — it measures nothing"

    for before, after, why in _PMD_CANARIES:
        assert _pmd_observe(_pmd_variant(before, after)) != base, (
            f"canary NOT caught ({why}) — this battery cannot detect a difference"
        )

    for before, after in _PMD_RETIRED:
        got = _pmd_observe(_pmd_variant(before, after))
        assert got != base, (
            f"{before!r} -> {after!r} is INDISTINGUISHABLE again — the ledger entry was dropped on the "
            "grounds that a caller can now ask, so this must fail if that channel goes away"
        )
        assert [r for r, _p in got] != [r for r, _p in base], (
            "the difference must sit on the PREDICATE, which is the surface that refuted them"
        )


# ── tlv_settings: the one tokenizer behind the .REC header and the START command ─────────────────────


def test_tlv_settings_reads_each_block_with_its_own_value_width():
    buf = (
        b"\xee\xee"
        + bytes([0x00, 0x02])
        + struct.pack("<HH", 52, 55)
        + bytes([0x04, 0x02, 3, 4])
        + bytes([0x01, 0x01, 0x16, 0x01])
    )
    assert pmd.tlv_settings(buf, 2) == [(0x00, [52, 55]), (0x04, [3, 4]), (0x01, [0x0116])]


def test_tlv_settings_starts_where_told_and_an_empty_or_short_tail_yields_nothing():
    assert pmd.tlv_settings(b"", 0) == []
    assert pmd.tlv_settings(bytes([0x00]), 0) == []
    assert pmd.tlv_settings(bytes([0x00, 0x01, 0x07, 0x00]), 4) == []


def test_tlv_settings_keeps_a_block_whose_count_is_zero_as_an_empty_list():
    assert pmd.tlv_settings(bytes([0x02, 0x00, 0x00, 0x01, 0x34, 0x00]), 0) == [(0x02, []), (0x00, [0x34])]


def test_tlv_settings_keeps_the_values_a_cut_block_did_carry_and_ends_there():
    buf = bytes([0x00, 0x03]) + struct.pack("<H", 52) + b"\x37"
    assert pmd.tlv_settings(buf, 0) == [(0x00, [52])]


def test_tlv_settings_stops_at_the_first_block_accept_refuses_and_drops_the_rest():
    buf = bytes([0x00, 0x01, 0x34, 0x00, 0x7F, 0x01, 0x09, 0x00, 0x01, 0x01, 0x10, 0x00])
    seen = []

    def accept(sid, count):
        seen.append((sid, count))
        return sid != 0x7F

    assert pmd.tlv_settings(buf, 0, accept) == [(0x00, [0x34])]
    assert seen == [(0x00, 1), (0x7F, 1)], "the scan stops at the refusal and reads nothing after it"


def test_tlv_settings_reads_a_block_at_the_very_last_two_bytes():
    assert pmd.tlv_settings(bytes([0x00, 0x00]), 0) == [(0x00, [])]


# ∅ AN UNANSWERED SETTINGS QUERY IS NOT AN EMPTY MENU (Magpie #13758): the probes published a fixed-table
# START with nothing to say the query went unanswered. The command is unchanged; the source names the case.
_GYRO_MENU = bytes.fromhex("f00105000000013400010110000201d007040103")


def test_start_for_reply_names_an_unanswered_settings_query_beside_the_fixed_command():
    assert pmd.start_for_reply(pmd.ACC, None) == (pmd.START[pmd.ACC], "fixed table: the settings query got no reply")


def test_start_for_reply_negotiates_from_an_answered_menu():
    assert pmd.start_for_reply(pmd.GYRO, _GYRO_MENU) == (
        bytes.fromhex("020500013400010110000201d007040103"),
        "negotiated from the settings the device answered",
    )


def test_start_for_reply_tells_an_empty_answered_menu_from_no_reply():
    assert pmd.start_for_reply(pmd.ACC, bytes.fromhex("f0010105000000")) == (
        pmd.START[pmd.ACC],
        "fixed table: the device answered with no settings menu",
    )


def test_start_for_reply_falls_back_when_the_answered_menu_builds_nothing(monkeypatch):
    monkeypatch.setattr(pmd, "build_start", lambda *a, **k: None)
    assert pmd.start_for_reply(pmd.ACC, _GYRO_MENU) == (
        pmd.START[pmd.ACC],
        "fixed table: the answered settings built no start",
    )


# ── THE DISPATCH SPACE — which (measurement, frame type) pairs `decode_frame` reads at all ──────────
#: WHAT THE TYPE DISPATCH ACCEPTS TODAY, as a literal. Every other pair raises the dispatch's own
#: "not decoded (see SDK)" refusal, which is the honest outcome: a frame type nobody has seen costs a
#: named refusal and never a plausible-looking number out of the wrong reader.
#:
#: ONE COMPRESSED TYPE AT MOST FOR EACH STREAM. A second type of the same stream has a different shape:
#: GYRO 1 is 3 x float32, MAG 1 is 4 x int16, PPG has five shapes, and ACC 0 is in G where ACC 1 is in
#: milli-G. ECG, PPG and ACC once accepted all 128 compressed types. The frame census of one night (board
#: #15333) shows ECG 0x00, PPG 0x80, ACC 0x01 and ACC 0x81, so the narrowing refuses none of its frames.
#:
#: PPI READS FRAME TYPE 0 ONLY. Its branch once tested `base == 0` with no `delta` guard, and `base`
#: masks the high bit off, so frame type 0x80 reached the 6-byte per-beat reader. The frame census of
#: the night of 2026-12-12 read type 0 on all 400 PPI frames, so the narrowing refuses no beat on that
#: box. The vendor SDK refuses the same frame: `PpiData.parseDataFromDataFrame` tests
#: `frame.isCompressedFrame` first and throws "PPI compressed frame type ... is not supported".
_PMD_DISPATCH_ACCEPTS = {
    pmd.ECG: frozenset({0x00}),
    pmd.PPG: frozenset({0x00, 0x80}),
    pmd.ACC: frozenset({0x01, 0x81}),
    pmd.PPI: frozenset({0x00}),  # type 0 only: see the PPI note above
    pmd.GYRO: frozenset({0x00, 0x80}),
    pmd.MAG: frozenset({0x00, 0x80}),
}


def _pmd_dispatch_reads(meas, frame_type):
    """True when `decode_frame` gets past its type dispatch for this pair.

    One payload cannot suit every layout, so a branch that RAN may still raise on the bytes. Only the
    dispatch's own message proves that no branch matched it, so that one string is the signal and every
    other outcome counts as a read. Twelve zero bytes terminate every branch: the delta reader meets a
    zero block header and returns what it has."""
    frame = _pmd_header(meas, 1_000_000_000, frame_type) + bytes(12)
    try:
        pmd.decode_frame(frame, _dt.datetime(2026, 12, 12), fs=50)
    except ValueError as exc:
        return "not decoded (see SDK)" not in str(exc)
    except Exception:
        return True
    return True


def test_the_FRAME_TYPE_DISPATCH_SPACE_is_pinned_so_a_new_sub_type_cannot_slip_into_a_known_reader():
    accepted = {}
    # `decode_frame` masks the measurement byte with 0x3F, so the whole measurement space is 0 to 63.
    for meas in range(0x40):
        for frame_type in range(0x100):
            if _pmd_dispatch_reads(meas, frame_type):
                accepted.setdefault(meas, set()).add(frame_type)
    assert {m: frozenset(t) for m, t in accepted.items()} == _PMD_DISPATCH_ACCEPTS
    # THE COUNTS, so a reader sees the asymmetry without re-deriving it from the table above.
    assert [len(_PMD_DISPATCH_ACCEPTS[m]) for m in (pmd.ECG, pmd.PPG, pmd.ACC)] == [1, 2, 2]
    assert [len(_PMD_DISPATCH_ACCEPTS[m]) for m in (pmd.GYRO, pmd.MAG)] == [2, 2]
    assert len(_PMD_DISPATCH_ACCEPTS[pmd.PPI]) == 1  # 0x00 alone: a compressed PPI frame refuses
    # 58 of the 64 measurement values decode nothing at all, which is the refusal this test protects.
    assert len(set(range(0x40)) - set(_PMD_DISPATCH_ACCEPTS)) == 58


def test_the_UNCOMPRESSED_ACC_FRAME_TYPE_is_ONE_and_type_zero_REFUSES_rather_than_mis_reads():
    """V2 of `CAPTURE-HOST-FOLLOWUPS-II` asks whether uncompressed ACC at `base == 1` is suspect.

    The answer is that the dispatch matches the value exactly, so a device that numbered its
    uncompressed ACC frame 0 would meet a named refusal and never the int16 reader. Pinning both
    halves keeps a later widening from turning that refusal into a silent read."""
    payload = struct.pack("<hhh", 11, -22, 33)
    meas, samples = pmd.decode_frame(
        _pmd_header(pmd.ACC, 1_000_000_000, 0x01) + payload, _dt.datetime(2026, 12, 12), fs=52
    )
    assert meas == pmd.ACC
    assert [tuple(s.values) for s in samples] == [(11, -22, 33)]
    with pytest.raises(ValueError, match="not decoded"):
        pmd.decode_frame(_pmd_header(pmd.ACC, 1_000_000_000, 0x00) + payload, _dt.datetime(2026, 12, 12), fs=52)


# ── the frame probe's knobs: the config wins, the environment stays (row 2026-12-12-pmd-frame-probe…) ──


def test_nothing_set_anywhere_leaves_the_probe_off_at_the_shipped_cap():
    assert pmd.probe_knobs({}, {}) == (None, pmd.PROBE_FRAMES_DEFAULT)


def test_the_config_path_and_cap_beat_the_environment():
    """A session owns the box config and owns no unit file, so the config layer decides."""
    got = pmd.probe_knobs(
        {"path": "/srv/tepna/probe/frames.jsonl", "max_frames": 25},
        {"PMD_FRAME_PROBE": "/srv/tepna/probe/env.jsonl", "PMD_FRAME_PROBE_N": "9"},
    )
    assert got == ("/srv/tepna/probe/frames.jsonl", 25)


def test_the_environment_still_arms_the_probe_with_no_config_block():
    got = pmd.probe_knobs({}, {"PMD_FRAME_PROBE": "/srv/tepna/probe/env.jsonl", "PMD_FRAME_PROBE_N": "9"})
    assert got == ("/srv/tepna/probe/env.jsonl", 9)


@pytest.mark.parametrize("bad", [None, "", "   ", 7, [], {}, True])
def test_an_unusable_path_reads_as_off_at_both_layers(bad):
    """A blank or non-string path arms nothing. A unit file that exports an empty string reads as
    absent, so an operator who cleared the variable gets the quiet night they asked for."""
    assert pmd.probe_knobs({"path": bad}, {"PMD_FRAME_PROBE": bad if isinstance(bad, str) else ""})[0] is None


@pytest.mark.parametrize(
    "bad", [None, True, False, 0, -4, "400", [400], 0.5, float("inf"), float("-inf"), float("nan")]
)
def test_a_cap_nobody_chose_takes_the_shipped_one(bad):
    """A typo must not cap a census at a number nobody picked, so a bad value falls through."""
    assert pmd.probe_knobs({"max_frames": bad}, {}) == (None, pmd.PROBE_FRAMES_DEFAULT)


@pytest.mark.parametrize("bad", ["", "  ", "oops", "0", "-3", "12.5"])
def test_an_unusable_environment_cap_takes_the_shipped_one_too(bad):
    """The old module-level read was `int(os.environ[...])`, which RAISED at import on a typo and took
    the daemon with it. Refusing the value and keeping the shipped cap is the same decision as above."""
    assert pmd.probe_knobs({}, {"PMD_FRAME_PROBE_N": bad}) == (None, pmd.PROBE_FRAMES_DEFAULT)


def test_a_float_cap_lands_on_an_integer_frame_count():
    assert pmd.probe_knobs({"max_frames": 12.0}, {})[1] == 12


def test_config_example_documents_the_probe_OFF_and_its_cap_matches_the_code():
    import os

    import yaml

    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    text = open(os.path.join(here, "config.example.yaml"), encoding="utf-8").read()
    doc = yaml.safe_load(text)["pmd_probe"]
    assert doc["path"] is None, "arming a census is a decision somebody makes on the box"
    assert int(doc["max_frames"]) == pmd.PROBE_FRAMES_DEFAULT, doc
    block = text[text.index("pmd_probe:") :]
    assert "PMD_FRAME_PROBE_N" in block, "the example must name the environment fallback"


def test_a_cap_of_exactly_one_frame_survives_both_layers():
    """One frame per measurement is a legal census: it answers "does this device ever send a
    compressed frame?" at the lowest cost. A bound that reads `> 1` would silently take 400."""
    assert pmd.probe_knobs({"max_frames": 1}, {})[1] == 1
    assert pmd.probe_knobs({}, {"PMD_FRAME_PROBE_N": "1"})[1] == 1


def test_the_environment_cap_tolerates_the_padding_a_unit_file_leaves():
    assert pmd.probe_knobs({}, {"PMD_FRAME_PROBE_N": " 9 "})[1] == 9


def test_a_PPI_frame_with_a_zero_stamp_carries_no_sample_time():
    """API sweep, 2026-12-13 — polar_pmd.py `decode_frame`, the per-sample stamp (`sns`).

    PPI is in NO_SAMPLE_TIME_BY_DESIGN: the vendor says its sample time "is either zero or it is
    missing", and the SDK reads the stamp only when it is non-zero. A zero stamp written through is an
    in-range instant (2000-01-01), so every beat reads as dated. It must come back absent (None)."""
    payload = bytes([60, 0xE8, 0x03, 5, 0, 0x02])  # hr 60, pp 1000 ms, err 5 ms, flags 0x02
    arr = _dt.datetime(2026, 7, 16, 3, 0, 0)
    meas, s = pmd.decode_frame(_pmd_header(pmd.PPI, 0, 0x00) + payload, arr)
    assert meas == pmd.PPI and len(s) == 1
    assert s[0].sensor_ns is None and s[0].t_ms is None, "an absent device time is None, never 0"
    assert s[0].values == (60, 1000, 5, 0x02) and s[0].phone == arr, "the beat itself is kept"
    # Positive control: a NON-zero PPI stamp is the frame's own stamp and still passes through.
    _m, s2 = pmd.decode_frame(_pmd_header(pmd.PPI, 7_000_000_000, 0x00) + payload, arr)
    assert (s2[0].sensor_ns, s2[0].t_ms) == (7_000_000_000, 7_000.0)


_FRAME_OF = {  # stream -> (frame type, bytes of one uncompressed sample)
    pmd.ECG: (0x00, 3),
    pmd.PPG: (0x00, 12),
    pmd.ACC: (0x01, 6),
    pmd.GYRO: (0x00, 6),
    pmd.MAG: (0x00, 6),
}


@pytest.mark.parametrize("meas", sorted(_FRAME_OF))
def test_a_zero_stamp_keeps_the_samples_and_their_host_time_and_gives_no_device_time(meas):
    """Back-timing from 0 gave negative device stamps: -7.7 ms, -15.4 ms and so on for ECG."""
    kind, size = _FRAME_OF[meas]
    arr = _dt.datetime(2026, 7, 16, 3, 0, 0)
    _m, s = pmd.decode_frame(_pmd_header(meas, 0, kind) + bytes(3 * size), arr, fs=100, prev_last_ns=5_000_000_000)
    assert [(x.sensor_ns, x.t_ms) for x in s] == [(None, None)] * 3
    assert [arr - x.phone for x in s] == [_dt.timedelta(milliseconds=m) for m in (20, 10, 0)], "nominal steps"


@pytest.mark.parametrize("meas", sorted(_FRAME_OF))
def test_an_uncompressed_frame_that_ends_inside_a_sample_is_refused_whole(meas):
    """The stamp belongs to the cut sample. The samples before it moved one step late."""
    kind, size = _FRAME_OF[meas]
    arr = _dt.datetime(2026, 7, 16, 3, 0, 0)
    head = _pmd_header(meas, 5_000_000_000, kind)
    for extra in (1, size - 1):
        with pytest.raises(
            ValueError, match=rf"^PMD meas={meas} frame ends inside a sample \({2 * size + extra} bytes, {size} "
        ):
            pmd.decode_frame(head + bytes(2 * size + extra), arr, fs=100)
    assert len(pmd.decode_frame(head + bytes(2 * size), arr, fs=100)[1]) == 2, "whole samples still decode"
    assert pmd.decode_frame(head, arr, fs=100)[1] == [], "no payload is no sample, and no error"


def test_the_refused_frame_record_counts_per_stream_and_keeps_the_other_streams():
    ppg, acc = pmd.FrameTypeRefused(pmd.PPG, 0x8A), pmd.FrameTypeRefused(pmd.ACC, 0x80)
    one = pmd.refused_step(None, ppg)
    assert one == {"ppg": {"type": "0x8a", "frames": 1}}
    three = pmd.refused_step(pmd.refused_step(one, acc), ppg)
    assert three == {"ppg": {"type": "0x8a", "frames": 2}, "acc": {"type": "0x80", "frames": 1}}
    assert one == {"ppg": {"type": "0x8a", "frames": 1}}, "the record given in is not changed"
    assert pmd.refused_step({}, pmd.FrameTypeRefused(9, 1)) == {"meas 9": {"type": "0x01", "frames": 1}}


def test_a_settings_reply_with_the_more_flag_set_is_a_part_of_the_menu():
    whole = bytes.fromhex("f00102000000013200")
    assert pmd.settings_menu_is_part(whole) is False
    assert pmd.settings_menu_is_part(whole[:4] + b"\x01" + whole[5:]) is True
    assert pmd.settings_menu_is_part(b"") is False, "no reply is unread, which is another state"
    assert pmd.settings_menu_is_part(bytes.fromhex("f001020501")) is False, "an error reply holds no menu"


# ── decode_frame's back-timing step: each line has an observable effect ─────────────────────────────
# The step is the device's own interval when 0 < est <= 1.02 x nominal, and nominal otherwise. Each
# test below pins one edge of that rule, or one input of the nominal rate, by the FIRST sample's stamp.
_STEP_ARR = _dt.datetime(2026, 7, 18, 3, 0, 0)
_STEP_LAST = 5_000_000_000


def _first_ns(n, fs, prev_last_ns, last_ns=_STEP_LAST):
    _, s = pmd.decode_frame(_frame(pmd.ECG, last_ns, n, fs), _STEP_ARR, fs=fs, prev_last_ns=prev_last_ns)
    assert len(s) == n and s[-1].sensor_ns == last_ns
    return s[0].sensor_ns


def test_the_stamp_of_a_frame_has_no_sign():
    # The device sends 64 bits without a sign. A signed read turns the upper half of the range negative.
    assert _first_ns(1, 130, None, last_ns=(1 << 63) + 5) == (1 << 63) + 5


def test_an_estimate_of_exactly_the_largest_ratio_is_taken():
    # 100 Hz: nominal 1e7 ns, so 1.02 x nominal is exactly 10 200 000.0 — the inclusive edge.
    assert _first_ns(2, 100, _STEP_LAST - 20_400_000) == _STEP_LAST - 10_200_000


def test_an_estimate_just_past_the_largest_ratio_keeps_nominal():
    assert _first_ns(2, 100, _STEP_LAST - 20_400_002) == _STEP_LAST - 10_000_000


def test_a_loss_smaller_than_a_tenth_of_the_next_frame_shows_as_a_gap():
    """Two or more samples lost before an ECG frame of 73 are a gap in the stamps, not a slower strap.
    Row 2026-12-24-three-small-limits-of-the-polar-frame-decoder, limit 3."""
    n, step, prev = 73, 1e9 / 130, 800_000_000_000_000_000
    for lost in (2, 5, 7):
        last = prev + round((lost + n) * step)
        first = _first_ns(n, 130, prev, last_ns=last)
        assert abs(first - (prev + (lost + 1) * step)) <= 2, f"{lost} lost: the first sample has its own time"


def test_the_slowest_measured_sensors_keep_their_own_rate():
    """Verity ACC 51.672 Hz and GYRO 51.684 Hz against 52: refusing them opens a small gap at each frame."""
    n, prev = 36, 800_000_000_000_000_000
    for true_hz in (51.672, 51.684):
        first = _first_ns(n, 52, prev, last_ns=prev + round(n * 1e9 / true_hz))
        assert abs(first - (prev + 1e9 / true_hz)) <= 2, true_hz


def test_an_estimate_faster_than_nominal_is_taken_to_clamp_the_frame():
    # 0.5 x nominal: far faster than nominal, and taken all the same so the frame cannot over-reach.
    assert _first_ns(2, 100, _STEP_LAST - 10_000_000) == _STEP_LAST - 5_000_000


def test_a_zero_estimate_is_no_step_and_keeps_nominal():
    # The previous frame ended on this frame's own stamp: est == 0, so nominal stands and the stamps
    # stay strictly increasing instead of collapsing onto one instant.
    assert _first_ns(3, 100, _STEP_LAST) == _STEP_LAST - 20_000_000


def test_an_explicit_rate_wins_over_the_nominal_table_and_none_reads_the_table():
    assert _first_ns(2, 100, None) == _STEP_LAST - 10_000_000
    _, s = pmd.decode_frame(_frame(pmd.ECG, _STEP_LAST, 2, None), _STEP_ARR)
    assert s[0].sensor_ns == _STEP_LAST - round(1e9 / pmd.SAMPLE_HZ[pmd.ECG])


def test_the_phone_offset_is_the_step_in_seconds_exactly():
    # fs = 0.001 Hz is a 1000 s step: a divisor one part in 1e9 off moves the first phone time by 1 us.
    _, s = pmd.decode_frame(_frame(pmd.ECG, 2_000_000_000_000, 2, 0.001), _STEP_ARR, fs=0.001)
    assert s[0].phone == _STEP_ARR - _dt.timedelta(seconds=1000)
    assert s[1].phone == _STEP_ARR


def test_an_empty_frame_after_a_previous_frame_decodes_to_nothing():
    # No sample means no estimate: the n == 0 division never runs.
    assert pmd.decode_frame(_frame(pmd.ECG, _STEP_LAST, 0, 100), _STEP_ARR, prev_last_ns=1) == (pmd.ECG, [])


def test_ppi_beats_keep_the_frame_stamp_and_arrival_even_with_a_previous_frame():
    payload = bytes([60, 0xE8, 0x03, 5, 0, 0x02]) * 3
    _, s = pmd.decode_frame(_pmd_header(pmd.PPI, _STEP_LAST, 0x00) + payload, _STEP_ARR, prev_last_ns=_STEP_LAST - 3)
    assert [(x.sensor_ns, x.phone) for x in s] == [(_STEP_LAST, _STEP_ARR)] * 3


# ── the factor the device states in its START reply ───────────────────────────────────────────────
_FACTOR = bytes([0x05, 0x01]) + struct.pack("<f", 0.0085695)


def _start_reply(tail, op=0x02, status=0x00, marker=0xF0):
    return bytes([marker, op, pmd.GYRO, status, 0x00]) + tail


def test_start_reply_factor_reads_the_float_the_device_states():
    assert pmd.start_reply_factor(_start_reply(_FACTOR)) == pytest.approx(0.0085695, rel=1e-6)


def test_start_reply_factor_walks_over_the_blocks_before_it_at_their_own_widths():
    """A milliunit range (0x03) carries four bytes and a channel count one. A walker that reads either as
    two lands inside the next block and loses the factor."""
    before = bytes([0x00, 0x01, 52, 0x00, 0x03, 0x01, 1, 2, 3, 4, 0x04, 0x01, 3])
    assert pmd.start_reply_factor(_start_reply(before + _FACTOR)) == pytest.approx(0.0085695, rel=1e-6)


@pytest.mark.parametrize(
    "reply",
    [
        b"",
        _start_reply(b"")[:4],
        _start_reply(b""),
        _start_reply(bytes([0x00, 0x01, 52, 0x00])),
        _start_reply(_FACTOR[:-1]),
        _start_reply(bytes([0x05, 0x00])),
        _start_reply(_FACTOR, status=0x0D),
        _start_reply(_FACTOR, op=0x01),
        _start_reply(_FACTOR, marker=0x01),
        _start_reply(bytes([0x05, 0x01]) + struct.pack("<f", 0.0)),
        _start_reply(bytes([0x05, 0x01]) + struct.pack("<f", -1.0)),
        _start_reply(bytes([0x05, 0x01]) + struct.pack("<f", float("inf"))),
        _start_reply(bytes([0x05, 0x01]) + struct.pack("<f", float("nan"))),
    ],
)
def test_start_reply_factor_is_NONE_and_never_one_when_the_device_states_no_usable_factor(reply):
    assert pmd.start_reply_factor(reply) is None


def test_stated_factor_text_keeps_an_unread_frame_apart_from_a_factor_the_device_omits():
    whole = _start_reply(b"")
    assert whole[4:5] == b"\x00", "the control: this reply is whole"
    split = whole[:4] + b"\x01"
    assert pmd.stated_factor_text(whole) == "no factor"
    assert pmd.stated_factor_text(whole[:4]) == "no factor", "a reply that ends at the status has no such byte"
    assert (
        pmd.stated_factor_text(split) == "no factor in its first reply frame, and more frames follow that nothing reads"
    )
    assert pmd.stated_factor_text(whole + b"\x01") == "no factor", "the settings after byte 4 are not that mark"
    stated = "0.0085695 per LSB, which is not applied"
    assert pmd.stated_factor_text(_start_reply(_FACTOR)) == stated
    assert pmd.stated_factor_text(split + _FACTOR) == stated, "a factor in the first frame is read all the same"


# ── one tokenizer: the menu parser and the START-reply reader agree on every width ───────────────────

_HDR = bytes([0xF0, 0x01, 0x05, 0x00, 0x00])
_RATE = bytes([0x00, 0x01, 52, 0])
_CHANNELS = bytes([0x04, 0x01, 3])
_WIDE = {
    0x03: bytes([0x03, 0x01]) + struct.pack("<I", 70000),
    0x05: bytes([0x05, 0x01]) + struct.pack("<f", 0.07),
    0x06: bytes([0x06, 0x01]) + bytes(range(1, 17)),
    0x07: bytes([0x07, 0x01, 2]),
    0x08: bytes([0x08, 0x01, 2]),
    0x09: bytes([0x09, 0x01, 52, 0]),
    0x0A: bytes([0x0A, 0x01]) + struct.pack("<I", 8000),
    0x0B: bytes([0x0B, 0x01]) + struct.pack("<I", 1000),
    0x0C: bytes([0x0C, 0x01, 1]),
}


@pytest.mark.parametrize("sid", sorted(_WIDE))
def test_a_wide_setting_does_not_push_the_menu_parser_off_the_next_block(sid):
    block = _WIDE[sid]
    settings, cut = pmd.parse_settings_response_ex(_HDR + _RATE + block + _CHANNELS)
    assert settings == {0x00: [52], sid: [int.from_bytes(block[2:], "little")], 0x04: [3]}
    assert cut == {}
    assert settings == dict(pmd.tlv_settings(_HDR + _RATE + block + _CHANNELS, 5)), "the two readers agree"
    start = pmd.build_start(pmd.GYRO, settings)
    assert start == bytes([0x02, pmd.GYRO]) + _RATE + _CHANNELS, "the START keeps its rate and its channels"


def test_the_bytes_of_a_cut_wide_value_are_never_read_as_another_block():
    """Three bytes of a 4-byte value remain. Read as a header they name setting 0x07, count 0."""
    buf = _HDR + _RATE + bytes([0x03, 0x01, 0x07, 0x00, 0x00])
    assert pmd.parse_settings_response_ex(buf) == ({0x00: [52], 0x03: []}, {0x03: 1})
    assert pmd.tlv_settings(buf, 5) == [(0x00, [52]), (0x03, [])]
