# tepna-capture — tests/test_webmon_probe_night.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""`/api/probe-night` — the operator's declaration, GET and POST.

SOLID-NIGHT-COWEAR-AND-PROBE-2026-10-13 §2, on the owner's words: *possibly with manual button to turn
night to probe on/off*. The button on `monitor.html` reaches the night folder through here, and the
SOLID-NIGHT judge reads the marker it writes on the next QC pass.

The endpoint WRITES into the captures tree, so the path it builds is built from an entry of
`os.listdir`, never from the request string — a traversal must not reach a path outside that tree, and
a guard that only inspects the string proves nothing about what `os.path.join` then produces."""

import json
import os
import threading

import probe_night as pn
import webmon
from tests.test_webmon_api import _mk, _serve, stamp_dir_order

AT = "2026-10-13T18:36:15"
ARMED = f"{AT} vigil tepna-capture[854652]: INFO heap probe: ARMED (tracemalloc)"


def _night(tmp_path, night="2026-10-13"):
    d = tmp_path / "captures" / night
    d.mkdir(parents=True)
    (d / f"Polar_H10_02849638_{night.replace('-', '')}220000_ECG.txt").write_text(
        "Phone timestamp;x\n2026-10-13T22:00:00.000;1\n"
    )
    return d


def _get(app, query=""):
    async def go(c):
        r = await c.get("/api/probe-night" + query)
        return r.status, await r.json()

    return _serve(app, go)


def _post(app, body):
    async def go(c):
        r = await c.post("/api/probe-night", json=body)
        return r.status, await r.json()

    return _serve(app, go)


def test_an_undeclared_night_reports_both_nulls_and_no_error(tmp_path):
    """🔴 §∅ ACROSS THE WIRE. `marker_on: null` is *nobody pressed the button for this night* and
    `journal_armed: null` is *no audit has read the journal* — the chip draws each as a sentence, and a
    `false` in either field would tell an operator the box had been checked when nothing had looked."""
    _night(tmp_path)
    status, j = _get(_mk(tmp_path)[0])
    assert status == 200
    assert j == {
        "night": "2026-10-13",
        "on": False,
        "source": None,
        "at": None,
        "reason": None,
        "marker_on": None,
        "journal_armed": None,
        "error": None,
    }


def _wrote_at(night_dir, when):
    """Stamp the night's capture FILE, which is what `newest_night` reads."""
    os.utime(str(night_dir / os.listdir(str(night_dir))[0]), (when, when))


def test_the_endpoint_defaults_to_the_folder_being_written(tmp_path):
    """No `night` named: the operator is marking tonight, and tonight is the folder with the newest
    ACTIVITY — never the newest NAME, because after midnight the writers stay in their session's
    start-date folder while only the sidecars move.

    BOTH directions, because the claim is that these two timestamps DECIDE the answer. Until
    2026-10-22 the chooser stat()ed the night DIRECTORY, whose mtime records entry creation and never
    an append, so no value of these file mtimes could change what it returned. The assertion rode on
    `mkdir` order alone, and it reded `test (py3.13)` on #3872 with `'2026-10-11' == '2026-10-12'`
    against a diff touching no file under `capture-host/`."""
    old = _night(tmp_path, "2026-10-11")
    new = _night(tmp_path, "2026-10-12")
    _wrote_at(new, 1_800_000_000)
    _wrote_at(old, 1_700_000_000)
    assert _get(_mk(tmp_path)[0])[1]["night"] == "2026-10-12"
    _wrote_at(old, 1_900_000_000)
    assert _get(_mk(tmp_path)[0])[1]["night"] == "2026-10-11", "the newest WRITE wins, not the newest name"


def test_the_midnight_decoy_holding_only_sidecars_is_not_the_folder_being_written(tmp_path):
    """The incident the chooser exists for. At 00:00 the box creates tomorrow's folder and writes
    LINK/CLOCK sidecars into it, while every sensor keeps appending to the session's START-date folder.
    The decoy is lexically newer AND the only folder whose directory mtime just moved, so a name read
    and a folder-mtime read both land on the folder holding no data at all. QC reported nine streams
    absent against 942 MB of healthy tri-device recording on 2026-07-28 for this."""
    sess = _night(tmp_path, "2026-10-11")
    decoy = tmp_path / "captures" / "2026-10-12"
    decoy.mkdir()
    (decoy / "vigil_box_0_20261012000000_LINK.txt").write_text("at;event\n")
    (decoy / "vigil_box_0_20261012000000_CLOCK.txt").write_text("at;ppm\n")
    sess_dir_mtime, decoy_dir_mtime = stamp_dir_order(sess, decoy)
    assert _get(_mk(tmp_path)[0])[1]["night"] == "2026-10-11"
    # The control: the decoy WOULD win a directory-mtime read, so the assertion above is about the
    # rule and not about the fixture happening to be ordered conveniently. The two folders are built
    # back to back and can share one tick, so the helper stamps the order instead of asserting it.
    assert decoy_dir_mtime > sess_dir_mtime


def _file(tmp_path, folder, stamp, when, tag="ECG"):
    d = tmp_path / "captures" / folder
    d.mkdir(parents=True, exist_ok=True)
    f = d / f"Polar_H10_02849638_{stamp}_{tag}.txt"
    f.write_text("x\n")
    os.utime(f, (when, when))
    return d


def _marked(tmp_path):
    status, j = _post(_mk(tmp_path)[0], {"on": True})
    folders = sorted(p.parent.name for p in (tmp_path / "captures").glob(f"*/{pn.MARKER_NAME}"))
    return status, folders, j.get("error")


def test_a_session_that_starts_after_MIDNIGHT_marks_the_night_of_the_evening_before(tmp_path):
    """Its file is in the folder of the new date, and the judge counts it in the night before. A mark in the new
    folder left this night to the judge and declared the next one."""
    _file(tmp_path, "2026-10-12", "20261012220000", 1_700_000_000)
    _file(tmp_path, "2026-10-13", "20261013003000", 1_800_000_000)
    assert _marked(tmp_path) == (200, ["2026-10-12"], None)


def test_the_NEWEST_file_of_the_folder_decides_between_the_two_evenings(tmp_path):
    """One folder holds a session from 00:30 and one from the next evening, and noon divides them."""
    _file(tmp_path, "2026-10-12", "20261012220000", 1_700_000_000)
    _file(tmp_path, "2026-10-13", "20261013003000", 1_800_000_000)
    _file(tmp_path, "2026-10-13", "20261013115959", 1_800_000_100)
    assert _get(_mk(tmp_path)[0])[1]["night"] == "2026-10-12"
    _file(tmp_path, "2026-10-13", "20261013120000", 1_800_000_200)
    assert _get(_mk(tmp_path)[0])[1]["night"] == "2026-10-13"


def test_a_WRITE_between_the_two_reads_keeps_the_night_that_is_being_written(tmp_path, monkeypatch):
    """Capture appends while the page asks. With the evening read first, one write before the second read made
    the folder's newest time newer, and the mark went to the evening before."""
    d = _file(tmp_path, "2026-10-13", "20261013220000", 1_800_000_000)
    real, reads = webmon._nightqc.newest_data_mtime, []

    def read_then_write(night_dir, keep=None):
        got = real(night_dir, keep=keep)
        reads.append(got)
        for f in d.iterdir():
            os.utime(f, (1_800_000_000 + len(reads),) * 2)
        return got

    monkeypatch.setattr(webmon._nightqc, "newest_data_mtime", read_then_write)
    monkeypatch.setattr(webmon, "newest_night", lambda captures: d.name)
    assert webmon.written_night(str(d.parent)) == "2026-10-13"
    assert reads == [1_800_000_000, 1_800_000_001], "the file moved between the two reads"


def test_a_folder_whose_files_go_away_before_the_read_keeps_its_own_night(tmp_path, monkeypatch):
    monkeypatch.setattr(webmon, "newest_night", lambda captures: "2026-10-13")
    assert webmon.written_night(str(tmp_path)) == "2026-10-13"


def test_a_session_after_midnight_with_no_folder_for_its_evening_marks_NOTHING(tmp_path):
    _file(tmp_path, "2026-10-13", "20261013003000", 1_800_000_000)
    assert _marked(tmp_path) == (404, [], "no night folder to mark")


def test_a_newest_file_with_no_start_stamp_keeps_the_night_of_its_folder(tmp_path):
    _file(tmp_path, "2026-10-12", "20261012220000", 1_700_000_000)
    _file(tmp_path, "2026-10-13", "nostamp", 1_800_000_000)
    assert _marked(tmp_path) == (200, ["2026-10-13"], None)


def test_a_folder_that_is_not_a_night_is_not_marked_when_it_holds_the_newest_data(tmp_path):
    for folder in ("stored", "2026-13-45"):
        _file(tmp_path, folder, "20261013220000", 1_800_000_000)
        assert _marked(tmp_path) == (404, [], "no night folder to mark"), folder


def test_a_marker_that_does_not_open_is_an_error_and_stays_as_it_is(tmp_path, monkeypatch):
    d = _night(tmp_path)
    (d / pn.MARKER_NAME).mkdir()  # a read of a folder raises an OSError that is not "no such file"
    status, j = _post(_mk(tmp_path)[0], {"on": True})
    assert status == 500 and j["error"].startswith("IsADirectoryError")
    assert (d / pn.MARKER_NAME).is_dir()


def test_a_tree_whose_folders_hold_no_capture_file_is_no_night(tmp_path):
    """§∅. A sidecar is the box talking about itself, so a tree of sidecar-only folders holds no
    session and the answer is the absence — never the newest folder as a stand-in for one."""
    for name in ("2026-10-11", "2026-10-12"):
        d = tmp_path / "captures" / name
        d.mkdir(parents=True)
        (d / f"vigil_box_0_{name.replace('-', '')}000000_LINK.txt").write_text("at;event\n")
    status, j = _get(_mk(tmp_path)[0])
    assert status == 200 and j["night"] is None and j["error"] == "no night folder"


def test_an_equal_newest_write_resolves_by_name_whatever_order_the_tree_lists(tmp_path, monkeypatch):
    """A tie-break that is not stated is the runner's `os.listdir` order: `max` keeps the FIRST maximal
    element, which passes on a box enumerating one way and reds on a runner enumerating the other. The
    tie-break is the NAME, and this test forces both enumeration orders to prove it."""
    stamps = []
    for name in ("2026-10-11", "2026-10-12"):
        d = _night(tmp_path, name)
        _wrote_at(d, 1_800_000_000)
        stamps.append(os.path.getmtime(str(d / os.listdir(str(d))[0])))
    # The control: a tie-break test over two DIFFERENT newest writes tests nothing.
    assert stamps[0] == stamps[1], stamps
    real = os.listdir
    for reverse in (False, True):
        monkeypatch.setattr(os, "listdir", lambda p, _r=reverse: sorted(real(p), reverse=_r))
        assert _get(_mk(tmp_path)[0])[1]["night"] == "2026-10-12", reverse


def test_a_named_night_is_read_and_an_unknown_one_is_an_error_not_a_guess(tmp_path):
    _night(tmp_path, "2026-10-11")
    _night(tmp_path, "2026-10-12")
    assert _get(_mk(tmp_path)[0], "?night=2026-10-11")[1]["night"] == "2026-10-11"
    status, j = _get(_mk(tmp_path)[0], "?night=2026-09-01")
    assert status == 200 and j["night"] is None and j["error"] == "no night folder"
    assert j["on"] is False and j["marker_on"] is None


def test_a_traversal_is_refused_rather_than_resolved(tmp_path):
    """The POST writes a file at this path, so the name is checked on the way in — not sanitised."""
    _night(tmp_path)
    for bad in ("?night=../..", "?night=2026-10-13/sub", "?night=..%2Fetc"):
        assert _get(_mk(tmp_path)[0], bad)[1]["error"] == "no night folder", bad
    assert _post(_mk(tmp_path)[0], {"on": True, "night": "../.."}) == (
        404,
        {"ok": False, "error": "no night folder to mark"},
    )


def test_the_post_marks_the_night_and_the_judge_can_read_it(tmp_path):
    """The round trip that is the feature: a press, a marker in the night folder, and a declaration the
    verdict side resolves without asking the API anything."""
    d = _night(tmp_path)
    status, j = _post(_mk(tmp_path)[0], {"on": True})
    assert status == 200 and j["ok"] is True
    assert j["probe_night"]["on"] is True and j["probe_night"]["source"] == "monitor"
    assert j["probe_night"]["marker_on"] is True and j["probe_night"]["night"] == "2026-10-13"
    assert "the judge reads this on the next QC pass" in j["note"]
    marker = json.loads((d / pn.MARKER_NAME).read_text())
    assert marker["on"] is True and marker["by"] == "monitor" and marker["at"]
    assert pn.declaration(str(d))["on"] is True


def test_the_post_withdraws_a_declaration_by_REWRITING_the_marker(tmp_path):
    """⚠️ Off never deletes. The withdrawal is a statement about the night too, and the history is what
    keeps both statements beside the captured bytes."""
    d = _night(tmp_path)
    _post(_mk(tmp_path)[0], {"on": True})
    status, j = _post(_mk(tmp_path)[0], {"on": False})
    assert status == 200 and j["probe_night"]["on"] is False and j["probe_night"]["marker_on"] is False
    assert (d / pn.MARKER_NAME).exists()
    assert json.loads((d / pn.MARKER_NAME).read_text())["history"][-1]["on"] is True
    assert pn.declaration(str(d)) is None


def test_a_journal_armed_night_stays_declared_whatever_the_button_says(tmp_path):
    """🔴 THE CASE THE RESPONSE BLOCK EXISTS FOR. The daemon armed the heap probe, so the night is
    declared; the button can only move the toggle, and the response shows which source decided so the
    button never reads as though it had won."""
    d = _night(tmp_path)
    (d / "LOSS-AUDIT.json").write_text(json.dumps({"devices": {}, "probe_armed": [{"at": AT, "line": ARMED}]}))
    status, j = _post(_mk(tmp_path)[0], {"on": False})
    assert status == 200
    assert j["probe_night"]["on"] is True and j["probe_night"]["source"] == "journal"
    assert j["probe_night"]["marker_on"] is False and j["probe_night"]["journal_armed"] is True
    assert "a journal-armed probe stays declared" in j["note"]


def test_an_audit_read_with_no_probe_is_not_an_unread_journal(tmp_path):
    d = _night(tmp_path)
    (d / "LOSS-AUDIT.json").write_text(json.dumps({"devices": {}, "probe_armed": []}))
    assert _get(_mk(tmp_path)[0])[1]["journal_armed"] is False
    (d / "LOSS-AUDIT.json").write_text("{broken")
    assert _get(_mk(tmp_path)[0])[1]["journal_armed"] is None, "an unreadable audit read nothing"


def test_on_must_be_a_boolean_and_nothing_else(tmp_path):
    """A declaration is a yes or a no. `"true"`, `1` and an absent key are each a malformed request,
    refused rather than coerced — `bool("false")` is `True`."""
    _night(tmp_path)
    for bad in ({}, {"on": "true"}, {"on": 1}, {"on": None}, {"on": "false"}):
        status, j = _post(_mk(tmp_path)[0], bad)
        assert (status, j) == (400, {"ok": False, "error": "on must be true or false"}), bad


def test_a_body_that_is_not_an_object_is_refused_by_the_shared_gate(tmp_path):
    _night(tmp_path)

    async def go(c):
        r = await c.post("/api/probe-night", data="not json")
        return r.status, await r.json()

    status, j = _serve(_mk(tmp_path)[0], go)
    assert status == 400 and j["ok"] is False


def test_a_write_that_fails_is_a_500_that_names_the_error(tmp_path, monkeypatch):
    """A read-only captures tree must not read as a successful declaration."""
    _night(tmp_path)
    monkeypatch.setattr(pn, "write_marker", lambda *a, **k: (_ for _ in ()).throw(OSError("read-only file system")))
    status, j = _post(_mk(tmp_path)[0], {"on": True})
    assert status == 500 and j["ok"] is False
    assert "OSError" in j["error"] and "read-only file system" in j["error"]


def test_an_unlistable_captures_tree_is_no_night_rather_than_a_crash(tmp_path):
    """`newest_night` answers `""` when the tree cannot be listed — the box before its first capture."""
    status, j = _get(_mk(tmp_path)[0])
    assert status == 200 and j["night"] is None and j["error"] == "no night folder"


def test_A_NEIGHBOUR_OF_THE_NIGHTS_IS_NOT_MARKABLE_BY_ITS_OWN_NAME(tmp_path):
    """`cpap`, `stored` and `sniffer` sit in the captures tree beside the night folders, and the newest
    of them by mtime can be any of those. A write may land only in a folder whose name IS a night."""
    _night(tmp_path)
    (tmp_path / "captures" / "stored").mkdir()
    status, j = _get(_mk(tmp_path)[0], "?night=stored")
    assert status == 200 and j["night"] is None and j["error"] == "no night folder"
    assert _post(_mk(tmp_path)[0], {"on": True, "night": "stored"})[1] == {
        "ok": False,
        "error": "no night folder to mark",
    }
    assert not (tmp_path / "captures" / "stored" / pn.MARKER_NAME).exists()


def test_A_CAPTURES_TREE_WITH_NO_NIGHT_FOLDER_IN_IT_IS_NO_NIGHT(tmp_path):
    """Two shapes that are not a night, and one answer for both: the tree lists, and nothing in it is a
    night folder. The second shape is a FILE whose name reads like a night — the name check passes it
    and the folder check refuses it, which is why both checks stay."""
    cap = tmp_path / "captures"
    cap.mkdir()
    (cap / "status.json").write_text("{}")
    status, j = _get(_mk(tmp_path)[0])
    assert status == 200 and j["night"] is None and j["error"] == "no night folder"

    (cap / "2026-10-13").write_text("not a folder")
    status, j = _get(_mk(tmp_path)[0], "?night=2026-10-13")
    assert status == 200 and j["night"] is None and j["error"] == "no night folder"


def test_the_post_lists_the_captures_directory_off_the_event_loop(tmp_path, monkeypatch):
    _night(tmp_path)
    on_loop, real = [], webmon.os.listdir

    def listing(path="."):
        if str(path).endswith("captures"):
            on_loop.append(threading.current_thread() is threading.main_thread())
        return real(path)

    monkeypatch.setattr(webmon.os, "listdir", listing)
    assert _post(_mk(tmp_path)[0], {"on": True})[0] == 200
    assert on_loop and not any(on_loop)
