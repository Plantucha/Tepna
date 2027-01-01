# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""`/api/archive-nights`: the size, the copy mark and the seal check of each night. Made-up nights only."""

import datetime as dt
import json
import os

import pytest

import archive_nights as an
import capture
import nightarchive
from tests.test_webmon_api import _mk, _serve

N1, N2 = "2026-03-01", "2026-03-02"
MOUNT = {"archive": {"enabled": True, "dest": "/made-up/copy"}}
REMOTE = {"protocol": "rsync", "host": "copy.example", "user": "nobody", "share": "/made-up/nights"}
T0 = 1_700_000_000
T0_ISO = "2023-11-14T22:13:20+00:00"


def _night(root, night=N1, **files):
    d = root / "captures" / night
    d.mkdir(parents=True)
    for name, text in (files or {"a": "12345", "b": "678"}).items():
        (d / f"{name}.txt").write_text(text)
        os.utime(d / f"{name}.txt", (T0, T0))
    return str(d)


def _marked(d, target="mount:/made-up/copy"):
    nightarchive.write_marker(d, target, nightarchive._signatures(d, ".archived"))
    os.utime(os.path.join(d, ".archived"), (T0, T0))


def _seal(root, night=N1, box="box", at=T0):
    (root / "outbox").mkdir(exist_ok=True)
    p = root / "outbox" / f"{box}-{night}.tepna"
    p.write_text("made-up")
    os.utime(p, (at, at))
    return str(p)


def _check(root, seals, at=T0_ISO):
    (root / "seal-audit").mkdir(exist_ok=True)
    (root / "seal-audit" / "state.json").write_text(json.dumps({"at": at, "seals": seals}))


# ── the copy ──────────────────────────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    "archive, want",
    [
        (None, None),
        ({}, None),
        ({"enabled": False, "dest": "/made-up/copy"}, None),
        ({"enabled": True}, None),
        ({"enabled": True, "dest": "/made-up/copy"}, "mount:/made-up/copy"),
        ({"enabled": True, "target": REMOTE}, "rsync://copy.example:22/made-up/nights"),
        ({"enabled": True, "target": REMOTE, "dest": "/made-up/copy"}, "rsync://copy.example:22/made-up/nights"),
        ({"enabled": True, "target": {"protocol": "none-such"}}, None),
        ({"enabled": True, "target": {"protocol": "none-such"}, "dest": "/made-up/copy"}, "mount:/made-up/copy"),
        ({"enabled": True, "target": "a text", "dest": "/made-up/copy"}, "mount:/made-up/copy"),
        (
            {"enabled": True, "target": {"protocol": "nfs", "host": "copy.example", "share": "/x"}, "dest": "/m"},
            "mount:/m",
        ),
    ],
)
def test_the_copy_target_is_the_one_that_the_copy_job_writes(archive, want):
    assert an.copy_target({"archive": archive}) == want


def test_a_night_with_a_mark_for_its_files_is_copied_at_the_time_of_the_mark(tmp_path):
    d = _night(tmp_path)
    _marked(d)
    assert an.copy_of(d, "mount:/made-up/copy") == {"state": "copied", "at": T0_ISO}


def test_a_night_that_grew_after_its_mark_is_changed_and_keeps_the_time(tmp_path):
    d = _night(tmp_path)
    _marked(d)
    with open(os.path.join(d, "a.txt"), "a") as fh:
        fh.write("more")
    assert an.copy_of(d, "mount:/made-up/copy") == {"state": "changed", "at": T0_ISO}


def test_a_mark_for_another_target_is_changed(tmp_path):
    d = _night(tmp_path)
    _marked(d, "mount:/made-up/old")
    assert an.copy_of(d, "mount:/made-up/copy") == {"state": "changed", "at": T0_ISO}


def test_an_old_mark_with_no_text_counts_for_the_target_of_today(tmp_path):
    d = _night(tmp_path)
    open(os.path.join(d, ".archived"), "w").close()
    os.utime(os.path.join(d, ".archived"), (T0, T0))
    assert an.copy_of(d, "mount:/made-up/copy") == {"state": "copied", "at": T0_ISO}


def test_a_night_with_no_mark_has_no_copy_and_no_time(tmp_path):
    assert an.copy_of(_night(tmp_path), "mount:/made-up/copy") == {"state": "none", "at": None}


def test_a_mark_that_cannot_be_read_is_unknown_and_not_none(tmp_path, monkeypatch):
    d = _night(tmp_path)

    def refuse(path):
        raise PermissionError(path)

    monkeypatch.setattr(an.os, "stat", refuse)
    assert an.copy_of(d, "mount:/made-up/copy") == {"state": "unknown", "at": None}


# ── the size ──────────────────────────────────────────────────────────────────────────────────────────


def test_the_size_counts_each_file_at_any_depth_and_not_the_mark(tmp_path):
    d = _night(tmp_path)
    os.mkdir(os.path.join(d, "sub"))
    with open(os.path.join(d, "sub", "c.txt"), "w") as fh:
        fh.write("90")
    _marked(d)
    assert an.size_of(d) == {"files": 3, "bytes": 10}


def test_an_empty_night_has_zero_files_and_zero_bytes(tmp_path):
    (tmp_path / N1).mkdir()
    assert an.size_of(str(tmp_path / N1)) == {"files": 0, "bytes": 0}


def test_one_file_that_cannot_be_read_makes_the_sum_unknown(tmp_path, monkeypatch):
    monkeypatch.setattr(an.nightarchive, "_signatures", lambda d, m: {"a": (5, 1), "b": None})
    assert an.size_of("x") == {"files": 2, "bytes": None}


def test_a_night_that_cannot_be_listed_has_no_size(monkeypatch):
    def refuse(d, m):
        raise PermissionError(d)

    monkeypatch.setattr(an.nightarchive, "_signatures", refuse)
    assert an.size_of("x") == {"files": None, "bytes": None}


# ── the seal check ────────────────────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    "text",
    [
        None,
        "{",
        "[]",
        "{}",
        '{"at": "2023-11-14T22:13:20+00:00"}',
        '{"at": null, "seals": {}}',
        '{"at": "no time", "seals": {}}',
        '{"at": "2023-11-14T22:13:20+00:00", "seals": []}',
    ],
)
def test_a_check_that_nobody_can_read_is_no_check(tmp_path, text):
    if text is not None:
        (tmp_path / "seal-audit").mkdir()
        (tmp_path / "seal-audit" / "state.json").write_text(text)
    assert an.last_check(str(tmp_path)) == (None, {})


def test_the_last_check_gives_its_time_and_its_entries(tmp_path):
    _check(tmp_path, {"/x/box-2026-03-01.tepna": {"state": "verified"}})
    assert an.last_check(str(tmp_path)) == (T0_ISO, {"/x/box-2026-03-01.tepna": {"state": "verified"}})


def test_the_check_is_read_as_bytes_and_not_in_the_text_encoding_of_the_host(tmp_path):
    (tmp_path / "seal-audit").mkdir()
    (tmp_path / "seal-audit" / "state.json").write_bytes(json.dumps({"at": T0_ISO, "seals": {}}).encode("utf-16"))
    assert an.last_check(str(tmp_path)) == (T0_ISO, {})


def test_each_seal_in_the_outbox_gets_the_state_of_its_last_check(tmp_path):
    a, b = _seal(tmp_path, N1), _seal(tmp_path, N2)
    checked = {a: {"state": "verified", "kind": None}, b: {"state": "refused", "kind": "name", "reason": "r"}}
    assert an.seals_by_night(str(tmp_path / "outbox"), T0_ISO, checked) == {
        N1: {"state": "verified", "kind": None},
        N2: {"state": "refused", "kind": "name"},
    }


def test_a_seal_that_the_check_did_not_see_is_not_checked(tmp_path):
    new = {N1: {"state": "not-checked", "kind": None}}
    p, out = _seal(tmp_path), str(tmp_path / "outbox")
    assert an.seals_by_night(out, T0_ISO, {}) == new
    assert an.seals_by_night(out, None, {p: {"state": "verified"}}) == new
    assert an.seals_by_night(out, T0_ISO, {p: "no object"}) == new
    os.utime(p, (T0 + 1, T0 + 1))  # written again after the check
    assert an.seals_by_night(out, T0_ISO, {p: {"state": "verified"}}) == new


def test_the_state_of_a_copy_in_another_folder_is_not_the_state_of_the_outbox(tmp_path):
    p = _seal(tmp_path)
    other = str(tmp_path / "elsewhere" / os.path.basename(p))
    got = an.seals_by_night(str(tmp_path / "outbox"), T0_ISO, {p: {"state": "refused"}, other: {"state": "verified"}})
    assert got == {N1: {"state": "refused", "kind": None}}


def test_two_seals_of_one_night_show_the_one_that_is_not_verified(tmp_path):
    a, b = _seal(tmp_path, box="a"), _seal(tmp_path, box="b")
    good, bad = {"state": "verified", "kind": None}, {"state": "refused", "kind": "name"}
    out = str(tmp_path / "outbox")
    assert an.seals_by_night(out, T0_ISO, {a: bad, b: good}) == {N1: bad}
    assert an.seals_by_night(out, T0_ISO, {a: good, b: bad}) == {N1: bad}


def test_a_file_with_another_name_is_no_seal_of_a_night(tmp_path):
    _seal(tmp_path, N1)
    (tmp_path / "outbox" / "aaa.tepna").write_text("made-up")  # sorts first, so a stop here would lose the seal
    assert set(an.seals_by_night(str(tmp_path / "outbox"), None, {})) == {N1}


def test_a_seal_that_cannot_be_read_now_is_unknown(tmp_path, monkeypatch):
    p = _seal(tmp_path)

    def refuse(path):
        raise PermissionError(path)

    monkeypatch.setattr(an.os, "stat", refuse)
    got = an.seals_by_night(str(tmp_path / "outbox"), T0_ISO, {p: {"state": "verified"}})
    assert got == {N1: {"state": "unknown", "kind": None}}


# ── the whole list ────────────────────────────────────────────────────────────────────────────────────


def test_the_list_holds_each_night_newest_first_with_its_three_records(tmp_path):
    _marked(_night(tmp_path, N1))
    _night(tmp_path, N2, a="1")
    os.utime(tmp_path / "captures" / N2 / "a.txt")  # written now
    _check(tmp_path, {_seal(tmp_path, N1): {"state": "verified", "kind": None}})
    assert an.listing({**MOUNT, "seal": {"enabled": True}}, str(tmp_path)) == {
        "schema": "tepna.archive-nights/1",
        "copy_on": True,
        "seal_on": True,
        "seals_read": True,
        "seal_check_at": T0_ISO,
        "nights": [
            {
                "night": N2,
                "writing": True,
                "files": 1,
                "bytes": 1,
                "copy": {"state": "none", "at": None},
                "seal": None,
            },
            {
                "night": N1,
                "writing": False,
                "files": 2,
                "bytes": 8,
                "copy": {"state": "copied", "at": T0_ISO},
                "seal": {"state": "verified", "kind": None},
            },
        ],
    }


def test_with_no_copy_job_and_no_sealer_both_records_are_null(tmp_path):
    _marked(_night(tmp_path))
    _check(tmp_path, {_seal(tmp_path): {"state": "verified", "kind": None}})
    got = an.listing({}, str(tmp_path))
    assert (got["copy_on"], got["seal_on"], got["seals_read"], got["seal_check_at"]) == (False, False, False, None)
    assert (got["nights"][0]["copy"], got["nights"][0]["seal"]) == (None, None)


def test_the_seals_come_from_the_outbox_of_the_config(tmp_path):
    _night(tmp_path)
    _seal(tmp_path / "captures")  # any folder that is not the default
    cfg = {"seal": {"enabled": True, "outbox": str(tmp_path / "captures" / "outbox")}}
    assert an.listing(cfg, str(tmp_path))["nights"][0]["seal"] == {"state": "not-checked", "kind": None}


def test_an_outbox_that_cannot_be_listed_says_so(tmp_path):
    _night(tmp_path)
    (tmp_path / "outbox").write_text("a file, and no folder")
    got = an.listing({"seal": {"enabled": True}}, str(tmp_path))
    assert (got["seal_on"], got["seals_read"], got["nights"][0]["seal"]) == (True, False, None)


def test_the_settle_time_is_the_one_of_the_daemon(tmp_path):
    assert an.SETTLE_S == capture._NIGHT_SETTLE_S
    d = _night(tmp_path)
    now = dt.datetime.now().timestamp()
    os.utime(os.path.join(d, "a.txt"), (now - 600, now - 600))
    assert an.listing({}, str(tmp_path))["nights"][0]["writing"] is True
    assert an.listing({"storage": {"settle_sec": 60}}, str(tmp_path))["nights"][0]["writing"] is False


def test_a_box_with_no_capture_folder_has_no_night(tmp_path):
    assert an.listing({}, str(tmp_path))["nights"] == []


# ── the route ─────────────────────────────────────────────────────────────────────────────────────────


def test_the_route_serves_the_list_with_no_folder_and_no_address(tmp_path):
    _marked(_night(tmp_path), "rsync://copy.example:22/made-up/nights")
    _check(tmp_path, {_seal(tmp_path): {"state": "refused", "kind": "name", "reason": str(tmp_path)}})
    app, cfg, *_ = _mk(tmp_path)
    cfg.update({"archive": {"enabled": True, "target": REMOTE}, "seal": {"enabled": True}})

    async def go(c):
        r = await c.get("/api/archive-nights")
        return r.status, await r.text()

    status, text = _serve(app, go)
    assert status == 200
    assert json.loads(text) == an.listing(cfg, str(tmp_path))
    assert json.loads(text)["nights"][0]["copy"]["state"] == "copied"
    for hidden in (str(tmp_path), "copy.example", "made-up", "box-"):
        assert hidden not in text


def test_the_route_names_the_error_and_serves_no_empty_list(tmp_path, monkeypatch):
    _night(tmp_path)
    app, *_ = _mk(tmp_path)
    listdir, captures = os.listdir, str(tmp_path / "captures")

    def refuse(path=None):
        if path == captures:
            raise PermissionError("no read")
        return listdir(path)

    async def go(c):
        monkeypatch.setattr(an.os, "listdir", refuse)
        r = await c.get("/api/archive-nights")
        out = r.status, await r.json()
        monkeypatch.undo()
        return out

    assert _serve(app, go) == (500, {"error": "PermissionError: no read"})
