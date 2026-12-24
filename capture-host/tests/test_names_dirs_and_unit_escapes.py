# tepna-capture — tests/test_names_dirs_and_unit_escapes.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""Three small repairs from two module reads (board #23187 BL1, #23197 A1 and S1).

BL1: `ble_series` read a device name as one word, and each name of `config.example.yaml` has a space.
A1:  `seal_audit` raised on an audit directory that it could not list, and wrote no verdict.
S1:  `storage_targets.mount_unit` escaped only `-` and `/` in the unit file name, and wrote `%` raw.

All inputs are made up. The mount strings were compared one time with `systemd-escape` on the rig and
are fixed text here, so the test needs no systemd.
"""

import json
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import ble_series  # noqa: E402
import blestats  # noqa: E402
import seal_audit as SA  # noqa: E402
import storage_targets as stg  # noqa: E402
from tests.test_seal_audit import _box  # noqa: E402

# ── BL1: a device name with a space ─────────────────────────────────────────────────────────────────
HEAD = "2026-01-02T23:28:22-04:00 synthbox python[111]: 2026-01-02 23:28:22,000 INFO "
NAMES = ("Polar H10", "Polar Verity Sense", "Muse S", "Wellue O2Ring-S")


def _journal(rates):
    return HEAD + blestats.log_line({"ops": {}, "retries": {}}, {"ops": {}, "retries": {}}, rates)


def test_the_names_of_the_example_config_are_the_names_with_a_space():
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    with open(os.path.join(here, "config.example.yaml"), encoding="utf-8") as fh:
        text = fh.read()
    for name in NAMES:
        assert f"name: {name}\n" in text or f'name: "{name}"\n' in text, name


def test_a_line_that_log_line_writes_gives_the_rate_of_each_device_with_a_space_in_its_name():
    rates = {name: {"rate": 3.0 + i, "window_sec": 3600.0, "reason": None} for i, name in enumerate(NAMES)}
    got = ble_series.parse_ble_line(_journal(rates))
    assert got["rates"] == {name: {"rate": 3.0 + i, "window_min": 60, "reason": None} for i, name in enumerate(NAMES)}
    assert ble_series.series([_journal(rates)])["devices"] == sorted(NAMES)


def test_a_null_rate_of_a_device_with_a_space_in_its_name_keeps_its_own_reason():
    rates = {
        "Polar H10": {
            "rate": None,
            "window_sec": 1080.0,
            "reason": "backoff rate Polar H10: observed 600 s of the 3600 s window",
        },
        "Muse S": {
            "rate": None,
            "window_sec": 1080.0,
            "reason": "backoff rate Muse S: observed 90 s of the 3600 s window",
        },
        "Wellue O2Ring-S": {"rate": 0.0, "window_sec": 3600.0, "reason": None},
    }
    got = ble_series.parse_ble_line(_journal(rates))["rates"]
    assert got == {
        "Polar H10": {"rate": None, "window_min": 18, "reason": "observed 600 s of the 3600 s window"},
        "Muse S": {"rate": None, "window_min": 18, "reason": "observed 90 s of the 3600 s window"},
        "Wellue O2Ring-S": {"rate": 0.0, "window_min": 60, "reason": None},
    }


def test_a_part_that_only_holds_the_pattern_is_not_a_rate_and_not_a_reason():
    """Each pattern must match ONE WHOLE part of the line. Text before or after it makes another fact."""
    body = (
        "retries backoff rate X 9.0/h over 60 min=2"
        " · backoff rate Y 1.0/h over 60 minutes"
        " · see backoff rate Z: observed 5 s of the 60 s window"
        " · backoff rate Z: observed 5 s of the 60 s window, more"
        " · backoff rate Z null/h over 1 min"
    )
    got = ble_series.parse_ble_line(HEAD + "ble: since last line " + body)["rates"]
    assert got == {"Z": {"rate": None, "window_min": 1, "reason": None}}


def test_a_name_that_looks_like_a_rate_is_read_up_to_the_last_rate_of_its_part():
    got = ble_series.parse_ble_line(HEAD + "ble: since last line backoff rate A 1.0/h over 2 min 7.5/h over 60 min")
    assert got["rates"] == {"A 1.0/h over 2 min": {"rate": 7.5, "window_min": 60, "reason": None}}


def test_a_report_before_the_marker_of_the_line_is_not_read():
    """The body starts at the marker. Text before it is the prefix of the logger, not a report."""
    head = "2026-01-02T23:28:22-04:00 synthbox python[111]: x · backoff rate Q 9.0/h over 1 min · INFO "
    got = ble_series.parse_ble_line(head + "ble: since last line backoff rate A 1.0/h over 2 min")
    assert got["rates"] == {"A": {"rate": 1.0, "window_min": 2, "reason": None}}


# ── A1: an audit directory that the audit cannot list ───────────────────────────────────────────────
def _archive(tmp_path, cfg, seal):
    arch = tmp_path / "nas"
    arch.mkdir()
    copy = str(arch / os.path.basename(seal))
    with open(seal, "rb") as src, open(copy, "wb") as dst:
        dst.write(src.read())
    cfg["seal"]["audit_dirs"] = [str(arch)]
    return arch, copy


def _deny_listing(monkeypatch, directory):
    real = os.listdir

    def listdir(d):
        if os.path.normpath(d) == os.path.normpath(str(directory)):
            raise PermissionError(13, "Permission denied", str(d))
        return real(d)

    monkeypatch.setattr(SA.os, "listdir", listdir)


def test_an_audit_directory_that_cannot_be_listed_is_named_and_the_outbox_is_still_audited(tmp_path, monkeypatch):
    cfg, seal = _box(tmp_path)
    arch, copy = _archive(tmp_path, cfg, seal)
    o, _ = SA.run(cfg)
    assert o["status"] == "PASS" and o["population"]["checked"] == 2
    out_dir = os.path.join(cfg["root"], SA.AUDIT_DIR)
    stored = json.load(open(os.path.join(out_dir, "state.json"), "rb"))["seals"][copy]

    _deny_listing(monkeypatch, arch)
    o, moved = SA.run(cfg)
    assert o["status"] == "UNKNOWN"
    assert o["reason"] == f"audit dir {arch} is unreadable (1 stored seal(s) kept, not judged)"
    assert o["population"] == {"checked": 1, "eligible": 2, "excluded": 1}, "the outbox seal was judged"
    assert o["result"]["unreadable_dirs"] == [str(arch)] and o["result"]["empty_dirs"] == []
    assert o["result"]["absent_dirs"] == {str(arch): 1}
    assert moved == [{"dir": str(arch), "event": "unavailable", "why": "is unreadable", "kept": 1}]
    assert json.load(open(os.path.join(out_dir, "latest.verdict.json"), "rb"))["status"] == "UNKNOWN"
    saved = json.load(open(os.path.join(out_dir, "state.json"), "rb"))
    assert saved["seals"][copy] == stored and saved["unavailable_dirs"] == {str(arch): "is unreadable"}

    monkeypatch.undo()
    o, moved = SA.run(cfg)
    assert o["status"] == "PASS" and moved == [{"dir": str(arch), "event": "back", "was": "is unreadable"}]
    assert o["result"]["unreadable_dirs"] == []


def test_an_outbox_that_cannot_be_listed_is_not_run_with_its_own_reason(tmp_path, monkeypatch):
    cfg, seal = _box(tmp_path)
    o, _ = SA.run(cfg)
    assert o["status"] == "PASS"
    out_dir = os.path.join(cfg["root"], SA.AUDIT_DIR)
    before = open(os.path.join(out_dir, "state.json"), "rb").read()
    outbox = os.path.dirname(seal)
    _deny_listing(monkeypatch, outbox)
    o, moved = SA.run(cfg)
    assert o["status"] == "NOT_RUN" and moved == []
    assert o["reason"] == (
        f"the outbox {outbox} cannot be listed ([Errno 13] Permission denied: {outbox!r}) — nothing was audited"
    )
    assert o["population"] == {"checked": 0, "eligible": 0, "excluded": 0}
    assert open(os.path.join(out_dir, "state.json"), "rb").read() == before, "a run that saw nothing keeps the state"


def test_the_three_reasons_of_an_audit_directory_are_three_different_facts(tmp_path, monkeypatch):
    ob = tmp_path / "outbox"
    gone, empty, closed, a_file = tmp_path / "gone", tmp_path / "empty", tmp_path / "closed", tmp_path / "file"
    for d in (ob, empty, closed):
        d.mkdir()
    (closed / "x.tepna").write_bytes(b"s")
    a_file.write_bytes(b"not a directory")
    below_a_file = a_file / "sub"
    _deny_listing(monkeypatch, closed)
    got = SA.absent_dirs([str(d) for d in (gone, empty, closed, a_file, below_a_file)], str(ob))
    assert got == {
        str(gone): "is absent",
        str(empty): "lists no seal",
        str(closed): "is unreadable",
        str(a_file): "is absent",
        str(below_a_file): "is absent",
    }
    assert (SA.UNAVAILABLE_ABSENT, SA.UNAVAILABLE_EMPTY, SA.UNAVAILABLE_UNREADABLE) == (
        "is absent",
        "lists no seal",
        "is unreadable",
    )


def test_a_directory_that_the_audit_cannot_look_at_is_unreadable_and_not_absent(tmp_path, monkeypatch):
    """A parent with no search permission: `os.stat` raises, and `os.path.isdir` said False for that."""
    ob, hidden = tmp_path / "outbox", tmp_path / "parent" / "nas"
    ob.mkdir()
    hidden.mkdir(parents=True)
    (hidden / "x.tepna").write_bytes(b"s")
    real = os.stat

    def stat(p, *a, **k):
        if str(p) == str(hidden):
            raise PermissionError(13, "Permission denied", str(p))
        return real(p, *a, **k)

    assert SA.absent_dirs([str(hidden)], str(ob)) == {}
    monkeypatch.setattr(SA.os, "stat", stat)
    assert SA.absent_dirs([str(hidden)], str(ob)) == {str(hidden): "is unreadable"}


def test_a_directory_that_the_audit_cannot_look_at_does_not_end_the_scan(tmp_path, monkeypatch):
    """The directory that `os.stat` refuses is FIRST, and the absent one after it gets its reason too."""
    ob, hidden, gone = tmp_path / "outbox", tmp_path / "parent" / "nas", tmp_path / "gone"
    ob.mkdir()
    hidden.mkdir(parents=True)
    real = os.stat

    def stat(p, *a, **k):
        if str(p) == str(hidden):
            raise PermissionError(13, "Permission denied", str(p))
        return real(p, *a, **k)

    monkeypatch.setattr(SA.os, "stat", stat)
    got = SA.absent_dirs([str(hidden), str(gone)], str(ob))
    assert got == {str(hidden): "is unreadable", str(gone): "is absent"}


def test_seal_files_still_reads_an_absent_directory_as_no_seal(tmp_path):
    assert SA.seal_files(str(tmp_path / "gone")) == []


# ── S1: the file name and the body of the mount unit ────────────────────────────────────────────────
@pytest.mark.parametrize(
    "path, want",
    [
        ("/srv/tepna/archive", "srv-tepna-archive"),
        ("/srv/a-b", "srv-a\\x2db"),
        ("/srv/a+b", "srv-a\\x2bb"),
        ("/srv/a@b", "srv-a\\x40b"),
        ("/srv/a~b", "srv-a\\x7eb"),
        ("/srv/a%b", "srv-a\\x25b"),
        ("/srv/a:b_c.d", "srv-a:b_c.d"),
        ("/srv//a/./b/", "srv-a-b"),
        ("/.hidden/x", "\\x2ehidden-x"),
        ("/srv/.hidden", "srv-.hidden"),
        ("/srv/é", "srv-\\xc3\\xa9"),
        ("/", "-"),
        ("/./", "-"),
    ],
)
def test_the_unit_name_of_a_path_is_that_of_systemd_escape(path, want):
    assert stg.unit_escape_path(path) == want


def _nfs(mountpoint, **kw):
    return stg.validate({"protocol": "nfs", "host": "nas", "share": "/vol/a", "mountpoint": mountpoint, **kw})


@pytest.mark.parametrize(
    "mountpoint, name",
    [
        ("/srv/a-b", "srv-a\\x2db.mount"),
        ("/srv/a+b", "srv-a\\x2bb.mount"),
        ("/srv/a@b", "srv-a\\x40b.mount"),
        ("/srv/a~b", "srv-a\\x7eb.mount"),
        ("/srv/a%b", "srv-a\\x25b.mount"),
    ],
)
def test_the_mount_unit_has_the_escaped_file_name_in_its_name_and_in_its_steps(mountpoint, name):
    u = stg.mount_unit(_nfs(mountpoint))
    assert u["unit_name"] == name
    quoted = "'" + name + "'"
    assert f"sudo tee /etc/systemd/system/{quoted} > /dev/null  # paste the unit below" in u["steps"]
    assert f"sudo systemctl enable --now {quoted}" in u["steps"]


def test_a_percent_sign_in_the_unit_body_is_doubled_in_what_where_and_options():
    u = stg.mount_unit(stg.validate({"protocol": "nfs", "host": "nas", "share": "/vol/a%b", "mountpoint": "/srv/a%b"}))
    assert "\nWhat=nas:/vol/a%%b\nWhere=/srv/a%%b\nType=nfs4\nOptions=_netdev,noatime,soft,timeo=100\n" in u["unit"]
    assert "sudo mkdir -p /srv/a%b" in u["steps"], "the shell step keeps the true path"
    t = dict(_nfs("/srv/a"), options="_netdev,x-tepna=50%")
    assert "\nOptions=_netdev,x-tepna=50%%\n" in stg.mount_unit(t)["unit"]
    smb = stg.validate(
        {"protocol": "smb", "host": "nas", "share": "m%1", "mountpoint": "/mnt/m", "credentials_file": "/srv/c%d"}
    )
    body = stg.mount_unit(smb)["unit"]
    assert "\nWhat=//nas/m%%1\n" in body and ",credentials=/srv/c%%d\n" in body
    assert "%" not in body.replace("%%", "")


def test_a_unit_with_no_percent_sign_has_the_body_that_it_had():
    u = stg.mount_unit(_nfs("/srv/tepna/archive"))
    assert u["unit_name"] == "srv-tepna-archive.mount"
    assert "\nWhat=nas:/vol/a\nWhere=/srv/tepna/archive\nType=nfs4\n" in u["unit"] and "%" not in u["unit"]
