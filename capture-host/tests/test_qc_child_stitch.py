# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""Tests for the 31-day stitch in qc_child.audit_and_compose.

CONTRACT: at most one stitch for each batch, when `stitch_31d.stitch_due` says that the outputs are not those
of the solid nights on disk. Its row names no night. A failure is a value, never a raise: the verdicts stand.
"""

import json
import os
from unittest import mock

import qc_child
import stitch_31d

NIGHT = "2026-10-16"


def _job(tmp_path, night=NIGHT):
    d = tmp_path / "captures" / night
    d.mkdir(parents=True)
    (d / "LOSS-AUDIT.json").write_text(json.dumps({"night": night}))
    return {"dir": str(d), "night": night, "audit": False, "why": "test"}


def _run(jobs, status="PASS", **kw):
    """One batch with the verdict of each night made up; the verdict file is written as the real one is."""

    def write_night(nd, *_a, **_k):
        word = status if isinstance(status, str) else status[os.path.basename(nd)]
        with open(os.path.join(nd, stitch_31d.VERDICT_NAME), "w") as fh:
            json.dump({"status": word}, fh)
        return {"status": word, "reason": None}, {"statement": "s", "solid": 1, "exit": False}

    with (
        mock.patch("qc_child.solid_night.write_night", side_effect=write_night),
        mock.patch("qc_child.compose_due", return_value=True),
    ):
        return qc_child.audit_and_compose(jobs, devices=[], nights=[], active=set(), commit=None, **kw)


def test_a_PASS_stitches_once_into_the_tree_of_that_root(tmp_path):
    """The call site held `/srv/tepna/stitched` as a literal, so a box with any other root stitched into one
    tree while webmon served another."""
    jobs = [_job(tmp_path, "2026-10-16"), _job(tmp_path, "2026-10-17")]
    with mock.patch("qc_child.stitch_31d.stitch_31d", return_value={"b": 1, "a": 2}) as m:
        out = _run(jobs)
    m.assert_called_once_with(str(tmp_path / "captures"), str(tmp_path / "stitched"))
    assert [r.get("night") for r in out] == ["2026-10-16", "2026-10-17", None], "the verdicts, then one stitch"
    assert out[-1] == {"stitch": {"ok": True, "tools": ["a", "b"]}}


def test_a_PASS_stitches_again_when_the_set_of_nights_is_the_same(tmp_path):
    """The night can have new files under the same date, and only the batch knows that it was composed again."""
    job = _job(tmp_path)
    assert _run([job])[-1]["stitch"]["ok"] is True
    assert _run([job])[-1]["stitch"]["ok"] is True


def test_a_PASS_that_is_not_the_last_of_the_batch_counts_as_well(tmp_path):
    jobs = [_job(tmp_path, "2026-10-16"), _job(tmp_path, "2026-10-17")]
    words = {"2026-10-16": "PASS", "2026-10-17": "FAIL"}
    assert _run(jobs, words)[-1]["stitch"]["ok"] is True
    assert _run(jobs, words)[-1]["stitch"]["ok"] is True, "the same set of nights, and one was composed again"


def test_the_captures_dir_of_the_parent_wins_over_the_one_of_the_first_job(tmp_path):
    with (
        mock.patch("qc_child.stitch_31d.stitch_due", return_value=True) as due,
        mock.patch("qc_child.stitch_31d.stitch_31d", return_value={}) as m,
    ):
        _run([_job(tmp_path)], captures_dir="/box/captures", stitched_dir=str(tmp_path / "s"))
    assert due.call_args.args[:2] == ("/box/captures", str(tmp_path / "s"))
    m.assert_called_once_with("/box/captures", str(tmp_path / "s"))


def test_the_stitch_question_says_if_this_batch_composed_a_PASS(tmp_path):
    with mock.patch("qc_child.stitch_31d.stitch_due", return_value=False) as due:
        _run([], captures_dir=str(tmp_path))
        _run([_job(tmp_path)])
    assert [c.args[3] for c in due.call_args_list] == [False, True]


def test_no_PASS_and_nothing_stitched_before_is_no_row(tmp_path):
    for i, status in enumerate(("FAIL", "UNKNOWN", "NOT_APPLICABLE")):
        out = _run([_job(tmp_path / str(i))], status)
        assert [r.get("night") for r in out] == [NIGHT] and "stitch" not in out[0], out
        assert not (tmp_path / str(i) / "stitched").exists()


def test_a_night_that_LOST_its_PASS_leaves_the_stitched_files(tmp_path):
    """🔴 Read 29 P2. Nothing stitched on a FAIL, so the rows of that night stayed in the outputs. With no PASS
    night left the outputs are empty and the verdict says NOT_RUN, not the old files as if they were current."""
    job = _job(tmp_path)
    ecg = tmp_path / "captures" / NIGHT / "Polar_H10_02849638_20261016230000_ECG.txt"
    ecg.write_text("Phone timestamp;ecg [uV]\n2026-10-16T23:00:00.000;12\n")
    stitched = tmp_path / "stitched"

    def rows():
        return [ln for p in stitched.rglob("*ECG*") for ln in p.read_text().splitlines() if ln.endswith(";12")]

    _run([job])
    assert rows(), "the plant: the night is in the outputs"
    out = _run([job], "FAIL")
    assert out[-1]["stitch"]["ok"] is True and rows() == [], out
    assert json.loads((stitched / stitch_31d.VERDICT_OUT_NAME).read_text())["status"] == "NOT_RUN"
    assert "stitch" not in _run([job], "FAIL")[-1], "and the empty outputs are current"


def test_a_stitch_that_FAILS_is_a_value_and_the_next_poll_with_no_job_tries_it(tmp_path):
    job = _job(tmp_path)
    captures, stitched = str(tmp_path / "captures"), tmp_path / "stitched"
    with mock.patch("qc_child.stitch_31d.stitch_tool", side_effect=OSError("disk full")):
        out = _run([job])
    assert out[0]["solid"]["status"] == "PASS"
    assert out[-1] == {"stitch": {"ok": False, "error": "OSError: disk full"}}
    assert _run([], captures_dir=captures) == [], "held: the last try is a moment ago"
    tried = stitched / stitch_31d.TRIED_NAME
    old = tried.stat().st_mtime - stitch_31d.RETRY_S
    os.utime(tried, (old, old))
    assert _run([], captures_dir=captures)[-1]["stitch"]["ok"] is True
    assert _run([], captures_dir=captures) == [], "and then the outputs are current"


def test_no_job_and_no_captures_dir_is_an_empty_batch():
    assert _run([]) == []


def test_the_stitch_writes_WHERE_THE_PARENT_SAID_and_not_under_the_nights_own_root(tmp_path):
    """🔴 THE CHILD TAKES PATHS, NEVER A CONFIG FILE. `qc.stitch_dir` is read in the daemon and the
    resolved path arrives here as an argument, which is the one promise this module makes about itself."""
    elsewhere = str(tmp_path / "other-volume" / "derived")
    with mock.patch("qc_child.stitch_31d.stitch_31d", return_value={}) as m:
        out = _run([_job(tmp_path)], stitched_dir=elsewhere)
    m.assert_called_once_with(str(tmp_path / "captures"), elsewhere)
    assert out[-1]["stitch"] == {"ok": True, "tools": []}
    assert not (tmp_path / "stitched").exists(), "the default tree must stay untouched"
