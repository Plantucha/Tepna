# tepna-capture — tests/test_seal_audit.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""capture-host/seal_audit.py — the nightly seal audit (CAPTURE-NIGHT-SEAL §6): verified by the write-time hash when the bytes did not
move, by the full reader when they did, a stale archive copy refused as `revision`, a key never minted,
and a log line only when a seal's state changes."""

from __future__ import annotations

import datetime as dt
import json
import os
import shutil
import sys

import pytest

import seal_audit as SA
import sealbox
import unseal
import verdict
from tests.test_verdict import js_validate

NIGHT = "2026-09-19"
NAMED = {"boxId": "box1", "night": NIGHT}  # a stubbed header names the box and night of its file
OTHER = "box1-2026-09-18.tepna"


def _seal_other(cfg, dest):
    """A seal of night 2026-09-18, written to `dest` only: an archive seal with no outbox seal of its name."""
    night = os.path.join(cfg["root"], "captures", OTHER[5:15])
    os.makedirs(night)
    open(os.path.join(night, "Polar_H10_X_0_ECG.txt"), "w").write("a;b\n1;2\n")
    kd = os.path.join(cfg["root"], "keys")
    key, _ = sealbox.load_or_create_signing_key(kd)
    store, _ = sealbox.load_or_create_card_store(kd)
    out = os.path.join(cfg["root"], "elsewhere")
    sealbox.seal_or_reissue(
        night,
        outbox=out,
        box_id="box1",
        night=OTHER[5:15],
        store=store,
        signing_key=key,
        cfg={"seal": {"research_consent": None}},
        version=None,
        commit=None,
    )
    shutil.copy(os.path.join(out, OTHER), os.path.join(dest, OTHER))


def _both(o):
    verdict.validate(o)
    js_validate(o)


def _box(tmp_path, *, files=1):
    """A box root with one settled night sealed into its outbox; returns (cfg, seal path)."""
    root = tmp_path / "srv"
    night = root / "captures" / NIGHT
    night.mkdir(parents=True)
    for i in range(files):
        (night / f"Polar_H10_X_{i}_ECG.txt").write_text("a;b\n1;2\n")
    kd, ob = str(root / "keys"), str(root / "outbox")
    key, _ = sealbox.load_or_create_signing_key(kd)
    store, _ = sealbox.load_or_create_card_store(kd)
    sealbox.seal_or_reissue(
        str(night),
        outbox=ob,
        box_id="box1",
        night=NIGHT,
        store=store,
        signing_key=key,
        cfg={"seal": {"research_consent": None}},
        version=None,
        commit=None,
    )
    cfg = {"root": str(root), "seal": {"enabled": True}}
    return cfg, os.path.join(ob, f"box1-{NIGHT}.tepna")


def _reissue(cfg):
    """A post-close writer lands; the box re-issues the night at revision 2."""
    root = cfg["root"]
    kd = os.path.join(root, "keys")
    open(os.path.join(root, "captures", NIGHT, "BACKCHECK-VERDICT.json"), "w").write("{}")
    key, _ = sealbox.load_or_create_signing_key(kd)
    store, _ = sealbox.load_or_create_card_store(kd)
    o = sealbox.seal_or_reissue(
        os.path.join(root, "captures", NIGHT),
        outbox=os.path.join(root, "outbox"),
        box_id="box1",
        night=NIGHT,
        store=store,
        signing_key=key,
        cfg={"seal": {"research_consent": None}},
        version=None,
        commit=None,
    )
    assert o["status"] == "PASS" and o["result"]["revision"] == 2


def _flip(path, at=-40):
    b = bytearray(open(path, "rb").read())
    b[at] ^= 0x01
    open(path, "wb").write(bytes(b))


def _log(cfg):
    p = os.path.join(cfg["root"], "seal-audit", "log.jsonl")
    return [json.loads(x) for x in open(p)] if os.path.exists(p) else []


# ── the nightly run ───────────────────────────────────────────────────────────────────────────────────


def test_a_quiet_second_night_verifies_by_hash_and_logs_nothing(tmp_path):
    cfg, sp = _box(tmp_path)
    at = dt.datetime(2026, 9, 20, 14, 30, tzinfo=dt.timezone.utc)
    o, moved = SA.run(cfg, now=at)
    _both(o)
    assert o["status"] == "PASS" and o["population"] == {"checked": 1, "eligible": 1, "excluded": 0}
    assert o["result"]["verified_by_hash"] == 1 and o["result"]["verified_by_reader"] == 0
    assert [c["event"] for c in moved] == ["new"] and len(_log(cfg)) == 1
    assert _log(cfg)[0]["at"] == at.isoformat(timespec="seconds")
    o2, moved2 = SA.run(cfg)
    assert o2["status"] == "PASS" and moved2 == [] and len(_log(cfg)) == 1  # state unchanged ⇒ no report
    latest = json.load(open(os.path.join(cfg["root"], "seal-audit", "latest.verdict.json")))
    assert latest["gate"] == "seal-audit" and latest["status"] == "PASS"
    assert not any(n.startswith("seal-audit") for n in os.listdir(os.path.dirname(sp)))  # outbox untouched


def test_the_poller_tick_after_the_write_keeps_the_hash_record(tmp_path):
    """The defect this unit fixed: a NOT_APPLICABLE tick overwrote the PASS record and its sha256."""
    cfg, sp = _box(tmp_path)
    kd = os.path.join(cfg["root"], "keys")
    key, _ = sealbox.load_or_create_signing_key(kd)
    store, _ = sealbox.load_or_create_card_store(kd)
    before = open(sp + ".verdict.json").read()
    o = sealbox.seal_or_reissue(
        os.path.join(cfg["root"], "captures", NIGHT),
        outbox=os.path.dirname(sp),
        box_id="box1",
        night=NIGHT,
        store=store,
        signing_key=key,
        cfg={"seal": {"research_consent": None}},
        version=None,
        commit=None,
    )
    assert o["status"] == "NOT_APPLICABLE"
    assert open(sp + ".verdict.json").read() == before
    assert SA.write_time_record(sp)[0] == SA.sha256_file(sp)


def test_a_flipped_byte_is_refused_by_the_reader_and_reported_once(tmp_path):
    cfg, sp = _box(tmp_path)
    SA.run(cfg)
    _flip(sp)
    o, moved = SA.run(cfg)
    _both(o)
    assert o["status"] == "FAIL" and o["population"] == {"checked": 1, "eligible": 1, "excluded": 0}
    kind = o["result"]["refused"][os.path.basename(sp)]
    assert kind in unseal.KINDS and kind in o["reason"]
    assert moved == [
        {
            "seal": sp,
            "event": "changed",
            "was": "verified",
            "state": "refused",
            "kind": kind,
            "reason": moved[0]["reason"],
            "bytes_changed": True,
            "anchor": None,
        }
    ]
    assert moved[0]["reason"].startswith(kind + ":")
    o3, moved3 = SA.run(cfg)
    assert o3["status"] == "FAIL" and moved3 == [] and len(_log(cfg)) == 2  # still refused: no new state


def test_a_reissue_moves_the_bytes_and_still_verifies_by_hash(tmp_path):
    cfg, sp = _box(tmp_path)
    SA.run(cfg)
    _reissue(cfg)
    o, moved = SA.run(cfg)
    assert o["status"] == "PASS" and o["result"]["verified_by_hash"] == 1
    assert moved[0]["event"] == "changed" and moved[0]["bytes_changed"] is True and moved[0]["state"] == "verified"


def test_an_archive_copy_is_held_against_the_outbox_seal_and_a_stale_one_is_refused(tmp_path):
    cfg, sp = _box(tmp_path)
    arch = tmp_path / "nas"
    arch.mkdir()
    shutil.copy(sp, arch / os.path.basename(sp))  # revision 1 copied off the box
    cfg["seal"]["audit_dirs"] = [str(arch), cfg["seal"].get("outbox") or os.path.dirname(sp), ""]
    o, _ = SA.run(cfg)
    assert o["status"] == "PASS" and o["result"]["seals"] == 2 and o["result"]["verified_by_hash"] == 2
    _reissue(cfg)  # the outbox moves to revision 2; the archive still holds revision 1
    o, moved = SA.run(cfg)
    assert o["status"] == "FAIL" and o["result"]["refused"] == {os.path.basename(sp): "revision"}
    assert {c["seal"] for c in moved} == {sp, str(arch / os.path.basename(sp))}


def test_a_seal_with_no_record_goes_through_the_reader(tmp_path):
    cfg, sp = _box(tmp_path)
    os.unlink(sp + ".verdict.json")
    o, _ = SA.run(cfg)
    assert o["status"] == "PASS" and o["result"]["verified_by_reader"] == 1
    assert o["result"]["verified_by_hash"] == 0  # a verify by the reader is not counted as one by hash


def test_a_vanished_seal_is_a_change(tmp_path):
    cfg, sp = _box(tmp_path)
    SA.run(cfg)
    os.unlink(sp)
    o, moved = SA.run(cfg)
    _both(o)
    assert o["status"] == "NOT_APPLICABLE" and o["population"] == {"checked": 0, "eligible": 0, "excluded": 0}
    assert moved == [{"seal": sp, "event": "gone", "was": "verified"}]


def test_missing_keys_are_NOT_RUN_and_no_key_is_minted(tmp_path):
    cfg, sp = _box(tmp_path)
    SA.run(cfg)
    kd = os.path.join(cfg["root"], "keys")
    os.unlink(os.path.join(kd, sealbox.SIGNING_NAME))
    o, moved = SA.run(cfg)
    _both(o)
    assert o["status"] == "NOT_RUN" and "nothing was audited" in o["reason"] and moved == []
    assert not os.path.exists(os.path.join(kd, sealbox.SIGNING_NAME))
    # the state of the last real audit is kept, so the next real audit compares with it
    st = json.load(open(os.path.join(cfg["root"], "seal-audit", "state.json")))
    assert list(st["seals"]) == [sp]


def test_an_unreadable_state_file_reads_every_seal_as_new(tmp_path):
    cfg, sp = _box(tmp_path)
    os.makedirs(os.path.join(cfg["root"], "seal-audit"))
    open(os.path.join(cfg["root"], "seal-audit", "state.json"), "w").write("{not json")
    _, moved = SA.run(cfg)
    assert [c["event"] for c in moved] == ["new"]


def test_sealing_off_examines_and_writes_nothing(tmp_path):
    cfg, sp = _box(tmp_path)
    cfg["seal"]["enabled"] = False
    assert SA.run(cfg) == (None, [])
    assert not os.path.exists(os.path.join(cfg["root"], "seal-audit"))
    assert SA.run({"seal": None}) == (None, [])


def test_explicit_outbox_and_key_dir_are_honoured(tmp_path):
    cfg, sp = _box(tmp_path)
    ob, kd = str(tmp_path / "elsewhere" / "ob"), str(tmp_path / "elsewhere" / "kd")
    shutil.move(os.path.dirname(sp), ob)
    shutil.move(os.path.join(cfg["root"], "keys"), kd)
    cfg["seal"].update(outbox=ob, key_dir=kd)
    o, _ = SA.run(cfg)
    assert o["status"] == "PASS" and o["result"]["verified_by_hash"] == 1
    assert o["evidence"] == [SA.TOOL, "capture-host/unseal.py", ob]


def test_the_files_written_are_exact_utf8_json_and_the_clock_is_utc(tmp_path):
    cfg, sp = _box(tmp_path)
    SA.run(cfg, commit="abc1234")
    d = os.path.join(cfg["root"], "seal-audit")
    raw = open(os.path.join(d, "state.json"), "rb").read()
    st = json.loads(raw)
    assert raw == json.dumps(st, indent=1, sort_keys=True).encode()
    assert st["at"].endswith("+00:00")  # an aware UTC clock, never the box's naive local time
    line = open(os.path.join(d, "log.jsonl"), "rb").read()
    assert line == (json.dumps(json.loads(line), sort_keys=True) + "\n").encode()
    entry = json.loads(line)
    assert sorted(entry) == ["at", "changes", "status"] and entry["status"] == "PASS" and entry["changes"]
    assert json.load(open(os.path.join(d, "latest.verdict.json")))["producedBy"]["commit"] == "abc1234"


def test_an_outbox_seal_older_than_its_record_is_refused_as_revision(tmp_path):
    cfg, sp = _box(tmp_path)
    rev1 = open(sp, "rb").read()
    _reissue(cfg)  # the record beside the seal now names revision 2
    open(sp, "wb").write(rev1)
    o, _ = SA.run(cfg)
    assert o["status"] == "FAIL" and o["result"]["refused"] == {os.path.basename(sp): "revision"}


def test_each_archive_dir_is_audited_once_and_an_archive_only_seal_goes_through_the_reader(tmp_path):
    cfg, sp = _box(tmp_path)
    arch = tmp_path / "nas"
    arch.mkdir()
    _seal_other(cfg, str(arch))  # no outbox seal of this name: no reference hash, no revision
    cfg["seal"]["audit_dirs"] = [os.path.dirname(sp), str(arch), str(arch)]
    o, moved = SA.run(cfg)
    # The reader passes the copy, but no outbox seal holds its revision: a stale copy would pass too.
    assert o["status"] == "UNKNOWN" and o["result"]["seals"] == 2
    assert o["population"] == {"checked": 1, "eligible": 2, "excluded": 1}
    assert o["result"]["verified_by_hash"] == 1 and o["result"]["verified_by_reader"] == 0
    assert o["result"]["not_judged"] == {OTHER: "unreferenced"} and f"{OTHER} (unreferenced)" in o["reason"]
    assert [c["seal"] for c in moved] == [str(arch / OTHER), sp]


def test_an_archive_copy_whose_name_the_outbox_holds_is_still_verified_by_the_reader(tmp_path):
    """The `unreferenced` state binds only when the outbox holds no seal of that name. A copy of an
    outbox seal with other bytes goes through the reader WITH the outbox revision as its floor."""
    cfg, sp = _box(tmp_path)
    pin, store = _keys(cfg)
    held = SA.audit_one(sp, ref_sha=None, known_revision=None, store=store, pin=pin)
    assert held["state"] == "verified" and held["how"] == "unseal" and held["reason"] is None
    loose = SA.audit_one(sp, ref_sha=None, known_revision=None, store=store, pin=pin, referenced=False)
    assert loose["state"] == "unreferenced" and loose["how"] == "unseal" and "revision" in loose["reason"]
    assert "unreferenced" not in SA.DECIDED


def test_a_refused_archive_copy_with_no_outbox_seal_still_reads_refused(tmp_path):
    cfg, sp = _box(tmp_path)
    pin, store = _keys(cfg)
    _flip(sp)
    loose = SA.audit_one(sp, ref_sha=None, known_revision=None, store=store, pin=pin, referenced=False)
    assert loose["state"] == "refused" and loose["kind"] in unseal.KINDS


def test_bytes_that_move_under_the_reader_read_unknown_never_verified(tmp_path, monkeypatch):
    """The digest and the verdict must judge the same bytes. A writer that replaces the file between
    the hash and the reader splits the pair, so the entry names the move and stays out of DECIDED."""
    cfg, sp = _box(tmp_path)
    pin, store = _keys(cfg)
    real = unseal.verdict
    first = SA.sha256_file(sp)

    def then_rewrite(path, **kw):
        v = real(path, **kw)
        with open(path, "ab") as fh:
            fh.write(b"late")
        return v

    monkeypatch.setattr(unseal, "verdict", then_rewrite)
    e = SA.audit_one(sp, ref_sha=None, known_revision=None, store=store, pin=pin)
    assert e["state"] == "unknown" and e["reason"] == "the bytes changed during the audit"
    assert e["sha256"] == first and e["how"] is None


def test_a_refusal_on_bytes_that_moved_under_the_reader_reads_unknown(tmp_path, monkeypatch):
    cfg, sp = _box(tmp_path)
    pin, store = _keys(cfg)

    def fail_then_rewrite(path, **kw):
        with open(path, "ab") as fh:
            fh.write(b"late")
        return {"status": "FAIL", "reason": "oxum: a: b"}

    monkeypatch.setattr(unseal, "verdict", fail_then_rewrite)
    e = SA.audit_one(sp, ref_sha=None, known_revision=None, store=store, pin=pin)
    assert e["state"] == "unknown" and e["kind"] is None


def test_a_seal_gone_after_the_reader_reads_unreadable(tmp_path, monkeypatch):
    cfg, sp = _box(tmp_path)
    pin, store = _keys(cfg)
    real = unseal.verdict

    def then_remove(path, **kw):
        v = real(path, **kw)
        os.unlink(path)
        return v

    monkeypatch.setattr(unseal, "verdict", then_remove)
    e = SA.audit_one(sp, ref_sha=None, known_revision=None, store=store, pin=pin)
    assert e["state"] == "unreadable" and e["how"] is None and os.path.basename(sp) in e["reason"]


def test_a_refusal_that_names_a_new_entry_has_moved():
    """Same kind, same bytes, a new reason: the journal names it, and a repeat stays quiet."""
    a = {"state": "refused", "kind": "manifest", "reason": "manifest: entry a", "sha256": "aa", "anchor": None}
    b = {**a, "reason": "manifest: entry b"}
    assert SA.changes({"p": a}, {"p": a}) == []
    moved = SA.changes({"p": a}, {"p": b})
    assert len(moved) == 1 and moved[0]["reason"] == "manifest: entry b" and moved[0]["bytes_changed"] is False


def test_an_absent_audit_dir_keeps_its_stored_seals_and_the_verdict_names_it(tmp_path):
    cfg, sp = _box(tmp_path)
    arch = tmp_path / "nas"
    arch.mkdir()
    copy = str(arch / os.path.basename(sp))
    shutil.copy(sp, copy)
    cfg["seal"]["audit_dirs"] = [str(arch)]
    o, _ = SA.run(cfg)
    assert o["status"] == "PASS" and o["result"]["absent_dirs"] == {}
    state_path = os.path.join(cfg["root"], "seal-audit", "state.json")
    stored = json.load(open(state_path, "rb"))["seals"][copy]
    os.rename(arch, tmp_path / "nas-unmounted")
    o, moved = SA.run(cfg)
    # Changed on purpose (Tern HXT-30): this pinned `moved == []`, so a lost archive printed nothing.
    # The seal is still not `gone` (nobody looked); the DIRECTORY event is the one change.
    assert moved == [{"dir": str(arch), "event": "unavailable", "why": "is absent", "kept": 1}]
    assert o["status"] == "UNKNOWN"
    assert o["reason"] == f"audit dir {arch} is absent (1 stored seal(s) kept, not judged)"
    assert o["population"] == {"checked": 1, "eligible": 2, "excluded": 1}
    assert o["result"]["absent_dirs"] == {str(arch): 1} and o["result"]["seals"] == 1
    assert o["result"]["empty_dirs"] == []
    assert json.load(open(state_path, "rb"))["seals"][copy] == stored
    assert SA.run(cfg)[1] == []  # still absent: no new state, so a quiet night
    os.rename(tmp_path / "nas-unmounted", arch)
    o, moved = SA.run(cfg)
    assert o["status"] == "PASS" and moved == [{"dir": str(arch), "event": "back", "was": "is absent"}]
    assert SA.run(cfg)[1] == []


def test_an_empty_mountpoint_where_the_archive_was_is_unavailable_not_an_archive_with_no_seal(tmp_path):
    """Tern HXT-30: with the share unmounted, its empty mountpoint stays. `isdir` passed it, the run read
    PASS over the outbox seal alone, and the state file moved the archive copy to `gone`."""
    cfg, sp = _box(tmp_path)
    arch = tmp_path / "nas"
    arch.mkdir()
    copy = str(arch / os.path.basename(sp))
    shutil.copy(sp, copy)
    cfg["seal"]["audit_dirs"] = [str(arch)]
    assert SA.run(cfg)[0]["status"] == "PASS"
    state_path = os.path.join(cfg["root"], "seal-audit", "state.json")
    stored = json.load(open(state_path, "rb"))["seals"][copy]
    os.rename(arch, tmp_path / "nas-mounted-elsewhere")
    arch.mkdir()  # the empty mountpoint
    o, moved = SA.run(cfg)
    assert moved == [{"dir": str(arch), "event": "unavailable", "why": "lists no seal", "kept": 1}]
    assert o["status"] == "UNKNOWN"
    assert o["reason"] == f"audit dir {arch} lists no seal (1 stored seal(s) kept, not judged)"
    assert o["population"] == {"checked": 1, "eligible": 2, "excluded": 1}
    assert o["result"]["absent_dirs"] == {str(arch): 1} and o["result"]["empty_dirs"] == [str(arch)]
    saved = json.load(open(state_path, "rb"))
    assert saved["seals"][copy] == stored and saved["unavailable_dirs"] == {str(arch): "lists no seal"}
    o, moved = SA.run(cfg)  # night 3: the same state, so nothing printed, and still never a PASS
    assert moved == [] and o["status"] == "UNKNOWN"
    assert json.load(open(state_path, "rb"))["seals"][copy] == stored
    os.rmdir(arch)  # the mountpoint itself goes: a new reason is a new state
    o, moved = SA.run(cfg)
    assert moved == [{"dir": str(arch), "event": "unavailable", "why": "is absent", "kept": 1}]


def test_an_empty_audit_dir_on_its_first_run_is_never_a_pass(tmp_path):
    """No stored entry to keep, and still no copy verified: the archive holds nothing to judge."""
    cfg, _ = _box(tmp_path)
    arch = tmp_path / "nas"
    arch.mkdir()
    cfg["seal"]["audit_dirs"] = [str(arch)]
    o, moved = SA.run(cfg)
    assert o["status"] == "UNKNOWN"
    assert o["reason"] == f"audit dir {arch} lists no seal (0 stored seal(s) kept, not judged)"
    assert o["population"] == {"checked": 1, "eligible": 1, "excluded": 0}
    assert moved[-1] == {"dir": str(arch), "event": "unavailable", "why": "lists no seal", "kept": 0}


def test_a_doubled_slash_in_the_configured_dir_still_keeps_its_stored_seal(tmp_path):
    """Tern HXT-30: a stored path keeps the configured `//`. A raw path held against a normalised one
    matched nothing, so the audit kept 0 seals and dropped the entry from the state file."""
    cfg, sp = _box(tmp_path)
    arch = tmp_path / "nas"
    arch.mkdir()
    shutil.copy(sp, str(arch / os.path.basename(sp)))
    spelled = str(tmp_path) + "//nas"
    cfg["seal"]["audit_dirs"] = [spelled]
    assert SA.run(cfg)[0]["status"] == "PASS"
    state_path = os.path.join(cfg["root"], "seal-audit", "state.json")
    key = spelled + "/" + os.path.basename(sp)
    stored = json.load(open(state_path, "rb"))["seals"][key]
    shutil.rmtree(arch)
    o, _ = SA.run(cfg)
    assert o["reason"] == f"audit dir {spelled} is absent (1 stored seal(s) kept, not judged)"
    assert json.load(open(state_path, "rb"))["seals"][key] == stored


def test_a_state_file_with_no_readable_dir_record_reads_every_dir_as_newly_unavailable(tmp_path):
    cfg, _ = _box(tmp_path)
    cfg["seal"]["audit_dirs"] = [str(tmp_path / "gone")]
    out_dir = os.path.join(cfg["root"], "seal-audit")
    os.makedirs(out_dir, exist_ok=True)
    with open(os.path.join(out_dir, "state.json"), "w") as fh:
        json.dump({"seals": {}, "unavailable_dirs": ["not", "a", "mapping"]}, fh)
    _, moved = SA.run(cfg)
    assert moved[-1] == {"dir": str(tmp_path / "gone"), "event": "unavailable", "why": "is absent", "kept": 0}


def test_dir_changes_names_a_new_reason_and_a_return_and_nothing_that_held():
    assert SA.dir_changes({"/a": "is absent"}, {"/a": "is absent"}, {"/a": 1}) == []
    assert SA.dir_changes({"/a": "is absent"}, {"/a": "lists no seal"}, {"/a": 2}) == [
        {"dir": "/a", "event": "unavailable", "why": "lists no seal", "kept": 2}
    ]
    assert SA.dir_changes({"/b": "lists no seal", "/a": "is absent"}, {}, {}) == [
        {"dir": "/a", "event": "back", "was": "is absent"},
        {"dir": "/b", "event": "back", "was": "lists no seal"},
    ]
    assert SA.dir_changes({}, {"/b": "is absent", "/a": "is absent"}, {"/a": 0, "/b": 3}) == [
        {"dir": "/a", "event": "unavailable", "why": "is absent", "kept": 0},
        {"dir": "/b", "event": "unavailable", "why": "is absent", "kept": 3},
    ]


def test_two_unavailable_archives_each_keep_and_count_only_their_own_seal(tmp_path):
    cfg, sp = _box(tmp_path)
    a, b = tmp_path / "nas-a", tmp_path / "nas-b"
    for d in (a, b):
        d.mkdir()
        shutil.copy(sp, str(d / os.path.basename(sp)))
    cfg["seal"]["audit_dirs"] = [str(a), str(b)]
    assert SA.run(cfg)[0]["status"] == "PASS"
    shutil.rmtree(a)
    shutil.rmtree(b)
    b.mkdir()
    o, moved = SA.run(cfg)
    assert o["result"]["absent_dirs"] == {str(a): 1, str(b): 1}
    assert o["population"] == {"checked": 1, "eligible": 3, "excluded": 2}
    assert [m["why"] for m in moved] == ["is absent", "lists no seal"]
    seals = json.load(open(os.path.join(cfg["root"], "seal-audit", "state.json"), "rb"))["seals"]
    assert sorted(os.path.dirname(p) for p in seals) == sorted([os.path.dirname(sp), str(a), str(b)])


def test_a_dir_judged_unavailable_is_not_listed_afterwards(tmp_path, monkeypatch):
    """Decided once, before the listing (Tern HXT-30, the LOG note). A seal that lands between the two
    reads must not be audited inside a directory the verdict already names as unavailable."""
    cfg, sp = _box(tmp_path)
    arch = tmp_path / "nas"
    arch.mkdir()
    shutil.copy(sp, str(arch / os.path.basename(sp)))
    cfg["seal"]["audit_dirs"] = [str(arch)]
    monkeypatch.setattr(SA, "absent_dirs", lambda dirs, outbox: {str(arch): "lists no seal"})
    o, _ = SA.run(cfg)
    assert o["result"]["seals"] == 1 and o["status"] == "UNKNOWN"
    assert o["population"] == {"checked": 1, "eligible": 1, "excluded": 0}


def test_an_absent_audit_dir_on_a_box_with_no_seal_yet_is_unknown_not_no_seal(tmp_path):
    o = SA.verdict_of({}, None, evidence=[SA.TOOL], absent={"/mnt/nas": 0})
    assert (
        o["status"] == "UNKNOWN" and o["reason"] == "audit dir /mnt/nas is absent (0 stored seal(s) kept, not judged)"
    )
    assert o["population"] == {"checked": 0, "eligible": 0, "excluded": 0}
    assert SA.verdict_of({}, None, evidence=[SA.TOOL])["status"] == "NOT_APPLICABLE"
    assert SA.verdict_of({}, None, evidence=[SA.TOOL], absent={})["status"] == "NOT_APPLICABLE"


def test_a_box_config_with_no_root_reads_the_box_default_root(monkeypatch):
    """No `root` key means the capture box's own tree. The run must never fall back to a relative path."""

    class Stop(Exception):
        pass

    def makedirs(path, **kw):
        raise Stop(path)

    monkeypatch.setattr(SA.os, "makedirs", makedirs)
    with pytest.raises(Stop) as e:
        SA.run({"seal": {"enabled": True}})
    assert e.value.args[0] == "/srv/tepna/seal-audit"


def test_the_outbox_listed_as_an_audit_dir_is_never_an_absent_audit_dir(tmp_path):
    """A new box has no outbox yet. That is "no seal yet", even when the config also lists it to audit."""
    cfg, sp = _box(tmp_path)
    ob = os.path.dirname(sp)
    shutil.rmtree(ob)
    cfg["seal"]["audit_dirs"] = [ob]
    o, moved = SA.run(cfg)
    assert (o["status"], o["reason"], moved) == ("NOT_APPLICABLE", "no sealed night exists yet", [])


def test_two_refused_and_two_not_judged_seals_are_each_named_in_the_reason():
    refused = {
        "b.tepna": {"state": "refused", "kind": "revision", "how": None},
        "a.tepna": {"state": "refused", "kind": "oxum", "how": None},
    }
    o = SA.verdict_of(refused, None, evidence=[SA.TOOL])
    assert o["status"] == "FAIL" and o["reason"] == "refused: a.tepna (oxum), b.tepna (revision)"
    odd = {
        "d.tepna": {"state": "unreadable", "kind": None, "how": None},
        "c.tepna": {"state": "unknown", "kind": None, "how": None},
    }
    o = SA.verdict_of(odd, None, evidence=[SA.TOOL])
    assert o["status"] == "UNKNOWN" and o["reason"] == "not judged: c.tepna (unknown), d.tepna (unreadable)"


def test_an_absent_audit_dir_joins_a_refusal_and_a_not_judged_seal_in_the_reason():
    refused = {"a.tepna": {"state": "refused", "kind": "oxum", "how": None}}
    o = SA.verdict_of(refused, None, evidence=[SA.TOOL], absent={"/n": 2, "/m": 1})
    assert o["status"] == "FAIL" and o["reason"] == (
        "refused: a.tepna (oxum); audit dir /n is absent (2 stored seal(s) kept, not judged); "
        "audit dir /m is absent (1 stored seal(s) kept, not judged)"
    )
    assert o["population"] == {"checked": 1, "eligible": 4, "excluded": 3}
    odd = {"b.tepna": {"state": "unreadable", "kind": None, "how": None}}
    o = SA.verdict_of(odd, None, evidence=[SA.TOOL], absent={"/n": 2})
    assert o["status"] == "UNKNOWN" and o["reason"] == (
        "not judged: b.tepna (unreadable); audit dir /n is absent (2 stored seal(s) kept, not judged)"
    )


def test_absent_dirs_names_each_configured_dir_that_does_not_exist_once_and_never_the_outbox(tmp_path):
    # Changed on purpose (Tern HXT-30): `here` was an empty directory, which now reads `lists no seal`.
    here = str(tmp_path)
    (tmp_path / "a.tepna").write_bytes(b"x")
    gone, ob = str(tmp_path / "gone"), str(tmp_path / "outbox")
    assert SA.absent_dirs([here, gone, gone, ob], ob) == {gone: "is absent"}
    # the outbox FIRST: skipping it must not end the walk over the dirs after it
    assert SA.absent_dirs([ob, gone], ob) == {gone: "is absent"}
    assert SA.absent_dirs([], ob) == {}


def test_absent_dirs_reads_a_dir_that_lists_no_seal_as_unavailable(tmp_path):
    full, empty, other = tmp_path / "full", tmp_path / "empty", tmp_path / "other"
    for d in (full, empty, other):
        d.mkdir()
    (full / "n.tepna").write_bytes(b"x")
    (other / "n.tepna.verdict.json").write_bytes(b"{}")  # a sidecar alone is not a seal
    got = SA.absent_dirs([str(full), str(empty), str(other)], str(tmp_path / "outbox"))
    assert got == {str(empty): "lists no seal", str(other): "lists no seal"}


def test_kept_entries_reads_a_doubled_slash_on_either_side():
    prev = {"/n//a.tepna": {"state": "verified"}, "/n/b.tepna": {"state": "refused"}, "/m/c.tepna": {}}
    assert SA.kept_entries(prev, ["/n"]) == {"/n//a.tepna": {"state": "verified"}, "/n/b.tepna": {"state": "refused"}}
    assert SA.kept_entries(prev, {"/n//": "is absent"}) == {
        "/n//a.tepna": {"state": "verified"},
        "/n/b.tepna": {"state": "refused"},
    }


def test_kept_entries_carries_only_the_seals_of_an_absent_dir_and_reads_a_trailing_slash():
    prev = {"/n/a.tepna": {"state": "verified"}, "/n/sub/b.tepna": {"state": "verified"}, "/o/c.tepna": {}}
    assert SA.kept_entries(prev, ["/n/"]) == {"/n/a.tepna": {"state": "verified"}}
    assert SA.kept_entries(prev, []) == {}


@pytest.mark.parametrize(
    "was, now, moved", [("aa", None, None), (None, "aa", None), (None, None, None), ("aa", "bb", True)]
)
def test_bytes_changed_is_null_when_either_digest_is_absent(was, now, moved):
    a = {"state": "verified", "kind": None, "reason": None, "sha256": was, "anchor": None}
    b = {"state": "unreadable", "kind": None, "reason": "gone", "sha256": now, "anchor": None}
    assert SA.changes({"p": a}, {"p": b})[0]["bytes_changed"] is moved


# ── the pieces ────────────────────────────────────────────────────────────────────────────────────────


def test_seal_files_reads_only_finished_seals(tmp_path):
    assert SA.seal_files(str(tmp_path / "absent")) == []
    for n in ("a.tepna", "a.tepna.verdict.json", "b.tepna.rev.part", "card.html"):
        (tmp_path / n).write_text("x")
    assert SA.seal_files(str(tmp_path)) == [str(tmp_path / "a.tepna")]


@pytest.mark.parametrize(
    "content",
    [
        None,
        "{bad",
        json.dumps({"status": "FAIL", "result": {"sha256": "ab", "revision": 1}}),
        json.dumps({"status": "PASS", "result": None}),
        json.dumps([1]),
    ],
    ids=["absent", "malformed", "not-pass", "no-result", "not-an-object"],
)
def test_no_usable_record_is_absent(tmp_path, content):
    p = str(tmp_path / "s.tepna")
    if content is not None:
        open(p + ".verdict.json", "w").write(content)
    assert SA.write_time_record(p) == (None, None)


def test_a_record_with_wrongly_typed_fields_yields_none_for_each(tmp_path):
    p = str(tmp_path / "s.tepna")
    open(p + ".verdict.json", "w").write(json.dumps({"status": "PASS", "result": {"sha256": 3, "revision": "1"}}))
    assert SA.write_time_record(p) == (None, None)


def test_load_keys_refuses_a_non_ec_key_and_a_keyless_store(tmp_path):
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import rsa

    kd = tmp_path / "k"
    kd.mkdir()
    rsa_pem = rsa.generate_private_key(public_exponent=65537, key_size=1024).private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
    )
    (kd / sealbox.SIGNING_NAME).write_bytes(rsa_pem)
    with pytest.raises(ValueError, match="not an EC key"):
        SA.load_keys(str(kd))
    key, _ = sealbox.load_or_create_signing_key(str(tmp_path / "k2"))
    shutil.copy(tmp_path / "k2" / sealbox.SIGNING_NAME, kd / sealbox.SIGNING_NAME)
    (kd / sealbox.CARD_STORE_NAME).write_text(json.dumps({"keyId": 1}))
    with pytest.raises(ValueError, match="carries no keys"):
        SA.load_keys(str(kd))


def _keys(cfg):
    return SA.load_keys(os.path.join(cfg["root"], "keys"))


def test_audit_one_names_every_state_it_cannot_decide(tmp_path, monkeypatch):
    cfg, sp = _box(tmp_path)
    pin, store = _keys(cfg)
    gone = SA.audit_one(str(tmp_path / "gone.tepna"), ref_sha=None, known_revision=None, store=store, pin=pin)
    assert gone["state"] == "unreadable" and gone["sha256"] is None
    # a keyId the store does not hold
    o = SA.audit_one(sp, ref_sha=None, known_revision=None, store={"keys": {}}, pin=pin)
    assert o["state"] == "unverifiable" and "keyId 1" in o["reason"]
    # a header that is not a seal at all
    junk = tmp_path / "junk.tepna"
    junk.write_bytes(b"NOTASEAL")
    o = SA.audit_one(str(junk), ref_sha=None, known_revision=None, store=store, pin=pin)
    assert o["state"] == "refused" and o["kind"] == "magic"
    # the file goes between the hash and the header
    monkeypatch.setattr(unseal, "read_header", lambda p: (_ for _ in ()).throw(FileNotFoundError(p)))
    o = SA.audit_one(sp, ref_sha=None, known_revision=None, store=store, pin=pin)
    assert o["state"] == "unreadable" and o["sha256"] is not None


@pytest.mark.parametrize("status,state", [("NOT_RUN", "unreadable"), ("UNKNOWN", "unknown")])
def test_a_reader_that_examined_nothing_is_not_judged(tmp_path, monkeypatch, status, state):
    cfg, sp = _box(tmp_path)
    os.unlink(sp + ".verdict.json")
    monkeypatch.setattr(unseal, "verdict", lambda *a, **k: {"status": status, "reason": "x"})
    o, _ = SA.run(cfg)
    _both(o)
    assert o["status"] == "UNKNOWN" and o["population"] == {"checked": 0, "eligible": 1, "excluded": 1}
    assert o["result"]["not_judged"] == {os.path.basename(sp): state} and state in o["reason"]


def test_a_header_keyId_that_is_not_an_integer_is_unverifiable(tmp_path, monkeypatch):
    cfg, sp = _box(tmp_path)
    pin, store = _keys(cfg)
    monkeypatch.setattr(unseal, "read_header", lambda p: {**NAMED, "keyId": "1"})
    o = SA.audit_one(sp, ref_sha=None, known_revision=None, store=store, pin=pin)
    assert o["state"] == "unverifiable"


def test_changes_ignores_how_a_seal_was_verified():
    a = {"p": {"state": "verified", "kind": None, "sha256": "x", "how": "hash"}}
    b = {"p": {"state": "verified", "kind": None, "sha256": "x", "how": "unseal"}}
    assert SA.changes(a, b) == []


# ── the sample and the command line ───────────────────────────────────────────────────────────────────


def test_the_sample_is_a_pass_over_one_seal_verified_by_hash():
    o = SA.verdict_sample()
    _both(o)
    assert o["status"] == "PASS" and o["result"]["verified_by_hash"] == 1


def test_the_sample_without_cryptography_is_NOT_RUN(monkeypatch):
    monkeypatch.setitem(sys.modules, "sealbox", None)
    o = SA.verdict_sample()
    _both(o)
    assert o["status"] == "NOT_RUN" and "not importable" in o["reason"]


def test_the_sample_whose_seal_was_not_written_is_NOT_RUN_with_the_sealer_reason(monkeypatch):
    monkeypatch.setattr(sealbox, "seal_or_reissue", lambda *a, **k: {"status": "UNKNOWN", "reason": "no RFC 6979"})
    o = SA.verdict_sample()
    _both(o)
    assert o["status"] == "NOT_RUN" and "UNKNOWN: no RFC 6979" in o["reason"]


def test_main_prints_an_archive_that_went_unavailable_once_to_the_journal(tmp_path, capsys):
    """Tern HXT-30: a lost archive printed nothing and logged nothing, so a timer read a quiet night."""
    cfg, sp = _box(tmp_path)
    arch = tmp_path / "nas"
    arch.mkdir()
    shutil.copy(sp, str(arch / os.path.basename(sp)))
    cfg["seal"]["audit_dirs"] = [str(arch)]
    p = tmp_path / "c.yaml"
    p.write_text(json.dumps(cfg))
    assert SA.main(["--config", str(p)]) == 0
    capsys.readouterr()
    shutil.rmtree(arch)
    arch.mkdir()
    assert SA.main(["--config", str(p)]) == 0
    out = capsys.readouterr().out.splitlines()
    assert out == [
        "seal-audit: " + json.dumps({"dir": str(arch), "event": "unavailable", "kept": 1, "why": "lists no seal"}),
        f"seal-audit: UNKNOWN — audit dir {arch} lists no seal (1 stored seal(s) kept, not judged)",
    ]
    log = open(os.path.join(cfg["root"], "seal-audit", "log.jsonl"), "rb").read().decode().splitlines()
    assert json.loads(log[-1])["changes"] == [
        {"dir": str(arch), "event": "unavailable", "kept": 1, "why": "lists no seal"}
    ]
    assert SA.main(["--config", str(p)]) == 0 and capsys.readouterr().out == ""


def test_main(tmp_path, capsys, monkeypatch):
    assert SA.main(["--verdict-sample"]) == 0
    raw = capsys.readouterr().out
    assert json.loads(raw)["gate"] == "seal-audit" and raw == json.dumps(json.loads(raw), indent=1) + "\n"
    asked = []
    monkeypatch.setattr(verdict, "commit_sha", lambda *a: asked.append(a) or "abc1234")
    assert SA.main([]) == 2 and "usage" in capsys.readouterr().err
    cfg, sp = _box(tmp_path)
    p = tmp_path / "c.yaml"
    p.write_text(json.dumps({**cfg, "seal": {"enabled": False}}))
    assert SA.main(["--config", str(p)]) == 0 and "OFF" in capsys.readouterr().out
    p.write_text(json.dumps(cfg))
    assert SA.main(["--config", str(p)]) == 0
    out = capsys.readouterr().out.splitlines()
    assert out[0].startswith('seal-audit: {"event": "new"') and out[-1] == "seal-audit: PASS — every seal verified"
    assert (os.path.dirname(os.path.abspath(SA.__file__)),) in asked  # verdict.make asks with no argument
    latest = json.load(open(os.path.join(cfg["root"], "seal-audit", "latest.verdict.json")))
    assert latest["producedBy"]["commit"] == "abc1234"
    assert SA.main(["--config", str(p)]) == 0 and capsys.readouterr().out == ""  # a quiet night prints nothing
    _flip(sp)
    assert SA.main(["--config", str(p)]) == 0
    assert "seal-audit: FAIL — refused: " in capsys.readouterr().out
    p.write_text("")
    assert SA.main(["--config", str(p)]) == 0 and "OFF" in capsys.readouterr().out
    p.write_text(json.dumps(cfg))
    shutil.rmtree(os.path.join(cfg["root"], "keys"))
    assert SA.main(["--config", str(p)]) == 2  # unread keys examined nothing: it could not look
    assert capsys.readouterr().out.startswith("seal-audit: NOT_RUN — the box keys under ")


def test_the_sample_names_the_seal_it_audited():
    o = SA.verdict_sample()
    assert o["status"] == "PASS" and "sample-2026-01-01.tepna" in o["evidence"]


def test_audit_one_keeps_the_reason_of_every_seal_it_could_not_verify(tmp_path, monkeypatch):
    d = tmp_path / "d.tepna"
    d.mkdir()
    e = SA.audit_one(str(d), ref_sha=None, known_revision=None, store={}, pin="")
    assert e["state"] == "unreadable" and "d.tepna" in e["reason"]
    f = tmp_path / f"box1-{NIGHT}.tepna"
    f.write_bytes(b"x")

    def gone(path):
        raise OSError("moved away mid-audit")

    monkeypatch.setattr(unseal, "read_header", gone)
    e = SA.audit_one(str(f), ref_sha=None, known_revision=None, store={}, pin="")
    assert e["state"] == "unreadable" and e["reason"] == "moved away mid-audit"
    monkeypatch.setattr(unseal, "read_header", lambda path: {**NAMED, "keyId": 1})
    monkeypatch.setattr(sealbox, "card_key_for", lambda store, k: b"k")
    for status, reason, state, kind in [
        ("FAIL", "oxum: a: b", "refused", "oxum"),
        ("NOT_RUN", "no reader", "unreadable", None),
        ("UNKNOWN", "it crashed", "unknown", None),
    ]:
        monkeypatch.setattr(unseal, "verdict", lambda *a, _s=status, _r=reason, **k: {"status": _s, "reason": _r})
        e = SA.audit_one(str(f), ref_sha=None, known_revision=None, store={}, pin="")
        assert (e["state"], e["kind"], e["reason"]) == (state, kind, reason)


def test_changes_name_the_kind_and_whether_the_bytes_moved():
    r = {"state": "refused", "kind": "oxum", "sha256": "aa"}
    assert SA.changes({}, {"p": r}) == [{"seal": "p", "event": "new", "state": "refused", "kind": "oxum"}]
    v = {"state": "verified", "kind": None, "sha256": "aa"}
    assert SA.changes({"p": v}, {"p": r})[0]["bytes_changed"] is False
    assert SA.changes({"p": v}, {"p": {**r, "sha256": "bb"}})[0]["bytes_changed"] is True


def test_a_seal_that_gains_a_proof_has_moved_even_when_its_bytes_did_not(tmp_path):
    """The anchor state joins the comparison: a seal that gains a third-party proof is news, and a
    quiet night with the same proof is not. An entry written before this field reads `None`."""
    v = {"state": "verified", "kind": None, "sha256": "aa", "anchor": None}
    w = {"state": "verified", "kind": None, "sha256": "aa", "anchor": {"state": "pending"}}
    assert SA.changes({"p": v}, {"p": v}) == []
    assert SA.changes({"p": w}, {"p": w}) == []
    moved = SA.changes({"p": v}, {"p": w})
    assert moved == [
        {
            "seal": "p",
            "event": "changed",
            "was": "verified",
            "state": "verified",
            "kind": None,
            "reason": None,
            "bytes_changed": False,
            "anchor": "pending",
        }
    ]


def test_the_audit_re_derives_the_anchor_state_from_the_bytes_beside_each_seal(tmp_path):
    """`sealbox` writes the sidecar at the seal, recording that the box had no outbound network. The
    audit reads the bytes, never the stored verdict, so an adopted proof shows up on the next run."""
    import seal_anchor

    from tests.test_seal_anchor import _file, _pending

    cfg, sp = _box(tmp_path)
    pin, store = _keys(cfg)
    e = SA.audit_one(sp, ref_sha=None, known_revision=None, store=store, pin=pin)
    assert e["anchor"]["state"] is None and e["anchor"]["reason"] == "no-transport-at-close"

    sha = SA.sha256_file(sp)
    seal_anchor.write(sp, sha, proof=_file(bytes.fromhex(sha), _pending("https://a.pool.example/")), reason=None)
    e = SA.audit_one(sp, ref_sha=None, known_revision=None, store=store, pin=pin)
    assert e["anchor"]["state"] == "pending" and e["anchor"]["proves"] is True

    os.unlink(sp + ".anchor.json")
    os.unlink(sp + ".ots")
    e = SA.audit_one(sp, ref_sha=None, known_revision=None, store=store, pin=pin)
    assert e["anchor"] is None  # no sidecar at all is an absence, never a state


def test_verdict_of_carries_the_commit():
    o = SA.verdict_of({}, "keys gone", evidence=[SA.TOOL], commit="abc1234")
    assert o["producedBy"]["commit"] == "abc1234"
    o = SA.verdict_of({"p": {"state": "verified", "how": "hash"}}, None, evidence=[SA.TOOL], commit="abc1234")
    assert o["status"] == "PASS" and o["producedBy"]["commit"] == "abc1234"


def test_every_file_read_is_decoded_from_its_bytes_not_by_the_locale(tmp_path, capsys):
    """A BOM, or a UTF-16 config, decodes from the bytes; a text-mode read refuses the first and garbles the second."""
    cfg, sp = _box(tmp_path)
    bom = b"\xef\xbb\xbf"
    for f in (sp + ".verdict.json", os.path.join(cfg["root"], "keys", sealbox.CARD_STORE_NAME)):
        raw = open(f, "rb").read()
        open(f, "wb").write(bom + raw)
    p = tmp_path / "c.yaml"
    p.write_bytes(json.dumps(cfg).encode("utf-16"))
    assert SA.main(["--config", str(p)]) == 0
    assert capsys.readouterr().out.splitlines()[-1] == "seal-audit: PASS — every seal verified"
    st = os.path.join(cfg["root"], "seal-audit", "state.json")
    raw = open(st, "rb").read()
    open(st, "wb").write(bom + raw)
    o, moved = SA.run(cfg)
    assert o["result"]["verified_by_hash"] == 1 and moved == []  # the kept state was read, so nothing is new


def test_audit_one_names_the_same_fields_on_every_path_it_can_return(tmp_path, monkeypatch):
    """`run` and `changes` read these entries by FIELD NAME. A path that renames or drops `how`, `kind`
    or `reason` turns a consumer's read into a KeyError on the one night it matters, so every return
    carries the same names. The first path has no sha256 to speak about, so it carries no `anchor`."""
    cfg, sp = _box(tmp_path)
    pin, store = _keys(cfg)
    first = {"state", "kind", "sha256", "how", "reason"}
    rest = first | {"anchor"}
    gone = SA.audit_one(str(tmp_path / "gone.tepna"), ref_sha=None, known_revision=None, store=store, pin=pin)
    assert set(gone) == first and gone["kind"] is None and gone["how"] is None
    byhash = SA.audit_one(sp, ref_sha=SA.sha256_file(sp), known_revision=None, store=store, pin=pin)
    assert set(byhash) == rest and byhash["how"] == "hash" and byhash["reason"] is None
    junk = tmp_path / "junk.tepna"
    junk.write_bytes(b"NOTASEAL")
    refused = SA.audit_one(str(junk), ref_sha=None, known_revision=None, store=store, pin=pin)
    assert set(refused) == rest and refused["how"] == "unseal" and refused["kind"] == "magic"
    nokey = SA.audit_one(sp, ref_sha=None, known_revision=None, store={"keys": {}}, pin=pin)
    assert set(nokey) == rest and nokey["how"] is None and "keyId" in nokey["reason"]

    def moved_away(path):
        raise OSError("moved away mid-audit")

    monkeypatch.setattr(unseal, "read_header", moved_away)
    moved = SA.audit_one(sp, ref_sha=None, known_revision=None, store=store, pin=pin)
    assert set(moved) == rest and moved["how"] is None and moved["reason"] == "moved away mid-audit"
    monkeypatch.setattr(unseal, "read_header", lambda path: {**NAMED, "keyId": 1})
    monkeypatch.setattr(sealbox, "card_key_for", lambda store, k: b"k")
    monkeypatch.setattr(unseal, "verdict", lambda *a, **k: {"status": "FAIL", "reason": "oxum: a: b"})
    bad = SA.audit_one(sp, ref_sha=None, known_revision=None, store=store, pin=pin)
    assert set(bad) == rest and bad["how"] == "unseal" and bad["kind"] == "oxum"


def test_an_archive_copy_held_against_an_outbox_REVISION_reads_verified_by_the_reader(tmp_path):
    """An outbox record with a revision but a hash the copy does not match sends the copy through the
    reader, floored at that revision. A reader PASS there is a held copy, so it reads `verified` by
    `unseal`. Only a copy with no revision to hold it against reads `unreferenced`."""
    cfg, sp = _box(tmp_path)
    obj = json.load(open(sp + ".verdict.json", "rb"))
    rev = obj["result"]["revision"]
    assert isinstance(rev, int)  # ANTI-VACUITY: the record carries the revision this test holds against
    obj["result"]["sha256"] = "0" * 64  # a hash no copy matches, so neither seal verifies by hash
    open(sp + ".verdict.json", "w").write(json.dumps(obj))
    arch = tmp_path / "nas"
    arch.mkdir()
    cp = str(arch / os.path.basename(sp))
    shutil.copy(sp, cp)
    states, why = SA.audit(os.path.dirname(sp), [str(arch)], key_dir=os.path.join(cfg["root"], "keys"))
    assert why is None
    assert states[cp]["state"] == "verified" and states[cp]["how"] == "unseal" and states[cp]["reason"] is None
    assert states[sp]["state"] == "verified" and states[sp]["how"] == "unseal"


def test_an_archive_copy_of_a_recordless_outbox_seal_is_UNREFERENCED(tmp_path):
    """The outbox holds the name with no readable write-time record, so the copy has no hash to match
    and no revision floor. A reader PASS there cannot tell a stale copy from a current one, so the copy
    reads `unreferenced`, never `verified` (Shrike 1080 row 2). With the record back, the same copy
    reads `verified` by its hash."""
    cfg, sp = _box(tmp_path)
    rec = open(sp + ".verdict.json", "rb").read()
    os.unlink(sp + ".verdict.json")
    arch = tmp_path / "nas"
    arch.mkdir()
    cp = str(arch / os.path.basename(sp))
    shutil.copy(sp, cp)
    kd = os.path.join(cfg["root"], "keys")
    states, why = SA.audit(os.path.dirname(sp), [str(arch)], key_dir=kd)
    assert why is None and states[cp]["state"] == "unreferenced" and states[cp]["how"] == "unseal"
    assert states[sp]["state"] == "verified" and states[sp]["how"] == "unseal"  # the outbox seal itself
    open(sp + ".verdict.json", "wb").write(rec)
    states, why = SA.audit(os.path.dirname(sp), [str(arch)], key_dir=kd)
    assert why is None and states[cp]["state"] == "verified" and states[cp]["how"] == "hash"


# ── the state is written last (board #19406, U24-2) ─────────────────────────────────────────────────
def _audit_file(cfg, name):
    return os.path.join(cfg["root"], SA.AUDIT_DIR, name)


def test_a_run_that_cannot_write_its_log_keeps_the_old_state_and_reports_again(tmp_path):
    cfg, seal = _box(tmp_path)
    assert SA.run(cfg)[0]["status"] == "PASS"
    _flip(seal)
    log = _audit_file(cfg, "log.jsonl")
    os.remove(log)
    os.mkdir(log)  # the append now raises
    with pytest.raises(OSError):
        SA.run(cfg)
    state = json.load(open(_audit_file(cfg, "state.json")))
    assert state["seals"][seal]["state"] == "verified", "the refusal must not be in the state before its report"
    assert json.load(open(_audit_file(cfg, "latest.verdict.json")))["status"] == "FAIL"
    os.rmdir(log)
    obj, moved = SA.run(cfg)
    assert obj["status"] == "FAIL"
    assert [(m["event"], m["state"]) for m in moved] == [("changed", "refused")]
    assert [c["seal"] for c in _log(cfg)[-1]["changes"]] == [seal]
    assert json.load(open(_audit_file(cfg, "state.json")))["seals"][seal]["state"] == "refused"
    assert SA.run(cfg)[1] == [], "reported one time, then the state holds it"


@pytest.mark.parametrize("stored", ["[]", '"text"', '{"seals": []}', '{"seals": {"SEAL": "text"}}'])
def test_a_state_file_of_a_wrong_shape_reads_every_seal_as_new(tmp_path, stored):
    cfg, seal = _box(tmp_path)
    os.makedirs(os.path.join(cfg["root"], SA.AUDIT_DIR), exist_ok=True)
    with open(_audit_file(cfg, "state.json"), "w") as fh:
        fh.write(stored.replace("SEAL", seal))
    obj, moved = SA.run(cfg)
    assert obj["status"] == "PASS" and [(m["seal"], m["event"]) for m in moved] == [(seal, "new")]


def test_a_change_logged_after_a_torn_line_stays_readable(tmp_path):
    """A power loss leaves half of a line. The next change must not fuse with it, or the log loses the two."""
    cfg, sp = _box(tmp_path)
    SA.run(cfg, commit="abc1234")
    p = os.path.join(cfg["root"], "seal-audit", "log.jsonl")
    torn = open(p, "rb").read()[:-5]
    open(p, "wb").write(torn)
    _flip(sp)
    SA.run(cfg, commit="abc1234")
    lines = open(p, "rb").read().split(b"\n")
    assert len(lines) == 3 and lines[0] == torn and lines[2] == b""
    assert json.loads(lines[1])["changes"]


def test_the_outbox_is_the_outbox_however_the_config_spells_it(tmp_path):
    """With a trailing slash the outbox was audited a second time as an archive. A seal with no write-time
    record then read `unreferenced`, and the night read UNKNOWN in place of PASS."""
    cfg, sp = _box(tmp_path)
    ob = os.path.dirname(sp)
    os.remove(sp + ".verdict.json")
    link = tmp_path / "also-the-outbox"
    link.symlink_to(ob)
    plain = SA.run(cfg)[0]["status"]
    for spelled in (ob + "/", ob.replace("/outbox", "//outbox"), ob + "/.", str(link)):
        cfg["seal"]["audit_dirs"] = [spelled]
        o, _ = SA.run(cfg)
        assert (o["status"], o["population"]["checked"]) == (plain, 1), spelled
        assert SA.absent_dirs([spelled], ob) == {}
    other = tmp_path / "nas"
    assert not SA.is_outbox(str(other), ob)


@pytest.mark.parametrize("name", ["box1-2099-01-01.tepna", f"box2-{NIGHT}.tepna", f"{NIGHT}.tepna"])
@pytest.mark.parametrize("with_record", [True, False])
def test_a_seal_under_the_name_of_another_night_is_refused_as_name(tmp_path, name, with_record):
    """Heron, read 23 S1. A copy of one night under the name of another passed as `verified`, so the
    audit said that the other night had a good copy when none existed. With its write-time record beside
    it, the copy took the hash road, so the name is compared before that road (Tern #23726)."""
    cfg, sp = _box(tmp_path)
    copy = os.path.join(os.path.dirname(sp), name)
    shutil.copy(sp, copy)
    if with_record:
        shutil.copy(sp + ".verdict.json", copy + ".verdict.json")
    o, _moved = SA.run(cfg)
    _both(o)
    assert o["status"] == "FAIL" and o["result"]["refused"] == {name: SA.NAME_KIND}
    assert o["result"]["verified_by_hash"] == 1  # the seal under its own name still verifies
    state = json.load(open(os.path.join(cfg["root"], SA.AUDIT_DIR, "state.json")))["seals"][copy]
    assert (state["state"], state["how"], state["kind"]) == ("refused", "name", "name")
    assert state["reason"] == f"the file name is not box1-{NIGHT}.tepna, the box and night in its header"


def test_the_name_is_read_from_the_header_box_and_night_both(tmp_path, monkeypatch):
    """The box of the name comes from the header, never from this box's config: a seal of box2 under its
    own name verifies by hash, and the same bytes under the name of box1 are refused."""
    cfg, sp = _box(tmp_path)
    pin, store = _keys(cfg)
    monkeypatch.setattr(unseal, "read_header", lambda p: {"boxId": "box2", "night": NIGHT, "keyId": 1})
    own = tmp_path / f"box2-{NIGHT}.tepna"
    shutil.copy(sp, own)
    o = SA.audit_one(str(own), ref_sha=SA.sha256_file(sp), known_revision=None, store=store, pin=pin)
    assert (o["state"], o["how"]) == ("verified", "hash")
    o = SA.audit_one(sp, ref_sha=SA.sha256_file(sp), known_revision=None, store=store, pin=pin)
    assert (o["state"], o["kind"]) == ("refused", "name") and f"box2-{NIGHT}.tepna" in o["reason"]
