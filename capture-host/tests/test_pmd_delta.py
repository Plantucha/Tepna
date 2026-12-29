# tepna-capture — tests/test_pmd_delta.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# Known-answer tests for polar_pmd._decode_delta on REAL Verity Sense frames captured off the wire
# 2026-07-18 (PMD_FRAME_PROBE). Regression for the block-header alignment bug: each delta block header is
# byte-aligned, but a block's deltas (count x channels x deltaSize bits) need not end on a byte boundary.
# Without skipping that padding we read the next deltaSize/count from a mid-byte offset, got garbage
# (usually 0 -> break) and silently discarded the rest of every frame.
#
# It only bites when channels x deltaSize is not a multiple of 8, which is why 4-channel PPG decoded
# correctly (and MUST stay bit-identical here) while every 3-channel stream lost most of each frame:
# measured ACC 67%, GYRO 38%, MAG 32% of nominal, all restored to ~100%.

import polar_pmd as pmd

# real GYRO frame, 219 B payload, 3 ch @ 16-bit reference
GYRO_FRAME = bytes.fromhex(
    "059ebfa6874c1ea00b80adff4f00deff061dfca11caf83f875f4d2502c4b3b1da17882da41cbeb806f5fc4be287192d0"
    "8df20386be037dee03bd0f10ff3f043e41fc47c12b06cf18bd82e44992230bbf38bfe200080a01070c05030807020307"
    "fa020cf2fa18e4ec12d5ea04d106fffbfdff15f9061479a4e3552f3744ac04b100d0ffbf07fe1ff084bf27f97ee400e2"
    "0bc63014c43014c5300c442f0c7d40fc0121f80414021fee1ddfd1fcaededacdee2cc0142d01e401201ef341fe002f12"
    "030ffd060ec00f003d10f44010f47f00fc02f0037fd0fb00ee073b20007f40048221040a00"
)

# real ACC frame, 219 B payload, 3 ch @ 16-bit reference
ACC_FRAME = bytes.fromhex(
    "02a23ce7634c1ea00b81dcfd28fd0aff060ac3b0f7fcefefff711338ee0f04b0f0be1fff839d8f6e0f081d0407170817"
    "12f819060520fa031df90a17eb0c0df301fef404effef7dd0a06b6fefad310fdf504fb0604fe0a050c18fe0021030223"
    "f3011ffff914f904010104f20700eefd00e706fef30004fb02fc0003fd09000909fd062b3c92ff894024f95f087c00fc"
    "116014ba4ef8057c18b4ffb70080067fe9ffea11d8c07f227672d8dce0674260dd7f5604c76de4ba600bfb0b08b9a1c3"
    "c0c1f7bbf10f0dff27fab1f07cb203c920d8820f10006eecf80fe844d00b3fe007c0e00303"
)

# real MAG frame, 219 B payload, 3 ch @ 16-bit reference
MAG_FRAME = bytes.fromhex(
    "06a8777ea24c1ea00b80ebfd95feb604061f4100003f00fc3f00083f11308bf0ef016dffc3b0038000040010ecffff0b"
    "0011fc7f70043e3000f7200c3d0ffcff0f0800e0f342f0ff4210fc80a000fd2f04f70f100020143f0420cee0ef3ed03c"
    "c222e014fe312d00120e00cfe01233f0ef1d210d1e002d201001f2eff2cd1fff2400df0ff03110f1fe000610c00f00bf"
    "300c0010f8be200440dff740340982ffb7aeff03c520f8ffff07841f08c1df0b0308317e598a935ebaf00204081112e4"
    "004c1dfda300e110f2060880e0377f5004c11c08bb0ffc812f003f00000404f0f13e3b5e0f"
)

# real PPG frame, 219 B payload, 4 ch @ 24-bit reference
PPG_FRAME = bytes.fromhex(
    "01bacc9e0c4c1ea00b805b5d07969a06736808d5ffff0a294e70308804415cd18705538421c8f8dc98f10d01bc08628b"
    "072718d248ec985c8387080419931005f9c8c18efab008640e0a1ffd920dfded444316f30a79a6d5044831e35304b124"
    "93d3f9d7646211010d24d107f99e67ef860e3c878c3bfcfad64bb5f5d3063d790ad1764df50df68e5c36ef980bdf7e0b"
    "5b032f3ff3fc4f5143fe1f7050040256b4534d01a950e48ef823f9f4910fc1287409f4cdf0c55a094899e4d1fd298535"
    "100214f104d6042691c412f7e6886492055d596550f9d288c45410f8c4a44efd25b1b38ffd"
)


def test_gyro_3ch_recovers_the_whole_frame():
    """Was 30 samples (first block only) before the alignment fix; the frame really holds 94."""
    out = pmd._decode_delta(GYRO_FRAME[10:], channels=3, ref_bits=16)
    assert len(out) == 94, "under-extraction regressed — block headers must be byte-aligned"
    assert len(out) > 30, "must beat the pre-fix truncated decode"
    assert all(len(s) == 3 for s in out)


def test_acc_3ch_recovers_the_whole_frame():
    """Was 11 samples (first block only) before the alignment fix; the frame really holds 83."""
    out = pmd._decode_delta(ACC_FRAME[10:], channels=3, ref_bits=16)
    assert len(out) == 83, "under-extraction regressed — block headers must be byte-aligned"
    assert len(out) > 11, "must beat the pre-fix truncated decode"
    assert all(len(s) == 3 for s in out)


def test_mag_3ch_recovers_the_whole_frame():
    """Was 32 samples (first block only) before the alignment fix; the frame really holds 108."""
    out = pmd._decode_delta(MAG_FRAME[10:], channels=3, ref_bits=16)
    assert len(out) == 108, "under-extraction regressed — block headers must be byte-aligned"
    assert len(out) > 32, "must beat the pre-fix truncated decode"
    assert all(len(s) == 3 for s in out)


def test_ppg_4ch_is_unchanged_by_the_alignment_fix():
    """The validated 4-channel path must be bit-identical — it was already correct at 100% delivery."""
    out = pmd._decode_delta(PPG_FRAME[10:], channels=4, ref_bits=24)
    assert len(out) == 42
    assert all(len(s) == 4 for s in out)


def test_every_stream_decodes_more_than_one_block():
    """The bug's signature was bailing out after ~1 block. Guard against silently regressing to that."""
    for frame, ch, rb in ((ACC_FRAME, 3, 16), (GYRO_FRAME, 3, 16), (MAG_FRAME, 3, 16)):
        out = pmd._decode_delta(frame[10:], channels=ch, ref_bits=rb)
        assert len(out) > 60, f"only {len(out)} samples — looks truncated again"


# ── VIGIL-DEEP-ANALYSIS §2C — a truncated delta frame must never IndexError into the bleak callback ──
def test_truncated_delta_frame_returns_empty_not_indexerror():
    # 3 channels × 16-bit reference = 48 bits = 6 bytes needed; give only 3. Old code raised IndexError
    # inside _decode_delta's bit reader (escaping on_pmd's ValueError-only guard).
    assert pmd._decode_delta(b"\x01\x02\x03", channels=3, ref_bits=16) == []


def test_zero_length_delta_payload_returns_empty():
    assert pmd._decode_delta(b"", channels=3, ref_bits=16) == []


# ── A PART-DECODED DELTA FRAME IS A GAP, NEVER A GUESS (VIGIL-HARDENING-III §1) ────────────────
# Every guard in _decode_delta abandons a frame PART-WAY. decode_frame back-times from `last_ns` —
# the stamp of the frame's LAST sample — so the survivors of a truncated frame used to be stamped as
# if they were the frame's tail. Measured on the 10→5 case below: 96.2 ms late at 52 Hz, growing with
# how much was lost. Right values, fabricated times; the Clock Contract forbids exactly that.

import datetime as _dt
import struct as _struct

import pytest


def _enc_delta(meas, last_ns, channels, ref_bits, ref, blocks):
    """Build a real PMD delta frame: header + reference sample + [dsize][count][deltas...] blocks."""
    bits = []

    def put(v, n, signed=True):
        if signed and v < 0:
            v += 1 << n
        for i in range(n):
            bits.append((v >> i) & 1)

    for c in ref:
        put(c, ref_bits)
    for dsize, count, deltas in blocks:
        while len(bits) % 8:  # block headers are byte-aligned
            bits.append(0)
        put(dsize, 8, False)
        put(count, 8, False)
        for d in deltas:
            put(d, dsize)
    while len(bits) % 8:
        bits.append(0)
    payload = bytearray(len(bits) // 8)
    for i, b in enumerate(bits):
        if b:
            payload[i >> 3] |= 1 << (i & 7)
    # ACC compressed is type 1 (milli-G); the other streams use type 0
    kind = 0x81 if meas == pmd.ACC else 0x80
    return bytes([meas]) + _struct.pack("<Q", last_ns) + bytes([kind]) + bytes(payload)


_ARR = _dt.datetime(2026, 7, 25, 2, 0, 0)
_LAST = 800_000_000_000_000_000
_FS = 52.0


def test_a_clean_delta_frame_still_decodes_and_ends_on_last_ns():
    frame = _enc_delta(pmd.ACC, _LAST, 3, 16, (100, 200, 300), [(4, 9, [1, 1, 1] * 9)])
    meas, s = pmd.decode_frame(frame, _ARR, fs=_FS)
    assert meas == pmd.ACC and len(s) == 10
    assert s[-1].sensor_ns == _LAST, "the last sample carries the frame's own device stamp"
    assert s[0].sensor_ns == _LAST - round(9 * 1e9 / _FS), "9 steps back for a 10-sample frame"


def test_a_truncated_delta_frame_is_dropped_not_mis_stamped():
    """THE regression: the 5 survivors were stamped as samples 6-10 of a 10-sample frame."""
    frame = _enc_delta(
        pmd.ACC, _LAST, 3, 16, (100, 200, 300), [(4, 4, [1, 1, 1] * 4), (99, 5, [1, 1, 1] * 5)]
    )  # dsize 99 > ref_bits ⇒ corrupt
    with pytest.raises(ValueError, match="truncated"):
        pmd.decode_frame(frame, _ARR, fs=_FS)


def test_the_truncation_flag_is_set_only_when_samples_were_lost():
    clean = _enc_delta(pmd.ACC, _LAST, 3, 16, (1, 2, 3), [(4, 6, [1, 1, 1] * 6)])
    _out, trunc = pmd._decode_delta_ex(clean[10:], channels=3, ref_bits=16)
    assert trunc is False, "a fully-consumed frame is not truncated"
    bad = _enc_delta(pmd.ACC, _LAST, 3, 16, (1, 2, 3), [(4, 3, [1, 1, 1] * 3), (99, 4, [1, 1, 1] * 4)])
    out2, trunc2 = pmd._decode_delta_ex(bad[10:], channels=3, ref_bits=16)
    assert trunc2 is True and len(out2) == 4, "reference + 3 deltas survived, then it stopped"


def test_a_frame_that_ends_inside_a_block_header_is_dropped():
    """A block header has two bytes. A frame cut after the first one read as whole, so its samples took
    the stamp of a block that did not arrive."""
    whole = _enc_delta(pmd.ACC, _LAST, 3, 16, (100, 200, 300), [(4, 4, [1, 1, 1] * 4), (4, 5, [1, 1, 1] * 5)])
    kept = 10 + 6 + 2 + 6  # frame header, reference sample, first block header, 4 x 3 x 4 bits
    out, trunc = pmd._decode_delta_ex(whole[10 : kept + 1], channels=3, ref_bits=16)
    assert (len(out), trunc) == (5, True)
    with pytest.raises(ValueError, match="truncated"):
        pmd.decode_frame(whole[: kept + 1], _ARR, fs=_FS)
    assert len(pmd.decode_frame(whole[:kept], _ARR, fs=_FS)[1]) == 5, "a cut between two blocks looks whole"


@pytest.mark.parametrize("deltas, spare_bits", [(1, 5), (3, 7), (5, 1), (8, 0)])
def test_the_padding_after_the_last_block_is_no_cut(deltas, spare_bits):
    """Three channels of 1-bit deltas leave each count of spare bits below 8, and none of them is a loss."""
    whole = _enc_delta(pmd.ACC, _LAST, 3, 16, (1, 2, 3), [(1, deltas, [0, 0, 0] * deltas)])[10:]
    assert (-3 * deltas) % 8 == spare_bits
    out, trunc = pmd._decode_delta_ex(whole, channels=3, ref_bits=16)
    assert (len(out), trunc) == (deltas + 1, False)
    assert pmd._decode_delta_ex(whole + b"\x04", channels=3, ref_bits=16)[1] is True


@pytest.mark.parametrize("name, channels, ref_bits", [("GYRO", 3, 16), ("ACC", 3, 16), ("MAG", 3, 16), ("PPG", 4, 24)])
def test_each_recorded_frame_ends_with_its_last_block(name, channels, ref_bits):
    frame = globals()[f"{name}_FRAME"]
    assert pmd._decode_delta_ex(frame[10:], channels=channels, ref_bits=ref_bits)[1] is False


def test_a_frame_of_one_reference_sample_is_whole():
    assert pmd._decode_delta_ex(b"\x01\x00\x02\x00\xff\xff", channels=3, ref_bits=16) == ([(1, 2, -1)], False)


def test_a_block_of_more_than_127_samples_is_read_whole():
    """The two header bytes are counts. Read as signed numbers, 200 samples were a block of none."""
    frame = _enc_delta(pmd.GYRO, _LAST, 1, 16, (0,), [(2, 200, [1] * 200)])
    assert pmd._decode_delta_ex(frame[10:], channels=1, ref_bits=16) == ([(i,) for i in range(201)], False)
    wide = _enc_delta(pmd.GYRO, _LAST, 1, 16, (0,), [(200, 1, [1])])
    assert pmd._decode_delta_ex(wide[10:], channels=1, ref_bits=16) == ([(0,)], True)


@pytest.mark.parametrize(
    "ref, step, kept",
    [(-32767, -1, True), (-32768, -1, False), (32766, 1, True), (32767, 1, False)],
)
def test_a_running_sample_may_reach_the_two_ends_of_its_range_and_not_pass_them(ref, step, kept):
    frame = _enc_delta(pmd.GYRO, _LAST, 1, 16, (ref,), [(2, 1, [step])])
    want = ([(ref,), (ref + step,)], False) if kept else ([(ref,)], True)
    assert pmd._decode_delta_ex(frame[10:], channels=1, ref_bits=16) == want


def test_a_frame_yielding_nothing_is_not_flagged_truncated():
    """Nothing decoded ⇒ nothing to mis-place ⇒ already a gap; it must not raise."""
    out, trunc = pmd._decode_delta_ex(b"\x01\x02", channels=3, ref_bits=16)
    assert out == [] and trunc is False


def test_the_legacy_helper_still_returns_a_bare_list():
    """_decode_delta is the back-compat wrapper every known-answer test above calls."""
    got = pmd._decode_delta(GYRO_FRAME[10:], channels=3, ref_bits=16)
    assert isinstance(got, list) and got and isinstance(got[0], tuple)


@pytest.mark.parametrize(
    "meas, channels, ref_bits",
    [(pmd.PPG, 4, 24), (pmd.ACC, 3, 16), (pmd.GYRO, 3, 16), (pmd.MAG, 3, 16)],
)
def test_a_truncated_delta_frame_names_its_own_measurement(meas, channels, ref_bits):
    """The refusal reaches `last_error`, so it names WHICH stream dropped a frame — on every delta branch."""
    frame = _enc_delta(meas, _LAST, channels, ref_bits, (1,) * channels, [(4, 2, [1] * channels * 2), (99, 3, [])])
    with pytest.raises(ValueError, match=rf"^PMD meas={meas} delta frame truncated after 3 sample\(s\)"):
        pmd.decode_frame(frame, _ARR, fs=_FS)
