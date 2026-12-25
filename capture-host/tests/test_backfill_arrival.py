# tepna-capture — tests/test_backfill_arrival.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# The property under test is NOT that the report is right — `arrival_quality` has its own suite for
# that. It is that re-analysing an already-captured night CANNOT DAMAGE IT. A backfill exists because
# `QC-SUMMARY.json` is a snapshot; the moment it can write into a capture directory it stops being a
# backfill and becomes a migration.

import datetime as _dt
import hashlib
import json
import os
import sys

from writers import PmdArrivalLogWriter

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "tools"))

import backfill_arrival  # noqa: E402

_T0 = _dt.datetime(2026, 8, 11, 22, 0, 0)


def _night(tmp_path, name="2026-08-12", n=400):
    d = os.path.join(tmp_path, name)
    os.makedirs(d, exist_ok=True)
    w = PmdArrivalLogWriter(os.path.join(d, "Tepna_1_PMDARRIVAL.csv"), fsync=False)
    base = 500_000_000_000
    for i in range(n):
        dev = base + i * 1_000_000_000
        w.write(_T0 + _dt.timedelta(milliseconds=(dev - base) / 1e6 + 30.0 * (i % 7)), "dev", "ECG", dev, dev, 10)
    w.close()
    return d


def _fingerprint(root):
    """Every file's path, size and content digest. Path and size alone pass a same-size overwrite."""
    out = []
    for dp, _, fs in os.walk(root):
        for f in fs:
            p = os.path.join(dp, f)
            with open(p, "rb") as fh:
                out.append((p, os.path.getsize(p), hashlib.sha256(fh.read()).hexdigest()))
    return sorted(out)


def test_the_fingerprint_sees_a_same_size_overwrite(tmp_path):
    """Tern HXT-29: the fingerprint must change when one byte changes and the size does not."""
    d = _night(tmp_path)
    before = _fingerprint(d)
    p = os.path.join(d, "Tepna_1_PMDARRIVAL.csv")
    with open(p, "rb") as fh:
        raw = bytearray(fh.read())
    raw[-2] = ord("0") if raw[-2] != ord("0") else ord("1")
    with open(p, "wb") as fh:
        fh.write(bytes(raw))
    assert os.path.getsize(p) == before[0][1]
    assert _fingerprint(d) != before


def test_a_backfill_reads_a_night_without_altering_one_byte_of_it(tmp_path):
    d = _night(tmp_path)
    before = _fingerprint(d)
    got = backfill_arrival.backfill(d)
    assert got["sidecars"] == 1 and got["streams"], got
    assert _fingerprint(d) == before, "re-analysis must leave the capture untouched"


def test_a_night_with_no_sidecar_REPORTS_zero_rather_than_being_skipped(tmp_path):
    """`nothing to measure` and `measured nothing` are different answers; only one is a data limit."""
    d = os.path.join(tmp_path, "2026-07-25")
    os.makedirs(d)
    got = backfill_arrival.backfill(d)
    assert got == {"night": "2026-07-25", "sidecars": 0, "streams": []}


def test_a_night_directory_that_is_not_there_is_absent_not_zero(tmp_path):
    """Shrike 2584 A1: a wrong path is not a night with no sidecar, so it is null with a reason, never 0."""
    got = backfill_arrival.backfill(os.path.join(tmp_path, "nope"))
    assert got == {"night": "nope", "sidecars": None, "streams": None, "reason": "not a directory"}


def test_a_file_in_place_of_a_night_is_not_a_directory(tmp_path):
    f = os.path.join(tmp_path, "2026-08-12")
    open(f, "w").close()
    assert backfill_arrival.backfill(f)["sidecars"] is None


def test_main_exits_2_and_names_a_night_path_that_is_not_there(tmp_path, capsys):
    d = _night(tmp_path)
    gone = os.path.join(tmp_path, "nope")
    assert backfill_arrival.main([d, gone]) == 2
    out, err = capsys.readouterr()
    rep = json.loads(out)
    assert [r["sidecars"] for r in rep] == [1, None], "the readable night still reports"
    assert err.strip() == f"1 of 2 night path(s) are not a directory: {gone}"


def test_main_with_json_also_exits_2_for_a_night_path_that_is_not_there(tmp_path, capsys):
    out = os.path.join(tmp_path, "report.json")
    assert backfill_arrival.main(["--json", out, os.path.join(tmp_path, "nope")]) == 2
    capsys.readouterr()
    assert json.loads(open(out).read())[0]["reason"] == "not a directory"


def test_main_CONTROL_a_real_night_with_no_sidecar_exits_0(tmp_path, capsys):
    d = os.path.join(tmp_path, "2026-07-25")
    os.makedirs(d)
    assert backfill_arrival.main([d]) == 0
    assert json.loads(capsys.readouterr().out)[0]["sidecars"] == 0


def test_the_report_carries_the_fields_an_old_summary_is_missing(tmp_path):
    d = _night(tmp_path)
    s = backfill_arrival.backfill(d)["streams"][0]
    for k in ("device_stamp_constant", "lattice", "jitter", "u_time", "offset", "quantised"):
        assert k in s, k


def test_main_prints_the_report_when_given_no_destination(tmp_path, capsys):
    d = _night(tmp_path)
    assert backfill_arrival.main([d]) == 0
    assert json.loads(capsys.readouterr().out)[0]["sidecars"] == 1


def test_main_writes_a_report_OUTSIDE_the_capture(tmp_path, capsys):
    d = _night(tmp_path)
    out = os.path.join(tmp_path, "report.json")
    assert backfill_arrival.main(["--json", out, d]) == 0
    capsys.readouterr()
    assert json.loads(open(out).read())[0]["night"] == "2026-08-12"


def test_main_REFUSES_to_write_inside_a_night_it_is_reading(tmp_path, capsys):
    """The one way this tool could do harm: overwriting the summary it exists to supplement."""
    d = _night(tmp_path)
    rc = backfill_arrival.main(["--json", os.path.join(d, "QC-SUMMARY.json"), d])
    assert rc == 2
    assert "refusing to write inside" in capsys.readouterr().err
    assert not os.path.exists(os.path.join(d, "QC-SUMMARY.json")), "and it must not have created it"


def test_a_path_through_a_LINK_into_the_night_is_refused_too(tmp_path, capsys):
    d = _night(tmp_path)
    (tmp_path / "here").symlink_to(d)
    before = sorted(os.listdir(d))
    assert backfill_arrival.main(["--json", str(tmp_path / "here" / "report.json"), str(tmp_path / "here")]) == 2
    assert "refusing to write inside" in capsys.readouterr().err and sorted(os.listdir(d)) == before


def test_it_is_runnable_as_a_script():
    """The entry guard is the whole interface — an operator runs this, nothing imports it."""
    src = open(
        os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "tools", "backfill_arrival.py"),
        encoding="utf-8",
    ).read()
    assert 'if __name__ == "__main__":' in src
    assert "raise SystemExit(main())" in src
