# tepna-capture — tests/test_seal_prune.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""The seal prune deletes the box's copy of a seal. Each test asks what must be true before that delete."""

import json
import logging
import os
import shutil
import subprocess

import pytest

import capture
import seal_audit
import seal_prune
import storage_targets as st
from test_capture_runners import _clean_stop, _run, _stop_after  # noqa: F401 — autouse fixture: resets _STOP/STATUS per test

OLD = "vigil-2026-06-01.tepna"
OLDER = "vigil-2026-05-31.tepna"
TARGET = {"protocol": "rsync", "kind": "transfer", "host": "nas", "share": "/pool/cap", "user": "u", "port": 22}


def _seal(outbox, name, record=True, body="sealed"):
    os.makedirs(str(outbox), exist_ok=True)
    path = os.path.join(str(outbox), name)
    with open(path, "w") as fh:
        fh.write(body)
    if record:
        with open(path + ".verdict.json", "w") as fh:
            json.dump({"status": "PASS", "result": {"sha256": "ab", "revision": 1}}, fh)
    with open(path + ".anchor.json", "w") as fh:
        fh.write("{}")
    return path


# ── which seals are candidates ───────────────────────────────────────────────────────────────────────


def test_only_a_seal_past_the_window_and_older_than_every_held_night_is_a_candidate(tmp_path):
    for night in ("2026-06-01", "2026-05-31", "2026-06-20", "2026-06-29", "2026-06-30"):
        _seal(tmp_path, f"vigil-{night}.tepna")
    held = ["2026-06-20", "2026-06-30"]
    assert seal_prune.past_retention(str(tmp_path), held, 5, "2026-06-30") == [OLDER, OLD]
    # a night gone from the box early, by hand, keeps its seal until the window passes
    assert seal_prune.past_retention(str(tmp_path), ["2026-06-30"], 10, "2026-06-30") == [OLDER, OLD]
    # exactly `keep_nights` days old is still inside the window
    assert seal_prune.past_retention(str(tmp_path), ["2026-06-30"], 29, "2026-06-30") == [OLDER]


def test_no_held_night_no_window_and_no_outbox_each_mean_no_candidate(tmp_path):
    """An unmounted captures volume lists no night, and it must not read as "retention took them all"."""
    _seal(tmp_path, OLD)
    assert seal_prune.past_retention(str(tmp_path), ["2026-06-30"], 5, "2026-06-30") == [OLD]
    assert seal_prune.past_retention(str(tmp_path), [], 5, "2026-06-30") == []
    assert seal_prune.past_retention(str(tmp_path), ["2026-06-30"], 0, "2026-06-30") == []
    assert seal_prune.past_retention(str(tmp_path), ["2026-06-30"], 1, "2026-06-30") == [OLD]  # one day is a window
    assert seal_prune.past_retention(str(tmp_path / "absent"), ["2026-06-30"], 5, "2026-06-30") == []


def test_a_half_written_seal_a_card_and_a_wildcard_name_are_never_candidates(tmp_path):
    for name in (OLD + ".part", OLD + ".rev.part", "vigil-card-k1.html", "v*-2026-06-01.tepna", "[x]-2026-06-01.tepna"):
        (tmp_path / name).write_text("x")
    assert seal_prune.past_retention(str(tmp_path), ["2026-06-30"], 5, "2026-06-30") == []


# ── the proof, over the real rsync ───────────────────────────────────────────────────────────────────


@pytest.fixture
def local_rsync(tmp_path, monkeypatch):
    """The real rsync with the module's own argv. Only the ssh transport and the remote prefix are swapped."""
    remote = tmp_path / "remote"
    os.makedirs(str(remote))
    ran = []

    async def run(argv, timeout):
        ran.append(argv)
        e = argv.index("-e")
        dest = str(remote / os.path.basename(argv[-2].rstrip("/"))) + "/"
        r = subprocess.run(argv[:e] + argv[e + 2 : -1] + [dest], capture_output=True, text=True, timeout=60)
        return r.returncode, r.stdout + r.stderr

    monkeypatch.setattr(st, "_run", run)
    return remote, ran


needs_rsync = pytest.mark.skipif(shutil.which("rsync") is None, reason="rsync is not installed here")


@needs_rsync
def test_a_copied_seal_leaves_and_its_record_stays(tmp_path, local_rsync):
    remote, ran = local_rsync
    outbox = tmp_path / "outbox"
    paths = [_seal(outbox, OLDER), _seal(outbox, OLD)]
    assert _run(st.push_night(str(outbox), TARGET, only=st.SEAL_FILES))["verified"] is True
    # The second seal is asked about after the first delete moved the folder's own mtime.
    os.utime(str(outbox), (1, 1))
    assert _run(seal_prune.prune_copied(str(outbox), [OLDER, OLD], TARGET)) == ([OLDER, OLD], {}, True)
    for p in paths:
        assert not os.path.exists(p)
        assert os.path.exists(p + ".verdict.json") and os.path.exists(p + ".anchor.json")
        assert os.path.exists(str(remote / "outbox" / os.path.basename(p)))
    # The next copy of the outbox does not take the remote's seal with it.
    assert _run(st.push_night(str(outbox), TARGET, only=st.SEAL_FILES))["verified"] is True
    assert sorted(n for n in os.listdir(str(remote / "outbox")) if n.endswith(".tepna")) == [OLDER, OLD]


@needs_rsync
def test_a_remote_copy_with_other_bytes_of_the_same_size_and_time_holds_the_seal(tmp_path, local_rsync):
    remote, _ = local_rsync
    outbox = tmp_path / "outbox"
    p = _seal(outbox, OLD, body="sealed")
    _run(st.push_night(str(outbox), TARGET, only=st.SEAL_FILES))
    there = str(remote / "outbox" / OLD)
    stat = os.stat(there)
    with open(there, "w") as fh:
        fh.write("rotten")
    os.utime(there, ns=(stat.st_atime_ns, stat.st_mtime_ns))
    assert _run(st.confirm_night(str(outbox), TARGET, only=(OLD,))) == (True, True)  # size and time cannot tell
    pruned, held, reachable = _run(seal_prune.prune_copied(str(outbox), [OLD], TARGET))
    assert (pruned, held, reachable) == ([], {OLD: "the archive does not hold the same bytes"}, True)
    assert os.path.exists(p)


@needs_rsync
def test_a_seal_the_remote_lacks_is_held_and_the_next_one_is_still_asked(tmp_path, local_rsync):
    remote, _ = local_rsync
    outbox = tmp_path / "outbox"
    _seal(outbox, OLDER)
    _seal(outbox, OLD)
    _run(st.push_night(str(outbox), TARGET, only=st.SEAL_FILES))
    os.remove(str(remote / "outbox" / OLDER))
    pruned, held, _ = _run(seal_prune.prune_copied(str(outbox), [OLDER, OLD], TARGET))
    assert pruned == [OLD] and list(held) == [OLDER]
    assert os.path.exists(str(outbox / OLDER))


# ── the other reasons to hold ────────────────────────────────────────────────────────────────────────


def _confirm(monkeypatch, *answers):
    asked = []
    left = list(answers)

    async def confirm(src, target, timeout=300.0, *, only=(), checksum=False):
        asked.append((only, checksum))
        return left.pop(0)

    monkeypatch.setattr(st, "confirm_night", confirm)
    return asked


def test_a_dead_link_holds_the_rest_without_asking_again(tmp_path, monkeypatch):
    third = "vigil-2026-06-02.tepna"
    for n in (OLDER, OLD, third):
        _seal(tmp_path, n)
    asked = _confirm(monkeypatch, (True, True), (False, False))
    pruned, held, reachable = _run(seal_prune.prune_copied(str(tmp_path), [OLDER, OLD, third], TARGET))
    assert pruned == [OLDER] and reachable is False
    assert held == {OLD: "the archive did not answer", third: "the archive did not answer"}
    assert asked == [((OLDER,), True), ((OLD,), True)]


def test_a_seal_with_no_pass_record_is_held_and_never_asked_about(tmp_path, monkeypatch):
    _seal(tmp_path, OLD, record=False)
    p = _seal(tmp_path, OLDER)
    with open(p + ".verdict.json", "w") as fh:
        json.dump({"status": "PASS", "result": {"sha256": "ab"}}, fh)  # a hash and no revision
    asked = _confirm(monkeypatch)
    pruned, held, reachable = _run(seal_prune.prune_copied(str(tmp_path), [OLDER, OLD], TARGET))
    assert pruned == [] and reachable is True and asked == []
    assert held == dict.fromkeys([OLDER, OLD], "no readable PASS record beside it")


def test_a_failed_delete_is_named_and_not_counted(tmp_path, monkeypatch):
    _seal(tmp_path, OLD)
    _confirm(monkeypatch, (True, True))

    def refuse(path):
        raise PermissionError("no")

    monkeypatch.setattr(seal_prune.os, "remove", refuse)
    assert _run(seal_prune.prune_copied(str(tmp_path), [OLD], TARGET)) == ([], {OLD: "the delete failed: no"}, True)


def test_a_failed_delete_does_not_stop_the_next_seal(tmp_path, monkeypatch):
    for n in (OLDER, OLD):
        _seal(tmp_path, n)
    _confirm(monkeypatch, (True, True), (True, True))
    real = os.remove

    def refuse_the_first(path):
        if path.endswith(OLDER):
            raise PermissionError("no")
        real(path)

    monkeypatch.setattr(seal_prune.os, "remove", refuse_the_first)
    pruned, held, reachable = _run(seal_prune.prune_copied(str(tmp_path), [OLDER, OLD], TARGET))
    assert pruned == [OLD] and held == {OLDER: "the delete failed: no"} and reachable is True
    assert os.path.exists(str(tmp_path / OLDER)) and not os.path.exists(str(tmp_path / OLD))


# ── the poller ───────────────────────────────────────────────────────────────────────────────────────


def _poll(monkeypatch, tmp_path, *results, storage=None, archive=None, polls=1):
    """Run the storage poller with one held night and one old seal; return the names each call was given."""
    os.makedirs(str(tmp_path / "captures" / "2026-06-30"), exist_ok=True)
    _seal(tmp_path / "outbox", OLD)
    calls = []
    left = list(results)

    async def prune(outbox, names, target, *, delete):
        assert delete is (cfg["storage"]["prune_seals"] is True)
        calls.append((outbox, names, target["host"]))
        return left.pop(0)

    async def none_blocked(captures, nights, target, timeout=300.0):
        return set()

    monkeypatch.setattr(seal_prune, "prune_copied", prune)
    monkeypatch.setattr(capture.storage_targets, "confirm_nights", none_blocked)
    _stop_after(monkeypatch, polls)
    cfg = {
        "storage": {"poll_sec": 0.01, "keep_nights": 5, "prune_seals": True, **(storage or {})},
        "archive": {"enabled": True, "target": TARGET, **(archive or {})},
    }
    _run(capture.storage_poller(cfg, str(tmp_path)))
    return calls


def test_the_poller_asks_once_a_day_and_reports_what_it_held(tmp_path, monkeypatch, caplog):
    held = {OLD: "the archive does not hold the same bytes"}
    with caplog.at_level(logging.INFO):
        calls = _poll(monkeypatch, tmp_path, ([OLDER], held, True), polls=3)
    assert calls == [(str(tmp_path / "outbox"), [OLD], "nas")]
    assert capture.STATUS["storage"]["seals_ready"] == []
    assert capture.STATUS["storage"]["seals_held"] == held
    assert f"pruned 1 seal(s) the archive holds: {OLDER}" in caplog.text
    assert f"1 old seal(s) stay in the outbox: {OLD} (the archive does not hold the same bytes)" in caplog.text


def test_a_link_that_did_not_answer_is_asked_again_and_logged_once(tmp_path, monkeypatch, caplog):
    held = {OLD: "the archive did not answer"}
    with caplog.at_level(logging.INFO):
        calls = _poll(monkeypatch, tmp_path, ([], held, False), ([], held, False), ([], {}, True), polls=4)
    assert len(calls) == 3
    assert caplog.text.count("stay in the outbox") == 1 and "pruned" not in caplog.text
    assert capture.STATUS["storage"]["seals_held"] == {}


@pytest.mark.parametrize(
    "storage, archive, why",
    [
        ({"prune_seals": False}, {}, None),
        ({"prune_seals": "no"}, {}, None),  # a string is not the owner's yes
        ({}, {"enabled": False}, "no rsync archive copies the seals"),
        ({}, {"include_seals": False}, "no rsync archive copies the seals"),
        ({}, {"dest": "/absent-mount"}, "no rsync archive copies the seals"),
        ({"keep_nights": 0}, {}, "keep_nights is 0"),
    ],
)
def test_the_prune_is_off_by_default_and_says_why_it_cannot_run(tmp_path, monkeypatch, caplog, storage, archive, why):
    with caplog.at_level(logging.WARNING):
        assert _poll(monkeypatch, tmp_path, storage=storage, archive=archive, polls=2) == []
    assert caplog.text.count("prune_seals is on") == (1 if why else 0)
    assert (why or "") in caplog.text
    assert os.path.exists(str(tmp_path / "outbox" / OLD))
    assert capture.STATUS["storage"]["seals_held"] == {}


@pytest.mark.parametrize("value, named", [("reports", True), ("true", True), (1, True), (False, False), (None, False)])
def test_a_value_that_is_no_setting_is_named_and_deletes_nothing(tmp_path, monkeypatch, caplog, value, named):
    with caplog.at_level(logging.WARNING):
        assert _poll(monkeypatch, tmp_path, storage={"prune_seals": value}, polls=2) == []
    line = f"storage: prune_seals is {value!r}; the values are true, false and report — no seal is deleted"
    assert caplog.text.count(line) == (1 if named else 0)
    assert os.path.exists(str(tmp_path / "outbox" / OLD))


@pytest.mark.parametrize("value", [True, "report"])
def test_a_value_that_is_a_setting_is_not_named(tmp_path, monkeypatch, caplog, value):
    with caplog.at_level(logging.WARNING):
        _poll(monkeypatch, tmp_path, ([], {}, True), storage={"prune_seals": value})
    assert "the values are true, false and report" not in caplog.text


def test_the_report_mode_names_what_it_would_delete_and_says_so_once(tmp_path, monkeypatch, caplog):
    held = {OLDER: "the archive does not hold the same bytes"}
    with caplog.at_level(logging.INFO):
        calls = _poll(
            monkeypatch, tmp_path, ([OLD], held, False), ([OLD], held, True), storage={"prune_seals": "report"}, polls=3
        )
    assert len(calls) == 2
    assert capture.STATUS["storage"]["seals_ready"] == [OLD] and capture.STATUS["storage"]["seals_held"] == held
    assert caplog.text.count(f"prune_seals would delete 1 seal(s): {OLD}") == 1 and "pruned" not in caplog.text


def test_the_report_mode_proves_the_copy_and_keeps_the_seal(tmp_path, monkeypatch):
    path = _seal(tmp_path, OLD)
    asked = _confirm(monkeypatch, (True, True))
    assert _run(seal_prune.prune_copied(str(tmp_path), [OLD], TARGET, delete=False)) == ([OLD], {}, True)
    assert len(asked) == 1 and os.path.exists(path)


def test_the_key_is_off_when_the_config_does_not_name_it(tmp_path, monkeypatch):
    storage = {"poll_sec": 0.01, "keep_nights": 5}
    os.makedirs(str(tmp_path / "captures" / "2026-06-30"))
    _seal(tmp_path / "outbox", OLD)
    asked = _confirm(monkeypatch)
    _stop_after(monkeypatch, 1)
    _run(capture.storage_poller({"storage": storage, "archive": {"enabled": True, "target": TARGET}}, str(tmp_path)))
    assert asked == [] and os.path.exists(str(tmp_path / "outbox" / OLD))


def test_the_low_disk_alert_names_the_held_seals_when_the_prune_is_on(tmp_path, monkeypatch, caplog):
    monkeypatch.setattr(capture.diskguard, "as_gb", lambda n: 1.5)
    with caplog.at_level(logging.WARNING):
        _poll(monkeypatch, tmp_path, ([], {OLD: "x"}, True), storage={"min_free_gb": 10**9})
    clause = caplog.text.split("sits in the seal outbox")[1].splitlines()[0]
    assert clause == f" ({tmp_path / 'outbox'}); 1 old seal(s) are held."


# ── the audit after a prune ──────────────────────────────────────────────────────────────────────────


def test_the_archive_copy_is_held_against_the_record_that_the_prune_left(tmp_path):
    from test_seal_audit import _box

    cfg, sp = _box(tmp_path)
    arch = tmp_path / "nas"
    arch.mkdir()
    copy = str(arch / os.path.basename(sp))
    shutil.move(sp, copy)
    states, why = seal_audit.audit(os.path.dirname(sp), [str(arch)], key_dir=os.path.join(cfg["root"], "keys"))
    assert why is None and list(states) == [copy]
    assert states[copy]["state"] == "verified" and states[copy]["how"] != "unseal"
