# tepna-capture — tests/test_cpap_rc03.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# The archived-waveform decoder on SYNTHETIC rounds. Each block is encoded here from stated samples, so
# no therapy night ships in the tree. The real-device witness is recorded in the brief, §8.5.
import json
import math
from datetime import datetime

import pytest

import cpap_edf
import cpap_rc03 as R

T0 = 1791043200000  # 2026-10-03T16:00Z


def _v(n):
    out = bytearray()
    while True:
        b = n & 0x7F
        n >>= 7
        out.append(b | (0x80 if n else 0))
        if not n:
            return bytes(out)


def _z(n):
    return n * 2 if n >= 0 else -n * 2 - 1


def _f(fn, v):
    return _v(fn << 3) + _v(v)


def _m(fn, body):
    return _v(fn << 3 | 2) + _v(len(body)) + body


def _block(samples, params=(2, -2, -100, 150, 8, 2)):
    """The inverse of `decode_block`, with the pad bits set so that a reader cannot use them."""
    head = b"RC03" + b"".join(_v(_z(p)) for p in params)
    m, bits = params[4], ""
    for i in range(2, len(samples)):
        code = _z(samples[i] - 2 * samples[i - 1] + samples[i - 2])
        low = m.bit_length() - 1
        bits += "1" * (code // m) + "0" + (f"{code % m:0{low}b}" if low else "")
    bits += "1" * (-len(bits) % 8)
    seeds = b"".join(s.to_bytes(2, "little", signed=True) for s in samples[:2])
    return bytes([len(head)]) + head + seeds + bytes(int(bits[i : i + 8], 2) for i in range(0, len(bits), 8))


def _outer(fn, start, step, samples, params=(2, -2, -100, 150, 8, 2)):
    end = start + (len(samples) - 1) * step
    return _m(fn, _f(1, 1) + _m(2, _f(1, step) + _f(2, start) + _f(3, end) + _m(4, _block(samples, params))))


WAVE = [0, 3, 9, 4, -7, -30, -28, 5, 60, 61, 2, -1]


@pytest.mark.parametrize("modulus", [1, 2, 8])
def test_a_block_gives_back_the_samples_that_went_in(modulus):
    params = [2, -2, -100, 150, modulus, 2]
    assert R.decode_block(_block(WAVE, params), len(WAVE)) == (params, WAVE)


def test_two_samples_are_the_two_seeds_and_no_code():
    assert R.decode_block(_block([-5, 300]), 2)[1] == [-5, 300]
    assert R.decode_block(_block([300, -5]), 2)[1] == [300, -5]


def test_up_to_seven_spare_bits_are_padding_and_eight_are_a_wrong_count():
    # Four zero differences with modulus 2 spend 2 bits each: one full byte for samples 3 to 6.
    flat = _block([4] * 6, (2, -2, 0, 0, 2, 2))
    assert R.decode_block(flat, 6)[1] == [4] * 6
    assert R.decode_block(flat, 3)[1] == [4] * 3  # 6 spare bits
    with pytest.raises(R.BadBlock, match="^8 bits are left after 2 samples$"):
        R.decode_block(flat, 2)
    # One bit for each code with modulus 1, so seven spare bits are in reach.
    one = _block([4] * 10, (2, -2, 0, 0, 1, 2))
    assert R.decode_block(one, 3)[1] == [4] * 3
    with pytest.raises(R.BadBlock, match="^23 bits are left after 3 samples$"):
        R.decode_block(_block([4] * 20, (2, -2, 0, 0, 1, 2)), 3)  # one bit is spent of 24


def test_a_stream_that_ends_early_names_the_sample():
    flat = _block([4] * 6, (2, -2, 0, 0, 2, 2))
    with pytest.raises(R.BadBlock, match="^the stream ends at sample 6 of 7$"):
        R.decode_block(flat, 7)
    # The run of 1-bits has its stop bit, and the low bits run past the end.
    cut = _block([4, 4], (2, -2, 0, 0, 8, 2)) + bytes([0b11111101])
    with pytest.raises(R.BadBlock, match="^the stream ends at sample 2 of 3$"):
        R.decode_block(cut, 3)


@pytest.mark.parametrize("modulus", [0, 3, 6, -8])
def test_a_modulus_that_is_no_power_of_two_is_refused(modulus):
    head = b"RC03" + b"".join(_v(_z(p)) for p in (2, -2, 0, 0, modulus, 2))
    with pytest.raises(R.BadBlock, match=f"^the Rice modulus {modulus} is not a power of two$"):
        R.decode_block(bytes([len(head)]) + head + bytes(8), 4)


def test_a_block_without_the_magic_or_the_seeds_is_refused():
    good = _block(WAVE)
    with pytest.raises(R.BadBlock, match="^the block does not start with the RC03 magic$"):
        R.decode_block(good.replace(b"RC03", b"RC02"), len(WAVE))
    with pytest.raises(R.BadBlock, match="^1 samples in 4 bytes leaves no room for the two seeds$"):
        R.decode_block(_block([1, 2]), 1)
    with pytest.raises(R.BadBlock, match="^2 samples in 3 bytes leaves no room for the two seeds$"):
        R.decode_block(_block([1, 2])[:-1], 2)


def test_a_header_with_a_seventh_parameter_is_refused():
    with pytest.raises(R.BadBlock, match="^the six parameters end at byte 13 and the header at byte 14$"):
        R.decode_block(_block(WAVE, (2, -2, -100, 150, 8, 2, 1)), len(WAVE))


def test_a_round_names_each_signal_and_scales_its_samples():
    raw = _outer(18, T0, 160, WAVE) + _outer(19, T0 + 5, 160, WAVE, (2, -1, 0, 250, 8, 1))
    raw += _outer(20, T0, 2000, WAVE, (2, -2, 0, 150, 2, 2)) + _outer(21, T0, 2000, WAVE, (3, 0, 0, 250, 2, 1))
    got = R.decode_round(raw)
    assert [b["signal"] for b in got] == [
        "RespiratoryFlow6p25Hz",
        "MaskPressure6p25Hz",
        "Leak0p5Hz",
        "InspiratoryPressure0p5Hz",
    ]
    for b, scale in zip(got, (0.02, 0.2, 0.02, 3.0), strict=True):
        assert b["values"] == pytest.approx([s * scale for s in WAVE])
    assert [b["scale"] for b in got] == pytest.approx([0.02, 0.2, 0.02, 3.0])
    assert (got[1]["interval_ms"], got[1]["start_ms"], got[1]["end_ms"]) == (160, T0 + 5, T0 + 5 + 11 * 160)


def test_an_outer_field_that_is_no_archived_signal_is_refused():
    with pytest.raises(R.BadBlock, match="^outer field 22 is not an archived signal$"):
        R.decode_round(_outer(22, T0, 160, WAVE))
    with pytest.raises(R.BadBlock, match="^outer field 18 is not an archived signal$"):
        R.decode_round(_f(18, 4))


def _record(*fields):
    return _m(18, _f(1, 1) + _m(2, b"".join(fields)))


_WHOLE = (_f(1, 160), _f(2, T0), _f(3, T0 + 11 * 160), _m(4, _block(WAVE)))


def test_the_whole_record_of_the_next_tests_decodes():
    assert R.decode_round(_record(*_WHOLE)) == R.decode_round(_outer(18, T0, 160, WAVE))


@pytest.mark.parametrize("n", [1, 2, 3, 4])
def test_a_record_field_that_is_absent_or_of_another_type_is_named(n):
    kind = 2 if n == 4 else 0
    named = f"^the record holds no field {n} of wire type {kind}$"
    with pytest.raises(R.BadBlock, match=named):
        R.decode_round(_record(*_WHOLE[: n - 1], *_WHOLE[n:]))
    other = _f(4, 7) if n == 4 else _m(n, b"ab")
    with pytest.raises(R.BadBlock, match=named):
        R.decode_round(_record(*_WHOLE[: n - 1], other, *_WHOLE[n:]))


@pytest.mark.parametrize("wrapper", [_f(1, 1), _f(1, 1) + _f(2, 9)])
def test_a_wrapper_with_no_record_is_named(wrapper):
    with pytest.raises(R.BadBlock, match="^the wrapper holds no field 2 of wire type 2$"):
        R.decode_round(_m(18, wrapper))


def test_an_interval_of_zero_is_refused():
    with pytest.raises(R.BadBlock, match="^the sample interval is 0 ms$"):
        R.decode_round(_record(_f(1, 0), *_WHOLE[1:]))


def test_a_scale_past_the_float_range_is_refused():
    with pytest.raises(R.BadBlock, match="^the scale 2e400 is out of range$"):
        R.decode_round(_outer(18, T0, 160, WAVE, (2, 400, -100, 150, 8, 2)))


def test_no_damaged_byte_raises_an_error_that_the_reader_does_not_name():
    """Each byte of a round, set to each of 16 values. `read_blocks` names two error classes and reads on;
    any other class ends the archive file of the whole night."""
    raw = _outer(18, T0, 160, WAVE)
    named = 0
    for i in range(len(raw)):
        for b in range(0, 256, 17):
            try:
                R.decode_round(raw[:i] + bytes([b]) + raw[i + 1 :])
            except (R.BadBlock, R.spool.TruncatedRound):
                named += 1
    assert named > len(raw)


def _store(root, rounds):
    (root / "committed").mkdir(parents=True)
    rows = []
    for name, signal, raw, *ts in rounds:
        rows.append(
            json.dumps(
                {
                    "committed_cursor": "2026-10-03T00:00:00Z",
                    "round_seq": 0,
                    "file": name,
                    "spool_type": signal,
                    **({"ts": ts[0]} if ts else {}),
                }
            )
        )
        if raw is not None:
            (root / "committed" / name).write_bytes(raw)
    (root / "cpap_spool_ledger.jsonl").write_text("\n".join(rows) + "\n")
    return str(root)


def test_the_store_is_read_in_time_order_once_for_each_block(tmp_path):
    flow = "RespiratoryFlow6p25Hz"
    late, early = _outer(18, T0 + 9000, 160, WAVE), _outer(18, T0, 160, WAVE)
    other = _outer(18, T0, 160, [7] * 4)
    root = _store(
        tmp_path / "s",
        [
            ("x.bin", "Summary", b"\xff"),
            ("gone.bin", flow, None),
            ("a.bin", flow, late + early),
            ("cut.bin", flow, late[:-3]),
            ("bad.bin", flow, _f(18, 4)),
            ("b.bin", flow, other),
        ],
    )
    blocks, problems = R.read_blocks(root, flow)
    assert [b["start_ms"] for b in blocks] == [T0, T0 + 9000]
    assert len(blocks[0]["values"]) == len(WAVE)  # the first round that served it stays
    assert problems[0] == "gone.bin: the round file is absent"
    assert problems[1].startswith("cut.bin: ")
    assert problems[2:] == ["bad.bin: outer field 18 is not an archived signal"]


def _card(values, label="Flow.40ms", spr=25, seconds=1):
    n = len(values) // spr
    sig = cpap_edf.Signal(
        label.ljust(16), " " * 80, "L/s".ljust(8), "-3276.8 ", "3276.7  ", "-32768  ", "32767   ", " " * 80,
        spr, " " * 32, [round(v * 10) for v in values[: n * spr]],
    )  # fmt: skip
    other = cpap_edf.Signal(
        "Other".ljust(16), " " * 80, "".ljust(8), "0       ", "1       ", "0       ", "1       ", " " * 80,
        1, " " * 32, [0] * n,
    )  # fmt: skip
    edf = cpap_edf.Edf(
        "0".ljust(8), "X".ljust(80), "X".ljust(80), "03.10.26", "12.00.01", " " * 44, n, str(seconds).ljust(8),
        [other, sig],
    )  # fmt: skip
    return cpap_edf.write_edf(edf)


def test_the_card_start_is_local_civil_time_less_the_offset():
    start, step, values = R.card_signal(_card([1.5, -2.0] * 25), "Flow", -240)
    assert start == T0 + 1000 and isinstance(start, int), "a float stamp prints as 1.0 in the JSON"
    assert step == 40
    assert values == pytest.approx([1.5, -2.0] * 25)
    assert R.card_signal(_card([0.0] * 60, spr=30, seconds=60), "Flow", 60)[:2] == (T0 + 1000 - 5 * 3600000, 2000)


def test_the_correlation_is_signed_and_a_flat_side_has_none():
    assert R.correlation([1, 2, 4], [12, 14, 18]) == pytest.approx(1)
    assert R.correlation([1, 2, 4], [8, 6, 2]) == pytest.approx(-1)
    assert R.correlation([1, 2, 3, 6], [5, 1, 4, 3]) == pytest.approx(-2 / math.sqrt(122.5))
    assert R.correlation([3, 3, 3], [1, 2, 4]) is None
    assert R.correlation([1, 2, 4], [3, 3, 3]) is None


def test_the_card_reduces_by_the_mean_and_never_past_its_ends():
    card = [0, 2, 4, 6, 8, 10]
    assert R.reduce_card(card, 0, 3, 2) == [1, 5, 9]
    assert R.reduce_card(card, 1, 2, 2) == [3, 7]
    assert R.reduce_card(card, 2, 3, 2) is None
    assert R.reduce_card(card, -1, 2, 2) is None


def _wave(n, seed=7):
    """A signal with no repeat inside the search reach: a fixed linear-congruential walk."""
    out, x, level = [], seed, 0.0
    for _ in range(n):
        x = (x * 1103515245 + 12345) % 2**31
        level = 0.9 * level + (x / 2**31 - 0.5) * 40
        out.append(round(level, 1))
    return out


def test_the_best_shift_wins_and_the_edges_are_skipped():
    card = _wave(80)
    assert R.align(card, card[13:33], 10, 1, range(-12, 13)) == (pytest.approx(1), 3)
    assert R.align(card, [1.0] * 20, 10, 1, range(-3, 4)) is None
    assert R.align(card, card[:20], 100, 1, range(3)) is None
    # Equal scores keep the first shift.
    assert R.align([1, 2, 1, 2, 1, 2, 1, 2], [1, 2, 1, 2], 0, 1, range(0, 5)) == (pytest.approx(1), 0)


def _blocks(card, plan, ratio=1, n=40, step=1000):
    """Blocks with stamps that count on, cut from the card at each given shift."""
    out = []
    for k, shift in enumerate(plan):
        first = 20 + k * n
        at = first * ratio + shift
        vals = [math.fsum(card[i : i + ratio]) / ratio for i in range(at, at + n * ratio, ratio)]
        out.append({"start_ms": T0 + first * ratio * step, "values": vals})
    return out


def test_the_shift_is_followed_from_block_to_block():
    card = _wave(400)
    got = R.score_night(_blocks(card, [2, 2, 4, 3, 5]), T0, 1000, card, 1)
    assert got["r"] == pytest.approx(1)
    assert got["rms"] == pytest.approx(0, abs=1e-9)
    assert {k: got[k] for k in ("blocks", "unscored", "samples", "shift_s", "slips")} == {
        "blocks": 5,
        "unscored": 0,
        "samples": 200,
        "shift_s": [2.0, 5.0],
        "slips": 3,
    }


@pytest.mark.parametrize("shift,found", [(6, 6), (-6, -6)])
def test_the_first_search_reaches_six_seconds_each_way(shift, found):
    card = _wave(400)
    assert R.score_night(_blocks(card, [shift]), T0, 1000, card, 1)["shift_s"] == [found, found]


@pytest.mark.parametrize("plan", [[7], [-7], [0, 3], [0, -2]])
def test_a_shift_outside_the_reach_is_not_found(plan):
    card = _wave(400)
    got = R.score_night(_blocks(card, plan), T0, 1000, card, 1)
    assert got["shift_s"][1] != plan[-1]
    assert got["r"] < 0.99


@pytest.mark.parametrize(
    "plan,step", [([150], 40), ([-70], 40), ([0, 50], 40), ([0, -12], 40), ([3], 2000), ([0, 2], 2000), ([0, -1], 2000)]
)
def test_the_reach_is_seconds_at_each_card_rate(plan, step):
    card = _wave(900)
    got = R.score_night(
        _blocks(card, plan, ratio=4 if step == 40 else 1, step=step), T0, step, card, 4 if step == 40 else 1
    )
    assert got["shift_s"][1] == pytest.approx(plan[-1] * step / 1000)
    assert got["r"] == pytest.approx(1)


@pytest.mark.parametrize(
    "plan,step", [([151], 40), ([0, 51], 40), ([0, -13], 40), ([4], 2000), ([0, 3], 2000), ([0, -2], 2000)]
)
def test_one_card_sample_past_the_reach_is_not_found(plan, step):
    card = _wave(900)
    got = R.score_night(
        _blocks(card, plan, ratio=4 if step == 40 else 1, step=step), T0, step, card, 4 if step == 40 else 1
    )
    assert got["shift_s"][1] != pytest.approx(plan[-1] * step / 1000)


def test_a_flat_block_is_counted_and_keeps_the_shift_before_it():
    card = _wave(400)
    blocks = _blocks(card, [2, 2, 2, 2])
    blocks[1]["values"] = blocks[2]["values"] = [5.0] * 40
    got = R.score_night(blocks, T0, 1000, card, 1)
    assert (got["blocks"], got["unscored"], got["samples"], got["slips"]) == (2, 2, 80, 0)


def test_the_error_is_the_root_mean_square_of_the_difference():
    card = _wave(400)
    blocks = _blocks(card, [0, 0])
    blocks[0]["values"] = [v + 3 for v in blocks[0]["values"]]
    assert R.score_night(blocks, T0, 1000, card, 1)["rms"] == pytest.approx(math.sqrt(4.5))


def test_no_scored_block_gives_no_score():
    assert R.score_night([{"start_ms": T0, "values": [1.0] * 5}], T0, 1000, [1.0] * 9, 1) == {
        "blocks": 0,
        "unscored": 1,
        "samples": 0,
        "r": None,
        "rms": None,
        "shift_s": None,
        "slips": None,
    }


def _night(tmp_path, extra=()):
    """A card file of 80 s of flow, and a store with one flow block that shows the card 80 ms late."""
    card = [float(v) for v in _wave(2000)]
    means = [math.fsum(card[i : i + 4]) / 4 for i in range(202, 202 + 400, 4)]
    samples = [round(m * 50) for m in means]
    flow = _outer(18, T0 + 1000 + 8000, 160, samples)
    edf = tmp_path / "n_BRP.edf"
    edf.write_bytes(_card(card))
    return _store(tmp_path / "s", [("a.bin", "RespiratoryFlow6p25Hz", flow), *extra]), str(edf)


def _add_press(edf):
    """Give the file's first signal the mask-pressure label, with the flow samples."""
    raw = cpap_edf.read_edf(open(edf, "rb").read())
    raw.signals[0] = cpap_edf.Signal(
        "Press.40ms".ljust(16), *(getattr(raw.signals[1], k) for k in cpap_edf.Signal.__slots__[1:])
    )
    with open(edf, "wb") as fh:
        fh.write(cpap_edf.write_edf(raw))


def _mask(start):
    return (f"m{start}.bin", "MaskPressure6p25Hz", _outer(19, T0 + start, 160, WAVE, (2, -1, 0, 250, 8, 1)))


def _run(capsys, root, edf):
    code = R.main([root, edf, "--tz-min", "-240"])
    return code, [json.loads(x) for x in capsys.readouterr().out.splitlines()]


def test_the_command_prints_one_line_for_each_signal_of_the_file(tmp_path, capsys):
    root, edf = _night(tmp_path, [_mask(9000)])
    _add_press(edf)
    code, (flow, press) = _run(capsys, root, edf)
    assert code == 0
    assert (flow["signal"], flow["blocks"], flow["shift_s"], flow["problems"]) == (
        "RespiratoryFlow6p25Hz",
        1,
        [0.08, 0.08],
        [],
    )
    assert flow["r"] > 0.999
    assert (press["signal"], press["samples"]) == ("MaskPressure6p25Hz", 12)


def test_only_a_block_that_the_card_file_covers_is_compared(tmp_path, capsys):
    # The file covers 80 s from T0 + 1 s. A block of 12 samples ends 1,760 ms after its start.
    last = 81000 - 1760
    root, edf = _night(tmp_path, [_mask(t) for t in (840, 1000, last - 160, last)])
    _add_press(edf)
    code, (_flow, press) = _run(capsys, root, edf)
    assert (code, press["blocks"] + press["unscored"]) == (0, 2)


def test_a_signal_with_no_block_exits_one(tmp_path, capsys):
    root, edf = _night(tmp_path)
    _add_press(edf)
    code, (flow, press) = _run(capsys, root, edf)
    assert (code, flow["blocks"], press["blocks"], press["problems"]) == (1, 1, 0, [])


def test_a_bad_round_is_named_and_exits_one(tmp_path, capsys):
    root, edf = _night(tmp_path, [_mask(9000), ("z.bin", "RespiratoryFlow6p25Hz", None)])
    _add_press(edf)
    code, (flow, _press) = _run(capsys, root, edf)
    assert (code, flow["blocks"], flow["problems"]) == (1, 1, ["z.bin: the round file is absent"])


def test_a_bad_round_and_no_block_still_exit_one(tmp_path, capsys):
    """Two faults on one signal are not zero faults."""
    root, edf = _night(tmp_path, [("z.bin", "MaskPressure6p25Hz", None)])
    _add_press(edf)
    code, (_flow, press) = _run(capsys, root, edf)
    assert (code, press["blocks"], press["problems"]) == (1, 0, ["z.bin: the round file is absent"])


def test_a_pld_file_is_scored_for_its_own_two_signals(tmp_path, capsys, monkeypatch):
    """The table names the two BRP signals first. The command reads its arguments from the shell."""
    card = [float(v) for v in _wave(200)]
    leak = _outer(20, T0 + 1000 + 60000, 2000, [round(v * 50) for v in card[30:70]])
    root = _store(tmp_path / "s", [("a.bin", "Leak0p5Hz", leak)])
    edf = tmp_path / "n_PLD.edf"
    edf.write_bytes(_card(card, label="Leak.2s", spr=30, seconds=60))
    raw = cpap_edf.read_edf(edf.read_bytes())
    raw.signals[0] = cpap_edf.Signal(
        "Press.2s".ljust(16), *(getattr(raw.signals[1], k) for k in cpap_edf.Signal.__slots__[1:])
    )
    edf.write_bytes(cpap_edf.write_edf(raw))
    monkeypatch.setattr("sys.argv", ["cpap_rc03", root, str(edf), "--tz-min", "-240"])
    assert R.main() == 1  # the inspiratory pressure has no block
    got = [json.loads(x) for x in capsys.readouterr().out.splitlines()]
    assert [(g["signal"], g["blocks"]) for g in got] == [("Leak0p5Hz", 1), ("InspiratoryPressure0p5Hz", 0)]


def test_a_name_of_no_known_type_is_a_run_that_could_not_look(tmp_path, capsys):
    """Exit 1 is for a problem in the store. Nothing was compared here, so the exit is 2 and it says so."""
    root = _store(tmp_path / "s", [])
    edf = tmp_path / "n_SA2.edf"  # it is not opened, so it need not exist
    assert R.main([root, str(edf), "--tz-min", "0"]) == 2
    shown = capsys.readouterr()
    assert shown.out == ""
    assert shown.err == f"{edf}: the name does not end in _BRP.edf or _PLD.edf, so nothing was compared\n"


def test_the_offset_is_asked_for_and_never_assumed(tmp_path, capsys):
    root, edf = _night(tmp_path)
    with pytest.raises(SystemExit):
        R.main([root, edf])
    assert "--tz-min" in capsys.readouterr().err


def test_the_help_states_each_argument(capsys, monkeypatch):
    monkeypatch.setenv("COLUMNS", "200")
    with pytest.raises(SystemExit) as e:
        R.main(["--help"])
    shown = capsys.readouterr().out
    assert e.value.code == 0
    for line in (
        "\nCompare the AS11's archived waveforms with one SD-card file.\n",
        " the spool store root (holds cpap_spool_ledger.jsonl and committed/)\n",
        " one BRP or PLD file from the card\n",
        " the device's offset in minutes east of UTC\n",
    ):
        assert line in shown


def test_since_leaves_out_the_rounds_that_the_box_committed_before_it(tmp_path):
    flow = "RespiratoryFlow6p25Hz"
    at = "2026-10-04T11:00:00+00:00"
    root = _store(
        tmp_path / "s",
        [
            ("old.bin", flow, None, "2026-10-04T10:59:59+00:00"),
            ("at.bin", flow, _outer(18, T0, 160, WAVE), at),
            ("new.bin", flow, None, "2026-10-04T11:00:01+00:00"),
        ],
    )
    blocks, problems = R.read_blocks(root, flow, datetime.fromisoformat(at))
    assert [b["start_ms"] for b in blocks] == [T0]
    assert problems == ["new.bin: the round file is absent"]
    assert R.read_blocks(root, flow)[1] == ["old.bin: the round file is absent", *problems]


# ── a card at another rate ───────────────────────────────────────────────────────────────────────────
def test_a_card_at_another_rate_is_refused_by_name_and_not_scored(tmp_path, capsys):
    """The same signal at 80 ms gave a low `r` over scored blocks, which reads as two different nights."""
    root, edf = _night(tmp_path)
    _add_press(edf)
    raw = cpap_edf.read_edf(open(edf, "rb").read())
    raw.record_duration = "2".ljust(8)
    with open(edf, "wb") as fh:
        fh.write(cpap_edf.write_edf(raw))
    code, (flow, _press) = _run(capsys, root, edf)
    assert (code, flow["blocks"], flow["samples"], flow["r"]) == (1, 0, 0, None)
    assert flow["problems"] == [
        "1 block(s) of 160 ms a sample were not compared: the card has 80 ms a sample, and 4 of them make 320 ms"
    ]


def test_only_the_blocks_at_the_wrong_rate_are_left_out():
    blocks = [{"interval_ms": ms} for ms in (160, 2000, 160, 40, 2000)]
    assert R.wrong_rate(blocks[:1], 40, 4) == []
    assert [x.split(" were")[0] for x in R.wrong_rate(blocks, 40, 4)] == [
        "1 block(s) of 40 ms a sample",
        "2 block(s) of 2000 ms a sample",
    ]


def test_a_good_block_beside_a_wrong_one_is_still_scored(tmp_path, capsys):
    wrong = ("w.bin", "RespiratoryFlow6p25Hz", _outer(18, T0 + 1000 + 2000, 320, [1, 2, 3, 4]))
    root, edf = _night(tmp_path, [wrong])
    _add_press(edf)
    code, (flow, _press) = _run(capsys, root, edf)
    assert (code, flow["blocks"], len(flow["problems"])) == (1, 1, 1)
    assert flow["r"] > 0.99
