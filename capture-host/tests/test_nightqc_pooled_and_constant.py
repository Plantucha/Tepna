# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Michal Planicka
"""The night that spans two folders, the channel that holds one value, and the small refusals beside them.

Every file here is made up. The two-folder nights are written to disk and read through `summarize`, because
the fault was in which folder each reader was given and not in any reader."""

import calendar
import json
import os
from datetime import datetime, timezone

import adapter_hci
import night_report
import nightqc
import pytest

SENSE = {
    "name": "Sense",
    "model": "VeritySense",
    "device_id": "AABBCC01",
    "streams": ["ppg"],
    "rates": {"ppg": 176},
}
H10 = {"name": "H10", "model": "H10", "device_id": "AABBCC02", "streams": ["ecg"]}
RING = {"name": "Ring", "model": "O2Ring-S", "device_id": "TEST", "streams": ["ppg2w"]}
ARRIVAL_HEAD = "Phone timestamp;device;meas;first_sensor_ns;last_sensor_ns;n_samples"


def _at(stamp):
    return calendar.timegm(datetime.strptime(stamp, "%Y%m%d%H%M%S").timetuple())


def _text(t):
    return datetime.fromtimestamp(t, timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:23]


def _cap(folder, stem, stamp, tag, hz, secs, value=lambda i: (i * 37) % 1000):
    """One capture file with a host column and a device column, `secs` long at `hz`."""
    os.makedirs(folder, exist_ok=True)
    path = os.path.join(folder, f"{stem}_{stamp}_{tag}.txt")
    t = _at(stamp)
    with open(path, "w", encoding="utf-8") as fh:
        fh.write("Phone timestamp;sensor timestamp [ns];channel 0\n")
        for i in range(int(secs * hz)):
            fh.write(f"{_text(t + i / hz)};{int(8e17 + i * 1e9 / hz)};{value(i)}\n")
    os.utime(path, (t + secs, t + secs))
    return path


def _sense(folder, stamp, hz, secs):
    return _cap(folder, "Polar_VeritySense_AABBCC01", stamp, "PPG", hz, secs)


def _strap(folder, stamp, secs):
    return _cap(folder, "Polar_H10_AABBCC02", stamp, "ECG", 130, secs)


@pytest.fixture
def two(tmp_path):
    """The evening folder and the morning folder of one made-up night."""
    root = tmp_path / "captures"
    return str(root / "2026-07-18"), str(root / "2026-07-19")


def _summary(night, devices):
    return nightqc.summarize(night, devices, writer_offset=nightqc.declared_offset(0.0))


# ── one night in two folders ──────────────────────────────────────────────────────────────────────
def test_each_folder_of_the_night_divides_by_its_own_rate(two):
    """The Sense agreed to 55 Hz before midnight and to 176 Hz after it. 900 s and 300 s of signal lie in an
    extent of 1,560 s. One rate for both folders gives 0.37 or 1.52."""
    evening, morning = two
    _strap(evening, "20260718234000", 1190)
    _sense(evening, "20260718234000", 55, 900)
    _sense(evening, "20260718120500", 55, 60)  # noon of the same folder: another night's file
    _strap(morning, "20260719000000", 400)
    _sense(morning, "20260719000100", 176, 300)
    s = _summary(morning, [SENSE, H10])
    assert s["searched_dirs"] == ["2026-07-19", "2026-07-18"], "the fixture must pool, or it tests nothing"
    sense = s["devices"][0]
    assert sense["coverage"] == {"ppg": 0.77} and sense["coverage_basis"] == {"ppg": "measured"}
    assert sense["streams"] == {"ppg": 900 * 55 + 300 * 176}
    rates = {(r["device"], r["folder"]): r["measured_hz"] for r in s["rates"]}
    assert rates[("Sense", "2026-07-18")] == 55.0 and rates[("Sense", "2026-07-19")] == 176.0


def test_a_device_with_files_in_the_evening_folder_alone_still_has_a_measured_rate(two):
    evening, morning = two
    _sense(evening, "20260718234000", 55, 1500)
    _strap(morning, "20260719000000", 400)
    s = _summary(morning, [SENSE, H10])
    assert s["searched_dirs"] == ["2026-07-19", "2026-07-18"]
    assert s["devices"][0]["coverage"] == {"ppg": 1.0}, "the configured 176 Hz would give 0.31"
    assert s["devices"][0]["coverage_basis"] == {"ppg": "measured"}
    assert not [x for x in s["degraded"] if x.startswith("Sense")]


def _arrival(folder, stem, stamp):
    wobble = (0.31, -0.17, 0.23, -0.29, 0.11, -0.37, 0.19, -0.13)
    t = _at(stamp)
    rows = [ARRIVAL_HEAD]
    for i in range(400):
        ns = int(i * 0.5e9 + wobble[i % 8] * 1e6)
        rows.append(f"{_text(t + i * 0.5 + (3, -3)[i % 2] / 1000)};{stem};ecg;{ns};{ns};73")
    with open(os.path.join(folder, f"Polar_H10_AABBCC02_{stamp}_PMDARRIVAL.csv"), "w", encoding="utf-8") as fh:
        fh.write("\n".join(rows) + "\n")


def test_the_arrival_floor_and_the_ring_contact_cover_both_folders_and_no_other_night(two):
    evening, morning = two
    for folder, stamp in ((evening, "20260718234000"), (morning, "20260719000000")):
        _strap(folder, stamp, 1200)
        _arrival(folder, f"night {stamp}", stamp)
    _strap(evening, "20260718120500", 300)
    _arrival(evening, "noon", "20260718120500")
    head = "Phone timestamp;sensor timestamp [ns];channel 0;channel 1;motion\n"
    for folder, stamp in ((evening, "20260718120700"), (evening, "20260718234100"), (morning, "20260719000100")):
        path = os.path.join(folder, f"Wellue_O2Ring-S_TEST_{stamp}_PPG2W.txt")
        t = _at(stamp)
        with open(path, "w", encoding="utf-8") as fh:
            fh.write(head)
            for i in range(700 * 4):
                c1 = 1_500_000 + (i % 7) * 100
                fh.write(f"{_text(t + i / 4)};{int(i * 25e7)};{int(c1 * 1.1)};{c1};0\n")
        os.utime(path, (t + 700, t + 700))
    s = _summary(morning, [H10, RING])
    assert s["searched_dirs"] == ["2026-07-19", "2026-07-18"]
    assert {r["device"] for r in s["arrival"]} == {"night 20260718234000", "night 20260719000000"}
    assert [r["file"] for r in s["ppg2w_contact"]] == [
        "Wellue_O2Ring-S_TEST_20260719000100_PPG2W.txt",
        "Wellue_O2Ring-S_TEST_20260718234100_PPG2W.txt",
    ]


def test_a_neighbour_folder_that_went_away_gives_no_scope_and_no_crash(two, monkeypatch):
    evening, morning = two
    _strap(evening, "20260718234000", 1190)
    _strap(morning, "20260719000000", 400)
    seen = nightqc.sdk_mode_witnessed

    def then_gone(dirs):
        os.rename(evening, evening + "-moved")
        return seen(dirs)

    monkeypatch.setattr(nightqc, "sdk_mode_witnessed", then_gone)
    s = _summary(morning, [H10])
    assert s["devices"][0]["streams"] == {"ecg": 1590 * 130}


def _pmdneg(folder, *hz):
    os.makedirs(folder, exist_ok=True)
    head = "Phone timestamp;device;address;stream;requested_hz;offered_hz;chosen_hz;ack;how\n"
    with open(os.path.join(folder, "PMDNEG.csv"), "w", encoding="utf-8") as fh:
        fh.write(head)
        for i, h in enumerate(hz):
            fh.write(f"2026-07-19T22:00:0{i};Sense;00:00:00:00:00:01;ppg;{h};28,55,176;{h};ok;negotiated\n")


@pytest.mark.parametrize("starts", [(55, 176), (176, 55)])
def test_one_start_at_55_in_a_folder_of_two_rates_removes_the_device(two, starts):
    evening, morning = two
    _pmdneg(evening, 176)
    _pmdneg(morning, *starts)
    assert nightqc.sdk_mode_witnessed([evening]) == {"Sense"}
    assert nightqc.sdk_mode_witnessed([morning]) == set()
    assert nightqc.sdk_mode_witnessed([evening, morning]) == set()


def test_two_different_starts_above_55_still_witness_the_mode(tmp_path):
    _pmdneg(str(tmp_path), 135, 176)
    assert nightqc.sdk_mode_witnessed([str(tmp_path)]) == {"Sense"}
    (row,) = nightqc.pmd_negotiations(str(tmp_path)).values()
    assert row["chosen"] is None and row["chosen_min"] == 135


# ── the channel that holds one value ──────────────────────────────────────────────────────────────
def test_constant_value_needs_enough_real_samples_of_one_value():
    k = nightqc.constant_value
    assert k([7] * 5) == 7 and k([0] * 5) == 0, "zero is a value too"
    assert k([7] * 4) is None, "below the minimum run nothing is judged"
    assert k([7] * 3, min_run=3) == 7
    assert k([7] * 9 + [8]) is None
    assert k([7, 156, 7, 7, 156, 7, 7], annotations=(156,)) == 7, "a beat marker is no sample"
    assert k([7, 156, 7, 7, 156, 7], annotations=(156,)) is None, "four real samples of six"
    assert k([156] * 9, annotations=(156,)) is None and k([]) is None


def test_a_constant_channel_gets_its_own_mark_and_no_clip():
    live = [(i * 37) % 1000 for i in range(600)]
    got = nightqc.class_b_runs(columns=[live, [42] * 600], stream="ppg", tick_ms=2.0)
    assert got["constant"] == {"ppg:ch1": 42} and got["clips"] == {"ppg:ch0": 0, "ppg:ch1": 0}
    assert got["held"] is None
    assert got["rows"] == [
        {
            "stream": "ppg:ch1",
            "value": 42,
            "first_index": 0,
            "n_samples": 600,
            "dur_ms": 1200.0,
            "closed": False,
            "rule": "constant",
        }
    ]
    (row,) = nightqc.class_b_runs([42] * 6, stream="ecg", min_run=6)["rows"]
    assert row["dur_ms"] is None and row["stream"] == "ecg"
    assert nightqc.class_b_runs([42] * 6, stream="ecg", min_run=7)["constant"] == {}


def test_constant_channels_names_the_column_and_survives_an_old_block():
    names = nightqc.constant_channels
    cols = ["channel 0", "ambient"]
    assert names({"constant": {"ppg:ch1": 5}, "columns": cols}) == ["ambient"]
    assert names({"constant": {"ecg": 5}, "columns": ["ecg [uV]"]}) == ["ecg [uV]"]
    assert names({"constant": {"ppg:ch7": 5}, "columns": cols}) == ["ppg:ch7"], "no such column"
    assert names({"constant": {"ppg:ch1": 5}}) == ["ppg:ch1"]
    assert names({"clips": {"ppg": 0}}) == [] and names({"constant": 3}) == []


def _block(**over):
    base = {"file": "A_1_PPG.txt", "held": None, "rows": [], "clips": {"ppg:ch0": 0}, "constant": {}, "n_records": 900}
    return dict(base, columns=["channel 0", "ambient"], **over)


def test_the_back_check_FAILS_a_dead_channel_and_names_it(tmp_path):
    night = str(tmp_path / "2026-07-19")
    path = _cap(night, "Polar_H10_AABBCC02", "20260719010000", "ECG", 130, 20, value=lambda _i: 0)
    name = os.path.basename(path)
    blocks = nightqc.class_b_quality(night)
    summary = {"class_b_files": [name], "class_b": blocks}
    v = nightqc.backcheck_verdict(night, summary)
    assert v["status"] == "FAIL"
    assert v["reason"] == (
        f"1 of 1 file(s) held, constant, or clipped over 1%: {name}: one value from end to end in channel 0"
    )
    assert v["result"]["constant_channels"] == 1 and v["result"]["clip_regions"] == 0
    assert v["result"]["files"][name]["constant_channels"] == ["channel 0"]
    assert night_report.back_check(summary) == ("fail", 0, 0)
    assert night_report.back_check_from_verdict(v) == ("fail", 0, 0)
    line = night_report.build("2026-07-19", summary, None, backcheck_obj=v)["line"]
    assert "0 spans (1 constant), back-check fail" in line


def test_a_file_with_a_dead_channel_and_a_long_clip_names_both():
    clip = {"stream": "ppg:ch0", "rule": "clip", "n_samples": 90}
    b = _block(constant={"ppg:ch1": 5}, rows=[clip], clips={"ppg:ch0": 1, "ppg:ch1": 0})
    v = nightqc.backcheck_verdict("n", {"class_b_files": ["A_1_PPG.txt"], "class_b": [b]})
    assert v["status"] == "FAIL"
    assert v["reason"].endswith("A_1_PPG.txt: one value from end to end in ambient, 10.00% in 1 clip region(s)")


def test_the_report_counts_the_constant_channels_of_a_summary_it_can_read():
    count = night_report.constant_count
    assert count({"class_b": [_block(constant={"ppg:ch0": 1, "ppg:ch1": 2}), _block(), "torn"]}) == 2
    assert count(None) == 0 and count({}) == 0 and count({"class_b": "torn"}) == 0


def test_an_infinite_sample_is_a_torn_row_and_not_the_end_of_the_scan(tmp_path):
    night = str(tmp_path / "2026-07-19")
    _cap(night, "Polar_H10_AABBCC02", "20260719010000", "ECG", 130, 2, value=lambda i: "inf" if i == 9 else i % 50)
    (b,) = nightqc.class_b_quality(night)
    assert b["n_records"] == 259


# ── the radio probe of a night with no writer offset ──────────────────────────────────────────────
def test_a_floating_window_reads_no_radio_probe_and_says_why(tmp_path):
    night = tmp_path / "root" / "captures" / "2026-07-19"
    night.mkdir(parents=True)
    t0 = 1_784_419_200
    rows = [adapter_hci.row((t0 + i * 60) * 1000, "hci0", "00:00:00:00:00:01", True, True, True, 1) for i in range(60)]
    adapter_hci.append_rows(str(tmp_path / "root"), rows)
    base = {"sessions": [{"start": t0, "end": t0 + 3600}]}
    asked = []

    def timer():
        asked.append(1)
        return None, None

    def judge(**over):
        return nightqc.adapter_hci_verdict(str(night), dict(base, **over), sniffer_timer=timer)

    v = judge(writer_offset={"offset_sec": None, "frame": "floating", "reason": "one voter"})
    assert v["status"] == "UNKNOWN" and v["population"] == {"checked": 0, "eligible": 0, "excluded": 0}
    assert v["reason"] == (
        "the night recovered no writer offset, so its window is civil time and selects no radio probe: one voter"
    )
    assert asked == [], "no row is read, so the timer is not asked"
    assert judge(writer_offset={"offset_sec": None})["reason"].endswith(": no reason given")
    assert judge(writer_offset={"offset_sec": 0.0, "frame": "absolute"})["status"] == "PASS"
    assert judge()["status"] == "PASS", "a summary older than the field is read as it was"
    none = {"sessions": [], "writer_offset": {"offset_sec": None}}
    assert nightqc.adapter_hci_verdict(str(night), none, sniffer_timer=timer)["status"] == "NOT_RUN"


# ── the digest, the sidecar start and the reason of an all-optional config ────────────────────────
def test_the_digest_does_not_say_no_data_for_a_device_with_rows():
    def line(**dev):
        return nightqc.qc_digest({"night": "2026-07-19", "devices": [dict({"name": "Ring"}, **dev)]})

    assert line(coverage={"spo2": None}, streams={"spo2": 5000}) == "night 2026-07-19 — coverage unknown: Ring"
    assert line(coverage={}, streams={"spo2": None}).endswith("coverage unknown: Ring"), "a file nobody could read"
    assert line(coverage={}, streams={"spo2": 0}).endswith("no data: Ring")
    assert line(coverage={}).endswith("no data: Ring")


@pytest.mark.parametrize("held", [[], [1], "x", 3, None])
def test_a_sidecar_whose_evidence_is_no_object_states_no_start(tmp_path, held):
    p = str(tmp_path / "f.txt")
    with open(p + ".meta.json", "w", encoding="utf-8") as fh:
        json.dump({"acquisition_evidence": held}, fh)
    assert nightqc.artifact_start_s(p) is None


def test_a_config_of_optional_devices_alone_is_not_an_empty_config(tmp_path):
    v = nightqc.qc_verdict({}, [dict(H10, optional=True)], night_dir=str(tmp_path))
    assert v["status"] == "NOT_RUN" and v["population"] == {"checked": 0, "eligible": 1, "excluded": 1}
    assert v["reason"] == (
        "each configured stream belongs to an optional device or to one with no name — "
        "nothing was required, so nothing was judged"
    )
    assert "no device is configured" in nightqc.qc_verdict({}, [], night_dir=str(tmp_path))["reason"]


# ── the parts of the same readers that no test held to a value ────────────────────────────────────
def test_the_noon_file_of_the_evening_folder_gives_the_night_no_rate(two):
    """The largest Sense file of the evening folder is of another night, and it ran at 176 Hz."""
    evening, morning = two
    _strap(evening, "20260718234000", 1190)
    _sense(evening, "20260718234000", 55, 600)
    _sense(evening, "20260718120500", 176, 400)
    _strap(morning, "20260719000000", 400)
    s = _summary(morning, [SENSE, H10])
    rates = {(r["device"], r["folder"]): r["measured_hz"] for r in s["rates"]}
    assert rates[("Sense", "2026-07-18")] == 55.0


def test_the_seconds_of_signal_start_at_zero(tmp_path):
    """604.5 s of 1,000 s is 60 %. One second more, from a count that starts at 1, reads as 61 %."""
    night = str(tmp_path / "2026-07-19")
    _strap(night, "20260719010000", 1000)
    _sense(night, "20260719010000", 55, 604.5)
    sense = _summary(night, [SENSE, H10])["devices"][0]
    assert sense["session_coverage"] == {"ppg": 0.6}


def test_a_ring_acc_names_its_two_rates_and_a_folder_keeps_its_whole_name(tmp_path):
    night = str(tmp_path / "nightX")
    ring = dict(RING, streams=["acc"])
    _cap(night, "Wellue_O2Ring-S_TEST", "20260719010000", "ACC", 10, 60)
    (row,) = nightqc.rate_reality(night + "/", [ring])
    assert row["folder"] == "nightX"
    want = nightqc._expected_hz(ring, "acc")
    assert row["measurement_hz"] == 1.5625 and row["requested_hz"] == want
    assert row["held_ratio"] == 6.387 and want == pytest.approx(6.387 * 1.5625, abs=0.001)
    (h10,) = nightqc.rate_reality(night, [dict(H10, model="Unknown", streams=["acc"], device_id="TEST")])
    assert h10["measurement_hz"] is None and h10["held_ratio"] is None


def test_a_floating_window_names_the_probe_file_it_did_not_read(tmp_path):
    night = tmp_path / "root" / "captures" / "nightX"
    night.mkdir(parents=True)
    base = {"sessions": [{"start": 0, "end": 3600}], "writer_offset": {"offset_sec": None}}
    v = nightqc.adapter_hci_verdict(str(night), base, sniffer_timer=lambda: (None, None))
    assert v["evidence"] == [adapter_hci.TOOL, str(tmp_path / "root" / adapter_hci.FILE_NAME)]


@pytest.mark.parametrize("tail", ["", "/"])
def test_the_radio_verdict_gets_the_whole_name_of_the_night(tmp_path, monkeypatch, tail):
    seen = []
    monkeypatch.setattr(adapter_hci, "verdict_object", lambda rows, **kw: seen.append((rows, kw["night"])))
    nightqc.adapter_hci_verdict(str(tmp_path / "nightX") + tail, {"sessions": []})
    assert seen == [([], "nightX")]


def test_the_back_check_adds_the_constant_channels_of_each_file():
    blocks = [_block(constant={"ppg:ch0": 1, "ppg:ch1": 2}), dict(_block(constant={"ppg:ch1": 5}), file="B_1_PPG.txt")]
    v = nightqc.backcheck_verdict("n", {"class_b_files": ["A_1_PPG.txt", "B_1_PPG.txt"], "class_b": blocks})
    assert v["result"]["constant_channels"] == 3


def test_a_clip_at_the_limit_is_no_fault_beside_a_dead_channel():
    row = {"held": False, "constant_channels": ["ambient"], "clipped_share": 0.01, "clip_regions": 1}
    assert nightqc._backcheck_fault(row) == "one value from end to end in ambient"
    assert nightqc._backcheck_fault(dict(row, clipped_share=0.011)).endswith("ambient, 1.10% in 1 clip region(s)")


def test_a_constant_channel_does_not_end_the_scan_and_a_marker_is_no_sample():
    live = [(i * 37) % 1000 for i in range(600)]
    got = nightqc.class_b_runs(columns=[[42] * 600, live], stream="ppg")
    assert got["constant"] == {"ppg:ch0": 42} and got["clips"] == {"ppg:ch0": 0, "ppg:ch1": 0}
    marked = [7, 156, 7, 7, 156, 7, 7, 7]
    assert nightqc.class_b_runs(marked, stream="ppg", min_run=5, annotations=(156,))["constant"] == {"ppg": 7}


def test_the_last_channel_number_selects_the_column():
    cols = ["channel 0", "ambient"]
    assert nightqc.constant_channels({"constant": {"a:ch0:ch1": 5}, "columns": cols}) == ["ambient"]
    assert nightqc.constant_channels({"constant": {"ppg:ch2": 5}, "columns": cols}) == ["ppg:ch2"]


def test_the_digest_joins_two_devices_of_unknown_coverage():
    devs = [{"name": n, "coverage": {"spo2": None}, "streams": {"spo2": 5000}} for n in ("Ring", "Strap")]
    assert nightqc.qc_digest({"night": "2026-07-19", "devices": devs}) == (
        "night 2026-07-19 — coverage unknown: Ring, Strap"
    )
