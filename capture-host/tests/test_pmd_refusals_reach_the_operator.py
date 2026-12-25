# tepna-capture — tests/test_pmd_refusals_reach_the_operator.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""What the box says and saves when a Polar data frame, or the settings menu, is not whole.

1. A frame type with no reader loses its stream for the night, so it reaches STATUS and one alert.
2. A frame with device stamp 0 keeps its samples and their host time, with an empty device column.
3. A frame with no whole sample is counted and named.
4. A settings reply with its `more` flag set is a part of the menu, and no surface calls it the offer.
"""

import datetime as dt
import glob
import struct
import sys

import pytest

import alerts
import capture
import polar_pmd as pmd
import writers

sys.path.insert(0, __file__.rsplit("/", 1)[0])
import test_alert_why as A
import test_capture_runners as T
import test_run_polar_writer_contract as W

_clean_stop = T._clean_stop
_PHONE = dt.datetime(2026, 7, 16, 3, 0, 0)


def _state():
    return capture.STATUS["devices"]["H10"]


# ── 1 · a refused frame type ──────────────────────────────────────────────────────────────────────────
def test_a_refused_type_is_counted_per_stream_and_the_other_streams_still_write(tmp_path, monkeypatch):
    bad = T._pmd_frame(pmd.ACC, 1_000_000_000, 0x80, bytes(8))
    W._run(monkeypatch, tmp_path, ["ecg", "acc"], [bad, T._ecg_frame(), bad])
    assert _state()["pmd_refused"] == {"acc": {"type": "0x80", "frames": 2}}
    assert _state()["last_error"] == "PMD meas=2 frame_type=0x80 not decoded (see SDK)."
    assert len(W._rows(tmp_path, "ECG")[1]) == 3


def test_a_stream_is_named_for_an_alert_at_ten_refused_frames():
    n = alerts.REFUSED_FRAMES_MIN
    assert n == 10
    state = {"ppg": {"type": "0x8a", "frames": n}, "acc": {"type": "0x80", "frames": n - 1}}
    assert alerts.refused_streams({"pmd_refused": state}) == [("ppg", "0x8a", n)]
    assert alerts.refused_streams({}) == alerts.refused_streams({"pmd_refused": None}) == []


def test_the_alert_text_names_the_device_the_stream_the_type_and_the_count():
    title, body = alerts.refused_stream_text("Polar H10", "acc", "0x80", 12)
    assert title == "Tepna: Polar H10 acc is not saved"
    assert "acc frames of type 0x80" in body and "refused 12 frames" in body


def _poll_refused(tmp_path, monkeypatch, *, enabled, answers, polls):
    """The alert poller on one connected strap with ten refused ECG frames. `answers` are the results of send."""
    name, sent, calls = A._STRAP, [], {"n": 0}
    capture.STATUS["devices"][name] = {"connected": True, "pmd_refused": {"ecg": {"type": "0x80", "frames": 10}}}
    capture._LAST_DATA[name] = A._MONO

    class _N:
        async def send(self, title, message, **kw):
            sent.append(title)
            return answers[min(len(sent), len(answers)) - 1]

    _N.enabled = enabled

    async def fake_sleep(_s):
        calls["n"] += 1
        if calls["n"] >= polls:
            capture._STOP.set()

    cfg = {"root": str(tmp_path), "alerts": {"poll_sec": 1, "offline_sec": 0}, "devices": [A._dev(name)]}
    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    monkeypatch.setattr(capture._time, "monotonic", lambda: A._MONO)
    monkeypatch.setattr(capture._time, "time", lambda: A._WALL)
    monkeypatch.setattr(capture, "_now", lambda: dt.datetime(2026, 10, 29, 23, 22))
    capture._STOP.clear()
    try:
        A._run(capture.alert_poller(cfg, _N()))
    finally:
        capture._LAST_DATA.pop(name, None)
        capture.STATUS["devices"].pop(name, None)
    assert calls["n"] >= polls
    return [t for t in sent if "is not saved" in t]


@pytest.mark.sets_capture_events
@pytest.mark.parametrize(
    "enabled, answers, sends",
    [
        (True, [True], 1),  # delivered: said once
        (True, [False, True], 2),  # not delivered: said again until it is
        (False, [False], 1),  # no notifier: the log holds it, once
    ],
)
def test_the_alert_goes_out_once_and_again_only_when_it_was_not_delivered(
    tmp_path, monkeypatch, enabled, answers, sends
):
    got = _poll_refused(tmp_path, monkeypatch, enabled=enabled, answers=answers, polls=6)
    assert got == [f"Tepna: {A._STRAP} ecg is not saved"] * sends


# ── 2 · a frame with device stamp 0 ───────────────────────────────────────────────────────────────────
def test_a_zero_stamp_keeps_the_rows_and_the_next_frame_does_not_start_from_it(tmp_path, monkeypatch):
    """The next frame has a stamp of 20 ms. With stamp 0 as its previous stamp, its three samples spread over
    20 ms, which is inside the limit of the back-timing. The nominal step at 130 Hz is 7.692 ms."""
    W._run(monkeypatch, tmp_path, ["ecg"], [T._ecg_frame(0), T._ecg_frame(20_000_000)])
    rows = [r.split(";") for r in W._rows(tmp_path, "ECG")[1]]
    assert len(rows) == 6 and all(r[0] for r in rows)
    assert [(r[1], r[2]) for r in rows[:3]] == [("", "")] * 3
    assert [int(r[1]) for r in rows[3:]] == [20_000_000 - 15_384_615, 20_000_000 - 7_692_308, 20_000_000]
    assert rows[3][2] == "0.0", "the relative time starts at the first row that has a device stamp"


@pytest.mark.parametrize(
    "stream, write, row",
    [
        ("ecg", lambda w: w.write_ecg(_PHONE, None, None, 7), ";;;7"),
        ("ppg", lambda w: w.write_ppg(_PHONE, None, None, (1, 2, 3), 4), ";;1;2;3;4"),
        ("acc", lambda w: w.write_acc(_PHONE, None, None, 1, 2, 3), ";;1;2;3"),
        ("gyro", lambda w: w.write_gyro(_PHONE, None, None, 1, 2, 3), ";;1;2;3"),
        ("mag", lambda w: w.write_mag(_PHONE, None, None, 1, 2, 3), ";;1;2;3"),
    ],
)
def test_no_writer_puts_a_word_or_a_number_in_an_empty_device_column(tmp_path, stream, write, row):
    p = tmp_path / f"{stream}.txt"
    w = writers.StreamWriter(str(p), stream, fsync=False)
    write(w)
    w.close()
    assert p.read_text().splitlines()[-1] == "2026-07-16T03:00:00.000" + row


# ── 3 · a frame with no whole sample ──────────────────────────────────────────────────────────────────
def test_a_frame_with_no_sample_is_counted_and_named(tmp_path, monkeypatch):
    empty = T._pmd_frame(pmd.ECG, 1_000_000_000, 0x00, b"")
    W._run(monkeypatch, tmp_path, ["ecg"], [T._ecg_frame(), empty, empty])
    assert _state()["last_error"] == "PMD ecg frame of 10 bytes holds no whole sample (2 on this link)"
    assert "pmd_refused" not in _state()


def test_a_frame_shorter_than_its_header_is_named_too(tmp_path, monkeypatch):
    W._run(monkeypatch, tmp_path, ["ecg"], [T._ecg_frame(), bytes([pmd.ECG]) + struct.pack("<I", 1)])
    assert _state()["last_error"].startswith("PMD ") and "5 bytes" in _state()["last_error"]


def test_a_frame_cut_inside_a_sample_is_dropped_whole_and_named(tmp_path, monkeypatch):
    cut = T._pmd_frame(pmd.ECG, 1_000_000_000, 0x00, bytes(8))
    W._run(monkeypatch, tmp_path, ["ecg"], [T._ecg_frame(), cut])
    assert _state()["last_error"].startswith("PMD meas=0 frame ends inside a sample (8 bytes, 3 for each sample)")
    assert "pmd_refused" not in _state(), "the type is read; only this frame is lost"
    assert len(W._rows(tmp_path, "ECG")[1]) == 3, "the two whole samples of the cut frame have no certain time"


# ── 4 · a part of a settings menu ─────────────────────────────────────────────────────────────────────
def _negotiate(tmp_path, monkeypatch, caplog, **kw):
    T._polar_common(monkeypatch)
    c = T.FakePolarClient(settings_part=True, **kw)
    T._inject_connect(monkeypatch, c)
    T._stop_after(monkeypatch, 1)
    with caplog.at_level("WARNING"):
        T._run(capture.run_polar(T._pdev(rates={"ecg": 176}), str(tmp_path)))
    return c, [r.getMessage() for r in caplog.records]


def test_a_part_of_a_menu_is_not_reported_as_the_offer_of_the_device(tmp_path, monkeypatch, caplog):
    c, msgs = _negotiate(tmp_path, monkeypatch, caplog)
    hit = [m for m in msgs if "only PART of its settings menu" in m]
    assert len(hit) == 1
    assert "START asks 130 Hz from the rates that arrived: [130]. The configured rate is 176 Hz." in hit[0]
    assert not [m for m in msgs if "was NOT offered" in m or "NO rate menu" in m or "NOTHING PARSEABLE" in m]
    assert "rate_unmet" not in _state() and "pmd_options" not in _state()
    assert pmd.build_start(pmd.ECG, {0x00: [130]}) in c.writes, "each rate that arrived is really offered"


def test_the_night_record_keeps_the_rate_and_leaves_the_offer_empty(tmp_path, monkeypatch, caplog):
    _negotiate(tmp_path, monkeypatch, caplog)
    seams = glob.glob(str(tmp_path / "captures" / "**" / "*_ECGSEAMS.txt"), recursive=True)
    line = [x for x in open(seams[0]).read().splitlines() if x.startswith("# pmd")]
    assert line == ["# pmd stream=ecg negotiated=yes rate=130 offered= configured=176 assumed="]
    neg = glob.glob(str(tmp_path / "**" / writers.PMDNEG_NAME), recursive=True)
    head, row = [x.split(";") for x in open(neg[0]).read().splitlines()[-2:]]
    cell = dict(zip(head, row, strict=False))
    assert (cell["offered_hz"], cell["chosen_hz"], cell["requested_hz"]) == ("", "130", "176")
