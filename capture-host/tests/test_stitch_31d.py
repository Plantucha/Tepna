# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""Tests for stitch_31d — the 31-day solid-night stitcher.

CONTRACT (absence): a missing night produces a NULL gap marker row, never a
zero-filled row. A zero is measured data; a gap is absent data. The stitched
timeline must make the discontinuity visible, not fabricate continuity.
"""

import datetime as dt
import json
import os
import re
import pytest


import stitch_31d
import writers


def _make_night(
    captures: str,
    night: str,
    verdict: str | None,
    files: dict[str, str] | None = None,
) -> str:
    """Create a synthetic night dir with a verdict and optional data files."""
    night_dir = os.path.join(captures, night)
    os.makedirs(night_dir, exist_ok=True)
    if verdict is not None:
        with open(os.path.join(night_dir, "SOLID-VERDICT.json"), "w") as fh:
            json.dump({"status": verdict}, fh)
    for name, content in (files or {}).items():
        with open(os.path.join(night_dir, name), "w") as fh:
            fh.write(content)
    return night_dir


HR_HEADER = "Phone timestamp;HR [bpm];\n"
HR_ROWS_A = "2026-10-16T23:10:08.702;90\n2026-10-16T23:10:09.752;91\n"
HR_ROWS_B = "2026-10-17T23:10:08.702;88\n2026-10-17T23:10:09.752;89\n"


def test_missing_nights_produce_null_gaps_not_zeros(tmp_path):
    """CONTRACT: a night with no matching file gets a null gap marker row.

    The gap row carries the #GAP marker and empty (null) data cells — never
    zeros. Zeros would fabricate measured data where none exists.
    """
    captures = str(tmp_path / "captures")
    os.makedirs(captures)
    # Night A: solid, has the HR file.
    _make_night(
        captures,
        "2026-10-16",
        "PASS",
        {"Polar_H10_02849638_20261016231006_HR.txt": HR_HEADER + HR_ROWS_A},
    )
    # Night B: solid, but the HR file is missing (device not worn).
    _make_night(captures, "2026-10-17", "PASS", {})

    stitched = str(tmp_path / "stitched")
    manifests = stitch_31d.stitch_31d(captures, stitched, max_nights=31)

    tool_dir = os.path.join(stitched, "3corner")
    out_path = os.path.join(tool_dir, "Polar_H10_STITCHED_HR.txt")
    assert os.path.exists(out_path)
    with open(out_path) as fh:
        content = fh.read()

    # Header preserved from the first contributing file.
    assert content.startswith("Phone timestamp;HR [bpm];\n")
    # Night A's data rows present.
    assert "2026-10-16T23:10:08.702;90" in content
    # Night B produces a gap marker row, not data and not zeros.
    assert "#GAP:2026-10-17" in content
    assert ";0\n" not in content.replace(HR_HEADER, ""), "gap must not be zero-filled"
    # No zero HR values fabricated.
    lines = [ln for ln in content.splitlines() if ln and not ln.startswith("Phone")]
    for ln in lines:
        if ln.startswith("#GAP"):
            # Gap row: marker + null (empty) cells.
            cells = ln.split(";")
            assert all(c == "" for c in cells[1:]), f"gap cells must be null, got {cells}"
        else:
            # Data row: HR value is a real measurement, not zero-from-gap.
            assert ln.split(";")[1] != "0" or "2026-10-16" in ln

    # Manifest records the gap.
    manifest = manifests["3corner"]
    hr_info = manifest["inputs"]["Polar_H10_*_HR.txt"]
    assert hr_info["contributing"] == ["2026-10-16"]
    assert hr_info["gaps"] == ["2026-10-17"]


def test_manifest_lists_contributing_vs_gap_nights(tmp_path):
    """The manifest distinguishes nights that contributed from null gaps."""
    captures = str(tmp_path / "captures")
    os.makedirs(captures)
    _make_night(
        captures,
        "2026-10-14",
        "PASS",
        {"Polar_H10_02849638_20261014231006_HR.txt": HR_HEADER + HR_ROWS_A},
    )
    _make_night(
        captures,
        "2026-10-15",
        "PASS",
        {"Polar_H10_02849638_20261015231006_HR.txt": HR_HEADER + HR_ROWS_B},
    )
    # Non-PASS nights are excluded from the stitch entirely.
    _make_night(captures, "2026-10-13", "NOT_APPLICABLE", {})

    stitched = str(tmp_path / "stitched")
    manifests = stitch_31d.stitch_31d(captures, stitched, max_nights=31)

    assert manifests["3corner"]["nights"] == ["2026-10-14", "2026-10-15"]
    # Manifest file written to disk.
    manifest_path = os.path.join(stitched, "3corner", "MANIFEST.json")
    assert os.path.exists(manifest_path)
    with open(manifest_path) as fh:
        on_disk = json.load(fh)
    assert on_disk["nights"] == ["2026-10-14", "2026-10-15"]


def test_chronological_order_and_single_header(tmp_path):
    """Rows appear in chronological night order; the header appears once."""
    captures = str(tmp_path / "captures")
    os.makedirs(captures)
    # Create nights out of order on disk; the stitch must sort them.
    _make_night(
        captures,
        "2026-10-17",
        "PASS",
        {"Polar_H10_X_HR.txt": HR_HEADER + HR_ROWS_B},
    )
    _make_night(
        captures,
        "2026-10-16",
        "PASS",
        {"Polar_H10_X_HR.txt": HR_HEADER + HR_ROWS_A},
    )

    stitched = str(tmp_path / "stitched")
    stitch_31d.stitch_31d(captures, stitched, max_nights=31)

    out_path = os.path.join(stitched, "3corner", "Polar_H10_STITCHED_HR.txt")
    with open(out_path) as fh:
        lines = fh.read().splitlines()

    # Header appears exactly once.
    headers = [ln for ln in lines if ln.startswith("Phone timestamp")]
    assert len(headers) == 1
    # 10-16 rows come before 10-17 rows.
    idx_a = next(i for i, ln in enumerate(lines) if "2026-10-16T23:10:08" in ln)
    idx_b = next(i for i, ln in enumerate(lines) if "2026-10-17T23:10:08" in ln)
    assert idx_a < idx_b


def test_max_nights_limits_window(tmp_path):
    """Only the last `max_nights` solid nights are stitched."""
    captures = str(tmp_path / "captures")
    os.makedirs(captures)
    for day in range(10, 16):
        _make_night(captures, f"2026-10-{day:02d}", "PASS", {})

    stitched = str(tmp_path / "stitched")
    manifests = stitch_31d.stitch_31d(captures, stitched, max_nights=3)

    assert manifests["3corner"]["nights"] == [
        "2026-10-13",
        "2026-10-14",
        "2026-10-15",
    ]


def test_solid_nights_skips_non_pass(tmp_path):
    """FAIL, UNKNOWN, and missing verdicts are excluded from the stitch."""
    captures = str(tmp_path / "captures")
    os.makedirs(captures)
    _make_night(captures, "2026-10-10", "FAIL", {})
    _make_night(captures, "2026-10-11", "UNKNOWN", {})
    _make_night(captures, "2026-10-12", None, {})  # no verdict file
    _make_night(captures, "2026-10-13", "PASS", {})

    nights = stitch_31d.solid_nights(captures, max_nights=31)
    assert nights == ["2026-10-13"]


def test_sidecars_collected_per_night(tmp_path):
    """Sidecars: CLOCKSYNC.csv skew and LOSS-AUDIT.json wear land in SIDECARS.json.

    Missing sidecar files yield absent (not fabricated) entries.
    """
    captures = str(tmp_path / "captures")
    os.makedirs(captures)
    # Night with both sidecars.
    _make_night(
        captures,
        "2026-10-16",
        "PASS",
        files={
            "Polar_H10_1_HR.txt": HR_HEADER + HR_ROWS_A,
            "CLOCKSYNC.csv": (
                "Phone timestamp;device;address;event;skew_sec;detail\n"
                "2026-10-16T04:24:48.306;Polar H10 02849638;AA:BB:CC:00:00:01;synced;1.25;ok\n"
                "2026-10-16T04:25:34.236;Polar Sense 0C301E3F;AA:BB:CC:00:00:02;synced;-0.75;ok\n"
            ),
            "LOSS-AUDIT.json": json.dumps(
                {
                    "devices": {
                        "Polar H10 02849638": {"span_min": 480, "lost_min": 2.5},
                    }
                }
            ),
        },
    )
    # Night with no sidecars: absent, not fabricated.
    _make_night(
        captures,
        "2026-10-17",
        "PASS",
        files={"Polar_H10_1_HR.txt": HR_HEADER + HR_ROWS_B},
    )
    stitched = str(tmp_path / "stitched")
    stitch_31d.stitch_31d(captures, stitched, max_nights=31)

    # SIDECARS.json exists per tool and carries per-night data.
    for tool in stitch_31d.TOOLS:
        spath = os.path.join(stitched, tool, "SIDECARS.json")
        assert os.path.exists(spath), f"missing SIDECARS.json for {tool}"
        with open(spath) as fh:
            sc = json.load(fh)
        assert sc["nights"] == ["2026-10-16", "2026-10-17"]
        # Night with sidecars: clock notes and wear recorded.
        n16 = sc["sidecars"]["2026-10-16"]
        assert n16["clock_notes"]["Polar H10 02849638"] == {"event": "synced", "skew_sec": 1.25}
        assert n16["clock_notes"]["Polar Sense 0C301E3F"] == {"event": "synced", "skew_sec": -0.75}
        assert n16["wear"]["Polar H10 02849638"]["span_min"] == 480
        # Night without sidecars: empty, not fabricated.
        n17 = sc["sidecars"]["2026-10-17"]
        assert n17["clock_notes"] == {}
        assert n17["wear"] == {}


def test_collect_sidecars_handles_malformed(tmp_path):
    """Malformed sidecars yield absent entries, never exceptions or zeros."""
    night_dir = str(tmp_path / "night")
    os.makedirs(night_dir)
    # Malformed CLOCKSYNC (no skew column) and malformed JSON.
    with open(os.path.join(night_dir, "CLOCKSYNC.csv"), "w") as fh:
        fh.write("Phone timestamp;device\n2026-10-16T04:24:48.306;H10\n")
    with open(os.path.join(night_dir, "LOSS-AUDIT.json"), "w") as fh:
        fh.write("{not json")
    sc = stitch_31d.collect_sidecars(night_dir)
    assert sc["clock_notes"] == {}
    assert sc["wear"] == {}


# ── sidecar edge rows: malformed is absence, never zero ────────────────────────


def test_collect_sidecars_ignores_malformed_clockskew_rows(tmp_path):
    """§∅. CLOCKSYNC.csv edge rows — too few columns, empty device/skew, non-numeric
    skew — contribute no offset. Absent data is absent, never a zero offset."""
    night_dir = str(tmp_path / "night")
    os.makedirs(night_dir)
    with open(os.path.join(night_dir, "CLOCKSYNC.csv"), "w") as fh:
        fh.write(
            "device;skew_sec\n"
            "H10;0.5\n"  # the one good row
            "SHORT\n"  # too few columns: skipped
            ";1.0\n"  # empty device: skipped
            "H10b;\n"  # empty skew: skipped
            "NOISY;abc\n"  # non-numeric skew: skipped, not zero
        )
    sc = stitch_31d.collect_sidecars(night_dir)
    assert sc["clock_notes"] == {"H10": {"event": None, "skew_sec": 0.5}}


def test_collect_sidecars_treats_non_dict_loss_audit_shapes_as_absence(tmp_path):
    """§∅. A LOSS-AUDIT.json whose `devices` is not a dict, or whose device entries are
    not dicts, yields absent wear — never an exception, never fabricated intervals."""
    night_dir = str(tmp_path / "night")
    os.makedirs(night_dir)
    with open(os.path.join(night_dir, "LOSS-AUDIT.json"), "w") as fh:
        json.dump({"devices": ["not", "a", "dict"]}, fh)
    assert stitch_31d.collect_sidecars(night_dir)["wear"] == {}

    night2 = str(tmp_path / "night2")
    os.makedirs(night2)
    with open(os.path.join(night2, "LOSS-AUDIT.json"), "w") as fh:
        json.dump(
            {"devices": {"H10": "not-a-dict", "Ring": {"span_min": 400, "unlisted": 1}}},
            fh,
        )
    wear = stitch_31d.collect_sidecars(night2)["wear"]
    assert wear == {"Ring": {"span_min": 400}}, "non-dict entry skipped; unlisted keys not copied"


# ── night discovery: stray names and unreadable roots are absence ─────────────


def test_solid_nights_ignores_stray_names_and_non_dirs_and_an_unreadable_root(tmp_path):
    """§∅. Stray files, night-shaped non-dirs, and an unreadable captures root invent
    no nights and raise nothing."""
    caps = tmp_path / "captures"
    caps.mkdir()
    (caps / "notes.txt").write_text("stray")  # not a night name
    (caps / "2026-10-16").mkdir()  # no verdict: excluded, not solid
    (caps / "2026-10-17").write_text("not a dir")  # night-shaped but not a dir
    assert stitch_31d.solid_nights(str(caps)) == []

    not_a_dir = tmp_path / "afile"
    not_a_dir.write_text("x")
    assert stitch_31d.solid_nights(str(not_a_dir)) == []


def test_find_input_on_an_unreadable_night_dir_is_absence(tmp_path):
    """§∅. An unreadable night dir is a gap, not a crash."""
    not_a_dir = tmp_path / "afile"
    not_a_dir.write_text("x")
    assert stitch_31d._find_inputs(str(not_a_dir), "*.txt") == []


# ── delimiter detection ───────────────────────────────────────────────────────


def test_detect_delimiter_covers_comma_and_mixed_headers():
    assert stitch_31d._detect_delimiter("a;b;c") == ";"
    assert stitch_31d._detect_delimiter("a,b,c") == ","
    assert stitch_31d._detect_delimiter("a;b,c;d") == ";", "majority wins"
    assert stitch_31d._detect_delimiter("a,b;c,d") == ",", "majority wins"


# ── stitch_tool gap branches: unreadable / empty / blank-line sources ─────────


def test_stitch_tool_treats_an_unreadable_matching_source_as_a_gap(tmp_path):
    """§∅. A directory matching the input pattern makes `open` raise: the night is a
    null gap, not a crash and not fabricated data."""
    night = _make_night(str(tmp_path), "2026-10-16", "PASS")
    os.makedirs(os.path.join(night, "Polar_H10_X_HR.txt"))  # matches, but is a dir
    tool_dir = str(tmp_path / "stitched")
    manifest = stitch_31d.stitch_tool(str(tmp_path), tool_dir, ("Polar_H10_*_HR.txt",), ["2026-10-16"])
    assert manifest["inputs"]["Polar_H10_*_HR.txt"]["gaps"] == ["2026-10-16"]
    assert manifest["inputs"]["Polar_H10_*_HR.txt"]["contributing"] == []


def test_stitch_tool_treats_an_empty_source_file_as_a_gap(tmp_path):
    """§∅. A zero-line input file contributes nothing: null gap, not an empty stitch."""
    _make_night(str(tmp_path), "2026-10-16", "PASS", {"Polar_H10_X_HR.txt": ""})
    tool_dir = str(tmp_path / "stitched")
    manifest = stitch_31d.stitch_tool(str(tmp_path), tool_dir, ("Polar_H10_*_HR.txt",), ["2026-10-16"])
    assert manifest["inputs"]["Polar_H10_*_HR.txt"]["gaps"] == ["2026-10-16"]


def test_stitch_tool_skips_blank_lines_in_source_files(tmp_path):
    """Blank lines inside a source file are not data rows and not gaps."""
    _make_night(
        str(tmp_path),
        "2026-10-16",
        "PASS",
        {
            "Polar_H10_X_HR.txt": (
                "Phone timestamp;HR [bpm];\n2026-10-16T23:10:08.702;90\n\n2026-10-16T23:10:09.752;91\n"
            )
        },
    )
    tool_dir = str(tmp_path / "stitched")
    stitch_31d.stitch_tool(str(tmp_path), tool_dir, ("Polar_H10_*_HR.txt",), ["2026-10-16"])
    with open(os.path.join(tool_dir, "Polar_H10_STITCHED_HR.txt")) as fh:
        lines = fh.read().splitlines()
    assert lines == [
        "Phone timestamp;HR [bpm];",
        "2026-10-16T23:10:08.702;90",
        "2026-10-16T23:10:09.752;91",
    ], "the blank line vanished without becoming a row or a gap"


# ── the --verdict-sample object ─────────────────────────────────────────────────


def test_verdict_sample_is_the_exact_validated_pass_object():
    v = stitch_31d._verdict_sample(commit="9bb6267", at="2026-10-18T00:00:00Z")
    assert v == {
        "schema": "tepna.verdict/1",
        "gate": "stitch-31d",
        "status": "PASS",
        "population": {"checked": 1, "eligible": 1, "excluded": 0},
        "criterion": {
            "name": "solid nights stitched",
            "threshold": 1,
            "unit": "nights",
            "direction": "gte",
        },
        "result": {"tools": list(stitch_31d.TOOLS.keys()), "max_nights": 31, "gaps_are_null": True},
        "evidence": ["capture-host/stitch_31d.py", "capture-host/tests/test_stitch_31d.py"],
        "reason": None,
        "producedBy": {"tool": "capture-host/stitch_31d.py", "commit": "9bb6267"},
        "at": "2026-10-18T00:00:00Z",
        "scope": "internal",
    }


def test_verdict_sample_without_a_checkout_carries_a_null_commit_and_a_now_stamp(monkeypatch):
    import verdict

    monkeypatch.setattr(verdict, "commit_sha", lambda *a, **k: None)
    v = stitch_31d._verdict_sample()
    assert v["producedBy"]["commit"] is None and v["producedBy"]["commitReason"]
    assert re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z", v["at"])


# ── mutation-gate kills: each test names the behaviour a surviving mutant changed ──

FULL_NIGHT_FILES = {
    "Polar_H10_X_HR.txt": HR_HEADER + HR_ROWS_A,
    "Polar_H10_X_ECG.txt": "Phone timestamp;ecg [uV]\n2026-10-16T23:10:08.702;12\n",
    "Polar_VeritySense_X_PPG.txt": "Phone timestamp;channel 0\n2026-10-16T23:10:08.702;1\n",
    "Wellue_O2Ring-S_X_SPO2.csv": "Time,SpO2\n23:10:08,97\n",
    "Wellue_O2Ring-S_X_PPG.txt": "Time,PPG\n23:10:08,5\n",
    "CLOCKSYNC.csv": "Phone timestamp;device;address;event;skew_sec;detail\nt;H10;a;sync;0.25;ok\n",
    "LOSS-AUDIT.json": json.dumps({"devices": {"H10": {"span_min": 400}}}),
}


def test_every_file_the_stitch_opens_is_pinned_to_utf8(tmp_path, monkeypatch):
    """The locale here is UTF-8, so only the open() call itself shows a dropped `encoding`."""
    captures = str(tmp_path / "captures")
    _make_night(captures, "2026-10-16", "PASS", FULL_NIGHT_FILES)
    calls = []
    real_open = open

    def spy(path, mode="r", *a, **kw):
        calls.append((os.path.basename(str(path)), kw.get("encoding"), kw.get("errors")))
        return real_open(path, mode, *a, **kw)

    monkeypatch.setattr(stitch_31d, "open", spy, raising=False)
    stitch_31d.stitch_31d(captures, str(tmp_path / "stitched"))
    names = {name for name, _, _ in calls}
    # WXT-13: the records publish by rename too, so their open() names the temporary file.
    assert {"SOLID-VERDICT.json", "CLOCKSYNC.csv", "LOSS-AUDIT.json", "MANIFEST.json.tmp", "SIDECARS.json.tmp"} <= names
    # The output is written under a temporary name and renamed when complete.
    assert {"Polar_H10_X_HR.txt", "Polar_H10_STITCHED_HR.txt.tmp", "STITCH-KEY.json.tmp"} <= names
    assert stitch_31d.VERDICT_OUT_NAME + ".tmp" in names
    assert [c for c in calls if c[1] != "utf-8"] == []
    replaced = {name for name, _, err in calls if err == "replace"}
    assert {"CLOCKSYNC.csv", "Polar_H10_X_HR.txt"} <= replaced


def test_undecodable_bytes_are_replaced_not_fatal(tmp_path):
    night = _make_night(str(tmp_path), "2026-10-16", "PASS")
    with open(os.path.join(night, "CLOCKSYNC.csv"), "wb") as fh:
        fh.write(b"Phone timestamp;device;address;event;skew_sec;detail\nt;H10;a;sync;0.25;\xff\n")
    with open(os.path.join(night, "Polar_H10_X_HR.txt"), "wb") as fh:
        fh.write(b"Phone timestamp;HR [bpm];\n2026-10-16T23:10:08.702;90\xff\n")
    assert stitch_31d.collect_sidecars(night)["clock_notes"] == {"H10": {"event": "sync", "skew_sec": 0.25}}
    m = stitch_31d.stitch_tool(str(tmp_path), str(tmp_path / "out"), ("Polar_H10_*_HR.txt",), ["2026-10-16"])
    assert m["inputs"]["Polar_H10_*_HR.txt"]["contributing"] == ["2026-10-16"]


def test_clocksync_column_names_are_matched_after_stripping(tmp_path):
    night = _make_night(
        str(tmp_path), "2026-10-16", "PASS", {"CLOCKSYNC.csv": "Phone timestamp; device ;skew_sec \nt;H10;0.5\n"}
    )
    assert stitch_31d.collect_sidecars(night)["clock_notes"] == {"H10": {"event": None, "skew_sec": 0.5}}


def test_an_ABSENT_clocksync_leaves_the_OFFSETS_ABSENT_and_never_a_zero(tmp_path):
    """The `except OSError` branch is EXERCISED by the wear tests above and asserted by none of them.

    That is the whole shape this test closes: a branch a suite walks through while nothing holds its
    result. Every other CLOCKSYNC test plants the file and varies its CONTENT, so a change that made
    an absent sidecar answer `{dev: 0.0}` would keep the 100 % floor and stay green.

    A zero offset is a MEASUREMENT — the clocks agreed — so it must never stand for a sidecar the box
    never wrote (§∅, and the same line `cpap_edf.device_start_from_host` draws for its own offset).

    Row `2026-11-04-six-box-sidecar-readers-cite-no-absent-path-test`.
    """
    night = _make_night(str(tmp_path), "2026-10-16", "PASS")
    assert not os.path.exists(os.path.join(night, "CLOCKSYNC.csv"))
    sc = stitch_31d.collect_sidecars(night)
    assert sc["clock_notes"] == {}, "an absent sidecar measured nothing"
    assert sc["wear"] == {}, "and an absent LOSS-AUDIT.json fabricates no interval either"

    # UNREADABLE, by the same branch and without monkeypatching open(): a directory in its place.
    os.mkdir(os.path.join(night, "CLOCKSYNC.csv"))
    assert stitch_31d.collect_sidecars(night)["clock_notes"] == {}

    # The CONTROL, so the two empties above are the absence rather than a reader that reads nothing:
    # a real row still arrives, and a 0.0 skew arrives as a measured zero.
    with open(os.path.join(night, "LOSS-AUDIT.json"), "w") as fh:
        json.dump({"devices": {"H10": {"span_min": 400}}}, fh)
    os.rmdir(os.path.join(night, "CLOCKSYNC.csv"))
    with open(os.path.join(night, "CLOCKSYNC.csv"), "w") as fh:
        fh.write("Phone timestamp;device;skew_sec\nt;H10;0.0\n")
    sc = stitch_31d.collect_sidecars(night)
    assert sc["clock_notes"] == {"H10": {"event": None, "skew_sec": 0.0}}, "zero is a measurement, and it reads as one"
    assert sc["wear"] == {"H10": {"span_min": 400}}


def test_clocksync_without_a_skew_column_is_absence(tmp_path):
    night = _make_night(str(tmp_path), "2026-10-16", "PASS", {"CLOCKSYNC.csv": "Phone timestamp;device\nt;H10\n"})
    assert stitch_31d.collect_sidecars(night)["clock_notes"] == {}
    night = _make_night(str(tmp_path), "2026-10-17", "PASS", {"CLOCKSYNC.csv": "Phone timestamp;skew_sec\nt;0.5\n"})
    assert stitch_31d.collect_sidecars(night)["clock_notes"] == {}


def test_a_non_string_verdict_status_is_absence(tmp_path):
    night = os.path.join(str(tmp_path), "2026-10-16")
    os.makedirs(night)
    with open(os.path.join(night, "SOLID-VERDICT.json"), "w") as fh:
        json.dump({"status": 1}, fh)
    assert stitch_31d._verdict_status(night) is None


def test_solid_nights_skips_near_miss_names_and_files_and_keeps_scanning(tmp_path):
    for name in ("000-stray", "2026-10-16x", "2026-10x16"):
        _make_night(str(tmp_path), name, "PASS")
    with open(os.path.join(str(tmp_path), "2026-10-01"), "w"):
        pass  # a file named like a night, sorted before the real one
    _make_night(str(tmp_path), "2026-10-17", "PASS")
    assert stitch_31d.solid_nights(str(tmp_path)) == ["2026-10-17"]


def test_the_window_defaults_to_31_nights(tmp_path):
    import datetime as dt

    captures = str(tmp_path / "captures")
    days = [(dt.date(2026, 7, 1) + dt.timedelta(days=i)).isoformat() for i in range(32)]
    for day in days:
        _make_night(captures, day, "PASS")
    assert stitch_31d.solid_nights(captures) == days[1:]
    manifests = stitch_31d.stitch_31d(captures, str(tmp_path / "stitched"))
    assert manifests["3corner"]["nights"] == days[1:]


def test_detect_delimiter_tie_goes_to_semicolon():
    assert stitch_31d._detect_delimiter("a;b,c") == ";"
    assert stitch_31d._detect_delimiter("") == ";"


def test_stitch_tool_keeps_scanning_past_every_kind_of_gap(tmp_path):
    _make_night(str(tmp_path), "2026-10-14", "PASS")  # no matching file
    night = _make_night(str(tmp_path), "2026-10-15", "PASS")
    os.makedirs(os.path.join(night, "Polar_H10_X_HR.txt"))  # matches, but cannot be read
    _make_night(str(tmp_path), "2026-10-16", "PASS", {"Polar_H10_X_HR.txt": ""})  # empty
    _make_night(str(tmp_path), "2026-10-17", "PASS", {"Polar_H10_X_HR.txt": HR_HEADER + HR_ROWS_B})
    nights = ["2026-10-14", "2026-10-15", "2026-10-16", "2026-10-17"]
    m = stitch_31d.stitch_tool(str(tmp_path), str(tmp_path / "out"), ("Polar_H10_*_HR.txt",), nights)
    assert m["inputs"]["Polar_H10_*_HR.txt"]["contributing"] == ["2026-10-17"]
    assert m["inputs"]["Polar_H10_*_HR.txt"]["gaps"] == nights[:3]


def test_stitch_tool_keeps_trailing_whitespace_verbatim(tmp_path):
    """Captured bytes are immutable: only the newline is cut, never a trailing space or tab."""
    src = "Phone timestamp;HR [bpm]; \n2026-10-16T23:10:08.702;90\t\n \n"
    _make_night(str(tmp_path), "2026-10-16", "PASS", {"Polar_H10_X_HR.txt": src})
    out = str(tmp_path / "out")
    stitch_31d.stitch_tool(str(tmp_path), out, ("Polar_H10_*_HR.txt",), ["2026-10-16"])
    with open(os.path.join(out, "Polar_H10_STITCHED_HR.txt"), "rb") as fh:
        assert fh.read() == src.encode()


def test_stitch_31d_reruns_over_its_own_output_and_writes_indented_json(tmp_path):
    captures = str(tmp_path / "captures")
    _make_night(captures, "2026-10-16", "PASS", FULL_NIGHT_FILES)
    out = str(tmp_path / "stitched")
    first = stitch_31d.stitch_31d(captures, out)
    assert stitch_31d.stitch_31d(captures, out) == first
    sidecars = {
        "nights": ["2026-10-16"],
        "sidecars": {"2026-10-16": stitch_31d.collect_sidecars(os.path.join(captures, "2026-10-16"))},
    }
    for tool, manifest in first.items():
        with open(os.path.join(out, tool, "MANIFEST.json"), encoding="utf-8") as fh:
            assert fh.read() == json.dumps(manifest, indent=2) + "\n"
        with open(os.path.join(out, tool, "SIDECARS.json"), encoding="utf-8") as fh:
            assert fh.read() == json.dumps(sidecars, indent=2) + "\n"


def test_stitch_tool_writes_gap_rows_when_the_header_is_already_known(tmp_path):
    """A night whose source is unreadable or empty AFTER a contributing night still
    gets its null gap marker row — the header is known, so the gap stays visible
    instead of vanishing."""
    _make_night(
        str(tmp_path),
        "2026-10-16",
        "PASS",
        {"Polar_H10_X_HR.txt": "Phone timestamp;HR [bpm];\n2026-10-16T23:10:08.702;90\n"},
    )
    night2 = _make_night(str(tmp_path), "2026-10-17", "PASS")
    os.makedirs(os.path.join(night2, "Polar_H10_X_HR.txt"))  # matches, but is a dir
    _make_night(str(tmp_path), "2026-10-18", "PASS", {"Polar_H10_X_HR.txt": ""})
    tool_dir = str(tmp_path / "stitched")
    nights = ["2026-10-16", "2026-10-17", "2026-10-18"]
    manifest = stitch_31d.stitch_tool(str(tmp_path), tool_dir, ("Polar_H10_*_HR.txt",), nights)
    inp = manifest["inputs"]["Polar_H10_*_HR.txt"]
    assert inp["contributing"] == ["2026-10-16"]
    assert inp["gaps"] == ["2026-10-17", "2026-10-18"]
    with open(os.path.join(tool_dir, "Polar_H10_STITCHED_HR.txt")) as fh:
        rows = fh.read().splitlines()
    assert rows == [
        "Phone timestamp;HR [bpm];",
        "2026-10-16T23:10:08.702;90",
        "#GAP:2026-10-17;;",
        "#GAP:2026-10-18;;",
    ], "null markers, never zeros"


# ── streamed output and the skip key (vigil 2026-10-19: a 19 GB rewrite per PASS swapped the daemon out) ──

HR = "Polar_H10_*_HR.txt"


def _hr_nights(captures):
    _make_night(captures, "2026-10-16", "PASS", {"Polar_H10_X_HR.txt": HR_HEADER + HR_ROWS_A})
    _make_night(captures, "2026-10-17", "PASS", {"Polar_H10_X_HR.txt": HR_HEADER + HR_ROWS_B})


def _read(path):
    with open(path, encoding="utf-8") as fh:
        return fh.read()


def test_a_night_that_fails_mid_read_is_cut_back_to_a_gap(tmp_path, monkeypatch):
    captures = str(tmp_path / "c")
    _hr_nights(captures)
    _make_night(captures, "2026-10-18", "PASS", {"Polar_H10_X_HR.txt": HR_HEADER + HR_ROWS_A})
    real_open = open

    class Breaks:
        def __init__(self, fh):
            self.fh = fh

        def __enter__(self):
            return self

        def __exit__(self, *a):
            self.fh.close()

        def readline(self):
            return self.fh.readline()

        def __iter__(self):
            yield self.fh.readline()
            raise OSError("disk went away")

    def spy(path, mode="r", *a, **kw):
        fh = real_open(path, mode, *a, **kw)
        return Breaks(fh) if "2026-10-17" in str(path) else fh

    monkeypatch.setattr(stitch_31d, "open", spy, raising=False)
    tool = str(tmp_path / "t")
    m = stitch_31d.stitch_tool(captures, tool, (HR,), ["2026-10-16", "2026-10-17", "2026-10-18"])
    assert m["inputs"][HR]["contributing"] == ["2026-10-16", "2026-10-18"]
    assert m["inputs"][HR]["gaps"] == ["2026-10-17"]
    body = _read(os.path.join(tool, "Polar_H10_STITCHED_HR.txt"))
    assert body == HR_HEADER.rstrip("\n") + "\n" + HR_ROWS_A + "#GAP:2026-10-17;;\n" + HR_ROWS_A
    assert not os.path.exists(os.path.join(tool, "Polar_H10_STITCHED_HR.txt.tmp"))


def test_a_first_night_that_fails_takes_its_header_with_it(tmp_path, monkeypatch):
    captures = str(tmp_path / "c")
    _make_night(captures, "2026-10-16", "PASS", {"Polar_H10_X_HR.txt": "Other;header;x\n1;2;3\n"})
    _make_night(captures, "2026-10-17", "PASS", {"Polar_H10_X_HR.txt": HR_HEADER + HR_ROWS_B})
    real_open = open

    class Breaks:
        def __init__(self, fh):
            self.fh = fh

        def __enter__(self):
            return self

        def __exit__(self, *a):
            self.fh.close()

        def readline(self):
            return self.fh.readline()

        def __iter__(self):
            raise OSError("disk went away")

    def spy(path, mode="r", *a, **kw):
        fh = real_open(path, mode, *a, **kw)
        return Breaks(fh) if "2026-10-16" in str(path) else fh

    monkeypatch.setattr(stitch_31d, "open", spy, raising=False)
    tool = str(tmp_path / "t")
    m = stitch_31d.stitch_tool(captures, tool, (HR,), ["2026-10-16", "2026-10-17"])
    assert m["inputs"][HR]["gaps"] == ["2026-10-16"]
    # The second night's header leads, and the failed night left no gap row: no header was known yet.
    assert _read(os.path.join(tool, "Polar_H10_STITCHED_HR.txt")) == HR_HEADER.rstrip("\n") + "\n" + HR_ROWS_B


def test_an_unchanged_stitch_is_skipped_without_reading_a_data_file(tmp_path, monkeypatch):
    captures = str(tmp_path / "c")
    _hr_nights(captures)
    tool = str(tmp_path / "t")
    nights = ["2026-10-16", "2026-10-17"]
    first = stitch_31d.stitch_tool(captures, tool, (HR,), nights)
    opened = []
    real_open = open

    def spy(path, mode="r", *a, **kw):
        opened.append((os.path.basename(str(path)), mode))
        return real_open(path, mode, *a, **kw)

    monkeypatch.setattr(stitch_31d, "open", spy, raising=False)
    assert stitch_31d.stitch_tool(captures, tool, (HR,), nights) == first
    assert opened == [("STITCH-KEY.json", "r")]


def test_a_moved_input_restitches(tmp_path):
    captures = str(tmp_path / "c")
    _hr_nights(captures)
    tool = str(tmp_path / "t")
    nights = ["2026-10-16", "2026-10-17"]
    stitch_31d.stitch_tool(captures, tool, (HR,), nights)
    with open(os.path.join(captures, "2026-10-17", "Polar_H10_X_HR.txt"), "a") as fh:
        fh.write("2026-10-17T23:10:10.000;92\n")
    stitch_31d.stitch_tool(captures, tool, (HR,), nights)
    assert _read(os.path.join(tool, "Polar_H10_STITCHED_HR.txt")).endswith(";92\n")


def test_a_missing_output_restitches(tmp_path):
    captures = str(tmp_path / "c")
    _hr_nights(captures)
    tool = str(tmp_path / "t")
    nights = ["2026-10-16", "2026-10-17"]
    first = stitch_31d.stitch_tool(captures, tool, (HR,), nights)
    os.remove(os.path.join(tool, "Polar_H10_STITCHED_HR.txt"))
    assert stitch_31d.stitch_tool(captures, tool, (HR,), nights) == first
    assert os.path.exists(os.path.join(tool, "Polar_H10_STITCHED_HR.txt"))


def test_a_key_that_cannot_be_trusted_restitches(tmp_path):
    captures = str(tmp_path / "c")
    _hr_nights(captures)
    tool = str(tmp_path / "t")
    nights = ["2026-10-16", "2026-10-17"]
    first = stitch_31d.stitch_tool(captures, tool, (HR,), nights)
    key = os.path.join(tool, "STITCH-KEY.json")
    good = json.loads(_read(key))
    out = os.path.join(tool, "Polar_H10_STITCHED_HR.txt")
    for bad in ("{not json", "[]", json.dumps({"sources": good["sources"], "manifest": []})):
        with open(key, "w", encoding="utf-8") as fh:
            fh.write(bad)
        with open(out, "w", encoding="utf-8") as fh:
            fh.write("stale")
        assert stitch_31d.stitch_tool(captures, tool, (HR,), nights) == first
        assert _read(out) != "stale"
        assert json.loads(_read(key)) == good


def test_the_key_is_gone_while_a_stitch_runs(tmp_path, monkeypatch):
    """A stitch that dies part-way must not leave a key that vouches for the old outputs."""
    captures = str(tmp_path / "c")
    _hr_nights(captures)
    tool = str(tmp_path / "t")
    nights = ["2026-10-16", "2026-10-17"]
    stitch_31d.stitch_tool(captures, tool, (HR,), nights)
    with open(os.path.join(captures, "2026-10-17", "Polar_H10_X_HR.txt"), "a") as fh:
        fh.write("x;1\n")

    def boom(*a, **kw):
        raise RuntimeError("died")

    monkeypatch.setattr(stitch_31d.os, "replace", boom)
    with pytest.raises(RuntimeError):
        stitch_31d.stitch_tool(captures, tool, (HR,), nights)
    assert not os.path.exists(os.path.join(tool, "STITCH-KEY.json"))


def test_sources_records_size_and_mtime_and_absence(tmp_path, monkeypatch):
    captures = str(tmp_path / "c")
    _make_night(captures, "2026-10-16", "PASS", {"Polar_H10_X_HR.txt": HR_HEADER})
    _make_night(captures, "2026-10-17", "PASS", {})
    st = os.stat(os.path.join(captures, "2026-10-16", "Polar_H10_X_HR.txt"))
    got = stitch_31d._sources(captures, (HR,), ["2026-10-16", "2026-10-17"])
    assert got == {HR: [["2026-10-16", [["Polar_H10_X_HR.txt", st.st_size, st.st_mtime_ns]]], ["2026-10-17", []]]}
    # Listed, then gone before the stat: absent, never a size of 0.
    monkeypatch.setattr(stitch_31d, "_find_inputs", lambda d, p: [os.path.join(d, "vanished.txt")])
    assert stitch_31d._sources(captures, (HR,), ["2026-10-16"], ("2026-10-15",)) == {
        HR: [["2026-10-15", None], ["2026-10-16", [["vanished.txt", None, None]]]]
    }


def _run_verdict(tmp_path, nights, max_nights=31):
    captures = str(tmp_path / "captures")
    stitched = str(tmp_path / "stitched")
    for night, verdict in nights:
        _make_night(captures, night, verdict, {"Polar_H10_x_HR.txt": HR_HEADER + HR_ROWS_A})
    stitch_31d.stitch_31d(captures, stitched, max_nights=max_nights)
    with open(os.path.join(stitched, "STITCH-VERDICT.json")) as fh:
        return json.load(fh)


def test_run_verdict_counts_nights_written_and_night_dirs_left_out(tmp_path):
    """Three PASS nights, one FAIL, one with no verdict file; a stray file is no night at all."""
    (tmp_path / "captures").mkdir()
    (tmp_path / "captures" / "notes.txt").write_text("x")
    v = _run_verdict(
        tmp_path,
        [
            ("2026-10-14", "PASS"),
            ("2026-10-15", "PASS"),
            ("2026-10-16", "FAIL"),
            ("2026-10-17", None),
            ("2026-10-18", "PASS"),
        ],
    )
    assert v["status"] == "PASS"
    assert v["population"] == {"checked": 3, "eligible": 5, "excluded": 2}
    assert v["reason"] is None
    assert v["producedBy"]["tool"] == stitch_31d.TOOL


def test_run_verdict_counts_a_pass_night_older_than_the_window_as_left_out(tmp_path):
    v = _run_verdict(
        tmp_path,
        [("2026-10-14", "PASS"), ("2026-10-15", "PASS"), ("2026-10-16", "PASS")],
        max_nights=2,
    )
    assert v["population"] == {"checked": 2, "eligible": 3, "excluded": 1}
    assert v["result"]["max_nights"] == 2


def test_run_verdict_with_no_solid_night_is_not_run_with_a_reason_never_a_pass_over_zero(tmp_path):
    v = _run_verdict(tmp_path, [("2026-10-14", "FAIL"), ("2026-10-15", None)])
    assert v["status"] == "NOT_RUN"
    assert v["population"] == {"checked": 0, "eligible": 2, "excluded": 2}
    assert "nothing was stitched" in v["reason"]


def test_run_verdict_of_an_absent_captures_dir_is_not_run_over_zero_nights(tmp_path):
    stitched = str(tmp_path / "stitched")
    stitch_31d.stitch_31d(str(tmp_path / "nope"), stitched)
    with open(os.path.join(stitched, "STITCH-VERDICT.json")) as fh:
        v = json.load(fh)
    assert v["status"] == "NOT_RUN"
    assert v["population"] == {"checked": 0, "eligible": 0, "excluded": 0}


def test_run_verdict_states_its_criterion_before_the_data(tmp_path):
    v = _run_verdict(tmp_path, [("2026-10-14", "PASS")])
    assert v["criterion"] == {"name": "solid nights stitched", "threshold": 1, "unit": "nights", "direction": "gte"}


def test_run_verdict_does_not_count_a_file_named_like_a_night(tmp_path):
    (tmp_path / "captures").mkdir()
    (tmp_path / "captures" / "2026-10-13").write_text("not a directory")
    v = _run_verdict(tmp_path, [("2026-10-14", "PASS")])
    assert v["population"] == {"checked": 1, "eligible": 1, "excluded": 0}


def test_run_verdict_file_is_indented_by_two_and_ends_in_a_newline(tmp_path):
    """The file is read by people and diffed: two-space indent, one trailing newline."""
    _run_verdict(tmp_path, [("2026-10-14", "PASS")])
    with open(tmp_path / "stitched" / "STITCH-VERDICT.json", encoding="utf-8") as fh:
        text = fh.read()
    assert text.startswith('{\n  "schema": "tepna.verdict/1"')
    assert text.endswith("}\n")
    assert '\n    "' in text  # a nested key sits at four spaces, so the step is two


# ── Tern batch 43 M10 · Shrike item 76 r38 — the names and the strip ──────────


def test_collect_sidecars_COPIES_THE_NINE_LOSS_AUDIT_FIELDS_BY_NAME(tmp_path):
    """🔴 The copy list is nine string literals, and the suite read one of them.

    `test_collect_sidecars_treats_non_dict_loss_audit_shapes_as_absence` drives `span_min` only, so a
    mutant that drops `lost_min` or renames `by_cause` keeps every assertion green and the runner
    loses a field. Each name is pinned here with a value no other name carries."""
    night_dir = str(tmp_path / "night")
    os.makedirs(night_dir)
    full = {
        "span_min": 401,
        "gap_cut_s": 7.5,
        "fragments": 3,
        "boundary_gaps": [["start", 12]],
        "unwitnessed_min": 18.25,
        "lost_min": 9.0,
        "by_cause": {"battery": 4.0, "offwrist": 5.0},
        "wear_start": "2026-10-16T23:02:00",
        "wear_end": "2026-10-17T06:41:00",
    }
    with open(os.path.join(night_dir, "LOSS-AUDIT.json"), "w") as fh:
        json.dump({"devices": {"H10": dict(full, unlisted="dropped")}}, fh)
    wear = stitch_31d.collect_sidecars(night_dir)["wear"]["H10"]
    assert wear == full
    assert sorted(wear) == [
        "boundary_gaps",
        "by_cause",
        "fragments",
        "gap_cut_s",
        "lost_min",
        "span_min",
        "unwitnessed_min",
        "wear_end",
        "wear_start",
    ]


def test_stitch_tool_MANIFEST_CARRIES_EXACTLY_ITS_FOUR_KEYS_AND_SIX_PER_PATTERN(tmp_path):
    """🔴 The manifest is built from key literals, and the tests read them one at a time.

    A mutant that renames `nights` to `night`, or `contributing` to `contributing_`, moves a field
    every reader of the manifest looks up by name. The two key sets are pinned whole."""
    _make_night(str(tmp_path), "2026-10-16", "PASS", {"Polar_H10_X_HR.txt": HR_HEADER + HR_ROWS_A})
    _make_night(str(tmp_path), "2026-10-17", "PASS")  # no source: a gap
    pattern = "Polar_H10_*_HR.txt"
    tool_dir = str(tmp_path / "stitched")
    manifest = stitch_31d.stitch_tool(str(tmp_path), tool_dir, (pattern,), ["2026-10-16", "2026-10-17"])
    assert sorted(manifest) == ["inputs", "nights", "not_solid", "tool"]
    assert manifest["not_solid"] == []
    assert manifest["tool"] == stitch_31d.TOOL
    assert manifest["nights"] == ["2026-10-16", "2026-10-17"]
    assert sorted(manifest["inputs"]) == [pattern]
    per = manifest["inputs"][pattern]
    assert sorted(per) == ["contributing", "files", "gaps", "lost", "mixed_identity", "output"]
    assert per["contributing"] == ["2026-10-16"]
    assert per["gaps"] == ["2026-10-17"]
    assert os.path.exists(os.path.join(tool_dir, per["output"]))


def test_stitch_tool_STRIPS_THE_NEWLINE_ONLY_AND_KEEPS_THE_REST_OF_THE_LINE(tmp_path):
    """🔴 Both `rstrip("\\n")` calls carry that argument, and no test reads it.

    A column can hold a trailing space or tab, and that is DATA. A bare `rstrip()` eats it; dropping
    the call doubles every newline. The output bytes are pinned, so each mutant moves them. (A
    `\\r\\n` row cannot separate them here: the reader opens the source with universal newlines, so
    the carriage return is gone before the strip.)"""
    header = "Phone timestamp;HR [bpm] ;\t\n"
    rows = "2026-10-16T23:10:08.702;90 ;\n2026-10-16T23:10:09.752;91;\t\n"
    _make_night(str(tmp_path), "2026-10-16", "PASS", {"Polar_H10_X_HR.txt": header + rows})
    pattern = "Polar_H10_*_HR.txt"
    tool_dir = str(tmp_path / "stitched")
    manifest = stitch_31d.stitch_tool(str(tmp_path), tool_dir, (pattern,), ["2026-10-16"])
    out = os.path.join(tool_dir, manifest["inputs"][pattern]["output"])
    with open(out, encoding="utf-8", newline="") as fh:
        text = fh.read()
    assert text == ("Phone timestamp;HR [bpm] ;\t\n2026-10-16T23:10:08.702;90 ;\n2026-10-16T23:10:09.752;91;\t\n")


def test_the_derived_trees_path_comes_from_the_root_it_is_given():
    """ONE source: the writer and the monitor both ask here. A root with a trailing component keeps it,
    and the subdir name is the one webmon serves under /api/stitched/<tool>."""
    assert stitch_31d.stitch_dir("/srv/tepna") == "/srv/tepna/stitched"
    assert stitch_31d.stitch_dir("/mnt/box2") == "/mnt/box2/stitched"
    assert stitch_31d.STITCHED_SUBDIR == "stitched"


def test_an_ABSOLUTE_stitch_dir_puts_the_DERIVED_tree_on_another_volume():
    """🔴 THE KEY EXISTS SO THE DERIVED TREE CAN LEAVE THE CAPTURE VOLUME. Row
    2026-12-10-no-policy-covers-the-derived-stitched-tree measured the tree at 35 GB of a 233 GB volume,
    beside 79 GB of captures, with every run rewriting the whole set and no retention window naming it.
    An absolute value stands exactly as the owner wrote it, so none of the root is prepended."""
    assert stitch_31d.stitch_dir("/srv/tepna", "/mnt/derived/stitched") == "/mnt/derived/stitched"
    assert stitch_31d.stitch_dir("/srv/tepna", "/mnt/derived") == "/mnt/derived"


def test_a_RELATIVE_stitch_dir_resolves_against_the_BOX_ROOT_and_never_the_cwd():
    """The rule of `capture.resolve_spool_root`, for its measured reason: a relative data path once
    resolved against a daemon's working directory and wrote real therapy rounds into the /opt checkout,
    which also stopped every deploy. A daemon's cwd is an accident of its unit file."""
    assert stitch_31d.stitch_dir("/srv/tepna", "derived/31d") == "/srv/tepna/derived/31d"
    assert stitch_31d.stitch_dir("/mnt/box2", "stitched2") == "/mnt/box2/stitched2"


def test_an_EMPTY_stitch_dir_is_the_DEFAULT_and_not_the_root_itself():
    """Empty is how every box reads before the owner sets the key, so it must answer what those boxes
    already ran. An empty value that fell through to `os.path.join(root, "")` would hand the stitcher
    the capture root and stitch over the nights themselves."""
    assert stitch_31d.stitch_dir("/srv/tepna", "") == "/srv/tepna/stitched"
    assert stitch_31d.stitch_dir("/srv/tepna", None) == "/srv/tepna/stitched"


def test_the_config_READER_names_the_key_once_and_answers_the_default_without_it():
    """Three readers ask over one key (`STITCH_DIR_KEY`): the writer in the child, the monitor's
    `/api/stitched` handlers, and the disk card's derived-tree walk. A config that predates the key, or
    carries no `qc` mapping, answers the default rather than crashing a poller."""
    assert stitch_31d.STITCH_DIR_KEY == ("qc", "stitch_dir")
    assert stitch_31d.stitch_dir_from_cfg({"qc": {"stitch_dir": "/mnt/d"}}, "/srv/tepna") == "/mnt/d"
    assert stitch_31d.stitch_dir_from_cfg({"qc": {"poll_sec": 600}}, "/srv/tepna") == "/srv/tepna/stitched"
    assert stitch_31d.stitch_dir_from_cfg({}, "/srv/tepna") == "/srv/tepna/stitched"
    assert stitch_31d.stitch_dir_from_cfg(None, "/srv/tepna") == "/srv/tepna/stitched"
    assert stitch_31d.stitch_dir_from_cfg({"qc": None}, "/srv/tepna") == "/srv/tepna/stitched"


def test_a_stitch_dir_THAT_IS_NOT_A_STRING_answers_the_default():
    """A hand-edited YAML gives whatever the parser read. A number or a list here would reach
    `os.path.isabs` and raise inside a poller, so the reader takes only a string."""
    for bad in (5, ["/mnt/d"], {"dir": "/mnt/d"}, True):
        assert stitch_31d.stitch_dir_from_cfg({"qc": {"stitch_dir": bad}}, "/srv/tepna") == "/srv/tepna/stitched"


# ── WXT-13 (Shrike 845 F1): a record is whole or absent, never torn and never stale ─────────────────


def test_WXT13_a_record_that_fails_to_dump_keeps_the_old_bytes_and_leaves_no_tmp(tmp_path):
    path = str(tmp_path / "MANIFEST.json")
    stitch_31d._write_json(path, {"old": 1}, indent=2)
    old = open(path, encoding="utf-8").read()
    assert json.loads(old) == {"old": 1} and old.endswith("\n")
    with pytest.raises(TypeError):
        stitch_31d._write_json(path, {"new": object()}, indent=2)
    assert open(path, encoding="utf-8").read() == old
    assert os.listdir(tmp_path) == ["MANIFEST.json"]


def test_WXT13_the_key_record_is_compact_and_the_others_are_indented(tmp_path):
    a, b = str(tmp_path / "a.json"), str(tmp_path / "b.json")
    stitch_31d._write_json(a, {"k": [1]})
    stitch_31d._write_json(b, {"k": [1]}, indent=2)
    assert open(a, encoding="utf-8").read() == '{"k": [1]}\n'
    assert open(b, encoding="utf-8").read() == '{\n  "k": [\n    1\n  ]\n}\n'


def test_WXT13_a_run_that_raises_in_the_tool_loop_leaves_no_verdict_from_the_run_before(tmp_path, monkeypatch):
    captures = str(tmp_path / "captures")
    stitched = tmp_path / "stitched"
    _make_night(captures, "2026-10-16", "PASS", FULL_NIGHT_FILES)
    stitch_31d.stitch_31d(captures, str(stitched))
    verdict = stitched / stitch_31d.VERDICT_OUT_NAME
    assert verdict.exists()

    def boom(*a, **kw):
        raise OSError("disk full")

    monkeypatch.setattr(stitch_31d, "stitch_tool", boom)
    with pytest.raises(OSError):
        stitch_31d.stitch_31d(captures, str(stitched))
    assert not verdict.exists(), "a verdict from the run before must not vouch for a mixed tree"


def test_WXT13_a_first_run_with_no_old_verdict_still_writes_one(tmp_path):
    captures = str(tmp_path / "captures")
    _make_night(captures, "2026-10-16", "PASS", FULL_NIGHT_FILES)
    stitch_31d.stitch_31d(captures, str(tmp_path / "fresh"))
    got = json.load(open(tmp_path / "fresh" / stitch_31d.VERDICT_OUT_NAME, encoding="utf-8"))
    assert got["schema"] == "tepna.verdict/1"


def test_WXT13_a_record_whose_tmp_cannot_open_raises_the_OPEN_error(tmp_path):
    """The cleanup finds no `.tmp` to remove. It swallows that error, so the caller sees the real one.
    (`mutation (diff-scoped)` survivor on #8031: `suppress(OSError)` to `suppress(None)`.)"""
    with pytest.raises(FileNotFoundError):
        stitch_31d._write_json(str(tmp_path / "absent" / "MANIFEST.json"), {"k": 1})
    assert os.listdir(tmp_path) == []


def test_WXT13_the_stitch_strips_the_NEWLINE_only_and_keeps_a_trailing_X(tmp_path):
    """A header and a row may end in any character. The stitch strips the line end and nothing else.
    (`mutation (diff-scoped)` survivors on #8031: `rstrip("\\n")` to `rstrip("XX\\nXX")`, twice.)"""
    _make_night(
        str(tmp_path),
        "2026-10-16",
        "PASS",
        {"Polar_H10_X_HR.txt": "Phone timestamp;FLAG X\n2026-10-16T23:10:08.702;XX\n"},
    )
    tool_dir = str(tmp_path / "stitched")
    stitch_31d.stitch_tool(str(tmp_path), tool_dir, ("Polar_H10_*_HR.txt",), ["2026-10-16"])
    with open(os.path.join(tool_dir, "Polar_H10_STITCHED_HR.txt"), encoding="utf-8") as fh:
        assert fh.read() == "Phone timestamp;FLAG X\n2026-10-16T23:10:08.702;XX\n"


# ── U26-1 (Dipper #19455): every file of a night, the header under a `#` line, a gap that has a name ──

RING = "Wellue_O2Ring-S_*_PPG.txt"
RING_HDR = "Phone timestamp;sensor timestamp [ns];channel 0"


def _ring(tag, *comments, header=RING_HDR):
    return "\n".join([*comments, header, *(f"2026-12-01T23:00:0{i}.000;{i};{tag}{i}" for i in range(3))]) + "\n"


def _ring_lines(tool):
    return _read(os.path.join(tool, "Wellue_O2Ring-S_STITCHED_PPG.txt")).splitlines()


def test_every_file_of_a_night_is_stitched_and_the_comment_line_is_not_the_header(tmp_path):
    """Dipper's proof: a night of two files gave the first only, and line 0 was `# timebase=…`."""
    captures = str(tmp_path / "c")
    crystal, host = "# timebase=device-crystal", "# timebase=host-disciplined"
    _make_night(captures, "2026-12-01", "PASS", {"Wellue_O2Ring-S_x_20261201_230000_PPG.txt": _ring("a", crystal)})
    _make_night(
        captures,
        "2026-12-02",
        "PASS",
        {
            "Wellue_O2Ring-S_x_20261203_020000_PPG.txt": _ring("c", host, "# second note"),
            "Wellue_O2Ring-S_x_20261202_230000_PPG.txt": _ring("b", host),
        },
    )
    tool = str(tmp_path / "t")
    got = stitch_31d.stitch_tool(captures, tool, (RING,), ["2026-12-01", "2026-12-02"])["inputs"][RING]
    lines = _ring_lines(tool)
    assert lines[0] == RING_HDR
    assert [ln.split(";")[2] for ln in lines[1:]] == [f"{t}{i}" for t in "abc" for i in range(3)]
    assert got["contributing"] == ["2026-12-01", "2026-12-02"]
    assert got["gaps"] == got["lost"] == []
    assert got["files"] == [
        {
            "night": "2026-12-01",
            "file": "Wellue_O2Ring-S_x_20261201_230000_PPG.txt",
            "rows": 3,
            "comments": [crystal],
            "overlaps": False,
        },
        {
            "night": "2026-12-02",
            "file": "Wellue_O2Ring-S_x_20261202_230000_PPG.txt",
            "rows": 3,
            "comments": [host],
            "overlaps": False,
        },
        {
            "night": "2026-12-02",
            "file": "Wellue_O2Ring-S_x_20261203_020000_PPG.txt",
            "rows": 3,
            "comments": [host, "# second note"],
            "overlaps": True,
        },
    ]


def test_a_lost_file_is_a_gap_at_its_place_and_the_manifest_names_the_reason(tmp_path):
    """One night, four files: read, other columns, comment only, read. The night contributes, and the two
    lost files stay visible."""
    captures = str(tmp_path / "c")
    _make_night(
        captures,
        "2026-12-01",
        "PASS",
        {
            "Wellue_O2Ring-S_x_1_PPG.txt": _ring("a"),
            "Wellue_O2Ring-S_x_2_PPG.txt": _ring("b", header="Phone timestamp;channel 0;sensor timestamp [ns]"),
            "Wellue_O2Ring-S_x_3_PPG.txt": "# timebase=device-crystal\n",
            "Wellue_O2Ring-S_x_4_PPG.txt": _ring("d"),
        },
    )
    tool = str(tmp_path / "t")
    got = stitch_31d.stitch_tool(captures, tool, (RING,), ["2026-12-01"])["inputs"][RING]
    assert [ln.split(";")[0 if ln.startswith("#") else 2] for ln in _ring_lines(tool)[1:]] == [
        "a0", "a1", "a2", "#GAP:2026-12-01", "#GAP:2026-12-01", "d0", "d1", "d2",
    ]  # fmt: skip
    assert got["contributing"] == ["2026-12-01"]
    assert got["gaps"] == []
    assert got["lost"] == [
        {"night": "2026-12-01", "file": "Wellue_O2Ring-S_x_2_PPG.txt", "reason": "header-differs"},
        {"night": "2026-12-01", "file": "Wellue_O2Ring-S_x_3_PPG.txt", "reason": "empty"},
    ]


def test_a_night_without_a_pass_is_a_gap_inside_the_window_only(tmp_path):
    """The FAIL night between two solid nights holds a readable file: it is a gap and its rows stay out.
    The nights before the first PASS and after the last one are outside the window."""
    captures = str(tmp_path / "c")
    for night, verdict, tag in (
        ("2026-12-01", "FAIL", "v"),
        ("2026-12-02", "PASS", "a"),
        ("2026-12-03", "FAIL", "w"),
        ("2026-12-04", "PASS", ""),
        ("2026-12-05", "PASS", "b"),
        ("2026-12-06", None, "z"),
    ):
        _make_night(captures, night, verdict, {"Wellue_O2Ring-S_x_PPG.txt": _ring(tag)} if tag else {})
    os.makedirs(os.path.join(captures, "2026-12-04", "Wellue_O2Ring-S_y_PPG.txt"))  # matches, not readable
    stitched = str(tmp_path / "s")
    manifest = stitch_31d.stitch_31d(captures, stitched)["pat_h10_o2ring"]
    got = manifest["inputs"][RING]
    assert manifest["nights"] == ["2026-12-02", "2026-12-04", "2026-12-05"]
    assert manifest["not_solid"] == ["2026-12-03"]
    assert got["contributing"] == ["2026-12-02", "2026-12-05"]
    assert got["gaps"] == ["2026-12-03", "2026-12-04"]
    assert got["lost"] == [
        {"night": "2026-12-03", "file": None, "reason": "not-solid"},
        {"night": "2026-12-04", "file": "Wellue_O2Ring-S_y_PPG.txt", "reason": "unreadable"},
    ]
    lines = _ring_lines(os.path.join(stitched, "pat_h10_o2ring"))
    assert [ln for ln in lines if ln.startswith("#")] == ["#GAP:2026-12-03;;", "#GAP:2026-12-04;;"]
    assert [ln.split(";")[2][0] for ln in lines[1:] if not ln.startswith("#")] == list("aaabbb")
    ecg = manifest["inputs"]["Polar_H10_*_ECG.txt"]
    assert [x["reason"] for x in ecg["lost"]] == ["no-file", "not-solid", "no-file", "no-file"]


def test_a_gap_in_the_last_interval_of_a_long_window_is_named(tmp_path):
    """The window ends at the LAST solid night (`mutation (diff-scoped)` survivors on #8496)."""
    captures = str(tmp_path / "c")
    verdicts = ("PASS", "PASS", "PASS", "FAIL", "PASS")
    for day, verdict in enumerate(verdicts, 1):
        _make_night(captures, f"2026-12-0{day}", verdict, {"Wellue_O2Ring-S_x_PPG.txt": _ring("a")})
    manifest = stitch_31d.stitch_31d(captures, str(tmp_path / "s"))["pat_h10_o2ring"]
    assert manifest["not_solid"] == ["2026-12-04"]
    assert manifest["inputs"][RING]["gaps"] == ["2026-12-04"]


def test_a_comment_line_loses_its_newline_and_nothing_else(tmp_path):
    """The manifest keeps the `#` line as the file has it, with an X or a space at its end."""
    captures = str(tmp_path / "c")
    _make_night(captures, "2026-12-01", "PASS", {"Wellue_O2Ring-S_x_PPG.txt": _ring("a", "# note X", "# note  ")})
    got = stitch_31d.stitch_tool(captures, str(tmp_path / "t"), (RING,), ["2026-12-01"])["inputs"][RING]
    assert got["files"][0]["comments"] == ["# note X", "# note  "]


def test_a_second_file_or_a_changed_verdict_makes_the_stored_stitch_stale(tmp_path):
    captures = str(tmp_path / "c")
    _make_night(captures, "2026-12-01", "PASS", {"Wellue_O2Ring-S_x_1_PPG.txt": _ring("a")})
    tool = str(tmp_path / "t")
    stitch_31d.stitch_tool(captures, tool, (RING,), ["2026-12-01"])
    with open(os.path.join(captures, "2026-12-01", "Wellue_O2Ring-S_x_2_PPG.txt"), "w") as fh:
        fh.write(_ring("b"))
    stitch_31d.stitch_tool(captures, tool, (RING,), ["2026-12-01"])
    assert len(_ring_lines(tool)) == 7
    stitch_31d.stitch_tool(captures, tool, (RING,), ["2026-12-01"], ("2026-12-02",))
    assert _ring_lines(tool)[-1] == "#GAP:2026-12-02;;"


def test_a_file_with_column_names_and_no_row_is_lost_and_sets_no_header(tmp_path):
    """Lark #20013: a header alone counted as a contribution of zero rows. Here it is also the first file,
    with other columns, so a header that it left behind would lose the good file."""
    captures = str(tmp_path / "c")
    odd = "Phone timestamp;channel 0;sensor timestamp [ns]\n"
    _make_night(
        captures, "2026-12-01", "PASS", {"Wellue_O2Ring-S_x_1_PPG.txt": odd, "Wellue_O2Ring-S_x_2_PPG.txt": _ring("a")}
    )
    _make_night(captures, "2026-12-02", "PASS", {"Wellue_O2Ring-S_x_1_PPG.txt": RING_HDR + "\n"})
    tool = str(tmp_path / "t")
    got = stitch_31d.stitch_tool(captures, tool, (RING,), ["2026-12-01", "2026-12-02"])["inputs"][RING]
    assert got["lost"] == [
        {"night": "2026-12-01", "file": "Wellue_O2Ring-S_x_1_PPG.txt", "reason": "no-rows"},
        {"night": "2026-12-02", "file": "Wellue_O2Ring-S_x_1_PPG.txt", "reason": "no-rows"},
    ]
    assert got["contributing"] == ["2026-12-01"]
    assert got["gaps"] == ["2026-12-02"]
    assert _ring_lines(tool)[0] == RING_HDR
    assert [ln.split(";")[2] for ln in _ring_lines(tool)[1:4]] == ["a0", "a1", "a2"]
    assert _ring_lines(tool)[4:] == ["#GAP:2026-12-02;;"]


def test_an_odd_first_file_sets_the_header_and_every_later_file_is_named_as_lost(tmp_path):
    """The rule of the docstring, pinned: the first file with rows decides, also when it is the odd one."""
    captures = str(tmp_path / "c")
    odd = "Phone timestamp;channel 0;sensor timestamp [ns]"
    _make_night(captures, "2026-12-01", "PASS", {"Wellue_O2Ring-S_x_PPG.txt": _ring("a", header=odd)})
    for night in ("2026-12-02", "2026-12-03"):
        _make_night(captures, night, "PASS", {"Wellue_O2Ring-S_x_PPG.txt": _ring("b")})
    tool = str(tmp_path / "t")
    got = stitch_31d.stitch_tool(captures, tool, (RING,), ["2026-12-01", "2026-12-02", "2026-12-03"])["inputs"][RING]
    assert _ring_lines(tool)[0] == odd
    assert got["contributing"] == ["2026-12-01"]
    assert [(e["night"], e["reason"]) for e in got["lost"]] == [
        ("2026-12-02", "header-differs"),
        ("2026-12-03", "header-differs"),
    ]


def _written(identity, stamp, stream="PPG"):
    """A name from the writer itself, so these tests follow the layout that the host writes (Tern #20045)."""
    started = dt.datetime.strptime(stamp, "%Y%m%d_%H%M%S")
    return writers.capture_filename("Wellue", "O2Ring-S", identity, started, stream)


def test_two_device_identities_in_one_night_come_out_in_start_order_and_are_named(tmp_path):
    """Identity `B` started first. Name order put `A` first, so the rows went back in time."""
    captures = str(tmp_path / "c")
    late, early = _written("A", "20261202_020000"), _written("B", "20261201_230000")
    assert sorted([late, early]) == [late, early]  # the name order is the wrong one
    _make_night(captures, "2026-12-01", "PASS", {late: _ring("late"), early: _ring("early")})
    _make_night(
        captures,
        "2026-12-02",
        "PASS",
        {
            _written("A", "20261202_230000"): _ring("c"),
            _written("A", "20261203_010000"): _ring("d"),
            "Wellue_O2Ring-S_x_PPG.txt": _ring("e"),  # no identity field: it claims none
        },
    )
    tool = str(tmp_path / "t")
    got = stitch_31d.stitch_tool(captures, tool, (RING,), ["2026-12-01", "2026-12-02"])["inputs"][RING]
    assert [ln.split(";")[2] for ln in _ring_lines(tool)[1::3]] == ["early0", "late0", "e0", "c0", "d0"]
    assert got["mixed_identity"] == {"2026-12-01": ["A", "B"]}


def test_the_two_stamp_layouts_sort_as_one_and_a_name_without_a_stamp_goes_first(tmp_path):
    """The host writes 14 digits, and Polar Sensor Logger splits them. The split file started between
    the two others."""
    names = [
        "Wellue_O2Ring-S_a_PPG.txt",
        _written("C", "20261201_210000"),
        "Wellue_O2Ring-S_B_20261201_220000_PPG.txt",
        _written("A", "20261201_230000"),
    ]
    for name in names:
        (tmp_path / name).write_text("")
    assert [os.path.basename(p) for p in stitch_31d._find_inputs(str(tmp_path), RING)] == names


def test_a_file_that_starts_before_the_end_of_an_earlier_one_is_marked(tmp_path):
    """File 2 starts at the end of file 1. Files 3 and 4 lie inside file 2, and 4 starts after 3 ended.
    File 5 has no stamp. File 6 starts after each known end, but one end is not known."""
    captures = str(tmp_path / "c")

    def rows(*stamps):
        return "\n".join([RING_HDR, *(f"{s};1;0" for s in stamps)]) + "\n"

    _make_night(
        captures,
        "2026-12-01",
        "PASS",
        {
            "Wellue_O2Ring-S_A_20261201_220000_PPG.txt": rows("2026-12-01T22:00:00.000", "2026-12-01T22:30:00.000"),
            "Wellue_O2Ring-S_A_20261201_223000_PPG.txt": rows("2026-12-01T22:30:00.000", "2026-12-02T03:00:00.000"),
            "Wellue_O2Ring-S_B_20261202_010000_PPG.txt": rows("2026-12-02T01:00:00.000", "2026-12-02T01:10:00.000"),
            "Wellue_O2Ring-S_B_20261202_020000_PPG.txt": rows("2026-12-02T02:00:00.000", "2026-12-02T02:10:00.000"),
            "Wellue_O2Ring-S_B_20261202_040000_PPG.txt": rows("no stamp", "no stamp"),
            "Wellue_O2Ring-S_B_20261202_050000_PPG.txt": rows("2026-12-02T05:00:00.000", "2026-12-02T05:10:00.000"),
        },
    )
    _make_night(captures, "2026-12-02", "PASS", {"Wellue_O2Ring-S_x_PPG.txt": rows("no stamp")})
    nights = ["2026-12-01", "2026-12-02"]
    got = stitch_31d.stitch_tool(captures, str(tmp_path / "t"), (RING,), nights)["inputs"][RING]
    assert [f["overlaps"] for f in got["files"]] == [False, False, True, True, None, None, False]


def test_a_row_stamp_reads_the_two_formats_and_nothing_else():
    assert stitch_31d._row_stamp("2026-12-01T23:00:00.250;1", ";") == "2026-12-01T23:00:00.250"
    assert stitch_31d._row_stamp("2026-12-01T23:00:00;1", ";") == "2026-12-01T23:00:00"
    assert stitch_31d._row_stamp("23:00:05 02/12/2026,97,50", ",") == "2026-12-02T23:00:05"
    assert stitch_31d._row_stamp("23:00:05,97,50", ",") is None


def test_a_known_overlap_stands_beside_an_unknown_end():
    assert stitch_31d._overlaps("2026-12-01T01", [None, "2026-12-01T02"]) is True


def test_run_verdict_does_not_check_a_solid_night_that_gave_no_row(tmp_path):
    """Three nights: rows, a header alone, FAIL. One is checked, and two are excluded."""
    captures, stitched = str(tmp_path / "c"), str(tmp_path / "s")
    _make_night(captures, "2026-12-01", "PASS", {"Polar_H10_x_HR.txt": HR_HEADER + HR_ROWS_A})
    _make_night(captures, "2026-12-02", "PASS", {"Polar_H10_x_HR.txt": HR_HEADER})
    _make_night(captures, "2026-12-03", "FAIL")
    stitch_31d.stitch_31d(captures, stitched)
    with open(os.path.join(stitched, "STITCH-VERDICT.json")) as fh:
        v = json.load(fh)
    assert v["status"] == "PASS"
    assert v["population"] == {"checked": 1, "eligible": 3, "excluded": 2}


def test_run_verdict_is_not_run_when_each_solid_night_lost_every_file(tmp_path):
    captures, stitched = str(tmp_path / "c"), str(tmp_path / "s")
    _make_night(captures, "2026-12-01", "PASS", {"Polar_H10_x_HR.txt": HR_HEADER})
    stitch_31d.stitch_31d(captures, stitched)
    with open(os.path.join(stitched, "STITCH-VERDICT.json")) as fh:
        v = json.load(fh)
    assert v["status"] == "NOT_RUN"
    assert v["population"] == {"checked": 0, "eligible": 1, "excluded": 1}
    assert v["reason"] == "no night with a PASS solid-night verdict gave a data row, so nothing was stitched"


# ── one copy on the disk ─────────────────────────────────────────────────────────────────────────────

ECG = "Polar_H10_*_ECG.txt"
LINK_NIGHTS = ["2026-10-16", "2026-10-17"]


def _two_inputs(captures):
    _hr_nights(captures)
    for night in LINK_NIGHTS:
        with open(os.path.join(captures, night, "Polar_H10_X_ECG.txt"), "w", encoding="utf-8") as fh:
            fh.write(f"Phone timestamp;ecg [uV]\n{night}T23:00:00.000;5\n")


def _out(tool, pattern):
    return os.path.join(tool, pattern.replace("*", "STITCHED"))


def test_a_second_tool_links_a_shared_input_and_still_writes_its_own(tmp_path):
    """HR is shared and ECG is not. ECG comes AFTER the linked input, so a loop that stops at the link
    leaves it out."""
    captures, a, b = (str(tmp_path / n) for n in "cab")
    _two_inputs(captures)
    made = {}
    first = stitch_31d.stitch_tool(captures, a, (HR,), LINK_NIGHTS, (), made)
    second = stitch_31d.stitch_tool(captures, b, (HR, ECG), LINK_NIGHTS, (), made)
    assert os.path.samefile(_out(a, HR), _out(b, HR))
    assert second["inputs"][HR] == first["inputs"][HR]
    assert second == stitch_31d.stitch_tool(captures, str(tmp_path / "alone"), (HR, ECG), LINK_NIGHTS)
    assert _read(_out(b, HR)) == _read(_out(str(tmp_path / "alone"), HR))
    assert _read(_out(b, ECG)) == _read(_out(str(tmp_path / "alone"), ECG))
    assert sorted(os.listdir(b)) == sorted(["STITCH-KEY.json", *(os.path.basename(_out(b, p)) for p in (HR, ECG))])
    assert {p: v[1] for p, v in made.items()} == {HR: _out(a, HR), ECG: _out(b, ECG)}


def test_an_input_that_moved_between_two_tools_is_written_again(tmp_path):
    captures, a, b = (str(tmp_path / n) for n in "cab")
    _two_inputs(captures)
    made = {}
    stitch_31d.stitch_tool(captures, a, (HR,), LINK_NIGHTS, (), made)
    with open(os.path.join(captures, "2026-10-17", "Polar_H10_X_HR.txt"), "a", encoding="utf-8") as fh:
        fh.write("2026-10-17T23:10:10.000;92\n")
    stitch_31d.stitch_tool(captures, b, (HR,), LINK_NIGHTS, (), made)
    assert not os.path.samefile(_out(a, HR), _out(b, HR))
    assert _read(_out(b, HR)).endswith(";92\n") and not _read(_out(a, HR)).endswith(";92\n")
    assert made[HR][1] == _out(b, HR)  # the newer file is the one that a third tool links


def test_a_stored_tool_lends_its_outputs_and_a_second_name_of_one_file_leaves_no_tmp(tmp_path):
    """The second folder lost its key, and its output is already a link of the first. The rename between
    two names of one file does nothing, so the temporary name would stay."""
    captures, a, b = (str(tmp_path / n) for n in "cab")
    _two_inputs(captures)
    made = {}
    stitch_31d.stitch_tool(captures, a, (ECG, HR), LINK_NIGHTS, (), made)
    first = stitch_31d.stitch_tool(captures, b, (HR,), LINK_NIGHTS, (), made)
    os.remove(os.path.join(b, "STITCH-KEY.json"))
    again = {}
    stored = stitch_31d.stitch_tool(captures, a, (ECG, HR), LINK_NIGHTS, (), again)
    assert again == {p: (made[p][0], _out(a, p), stored["inputs"][p]) for p in (ECG, HR)}
    assert stitch_31d.stitch_tool(captures, b, (HR,), LINK_NIGHTS, (), again) == first
    assert os.path.samefile(_out(a, HR), _out(b, HR))
    assert sorted(os.listdir(b)) == sorted(["STITCH-KEY.json", os.path.basename(_out(b, HR))])


def test_a_disk_without_links_gets_a_second_copy(tmp_path, monkeypatch):
    captures, a, b = (str(tmp_path / n) for n in "cab")
    _two_inputs(captures)
    made = {}

    def refuse(*_a, **_kw):
        raise PermissionError("no links here")

    monkeypatch.setattr(stitch_31d.os, "link", refuse)
    first = stitch_31d.stitch_tool(captures, a, (HR,), LINK_NIGHTS, (), made)
    assert stitch_31d.stitch_tool(captures, b, (HR,), LINK_NIGHTS, (), made) == first
    assert not os.path.samefile(_out(a, HR), _out(b, HR))
    assert _read(_out(a, HR)) == _read(_out(b, HR))


def test_a_tmp_name_left_on_a_live_output_never_empties_it(tmp_path):
    """A run died between the link and the rename. The next run writes that input itself, and the file of
    the other tool must keep its bytes."""
    captures, a, b = (str(tmp_path / n) for n in "cab")
    _two_inputs(captures)
    stitch_31d.stitch_tool(captures, a, (HR,), LINK_NIGHTS)
    with open(_out(a, HR), "a", encoding="utf-8") as fh:
        fh.write("mark\n")
    held = _read(_out(a, HR))
    os.makedirs(b)
    os.link(_out(a, HR), _out(b, HR) + ".tmp")
    stitch_31d.stitch_tool(captures, b, (HR,), LINK_NIGHTS)
    assert _read(_out(a, HR)) == held
    assert not _read(_out(b, HR)).endswith("mark\n")


def test_the_six_tools_keep_one_copy_of_each_input(tmp_path, monkeypatch):
    captures, out = str(tmp_path / "c"), str(tmp_path / "s")
    _two_inputs(captures)
    monkeypatch.setattr(stitch_31d, "solid_nights", lambda *_a: LINK_NIGHTS)
    stitch_31d.stitch_31d(captures, out)
    names: dict = {}
    for tool, patterns in stitch_31d.TOOLS.items():
        for pattern in patterns:
            names.setdefault(pattern, []).append(_out(os.path.join(out, tool), pattern))
    assert max(len(paths) for paths in names.values()) > 1
    for paths in names.values():
        assert len({os.stat(p).st_ino for p in paths}) == 1


# ── read 20, S2 and S3 (board #23574, ruling #23579) ────────────────────────────────────────────────
@pytest.mark.parametrize("body", ["[1, 2]", '"PASS"', "7", "null"])
def test_a_night_record_that_is_no_object_is_absent_and_stops_nothing(tmp_path, body):
    captures = str(tmp_path / "c")
    _hr_nights(captures)
    bad = _make_night(captures, "2026-10-19", None, {"SOLID-VERDICT.json": body, "LOSS-AUDIT.json": body})
    assert stitch_31d._verdict_status(bad) is None
    assert stitch_31d.collect_sidecars(bad) == {"clock_notes": {}, "wear": {}}
    assert "2026-10-19" not in stitch_31d.solid_nights(captures)


class _Full:
    """An output on a disk that fills: the write after `room` writes raises, as a flush does with ENOSPC."""

    def __init__(self, fh, room):
        self.fh, self.room = fh, room

    def __enter__(self):
        return self

    def __exit__(self, *a):
        self.fh.close()

    def write(self, text):
        self.room -= 1
        if self.room < 0:
            raise OSError(28, "No space left on device")
        return self.fh.write(text)

    def __getattr__(self, name):
        return getattr(self.fh, name)


def _full_disk(monkeypatch, name, room):
    real = open

    def fake(path, mode="r", *a, **kw):
        fh = real(path, mode, *a, **kw)
        return _Full(fh, room) if mode == "w" and os.path.basename(str(path)).startswith(name) else fh

    monkeypatch.setattr(stitch_31d, "open", fake, raising=False)


@pytest.mark.parametrize("room", [0, 1, 2])
def test_a_FULL_DISK_ends_the_stitch_and_the_old_output_stays(tmp_path, monkeypatch, room):
    """It read as a bad source file: a gap in the output, and a key that kept the gap for good."""
    captures, tool = str(tmp_path / "c"), str(tmp_path / "t")
    nights = LINK_NIGHTS
    _two_inputs(captures)
    stitch_31d.stitch_tool(captures, tool, (HR, ECG), nights)
    old = _read(_out(tool, ECG))
    _make_night(captures, nights[-1], "PASS", {"Polar_H10_X_ECG.txt": "Phone timestamp;ecg [uV]\n2026-10-17T1;9\n"})
    with monkeypatch.context() as m:
        _full_disk(m, "Polar_H10_STITCHED_ECG", room)
        with pytest.raises(OSError, match="No space left"):
            stitch_31d.stitch_tool(captures, tool, (HR, ECG), nights)
    assert _read(_out(tool, ECG)) == old
    assert not [n for n in os.listdir(tool) if n.endswith(".tmp")], "a partial file keeps a full disk full"
    assert not os.path.exists(os.path.join(tool, stitch_31d.KEY_NAME)), "the outputs come from two runs"
    entry = stitch_31d.stitch_tool(captures, tool, (HR, ECG), nights)["inputs"][ECG]
    assert entry["gaps"] == [] and entry["lost"] == []


def test_an_unreadable_file_leaves_no_key_and_the_next_run_reads_it(tmp_path, monkeypatch, caplog):
    captures, tool = str(tmp_path / "c"), str(tmp_path / "t")
    _hr_nights(captures)
    nights = stitch_31d.solid_nights(captures)
    real = open

    def fails(path, *a, **kw):
        if nights[1] in str(path):
            raise OSError(5, "Input/output error")
        return real(path, *a, **kw)

    with monkeypatch.context() as m, caplog.at_level("WARNING"):
        m.setattr(stitch_31d, "open", fails, raising=False)
        entry = stitch_31d.stitch_tool(captures, tool, (HR,), nights)["inputs"][HR]
    name = entry["lost"][0]["file"]
    assert entry["lost"] == [{"night": nights[1], "file": name, "reason": "unreadable"}] and entry["gaps"] == [
        nights[1]
    ]
    assert not os.path.exists(os.path.join(tool, stitch_31d.KEY_NAME))
    [record] = caplog.records
    assert record.getMessage() == (
        f"stitch: {tool} holds no key, so the next run reads all nights again — unreadable: ['{name}']"
    )
    caplog.clear()
    assert stitch_31d.stitch_tool(captures, tool, (HR,), nights)["inputs"][HR]["lost"] == []
    assert os.path.exists(os.path.join(tool, stitch_31d.KEY_NAME)) and not caplog.records


def test_a_file_that_is_lost_for_its_CONTENT_keeps_the_key(tmp_path):
    """An empty file does not change without a new time or size, so the key still answers for it."""
    captures, tool = str(tmp_path / "c"), str(tmp_path / "t")
    _hr_nights(captures)
    _make_night(captures, "2026-10-19", "PASS", {"Polar_H10_X_HR.txt": ""})
    nights = stitch_31d.solid_nights(captures)
    assert stitch_31d.stitch_tool(captures, tool, (HR,), nights)["inputs"][HR]["lost"][0]["reason"] == "empty"
    assert os.path.exists(os.path.join(tool, stitch_31d.KEY_NAME))


def test_a_read_error_in_the_HEADER_is_the_source(tmp_path):
    class Bad:
        def readline(self):
            raise OSError(5, "Input/output error")

    with pytest.raises(stitch_31d._LostFile, match="^unreadable$"):
        stitch_31d._read_header(Bad())


def test_a_read_error_in_the_ROWS_is_the_source():
    def bad():
        yield "row 1\n"
        raise OSError(5, "Input/output error")

    rows = stitch_31d._rows(bad())
    assert next(rows) == "row 1\n"
    with pytest.raises(stitch_31d._LostFile, match="^unreadable$"):
        next(rows)


@pytest.mark.parametrize("head", ["device;event", "event;skew_sec", ""])
def test_a_clock_file_that_does_not_name_both_columns_gives_no_note(tmp_path, head):
    night = _make_night(str(tmp_path), "2026-10-16", "PASS", {"CLOCKSYNC.csv": head + "\nH10;0.5\n"})
    assert stitch_31d.collect_sidecars(night)["clock_notes"] == {}


# ── read 20, S1 (board #23574, ruling #23579): a skew is a note, with its event ─────────────────────
def _clock_night(tmp_path, *rows):
    head = "Phone timestamp;device;address;event;skew_sec;detail\n"
    return _make_night(str(tmp_path), "2026-10-16", "PASS", {"CLOCKSYNC.csv": head + "".join(r + "\n" for r in rows)})


@pytest.mark.parametrize("event", ["resynced", "resync-failed", "uncorrectable"])
def test_a_clock_note_names_the_event_of_its_skew(tmp_path, event):
    night = _clock_night(tmp_path, f"t;H10;a;{event};3600.000;why")
    assert stitch_31d.collect_sidecars(night)["clock_notes"] == {"H10": {"event": event, "skew_sec": 3600.0}}


def test_the_last_row_with_a_skew_is_the_note_and_a_row_without_one_changes_nothing(tmp_path):
    night = _clock_night(
        tmp_path, "t;H10;a;resynced;3600.000;", "t;H10;a;uncorrectable;7200.000;", "t;H10;a;synced;;attempt 1"
    )
    assert stitch_31d.collect_sidecars(night)["clock_notes"] == {"H10": {"event": "uncorrectable", "skew_sec": 7200.0}}


def test_an_unreadable_clock_is_a_note_with_no_number(tmp_path):
    night = _clock_night(tmp_path, "t;H10;a;resynced;1.500;", "t;H10;a;unreadable;1e11;one read past the bound")
    assert stitch_31d.collect_sidecars(night)["clock_notes"] == {"H10": {"event": "unreadable", "skew_sec": None}}


@pytest.mark.parametrize("skew", ["nan", "inf", "-inf"])
def test_a_skew_that_is_not_finite_is_absent(tmp_path, skew):
    """JSON has no such number, so the runner could not read the sidecar of ANY night."""
    night = _clock_night(tmp_path, "t;H10;a;resynced;1.500;", f"t;H10;a;resynced;{skew};")
    assert stitch_31d.collect_sidecars(night)["clock_notes"] == {"H10": {"event": "resynced", "skew_sec": 1.5}}


# ── when a stitch is due (Tern #23726, read 29 P1 and P2) ───────────────────────────────────────────────


def _due_tree(tmp_path, nights=("2026-10-16",)):
    captures = tmp_path / "captures"
    captures.mkdir(exist_ok=True)
    for n in nights:
        (captures / n).mkdir()
        (captures / n / stitch_31d.VERDICT_NAME).write_text(json.dumps({"status": "PASS"}))
    return str(captures), str(tmp_path / "stitched")


def _tried(stitched, at):
    os.makedirs(stitched, exist_ok=True)
    p = os.path.join(stitched, stitch_31d.TRIED_NAME)
    open(p, "w").close()
    os.utime(p, (at, at))


def test_a_stitch_is_due_until_one_run_ENDS_over_the_nights_on_disk(tmp_path):
    captures, stitched = _due_tree(tmp_path)
    assert stitch_31d.stitch_due(captures, stitched, 0.0) is True, "a solid night and no output"
    stitch_31d.stitch_31d(captures, stitched)
    assert stitch_31d.stitch_due(captures, stitched, 0.0) is False, "the outputs are current"
    assert stitch_31d.stitch_due(captures, stitched, 0.0, True) is True, "a night was composed again"
    os.remove(os.path.join(captures, "2026-10-16", stitch_31d.VERDICT_NAME))
    assert stitch_31d.stitch_due(captures, stitched, 0.0) is True, "the set of nights is a different one"


def test_nothing_stitched_and_no_solid_night_is_not_due_until_there_is_an_output_tree(tmp_path):
    captures, stitched = _due_tree(tmp_path, ())
    assert stitch_31d.stitch_due(captures, stitched, 0.0) is False
    os.makedirs(stitched)
    assert stitch_31d.stitch_due(captures, stitched, 0.0) is True, "old files must not stay as if current"


def test_a_failed_try_holds_the_next_one_for_SIX_HOURS(tmp_path):
    assert stitch_31d.RETRY_S == 21600.0
    captures, stitched = _due_tree(tmp_path)
    _tried(stitched, 1_000_000)
    for age, want in ((0, False), (21599, False), (21600, True), (-1, True)):
        assert stitch_31d.stitch_due(captures, stitched, 1_000_000.0 + age, True) is want, age


def test_a_record_of_the_last_run_that_does_not_read_is_no_record(tmp_path):
    captures, stitched = _due_tree(tmp_path)
    stitch_31d.stitch_31d(captures, stitched)
    manifest = os.path.join(stitched, next(iter(stitch_31d.TOOLS)), stitch_31d.MANIFEST_NAME)
    for text in ("{", "[]", "{}"):
        with open(manifest, "w") as fh:
            fh.write(text)
        assert stitch_31d._nights_stitched(stitched) is None, text
    os.remove(manifest)
    assert stitch_31d._nights_stitched(stitched) is None


def test_a_run_that_did_not_END_is_no_record_with_its_list_of_nights_in_place(tmp_path):
    """`stitch_31d` removes its verdict first, so a run that a restart ended leaves the old list and no verdict."""
    captures, stitched = _due_tree(tmp_path)
    stitch_31d.stitch_31d(captures, stitched)
    assert stitch_31d._nights_stitched(stitched) == ["2026-10-16"]
    os.remove(os.path.join(stitched, stitch_31d.VERDICT_OUT_NAME))
    assert stitch_31d._nights_stitched(stitched) is None


def test_the_record_of_the_last_run_is_read_as_UTF_8_on_each_host(tmp_path, monkeypatch):
    captures, stitched = _due_tree(tmp_path)
    stitch_31d.stitch_31d(captures, stitched)
    real, seen = open, []
    monkeypatch.setattr("builtins.open", lambda *a, **k: seen.append(k.get("encoding")) or real(*a, **k))
    nights = stitch_31d._nights_stitched(stitched)
    monkeypatch.undo()
    assert (nights, seen) == (["2026-10-16"], ["utf-8"])


def test_the_try_is_recorded_BEFORE_the_work_and_again_at_each_try(tmp_path, monkeypatch):
    captures, stitched = _due_tree(tmp_path)
    _tried(stitched, 1_000_000)

    def stop(*_a):
        raise OSError("disk full")

    monkeypatch.setattr(stitch_31d, "stitch_tool", stop)
    with pytest.raises(OSError):
        stitch_31d.stitch_31d(captures, stitched)
    assert os.path.getmtime(os.path.join(stitched, stitch_31d.TRIED_NAME)) > 1_000_000
