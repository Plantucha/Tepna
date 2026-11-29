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
        {"seal": sp, "event": "changed", "was": "verified", "state": "refused", "kind": kind, "bytes_changed": True}
    ]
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
    cfg["seal"].update(outbox=os.path.dirname(sp), key_dir=os.path.join(cfg["root"], "keys"))
    assert SA.run(cfg)[0]["status"] == "PASS"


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
    monkeypatch.setattr(unseal, "read_header", lambda p: {"keyId": "1"})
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


def test_main(tmp_path, capsys):
    assert SA.main(["--verdict-sample"]) == 0
    assert json.loads(capsys.readouterr().out)["gate"] == "seal-audit"
    assert SA.main([]) == 2 and "usage" in capsys.readouterr().err
    cfg, sp = _box(tmp_path)
    p = tmp_path / "c.yaml"
    p.write_text(json.dumps({**cfg, "seal": {"enabled": False}}))
    assert SA.main(["--config", str(p)]) == 0 and "OFF" in capsys.readouterr().out
    p.write_text(json.dumps(cfg))
    assert SA.main(["--config", str(p)]) == 0
    out = capsys.readouterr().out.splitlines()
    assert out[0].startswith('seal-audit: {"event": "new"') and out[-1] == "seal-audit: PASS — every seal verified"
    assert SA.main(["--config", str(p)]) == 0 and capsys.readouterr().out == ""  # a quiet night prints nothing
    _flip(sp)
    assert SA.main(["--config", str(p)]) == 0
    assert "seal-audit: FAIL — refused: " in capsys.readouterr().out
    p.write_text("")
    assert SA.main(["--config", str(p)]) == 0 and "OFF" in capsys.readouterr().out
