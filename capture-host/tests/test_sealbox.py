# tepna-capture — tests/test_sealbox.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""The box side of the night seal (CAPTURE-NIGHT-SEAL phase B, §13): keys generated once and never
replaced, the card store and its rotation, the card page, bag-info's five facts, and the per-night
seal-or-reissue decision with its verdict — each outcome planted, each verdict validated by both halves
of the contract."""

import datetime as dt
import hashlib
import hmac
import json
import logging
import os
import stat
import time

import pytest

import seal
import sealbox
import sealfmt as F
import unseal
import verdict
from tests.test_verdict import js_validate


def _both(o):
    verdict.validate(o)
    v = js_validate(o)
    assert v["ok"], v["errors"]


# ── (1) signing key ──────────────────────────────────────────────────────────────────────────────────


def test_the_signing_key_is_generated_once_at_0600_and_never_silently_replaced(tmp_path):
    kd = str(tmp_path / "keys")
    k1, made = sealbox.load_or_create_signing_key(kd)
    assert made is True
    p = os.path.join(kd, sealbox.SIGNING_NAME)
    assert stat.S_IMODE(os.stat(p).st_mode) == 0o600 and stat.S_IMODE(os.stat(kd).st_mode) == 0o700
    k2, made = sealbox.load_or_create_signing_key(kd)
    assert made is False and seal.public_raw(k1) == seal.public_raw(k2)  # the same key, the same fingerprint
    assert not os.path.exists(p + ".tmp")
    open(p, "wb").write(b"not a pem")
    with pytest.raises(sealbox.SealBoxError, match="unreadable"):  # never regenerated over a bad file
        sealbox.load_or_create_signing_key(kd)


def test_a_non_ec_key_file_is_refused(tmp_path, monkeypatch):
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import rsa

    kd = str(tmp_path / "keys")
    os.makedirs(kd)
    rsa_key = rsa.generate_private_key(public_exponent=65537, key_size=1024)
    open(os.path.join(kd, sealbox.SIGNING_NAME), "wb").write(
        rsa_key.private_bytes(
            serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
        )
    )
    with pytest.raises(sealbox.SealBoxError, match="not an EC key"):
        sealbox.load_or_create_signing_key(kd)


def test_a_failed_private_write_leaves_no_tmp_behind(tmp_path, monkeypatch):
    kd = str(tmp_path / "keys")
    os.makedirs(kd)
    monkeypatch.setattr(sealbox.os, "replace", lambda a, b: (_ for _ in ()).throw(OSError("disk")))
    with pytest.raises(OSError):
        sealbox._write_private_0600(os.path.join(kd, "x"), b"y")
    assert os.listdir(kd) == []


def test_a_tmp_that_a_killed_writer_left_does_not_stop_the_next_write(tmp_path):
    p = tmp_path / "x"
    (tmp_path / "x.tmp").write_bytes(b"half of an old ke")
    os.chmod(tmp_path / "x.tmp", 0o644)
    sealbox._write_private_0600(str(p), b"new")
    assert p.read_bytes() == b"new" and os.listdir(tmp_path) == ["x"]
    assert stat.S_IMODE(os.stat(p).st_mode) == 0o600, "the old file's mode must not survive"


# ── (2) card store ───────────────────────────────────────────────────────────────────────────────────


def test_the_card_store_is_created_once_and_rotation_keeps_every_old_key(tmp_path):
    kd = str(tmp_path / "keys")
    rng = lambda n: bytes(range(n))  # noqa: E731 — deterministic key
    store, made = sealbox.load_or_create_card_store(kd, rng=rng)
    assert made and store["keyId"] == 1 and sealbox.current_card_key(store) == (1, bytes(range(16)))
    assert stat.S_IMODE(os.stat(os.path.join(kd, sealbox.CARD_STORE_NAME)).st_mode) == 0o600
    again, made = sealbox.load_or_create_card_store(kd)
    assert not made and again == store
    rotated = sealbox.rotate_card(kd, store, rng=lambda n: bytes([7] * n))
    assert rotated["keyId"] == 2 and sealbox.card_key_for(rotated, 1) == bytes(range(16))
    assert sealbox.card_key_for(rotated, 2) == bytes([7] * 16) and sealbox.card_key_for(rotated, 3) is None
    assert len(rotated["rotatedAt"]) == 1
    reloaded, _ = sealbox.load_or_create_card_store(kd)
    assert reloaded == rotated  # persisted, still 0600
    os.unlink(os.path.join(kd, sealbox.CARD_STORE_NAME))  # rotation with no file on disk still writes one
    again = sealbox.rotate_card(kd, rotated)
    assert again["keyId"] == 3 and sealbox.load_or_create_card_store(kd)[0]["keyId"] == 3


def test_a_failed_rotation_write_keeps_the_old_store(tmp_path, monkeypatch):
    """Shrike report 844 F2: the old store survives a write that fails, so no card key is lost."""
    kd = str(tmp_path / "keys")
    store, _ = sealbox.load_or_create_card_store(kd, rng=lambda n: bytes(range(n)))
    path = os.path.join(kd, sealbox.CARD_STORE_NAME)
    monkeypatch.setattr(sealbox, "_write_private_0600", lambda p, d: (_ for _ in ()).throw(OSError("disk full")))
    with pytest.raises(OSError, match="disk full"):
        sealbox.rotate_card(kd, store, rng=lambda n: bytes([7] * n))
    monkeypatch.undo()
    kept, made = sealbox.load_or_create_card_store(kd)
    assert os.path.exists(path) and not made and kept == store


def test_an_absent_store_beside_a_signing_key_refuses_and_mints_nothing(tmp_path):
    """Shrike report 844 F2: a lost store is an operator action, never a fresh keyId 1."""
    kd = str(tmp_path / "keys")
    sealbox.load_or_create_signing_key(kd)
    path = os.path.join(kd, sealbox.CARD_STORE_NAME)
    os.unlink(path)
    with pytest.raises(sealbox.SealBoxError, match="absent beside an existing signing key"):
        sealbox.load_or_create_card_store(kd)
    assert not os.path.exists(path)


def test_the_first_run_mints_the_store_before_the_key(tmp_path, monkeypatch):
    kd = str(tmp_path / "keys")
    order = []
    real_store, real_gen = sealbox.load_or_create_card_store, sealbox._seal.generate_signing_key
    monkeypatch.setattr(
        sealbox, "load_or_create_card_store", lambda d, **kw: (order.append("store"), real_store(d, **kw))[1]
    )
    monkeypatch.setattr(sealbox._seal, "generate_signing_key", lambda: (order.append("key"), real_gen())[1])
    _, made = sealbox.load_or_create_signing_key(kd)
    assert made and order == ["store", "key"]
    store, made_store = real_store(kd)
    assert store["keyId"] == 1 and not made_store


def test_a_first_run_cut_after_the_store_completes_and_keeps_that_store(tmp_path):
    kd = str(tmp_path / "keys")
    store, _ = sealbox.load_or_create_card_store(kd, rng=lambda n: bytes(range(n)))
    rotated = sealbox.rotate_card(kd, store, rng=lambda n: bytes([7] * n))
    _, made = sealbox.load_or_create_signing_key(kd)
    again, made_store = sealbox.load_or_create_card_store(kd)
    assert made and not made_store and again == rotated


def test_a_present_but_broken_store_stops_the_first_key_only_with_no_pending_marker(tmp_path):
    """The key loader reads the store only when it is absent; a broken one refuses later, at its own
    loader. A store with no key and no pending marker is a lost key (Shrike 1080 M2): it refuses."""
    kd = str(tmp_path / "keys")
    os.makedirs(kd)
    open(os.path.join(kd, sealbox.CARD_STORE_NAME), "w").write("{broken")
    with pytest.raises(sealbox.SealBoxError, match="absent beside an existing card store"):
        sealbox.load_or_create_signing_key(kd)
    assert not os.path.exists(os.path.join(kd, sealbox.SIGNING_NAME))
    open(os.path.join(kd, sealbox.PENDING_NAME), "w").close()
    _, made = sealbox.load_or_create_signing_key(kd)
    assert made and not os.path.exists(os.path.join(kd, sealbox.PENDING_NAME))
    with pytest.raises(sealbox.SealBoxError, match="malformed"):
        sealbox.load_or_create_card_store(kd)


def test_a_malformed_or_short_card_store_is_refused(tmp_path):
    kd = str(tmp_path / "keys")
    os.makedirs(kd)
    p = os.path.join(kd, sealbox.CARD_STORE_NAME)
    open(p, "w").write("{not json")
    with pytest.raises(sealbox.SealBoxError, match="malformed"):
        sealbox.load_or_create_card_store(kd)
    open(p, "w").write(json.dumps({"keyId": 1, "keys": {"1": "abcd"}}))
    with pytest.raises(sealbox.SealBoxError, match="not 16 bytes"):
        sealbox.load_or_create_card_store(kd)


# ── the card ─────────────────────────────────────────────────────────────────────────────────────────


def test_the_card_carries_the_code_the_fingerprint_and_says_when_there_is_no_qr(tmp_path, monkeypatch):
    key = bytes(range(16))
    page = sealbox.render_card_html(box_id="vigil<1>", key_id=3, card_key=key, fingerprint="sha256/abc", qr=None)
    assert F.card_code_encode(key) in page and "sha256/abc" in page and "vigil&lt;1&gt;" in page
    assert "No QR on this card" in page and "<script" not in page and "http" not in page.split("<body")[1]
    assert "issue key 4" in page
    page = sealbox.render_card_html(box_id="b", key_id=1, card_key=key, fingerprint="f", qr="<svg>QR</svg>")
    assert "<svg>QR</svg>" in page and "No QR" not in page


def test_qr_svg_is_none_without_segno_and_an_svg_with_an_encoder(monkeypatch):
    import builtins

    real_import = builtins.__import__

    def no_segno(name, *a, **k):
        if name == "segno":
            raise ImportError("no segno")
        return real_import(name, *a, **k)

    monkeypatch.setattr(builtins, "__import__", no_segno)
    assert sealbox._load_segno() is None and sealbox.qr_svg("ABCD") is None
    monkeypatch.setattr(builtins, "__import__", real_import)
    assert sealbox._load_segno(import_module=lambda name: name) == "segno"  # installed ⇒ the module comes back

    class _Fake:  # segno's surface as the card uses it: make(text, error=).save(buf, kind="svg", ...)
        def make(self, text, error):
            assert error == "m" and text == "ABCD"

            class _Q:
                def save(self, buf, **kw):
                    assert kw["kind"] == "svg" and kw["svgns"] is True
                    buf.write(b"<svg>QR</svg>")

            return _Q()

    assert sealbox.qr_svg("ABCD", encoder=_Fake()) == "<svg>QR</svg>"
    try:
        import segno  # noqa: F401
    except ImportError:
        return  # the real encoder runs where it is installed
    assert sealbox.qr_svg("ABCD").lstrip().startswith("<svg")


def test_the_written_card_carries_the_qr_of_its_own_code(tmp_path, monkeypatch):
    k, _ = sealbox.load_or_create_signing_key(str(tmp_path))
    store, _ = sealbox.load_or_create_card_store(str(tmp_path))
    _, key = sealbox.current_card_key(store)
    monkeypatch.setattr(sealbox, "qr_svg", lambda text: f"<svg>{text}</svg>")
    p = sealbox.write_card(str(tmp_path / "card"), box_id="box1", store=store, signing_key=k)
    with open(p, "rb") as fh:
        page = fh.read().decode("utf-8")
    assert f"<svg>{F.card_code_encode(key)}</svg>" in page


def test_write_card_names_the_file_by_box_and_key_and_writes_atomically(tmp_path):
    kd = str(tmp_path / "keys")
    folder = sealbox.card_dir(str(tmp_path))
    assert folder == str(tmp_path / "card")
    k, _ = sealbox.load_or_create_signing_key(kd)
    store, _ = sealbox.load_or_create_card_store(kd)
    p = sealbox.write_card(folder, box_id="box1", store=store, signing_key=k)
    assert p == os.path.join(folder, "box1-card-k1.html") and os.path.exists(p) and not os.path.exists(p + ".part")
    assert os.stat(folder).st_mode & 0o777 == 0o700, "the folder holds a key"
    assert F.fingerprint(seal.public_raw(k)) in open(p, encoding="utf-8").read()


def test_cards_in_the_outbox_are_named_and_nothing_else_is(tmp_path):
    for n in (
        "b-card-k2.html",
        "a-card-k12.html",
        "a-card-k1.html.part",
        "a-card-kx.html",
        "card-k1.txt",
        "a-2026-07-01.tepna",
    ):
        (tmp_path / n).write_text("")
    assert sealbox.cards_in_outbox(str(tmp_path)) == ["a-card-k12.html", "b-card-k2.html"]
    assert sealbox.cards_in_outbox(str(tmp_path / "never-made")) == []


# ── (3) extra_info ──────────────────────────────────────────────────────────────────────────────────


def test_extra_info_reads_each_fact_from_where_it_lives_and_nulls_the_rest():
    cfg = {
        "devices": [
            {"vendor": "Polar", "model": "H10", "device_id": "0284", "address": "AA:BB:CC:DD:EE:01"},
            {"name": "x"},
            "junk",
            {"vendor": "Polar", "model": "Sense", "device_id": "0285"},
        ],
        "seal": {"research_consent": None},
    }
    e = sealbox.extra_info(cfg, version="2.6.0", commit="abc1234", revision=2)
    assert e == {
        "Tepna-Capture-Host-Version": "2.6.0",
        "Tepna-Capture-Host-Commit": "abc1234",
        "Tepna-Device-Inventory": "Polar H10 0284; Polar Sense 0285",
        "Tepna-Research-Consent": "null",
        "Tepna-Seal-Revision": "2",
    }
    assert "AA:BB" not in json.dumps(e)  # never a BLE address in the bag
    e = sealbox.extra_info({}, version=None, commit=None, revision=1)
    assert e["Tepna-Capture-Host-Version"] == "null" and e["Tepna-Capture-Host-Commit"] == "null"
    assert e["Tepna-Device-Inventory"] == "null"
    assert (
        sealbox.extra_info({"seal": {"research_consent": "yes"}}, version=None, commit=None, revision=1)[
            "Tepna-Research-Consent"
        ]
        == "yes"
    )


@pytest.mark.parametrize("word, says", [(True, "yes"), ("yes", "yes"), (False, "no"), ("no", "no"), (None, None)])
def test_each_legal_consent_word_reaches_the_header_and_the_bag(word, says):
    cfg = {"seal": {"research_consent": word}}
    assert sealbox.consent_value(cfg) == says
    bag = sealbox.extra_info(cfg, version=None, commit=None, revision=1)["Tepna-Research-Consent"]
    assert bag == ("null" if says is None else says)


def test_no_seal_section_is_a_question_nobody_asked():
    assert sealbox.consent_value({}) is None and sealbox.consent_value({"seal": None}) is None


@pytest.mark.parametrize("word", ["Yes", "NO", "", "true", 0, 1, ["yes"]])
def test_an_unknown_consent_word_is_never_an_answer(word):
    cfg = {"seal": {"research_consent": word}}
    says = f"seal.research_consent is {word!r}, and the config takes true, false or null"
    for read in (sealbox.consent_value, lambda c: sealbox.extra_info(c, version=None, commit=None, revision=1)):
        with pytest.raises(sealbox.SealBoxError) as e:
            read(cfg)
        assert str(e.value) == says


def test_a_long_consent_word_is_cut_in_the_message():
    with pytest.raises(sealbox.SealBoxError) as e:
        sealbox.consent_value({"seal": {"research_consent": "x" * 200}})
    assert "is '" + "x" * 59 + ", and" in str(e.value)


def test_a_night_with_an_unknown_consent_word_gets_no_seal_until_the_word_is_corrected(tmp_path):
    kd, ob, k, store, night = _box(tmp_path)
    o = _run(tmp_path, ob, k, store, night, cfg={"seal": {"research_consent": "Yes"}})
    assert (o["status"], o["result"]) == ("UNKNOWN", None)
    assert o["reason"] == (
        "seal.research_consent is 'Yes', and the config takes true, false or null — no seal is written until "
        "a person corrects the word"
    )
    assert o["population"]["checked"] == 0
    assert os.listdir(ob) == ["box1-2026-09-19.tepna.verdict.json"], "the verdict, and no seal"
    o = _run(tmp_path, ob, k, store, night, cfg={"seal": {"research_consent": True}})
    assert o["status"] == "PASS" and o["result"]["revision"] == 1


def test_the_outbox_is_the_configured_one_or_the_default_under_the_root():
    assert sealbox.outbox_from_cfg({}, "/r") == os.path.join("/r", "outbox")
    assert sealbox.outbox_from_cfg({"seal": None}, "/r") == os.path.join("/r", "outbox")
    assert sealbox.outbox_from_cfg({"seal": {"outbox": ""}}, "/r") == os.path.join("/r", "outbox")
    assert sealbox.outbox_from_cfg({"seal": {"outbox": "/elsewhere"}}, "/r") == "/elsewhere"


def test_box_id_defaults_to_the_hostname(monkeypatch):
    monkeypatch.setattr(sealbox.socket, "gethostname", lambda: "vigil")
    assert sealbox.box_id_of({}) == "vigil" and sealbox.box_id_of({"seal": {"box_id": "S8AW2100"}}) == "S8AW2100"


# ── seal_or_reissue ─────────────────────────────────────────────────────────────────────────────────


def _box(tmp_path):
    kd = str(tmp_path / "keys")
    ob = str(tmp_path / "outbox")
    k, _ = sealbox.load_or_create_signing_key(kd)
    store, _ = sealbox.load_or_create_card_store(kd)
    night = tmp_path / "captures" / "2026-09-19"
    night.mkdir(parents=True)
    (night / "Polar_H10_0284_20260919_ECG.txt").write_text("a;b\n1;2\n")
    (night / "QC-SUMMARY.json").write_text("{}")
    return kd, ob, k, store, str(night)


def _run(tmp_path, ob, k, store, night, cfg=None, **kw):
    return sealbox.seal_or_reissue(
        night,
        outbox=ob,
        box_id="box1",
        night="2026-09-19",
        store=store,
        signing_key=k,
        cfg=cfg or {"seal": {"research_consent": None}},
        version="2.6.0",
        commit="abc1234",
        now=dt.datetime(2026, 9, 20, 9, 0),
        **kw,
    )


def test_first_seal_passes_then_reads_not_applicable_until_the_directory_moves(tmp_path):
    kd, ob, k, store, night = _box(tmp_path)
    o = _run(tmp_path, ob, k, store, night)
    _both(o)
    final = os.path.join(ob, "box1-2026-09-19.tepna")
    assert o["status"] == "PASS" and o["result"]["revision"] == 1 and o["result"]["files"] == 2
    assert os.path.exists(final) and os.path.exists(final + ".verdict.json")
    assert json.load(open(final + ".verdict.json"))["gate"] == "night-seal"
    # the seal is readable with the card key and the pinned fingerprint — the reader's own verdict
    kid, ck = sealbox.current_card_key(store)
    r = unseal.unseal(final, card_key=ck, pinned_fingerprint=F.fingerprint(seal.public_raw(k)))
    assert sorted(r["files"]) == ["Polar_H10_0284_20260919_ECG.txt", "QC-SUMMARY.json"]
    assert r["bag_info"]["Tepna-Research-Consent"] == "null" and r["bag_info"]["Tepna-Seal-Revision"] == "1"
    assert r["bag_info"]["Tepna-Capture-Host-Commit"] == "abc1234"
    # nothing changed ⇒ NOT_APPLICABLE, and the file is untouched
    before = os.stat(final).st_mtime_ns
    o = _run(tmp_path, ob, k, store, night)
    _both(o)
    assert o["status"] == "NOT_APPLICABLE" and "revision 1 still matches" in o["reason"]
    assert os.stat(final).st_mtime_ns == before


def test_a_post_close_writer_gets_a_verified_reissue_at_revision_2(tmp_path):
    kd, ob, k, store, night = _box(tmp_path)
    _run(tmp_path, ob, k, store, night)
    open(os.path.join(night, "BACKCHECK-VERDICT.json"), "w").write("{}")  # the back-check sidecar lands
    o = _run(tmp_path, ob, k, store, night)
    _both(o)
    final = os.path.join(ob, "box1-2026-09-19.tepna")
    assert o["status"] == "PASS" and o["result"]["revision"] == 2 and o["result"]["files"] == 3
    assert unseal.read_header(final)["revision"] == 2 and not os.path.exists(final + ".rev.part")
    # a rotated card leaves the night under ITS keyId: re-issue after rotation still uses key 1
    store2 = sealbox.rotate_card(kd, store)
    open(os.path.join(night, "late.txt"), "w").write("x")
    o = _run(tmp_path, ob, k, store2, night)
    assert o["status"] == "PASS" and o["result"]["keyId"] == 1 and o["result"]["revision"] == 3


def test_a_reissue_that_does_not_verify_keeps_the_previous_seal(tmp_path, monkeypatch):
    kd, ob, k, store, night = _box(tmp_path)
    _run(tmp_path, ob, k, store, night)
    final = os.path.join(ob, "box1-2026-09-19.tepna")
    rev1 = open(final, "rb").read()
    open(os.path.join(night, "late.txt"), "w").write("x")
    monkeypatch.setattr(sealbox._unseal, "verdict", lambda *a, **kw: {"status": "FAIL", "reason": "signature: planted"})
    o = _run(tmp_path, ob, k, store, night)
    _both(o)
    assert o["status"] == "FAIL" and "signature: planted" in o["reason"]
    assert open(final, "rb").read() == rev1 and not os.path.exists(final + ".rev.part")  # revision 1 stands


def test_a_first_seal_that_does_not_verify_is_not_left_in_the_outbox(tmp_path, monkeypatch):
    kd, ob, k, store, night = _box(tmp_path)
    monkeypatch.setattr(sealbox._unseal, "verdict", lambda *a, **kw: {"status": "FAIL", "reason": "payload: planted"})
    o = _run(tmp_path, ob, k, store, night)
    final = os.path.join(ob, "box1-2026-09-19.tepna")
    assert o["status"] == "FAIL" and not os.path.exists(final) and not os.path.exists(final + ".part")


def test_a_first_seal_never_holds_its_outbox_name_while_the_reader_runs(tmp_path, monkeypatch):
    """Shrike report 844 F1: a synced client must never see an unverified first seal under its name."""
    kd, ob, k, store, night = _box(tmp_path)
    final = os.path.join(ob, "box1-2026-09-19.tepna")
    seen = {}
    real = sealbox._unseal.verdict

    def verdict_(target, **kw):
        seen["final_during_read"] = os.path.exists(final)
        seen["target"] = target
        return real(target, **kw)

    monkeypatch.setattr(sealbox._unseal, "verdict", verdict_)
    o = _run(tmp_path, ob, k, store, night)
    assert o["status"] == "PASS" and seen == {"final_during_read": False, "target": final + ".part"}


def test_a_first_seal_whose_reader_raises_leaves_no_part_file(tmp_path, monkeypatch):
    kd, ob, k, store, night = _box(tmp_path)
    monkeypatch.setattr(sealbox._unseal, "verdict", lambda *a, **kw: (_ for _ in ()).throw(RuntimeError("boom")))
    o = _run(tmp_path, ob, k, store, night)
    final = os.path.join(ob, "box1-2026-09-19.tepna")
    assert o["status"] == "UNKNOWN" and not os.path.exists(final + ".part") and not os.path.exists(final)


def test_not_run_and_unknown_shapes(tmp_path, monkeypatch):
    kd, ob, k, store, night = _box(tmp_path)
    empty = tmp_path / "captures" / "2026-09-18"
    empty.mkdir()
    o = sealbox.seal_or_reissue(
        str(empty),
        outbox=ob,
        box_id="box1",
        night="2026-09-18",
        store=store,
        signing_key=k,
        cfg={},
        version=None,
        commit=None,
    )
    _both(o)
    assert o["status"] == "NOT_RUN" and "holds no files" in o["reason"] and o["population"]["checked"] == 0
    # a seal under a keyId the store no longer holds cannot be re-issued
    _run(tmp_path, ob, k, store, night)
    open(os.path.join(night, "late.txt"), "w").write("x")
    o = _run(tmp_path, ob, k, {"keyId": 9, "keys": {"9": "00" * 16}}, night)
    assert o["status"] == "NOT_RUN" and "keyId 1" in o["reason"] and o["population"]["checked"] == 0
    # the sealer raising is UNKNOWN naming it, and a half-written re-issue is removed
    monkeypatch.setattr(sealbox._seal, "seal_night", lambda *a, **kw: (_ for _ in ()).throw(RuntimeError("disk gone")))
    o = _run(tmp_path, ob, k, store, night)
    _both(o)
    assert o["status"] == "UNKNOWN" and "RuntimeError: disk gone" in o["reason"]
    assert not os.path.exists(os.path.join(ob, "box1-2026-09-19.tepna.rev.part"))

    def half_write_then_raise(night_dir, target, **kw):  # the sealer dies after opening its output
        open(target, "wb").write(b"half")
        raise RuntimeError("mid-write")

    monkeypatch.setattr(sealbox._seal, "seal_night", half_write_then_raise)
    o = _run(tmp_path, ob, k, store, night)
    assert o["status"] == "UNKNOWN" and not os.path.exists(os.path.join(ob, "box1-2026-09-19.tepna.rev.part"))
    # AN UNREADABLE SEAL IS AN ABSENT READING, NOT AN ABSENT SEAL — refused, never replaced. Ruling of the owner,
    # 2026-10-04 (ABSENCE-SURVEY f5db1b76cdf4): a seal is the provenance record, captured bytes are
    # immutable, and correction lives BESIDE the file. This used to re-seal it at revision 1 under the current
    # card key, replacing a possibly-valid signed record with no trace of it. Re-sealing is an operator action.
    final = os.path.join(ob, "box1-2026-09-19.tepna")
    open(final, "wb").write(b"garbage")
    assert "_unreadable" in sealbox.existing_header(final)
    monkeypatch.undo()
    o = _run(tmp_path, ob, k, store, night)
    _both(o)
    assert o["status"] == "UNKNOWN" and "cannot be read" in o["reason"] and o["population"]["checked"] == 0, o
    assert open(final, "rb").read() == b"garbage", "the unreadable seal must be left exactly as it was"


def test_a_verdict_file_that_cannot_be_written_is_logged_not_raised(tmp_path, monkeypatch, caplog):
    kd, ob, k, store, night = _box(tmp_path)
    monkeypatch.setattr(sealbox._verdict, "write", lambda p, o: (_ for _ in ()).throw(OSError("ro")))
    with caplog.at_level("WARNING"):
        o = _run(tmp_path, ob, k, store, night)
    assert o["status"] == "PASS" and any("could not write" in r.getMessage() for r in caplog.records)


def test_closed_at_is_the_newest_file_as_floating_ms(tmp_path):
    kd, ob, k, store, night = _box(tmp_path)
    t0 = dt.datetime(2026, 9, 20, 1, 0, 0).timestamp()
    t = dt.datetime(2026, 9, 20, 5, 30, 0).timestamp()
    os.utime(os.path.join(night, "Polar_H10_0284_20260919_ECG.txt"), (t0, t0))
    _record(night, "Polar_Verity_20260919_PPG.txt", "x", mtime=t)  # the newest capture is the close
    assert sealbox.closed_at_ms(night) == int(
        dt.datetime(2026, 9, 20, 5, 30, tzinfo=dt.timezone.utc).timestamp() * 1000
    )
    # ⚠️ THIS ASSERTED THE FABRICATION UNTIL 2026-09-23: it pinned an empty directory's close time to
    # within 5 s of NOW, i.e. `default=time.time()` — the SEAL time written into a SIGNED header as the
    # instant the night closed, in-band and indistinguishable from a real reading. Absence is None.
    e = tmp_path / "empty"
    e.mkdir()
    assert sealbox.closed_at_ms(str(e)) is None


def test_PLANT_a_night_whose_files_vanish_before_the_seal_REFUSES(tmp_path, monkeypatch):
    """The only reachable path to an unmeasurable close: `n_files == 0` is already refused upstream, so
    the files must disappear BETWEEN `night_signature`'s count and `closed_at_ms`. Sealing anyway wrote
    `now` into the header as the close instant."""
    kd, ob, k, store, night = _box(tmp_path)
    real = sealbox._seal._night_files
    calls = {"n": 0}

    def once_then_gone(d):
        # A REAL TOCTOU: both signatures count the files, then they are gone by `closed_at_ms`.
        # Patching the lister to return [] unconditionally does NOT reach this branch — the upstream
        # `n_files == 0` guard fires first with its own reason, which is what the first version of
        # this test actually asserted against.
        calls["n"] += 1
        return real(d) if calls["n"] <= 2 else []

    monkeypatch.setattr(sealbox._seal, "_night_files", once_then_gone)
    o = sealbox.seal_or_reissue(
        night,
        outbox=ob,
        box_id="box-1",
        night="2026-09-19",
        store=store,
        signing_key=k,
        cfg={},
        version=None,
        commit=None,
    )
    assert o["status"] == "NOT_RUN", o
    assert "vanished before the seal" in (o["reason"] or ""), o["reason"]
    assert o["population"] == {"checked": 0, "eligible": 1, "excluded": 1}, o
    assert not os.path.exists(os.path.join(ob, "box-1-2026-09-19.tepna")), "no seal may be written"


def test_a_file_that_vanishes_MID_SCAN_is_skipped_not_raised(tmp_path):
    """A per-file OSError between the listing and the getmtime is the same race one level down: skip it,
    and if others remain the close time is still measured from them."""
    kd, ob, k, store, night = _box(tmp_path)
    t0 = dt.datetime(2026, 9, 20, 1, 0, 0).timestamp()
    t = dt.datetime(2026, 9, 20, 5, 30, 0).timestamp()
    # BOTH captures get a planted mtime: an untouched one keeps its creation mtime and would be the newest.
    os.utime(os.path.join(night, "Polar_H10_0284_20260919_ECG.txt"), (t0, t0))
    _record(night, "Polar_Verity_20260919_PPG.txt", "x", mtime=t)
    real_files = list(sealbox._seal._night_files(night))
    ghost = ("x", os.path.join(night, "Polar_H10_0284_20260919_GONE.txt"))
    import unittest.mock as _m

    with _m.patch.object(sealbox._seal, "_night_files", lambda d: real_files + [ghost]):
        got = sealbox.closed_at_ms(night)
    assert got == int(dt.datetime(2026, 9, 20, 5, 30, tzinfo=dt.timezone.utc).timestamp() * 1000)


# ── the seal runs in a child ─────────────────────────────────────────────────────────────────────────


def _job(tmp_path):
    kd, ob, k, store, night = _box(tmp_path)
    return {
        "night_dir": night,
        "outbox": ob,
        "box_id": "box1",
        "night": "2026-09-19",
        "key_dir": kd,
        "cfg": {"seal": {"research_consent": None}},
        "version": "2.6.0",
        "commit": "abc1234",
    }


def test_the_child_seals_from_a_job_on_stdin_and_prints_one_verdict(tmp_path):
    job = _job(tmp_path)
    out = sealbox.seal_job_main(json.dumps(job))
    o = json.loads(out)
    _both(o)
    assert o["status"] == "PASS" and o["result"]["revision"] == 1
    assert os.path.exists(os.path.join(job["outbox"], "box1-2026-09-19.tepna"))


def test_seal_in_subprocess_spawns_the_real_child_and_the_parent_gets_the_verdict(tmp_path):
    """The integration: a real interpreter, the real sealer, the object back over stdout — the daemon's
    path, minus the daemon. (RSS: measured 2026-09-22 on the real 09-17 night, 916 MB → +1 971 MB peak
    in the sealing process; that peak now belongs to a child that exits.)"""
    job = _job(tmp_path)
    o = sealbox.seal_in_subprocess(
        job["night_dir"],
        outbox=job["outbox"],
        box_id="box1",
        night="2026-09-19",
        key_dir=job["key_dir"],
        cfg=job["cfg"],
        version="2.6.0",
        commit="abc1234",
    )
    _both(o)
    assert o["status"] == "PASS" and o["producedBy"]["commit"] == "abc1234"
    o = sealbox.seal_in_subprocess(
        job["night_dir"],
        outbox=job["outbox"],
        box_id="box1",
        night="2026-09-19",
        key_dir=job["key_dir"],
        cfg=job["cfg"],
        version="2.6.0",
        commit="abc1234",
    )
    assert o["status"] == "NOT_APPLICABLE"  # the second run sees the seal it wrote


def test_a_child_that_dies_times_out_or_babbles_is_UNKNOWN_naming_it(tmp_path):
    import subprocess

    job = _job(tmp_path)
    kw = dict(
        outbox=job["outbox"],
        box_id="box1",
        night="2026-09-19",
        key_dir=job["key_dir"],
        cfg={},
        version=None,
        commit=None,
    )

    class _R:
        def __init__(self, rc, out="", err=""):
            self.returncode, self.stdout, self.stderr = rc, out, err

    o = sealbox.seal_in_subprocess(
        job["night_dir"], run=lambda *a, **k: _R(1, "", "Traceback\nMemoryError: boom"), **kw
    )
    _both(o)
    assert o["status"] == "UNKNOWN" and "exited 1: MemoryError: boom" in o["reason"]
    o = sealbox.seal_in_subprocess(job["night_dir"], run=lambda *a, **k: _R(0, "not json"), **kw)
    assert o["status"] == "UNKNOWN" and "not a verdict" in o["reason"]
    o = sealbox.seal_in_subprocess(job["night_dir"], run=lambda *a, **k: _R(0, json.dumps({"schema": "x"})), **kw)
    assert o["status"] == "UNKNOWN" and "not a verdict" in o["reason"]
    o = sealbox.seal_in_subprocess(job["night_dir"], run=lambda *a, **k: _R(1, "", ""), **kw)
    assert "(no stderr)" in o["reason"]

    def _timeout(*a, **k):
        raise subprocess.TimeoutExpired(cmd="x", timeout=k.get("timeout"))

    o = sealbox.seal_in_subprocess(job["night_dir"], run=_timeout, timeout_s=7, **kw)
    assert o["status"] == "UNKNOWN" and "exceeded 7 s" in o["reason"]
    o = sealbox.seal_in_subprocess(job["night_dir"], python="/nonexistent/python", **kw)
    assert o["status"] == "UNKNOWN" and "could not be started" in o["reason"]
    assert o["population"] == {"checked": 0, "eligible": 1, "excluded": 1}


def test_a_seal_header_without_revision_or_keyId_is_refused_not_defaulted_to_0(tmp_path, monkeypatch):
    """A readable header missing `revision` or `keyId` used `.get(..., 0)`: the next seal became revision 1
    under keyId 0 — two numbers nobody read. Same ruling: UNKNOWN, the file left in place."""
    kd, ob, k, store, night = _box(tmp_path)
    os.makedirs(ob, exist_ok=True)
    final = os.path.join(ob, "box1-2026-09-19.tepna")
    open(final, "wb").write(b"seal-bytes")
    monkeypatch.setattr(sealbox, "existing_header", lambda _p: {"files": 1, "bytes": 1})
    o = _run(tmp_path, ob, k, store, night)
    assert o["status"] == "UNKNOWN" and "revision/keyId" in o["reason"], o
    assert open(final, "rb").read() == b"seal-bytes"


# ── absence drain group 4d: the diff-scoped survivors in existing_header / seal_or_reissue ──────────
def _spy(monkeypatch):
    """Record the kwargs the real sealer and reader are called with, and still run them."""
    calls = {}
    real_seal, real_verdict = sealbox._seal.seal_night, sealbox._unseal.verdict

    def seal_night(night_dir, target, **kw):
        calls["seal"] = {"target": target, **kw}
        return real_seal(night_dir, target, **kw)

    def verdict_(target, **kw):
        calls["verdict"] = kw
        return real_verdict(target, **kw)

    monkeypatch.setattr(sealbox._seal, "seal_night", seal_night)
    monkeypatch.setattr(sealbox._unseal, "verdict", verdict_)
    return calls


def test_a_first_seal_is_written_to_a_part_name_and_moved_after_the_reader_with_every_fact_passed_through(
    tmp_path, monkeypatch, caplog
):
    kd, ob, k, store, night = _box(tmp_path)
    calls = _spy(monkeypatch)
    with caplog.at_level("INFO"):
        o = _run(tmp_path, ob, k, store, night, cfg={"seal": {"research_consent": True}})
    final = os.path.join(ob, "box1-2026-09-19.tepna")
    assert o["status"] == "PASS" and o["result"]["reader"] == "PASS"
    assert o["producedBy"]["commit"] == "abc1234"
    sc = calls["seal"]
    assert (
        sc["target"] == final + ".part"
        and sc["night"] == "2026-09-19"
        and sc["consent"] == "yes"
        and sc["revision"] == 1
    )
    assert os.path.exists(final) and not os.path.exists(final + ".part")
    assert sc["extra_info"] == sealbox.extra_info(
        {"seal": {"research_consent": True}}, version="2.6.0", commit="abc1234", revision=1
    )
    assert calls["verdict"]["known_revision"] == 1
    n_files, n_bytes = sealbox.night_signature(night)
    key_id = o["result"]["keyId"]
    want = f"seal: 2026-09-19 revision 1 written ({n_files} files, {n_bytes} bytes, keyId {key_id}) — verified"
    assert want in [r.getMessage() for r in caplog.records]


def test_a_reissue_is_verified_at_ITS_revision(tmp_path, monkeypatch):
    kd, ob, k, store, night = _box(tmp_path)
    _run(tmp_path, ob, k, store, night)
    (tmp_path / "captures" / "2026-09-19" / "late.txt").write_text("x")
    calls = _spy(monkeypatch)
    o = _run(tmp_path, ob, k, store, night)
    assert o["status"] == "PASS" and calls["verdict"]["known_revision"] == 2
    assert calls["seal"]["target"].endswith(".rev.part")


def test_the_unwritable_verdict_warning_names_the_path_and_carries_the_traceback(tmp_path, monkeypatch, caplog):
    kd, ob, k, store, night = _box(tmp_path)
    monkeypatch.setattr(sealbox._verdict, "write", lambda p, o: (_ for _ in ()).throw(OSError("ro")))
    with caplog.at_level("WARNING"):
        _run(tmp_path, ob, k, store, night)
    vpath = os.path.join(ob, "box1-2026-09-19.tepna.verdict.json")
    recs = [r for r in caplog.records if r.getMessage() == f"seal: could not write {vpath}"]
    assert recs and recs[0].exc_info is not None and recs[0].exc_info[0] is OSError


@pytest.mark.parametrize("header", [{"revision": 1}, {"keyId": 0}], ids=["no-keyId", "no-revision"])
def test_a_header_missing_EITHER_number_is_refused_and_counts_as_unchecked(tmp_path, monkeypatch, header):
    kd, ob, k, store, night = _box(tmp_path)
    monkeypatch.setattr(sealbox, "existing_header", lambda _p: dict(header, files=1, bytes=1))
    o = _run(tmp_path, ob, k, store, night)
    assert o["status"] == "UNKNOWN" and "revision/keyId" in o["reason"]
    assert o["population"] == {"checked": 0, "eligible": 1, "excluded": 1}


def test_a_header_WITHOUT_its_counts_never_reads_as_current(tmp_path, monkeypatch):
    """A one-file, one-byte night against a header that carries no counts: nothing shows the seal is current,
    so it is re-issued, never NOT_APPLICABLE."""
    kd, ob, k, store, night = _box(tmp_path)
    one = tmp_path / "one"
    one.mkdir()
    (one / "a.txt").write_text("x")
    assert sealbox.night_signature(str(one)) == (1, 1)
    _run(tmp_path, ob, k, store, str(one))
    real = sealbox.existing_header(os.path.join(ob, "box1-2026-09-19.tepna"))
    for drop in ("files", "bytes"):
        stripped = {kk: v for kk, v in real.items() if kk != drop}
        monkeypatch.setattr(sealbox, "existing_header", lambda _p, h=stripped: h)
        monkeypatch.setattr(sealbox, "sealed_record", lambda *_a: None)  # no record speaks for it either
        o = _run(tmp_path, ob, k, store, str(one))
        assert o["status"] == "PASS" and o["result"]["revision"] == real["revision"] + 1, (drop, o)


def test_an_unreadable_seal_names_the_EXCEPTION_it_raised(tmp_path):
    p = tmp_path / "bad.tepna"
    p.write_bytes(b"garbage")
    why = sealbox.existing_header(str(p))["_unreadable"]
    assert why.startswith("SealRefused: magic"), why


# ── the anchor sidecar at the seal write ──────────────────────────────────────────────────────────────


def test_the_seal_write_records_that_no_proof_was_fetched_and_names_why(tmp_path):
    """The header's `anchor` field cannot hold a proof (`seal_anchor.py` says why), so the record goes
    beside the seal. A box with no outbound network writes the ABSENCE with a reason, never a blank."""
    kd, ob, k, store, night = _box(tmp_path)
    o = _run(tmp_path, ob, k, store, night)
    assert o["status"] == "PASS"
    final = os.path.join(ob, "box1-2026-09-19.tepna")
    obj = json.loads(open(final + ".anchor.json", encoding="utf-8").read())
    assert obj["schema"] == "tepna.seal-anchor/1" and obj["proof"] is None
    assert obj["reason"] == "no-transport-at-close" and obj["state"] is None
    assert obj["sealSha256"] == o["result"]["sha256"]  # the anchor and the audit speak about one number


def test_a_sidecar_that_cannot_be_written_never_costs_a_verified_seal(tmp_path, monkeypatch, caplog):
    """The sidecar is a record, not a participant. A full disk under it leaves the seal PASS and says so."""
    kd, ob, k, store, night = _box(tmp_path)

    def refuse(*a, **kw):
        raise OSError("no space left on device")

    monkeypatch.setattr(sealbox._anchor, "write", refuse)
    with caplog.at_level("WARNING"):
        o = _run(tmp_path, ob, k, store, night)
    _both(o)
    assert o["status"] == "PASS"
    assert not os.path.exists(os.path.join(ob, "box1-2026-09-19.tepna.anchor.json"))
    assert "the anchor sidecar for 2026-09-19 was not written" in caplog.text
    assert "no space left on device" in caplog.text  # the reason the system gave, not a blank


def test_the_verdict_names_every_file_its_claim_rests_on(tmp_path):
    """The evidence list is read as PATHS: a consumer matches them against the tree it audits. A
    mangled path there is a claim about a file that does not exist."""
    kd, ob, k, store, night = _box(tmp_path)
    o = _run(tmp_path, ob, k, store, night)
    _both(o)
    assert o["evidence"] == [
        sealbox.TOOL,
        "capture-host/seal.py",
        "capture-host/unseal.py",
        os.path.join(ob, "box1-2026-09-19.tepna"),
    ]


def test_the_sealed_files_digest_streams_and_matches_a_one_shot_hash(tmp_path):
    """`hashlib.file_digest` owns the read loop, so the helper answers over a file larger than one
    buffer exactly what a one-shot digest over the same bytes answers. A hand-written sentinel loop
    reads the same bytes and times the mutation gate out, so the value itself is what this pins."""
    blob = (b"\x00\x01\xfe\xff" * 7) + os.urandom(3 * (1 << 20) + 17)
    big = tmp_path / "big.tepna"
    big.write_bytes(blob)
    assert sealbox._sha256_file(str(big)) == hashlib.sha256(blob).hexdigest()
    empty = tmp_path / "empty.tepna"
    empty.write_bytes(b"")
    assert sealbox._sha256_file(str(empty)) == hashlib.sha256(b"").hexdigest()


def test_the_first_run_store_is_a_private_dir_and_an_exact_indented_record(tmp_path, caplog):
    kd = tmp_path / "keys"
    old = os.umask(0o022)
    try:
        with caplog.at_level(logging.INFO, logger="tepna.sealbox"):
            store, created = sealbox.load_or_create_card_store(str(kd))
    finally:
        os.umask(old)
    path = kd / sealbox.CARD_STORE_NAME
    assert created and stat.S_IMODE(os.stat(kd).st_mode) == 0o700
    assert set(store) == {"keyId", "keys", "createdAt", "rotatedAt"} and store["rotatedAt"] == []
    assert path.read_text(encoding="utf-8") == json.dumps(store, indent=1)
    assert f"seal: generated card key 1 at {path}" in [r.getMessage() for r in caplog.records]


def test_the_first_signing_key_logs_its_path_and_fingerprint(tmp_path, caplog):
    kd = str(tmp_path / "keys")
    with caplog.at_level(logging.INFO, logger="tepna.sealbox"):
        key, created = sealbox.load_or_create_signing_key(kd)
    fp = F.fingerprint(seal.public_raw(key))
    want = f"seal: generated the box signing key at {os.path.join(kd, sealbox.SIGNING_NAME)} (fingerprint {fp})"
    assert created and want in [r.getMessage() for r in caplog.records]


def test_a_second_rotation_keeps_the_first_rotation_stamp(tmp_path, caplog):
    kd = str(tmp_path / "keys")
    store, _ = sealbox.load_or_create_card_store(kd)
    once = sealbox.rotate_card(kd, store)
    with caplog.at_level(logging.WARNING, logger="tepna.sealbox"):
        twice = sealbox.rotate_card(kd, once)
    assert len(once["rotatedAt"]) == 1 and twice["rotatedAt"][:1] == once["rotatedAt"]
    assert len(twice["rotatedAt"]) == 2 and twice["keyId"] == 3
    with open(os.path.join(kd, sealbox.CARD_STORE_NAME), encoding="utf-8") as fh:
        assert fh.read() == json.dumps(twice, indent=1)
    want = "seal: card ROTATED to keyId 3 \u2014 nights sealed from now on need the new card"
    assert want in [r.getMessage() for r in caplog.records]


def test_a_store_that_is_not_utf8_is_refused_as_malformed(tmp_path):
    kd = tmp_path / "keys"
    kd.mkdir()
    (kd / sealbox.CARD_STORE_NAME).write_bytes(b'{"keyId": 1, "keys": {"1": "\xff"}}')
    with pytest.raises(sealbox.SealBoxError, match="unreadable or malformed"):
        sealbox.load_or_create_card_store(str(kd))


def test_a_store_saved_with_a_utf8_bom_still_loads(tmp_path):
    """The read takes bytes, so JSON detects the codec itself; an editor's byte-order mark is not a loss."""
    kd = tmp_path / "keys"
    store, _ = sealbox.load_or_create_card_store(str(kd))
    p = kd / sealbox.CARD_STORE_NAME
    p.write_bytes(b"\xef\xbb\xbf" + p.read_bytes())
    again, created = sealbox.load_or_create_card_store(str(kd))
    assert again == store and created is False


def test_a_lost_signing_key_beside_a_live_store_is_refused_and_a_torn_first_run_completes(tmp_path):
    """Shrike 1080 M2. The first run puts the pending marker down before the store and lifts it after
    the key. A crash between the two writes leaves store + marker, and the next call mints the key. A
    key gone later, with no marker, is a loss: the call refuses and writes no new key."""
    kd = str(tmp_path / "keys")
    pend = os.path.join(kd, sealbox.PENDING_NAME)
    key_path = os.path.join(kd, sealbox.SIGNING_NAME)
    sealbox.load_or_create_card_store(kd)
    assert os.path.exists(pend)  # a first store owes a key
    _, made = sealbox.load_or_create_signing_key(kd)
    assert made and not os.path.exists(pend)
    pem = open(key_path, "rb").read()
    os.unlink(key_path)
    with pytest.raises(sealbox.SealBoxError, match="lost key is an operator action"):
        sealbox.load_or_create_signing_key(kd)
    assert not os.path.exists(key_path) and not os.path.exists(pend)
    open(pend, "w").close()  # the torn first run: store and marker, no key
    _, made = sealbox.load_or_create_signing_key(kd)
    assert made and not os.path.exists(pend) and open(key_path, "rb").read() != pem
    open(pend, "w").close()  # a crash after the key write leaves the marker behind
    _, made = sealbox.load_or_create_signing_key(kd)
    assert not made and not os.path.exists(pend)
    assert sealbox.load_or_create_card_store(kd)[1] is False  # the store was never re-minted
    kd2 = str(tmp_path / "torn-before-the-store")
    os.makedirs(kd2)
    open(os.path.join(kd2, sealbox.PENDING_NAME), "w").close()  # a crash after the marker, before the store
    _, made = sealbox.load_or_create_signing_key(kd2)
    assert made and sorted(os.listdir(kd2)) == [sealbox.CARD_STORE_NAME, sealbox.SIGNING_NAME]


# ── a re-judge is not new data ──────────────────────────────────────────────────────────────────────────


def _record(night, name, text, mtime=None):
    path = os.path.join(night, name)
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(text)
    if mtime is not None:
        os.utime(path, (mtime, mtime))


def _revision(ob):
    return sealbox.existing_header(os.path.join(ob, "box1-2026-09-19.tepna"))["revision"]


def test_a_rewritten_verdict_does_not_reissue_the_seal(tmp_path):
    """Measured on the capture box: 19 to 30 re-judged nights got a new seal each day."""
    kd, ob, k, store, night = _box(tmp_path)
    _record(night, "LOSS-VERDICT.json", "{}")
    assert _run(tmp_path, ob, k, store, night)["status"] == "PASS"
    _record(night, "LOSS-VERDICT.json", '{"status": "PASS"}')
    _record(night, "LOSS-VERDICT-WITHDRAWN.jsonl", "{}\n")
    _record(night, "STALLS.jsonl", "{}\n")
    _record(night, ".archived", "")
    o = _run(tmp_path, ob, k, store, night)
    assert o["status"] == "NOT_APPLICABLE" and _revision(ob) == 1
    assert "seal revision 1 still matches the captures (1 files, 8 bytes)" in o["reason"]


def test_a_verdict_that_arrives_after_the_first_seal_is_sealed_once(tmp_path):
    kd, ob, k, store, night = _box(tmp_path)
    _run(tmp_path, ob, k, store, night)
    _record(night, "SOLID-VERDICT.json", "{}")
    assert _run(tmp_path, ob, k, store, night)["status"] == "PASS" and _revision(ob) == 2
    _record(night, "SOLID-VERDICT.json", '{"again": 1}')
    assert _run(tmp_path, ob, k, store, night)["status"] == "NOT_APPLICABLE" and _revision(ob) == 2


def test_a_late_capture_still_reissues_the_seal(tmp_path):
    kd, ob, k, store, night = _box(tmp_path)
    _run(tmp_path, ob, k, store, night)
    _record(night, "late_ECG.txt", "a;b\n")
    o = _run(tmp_path, ob, k, store, night)
    assert o["status"] == "PASS" and _revision(ob) == 2
    _record(night, "late_ECG.txt", "a;b\n1;2\n")  # the same files, more bytes
    assert _run(tmp_path, ob, k, store, night)["status"] == "PASS" and _revision(ob) == 3


def test_the_write_records_the_captured_files_apart_from_the_box_records(tmp_path):
    night = tmp_path / "n"
    (night / "sub").mkdir(parents=True)
    _record(str(night), "a_ECG.txt", "12345")
    _record(str(night), "sub/QC-SUMMARY.json", "1234567")  # only the night's own top level holds box records
    _record(str(night), "QC-SUMMARY.json", "{}")
    _record(str(night), "LOSS-AUDIT.json", "{}")
    _record(str(night), "CPAP-INVENTORY.jsonl", "{}")
    assert sealbox.captured_signature(str(night)) == {
        "files": 2,
        "bytes": 12,
        "records": ["LOSS-AUDIT.json", "QC-SUMMARY.json"],
    }


@pytest.mark.parametrize(
    "text",
    [None, "not json", "[]", '{"result": null}', '{"result": {"revision": 1}}', '{"result": {"captured": 5}}']
    + ['{"result": {"revision": 2, "captured": {"files": 1}}}', '{"result": {"standing": 5}}']
    + ['{"result": {"revision": 1, "captured": {}, "standing": {"revision": 2, "captured": {}}}}'],
)
def test_a_record_that_does_not_speak_for_this_revision_is_absent(tmp_path, text):
    path = tmp_path / "v.json"
    if text is not None:
        path.write_text(text, encoding="utf-8")
    assert sealbox.sealed_record(str(path), {"revision": 1}) is None


def test_a_record_of_this_revision_gives_its_captured_signature(tmp_path):
    path = tmp_path / "v.json"
    path.write_text('{"result": {"revision": 3, "captured": {"files": 1}}}', encoding="utf-8")
    assert sealbox.sealed_record(str(path), {"revision": 3})["captured"] == {"files": 1}


def test_a_seal_with_no_record_compares_the_header_counts(tmp_path):
    """A seal from before the field: the same directory stands, and a rewrite re-issues it one time."""
    kd, ob, k, store, night = _box(tmp_path)
    _record(night, "LOSS-VERDICT.json", "{}")
    _run(tmp_path, ob, k, store, night)
    os.unlink(os.path.join(ob, "box1-2026-09-19.tepna.verdict.json"))
    o = _run(tmp_path, ob, k, store, night)
    assert o["status"] == "NOT_APPLICABLE" and "seal revision 1 still matches the directory" in o["reason"]
    _record(night, "LOSS-VERDICT.json", '{"x": 1}')
    assert _run(tmp_path, ob, k, store, night)["status"] == "PASS" and _revision(ob) == 2
    _record(night, "LOSS-VERDICT.json", '{"x": 12}')
    assert _run(tmp_path, ob, k, store, night)["status"] == "NOT_APPLICABLE" and _revision(ob) == 2


def test_the_close_is_the_newest_capture_and_never_a_later_verdict(tmp_path):
    night = tmp_path / "n"
    night.mkdir()
    _record(str(night), "a_ECG.txt", "x", mtime=1_790_000_000)
    before = sealbox.closed_at_ms(str(night))
    _record(str(night), "SOLID-VERDICT.json", "{}", mtime=1_792_000_000)
    assert before is not None and sealbox.closed_at_ms(str(night)) == before


def test_a_capture_that_vanished_does_not_hide_the_ones_after_it(tmp_path, monkeypatch):
    """The listing is sorted, so the file that vanished is the FIRST one read here."""
    night = tmp_path / "n"
    night.mkdir()
    _record(str(night), "a_ECG.txt", "x", mtime=1_790_000_000)
    _record(str(night), "b_PPG.txt", "x", mtime=1_790_000_500)
    whole = sealbox.closed_at_ms(str(night))
    real = os.path.getmtime

    def getmtime(path):
        if str(path).endswith("a_ECG.txt"):
            raise FileNotFoundError(path)
        return real(path)

    monkeypatch.setattr(os.path, "getmtime", getmtime)
    assert whole is not None and sealbox.closed_at_ms(str(night)) == whole


def test_the_close_is_civil_time_on_a_box_that_is_not_in_utc(tmp_path, monkeypatch):
    """CI runs in UTC, where a floating stamp and an instant are the same number. 2026-01-15 12:00:00Z is
    07:00 on a clock five hours behind, and the header states 07:00."""
    night = tmp_path / "n"
    night.mkdir()
    noon_utc = int(dt.datetime(2026, 1, 15, 12, 0, tzinfo=dt.timezone.utc).timestamp())
    _record(str(night), "a_ECG.txt", "x", mtime=noon_utc)
    with monkeypatch.context() as m:
        m.setenv("TZ", "EST5")
        time.tzset()
        got = sealbox.closed_at_ms(str(night))
    time.tzset()
    assert got == (noon_utc - 5 * 3600) * 1000


def test_the_record_decodes_the_same_on_a_box_with_any_locale(tmp_path, monkeypatch):
    path = tmp_path / "v.json"
    path.write_text('{"result": {"revision": 3, "captured": {"files": 1}}}', encoding="utf-8")
    seen = []

    def spy(*a, **k):
        seen.append(k.get("encoding"))
        return open(*a, **k)

    monkeypatch.setattr(sealbox, "open", spy, raising=False)
    assert sealbox.sealed_record(str(path), {"revision": 3})["captured"] == {"files": 1}
    assert seen == ["utf-8"]


def test_a_night_of_box_records_alone_is_not_sealed(tmp_path):
    kd, ob, k, store, night = _box(tmp_path)
    for name in os.listdir(night):
        os.unlink(os.path.join(night, name))
    _record(night, "LOSS-VERDICT.json", "{}")
    o = _run(tmp_path, ob, k, store, night)
    assert o["status"] == "NOT_RUN" and "only 1 record(s) the box wrote" in o["reason"]
    assert o["population"] == {"checked": 0, "eligible": 1, "excluded": 1}
    assert not os.path.exists(os.path.join(ob, "box1-2026-09-19.tepna"))


# ── a night that lost files keeps its complete seal (Heron, read 30 B1) ─────────────────────────────


def _three(tmp_path):
    """A night sealed at revision 2 over three captured files; returns (box, seal path, its sha256)."""
    box = _box(tmp_path)
    _kd, ob, k, store, night = box
    assert _run(tmp_path, ob, k, store, night)["status"] == "PASS"
    for i in (1, 2):
        open(os.path.join(night, f"Polar_H10_0284_2026091{i}_ACC.txt"), "w").write("x;y\n3;4\n")
    o = _run(tmp_path, ob, k, store, night)
    assert o["status"] == "PASS" and o["result"]["captured"]["files"] == 3
    sp = os.path.join(ob, "box1-2026-09-19.tepna")
    return box, sp, sealbox._sha256_file(sp)


@pytest.mark.parametrize("record", [True, False])
def test_a_night_with_FEWER_files_than_its_seal_keeps_the_complete_seal(tmp_path, record):
    (_kd, ob, k, store, night), sp, sha = _three(tmp_path)
    if not record:  # no write-time record for this revision: the header's file count decides
        os.unlink(sp + ".verdict.json")
    os.unlink(os.path.join(night, "Polar_H10_0284_20260912_ACC.txt"))  # a prune that stopped half way
    o = _run(tmp_path, ob, k, store, night)
    _both(o)
    lost = "captured files (2 of 3)" if record else "files (3 of 4)"
    assert o["status"] == "UNKNOWN" and o["population"] == {"checked": 0, "eligible": 1, "excluded": 1}
    assert o["reason"] == (
        f"the night holds fewer {lost} than seal revision 2 — a delete that stopped half way leaves this, "
        "so the complete seal is NOT replaced: only an operator re-seals a smaller night"
    )
    assert sealbox._sha256_file(sp) == sha and unseal.read_header(sp)["revision"] == 2
    assert not os.path.exists(sp + ".rev.part")


def test_a_night_with_FEWER_captured_bytes_keeps_the_seal_and_more_bytes_re_issue(tmp_path):
    (_kd, ob, k, store, night), sp, sha = _three(tmp_path)
    ecg = os.path.join(night, "Polar_H10_0284_20260919_ECG.txt")
    open(ecg, "w").write("a;b\n")  # 8 bytes became 4, the count of files stays 3
    o = _run(tmp_path, ob, k, store, night)
    assert o["status"] == "UNKNOWN" and "fewer captured bytes (20 of 24) than seal revision 2" in o["reason"]
    assert sealbox._sha256_file(sp) == sha
    open(ecg, "w").write("a;b\n1;2\n5;6\n")  # now more bytes than the seal: new data, a re-issue
    o = _run(tmp_path, ob, k, store, night)
    assert o["status"] == "PASS" and o["result"]["revision"] == 3 and o["result"]["captured"]["bytes"] == 28


def test_equal_captures_with_a_new_box_record_re_issue_and_without_a_record_bytes_do_not_decide(tmp_path):
    """The bound is strict: the same captured counts are not fewer. With no write-time record, a smaller
    count of BYTES re-issues, because the header's bytes hold box records that a re-judge rewrites."""
    (_kd, ob, k, store, night), sp, _sha = _three(tmp_path)
    open(os.path.join(night, "BACKCHECK-VERDICT.json"), "w").write("{}")
    o = _run(tmp_path, ob, k, store, night)
    assert o["status"] == "PASS" and o["result"]["revision"] == 3
    os.unlink(sp + ".verdict.json")
    open(os.path.join(night, "QC-SUMMARY.json"), "w").write("")  # 2 bytes became 0, the files stay
    o = _run(tmp_path, ob, k, store, night)
    assert o["status"] == "PASS" and o["result"]["revision"] == 4


def test_no_seal_has_no_record_although_a_record_file_is_there(tmp_path):
    path = tmp_path / "v.json"
    path.write_text('{"result": {"revision": 1, "captured": {"files": 1}}}', encoding="utf-8")
    assert sealbox.sealed_record(str(path), {"revision": 1}) is not None
    assert sealbox.sealed_record(str(path), None) is None


# ── a lost file is seen by its name, and a refusal holds (Rook, board #23753) ────────────────────────

LOST = "Polar_H10_0284_20260912_ACC.txt"
SEALED = ["Polar_H10_0284_20260911_ACC.txt", LOST, "Polar_H10_0284_20260919_ECG.txt"]


@pytest.mark.parametrize("text", ["x;y\n3;4\n5;6\n7;8\n", "x;y\n3;4\n"])
def test_a_lost_file_beside_a_new_one_keeps_the_seal_on_each_pass(tmp_path, text):
    """The new file is larger than the lost one, or the same size: no total falls, and the seal stays. The
    second and the third pass refuse as well, because the refusal carries the record of the standing seal."""
    (_kd, ob, k, store, night), sp, sha = _three(tmp_path)
    first = json.load(open(sp + ".verdict.json", encoding="utf-8"))["result"]
    os.unlink(os.path.join(night, LOST))
    _record(night, "Polar_H10_0284_20260913_ACC.txt", text)
    for _pass in range(3):
        o = _run(tmp_path, ob, k, store, night)
        _both(o)
        assert o["status"] == "UNKNOWN" and o["result"] == {"standing": first}
        assert "fewer of the captured files by name (2 of 3) than seal revision 2" in o["reason"]
        assert sealbox._sha256_file(sp) == sha
    os.unlink(os.path.join(night, "Polar_H10_0284_20260913_ACC.txt"))
    _record(night, LOST, "x;y\n3;4\n")  # the file is back: the seal matches the night again
    assert _run(tmp_path, ob, k, store, night)["status"] == "NOT_APPLICABLE"


def test_a_refusal_for_fewer_bytes_holds_on_the_next_pass(tmp_path):
    (_kd, ob, k, store, night), sp, sha = _three(tmp_path)
    _record(night, "Polar_H10_0284_20260919_ECG.txt", "a;b\n")
    reasons = {_run(tmp_path, ob, k, store, night)["reason"] for _pass in range(3)}
    assert len(reasons) == 1 and "fewer captured bytes (20 of 24)" in reasons.pop()
    assert sealbox._sha256_file(sp) == sha


def test_a_failed_reissue_carries_the_record_of_the_seal_that_stays(tmp_path, monkeypatch):
    (_kd, ob, k, store, night), sp, sha = _three(tmp_path)
    first = json.load(open(sp + ".verdict.json", encoding="utf-8"))["result"]
    _record(night, "Polar_H10_0284_20260913_ACC.txt", "x;y\n")
    with monkeypatch.context() as m:
        m.setattr(sealbox._unseal, "verdict", lambda *_a, **_k: {"status": "FAIL", "reason": "made up"})
        o = _run(tmp_path, ob, k, store, night)
    _both(o)
    assert o["status"] == "FAIL" and o["result"]["revision"] == 3 and o["result"]["standing"] == first
    os.unlink(os.path.join(night, LOST))
    assert _run(tmp_path, ob, k, store, night)["status"] == "UNKNOWN"
    assert sealbox._sha256_file(sp) == sha


def test_new_files_re_issue_and_the_new_record_names_them_and_holds_no_old_record(tmp_path):
    (_kd, ob, k, store, night), sp, _sha = _three(tmp_path)
    _record(night, "Polar_H10_0284_20260913_ACC.txt", "x;y\n")
    o = _run(tmp_path, ob, k, store, night)
    assert o["status"] == "PASS" and len(o["result"]["names"]) == 4 and "standing" not in o["result"]


def test_the_record_holds_no_plain_name_and_the_digest_needs_the_card_key(tmp_path):
    (_kd, _ob, _k, store, night), sp, _sha = _three(tmp_path)
    text = open(sp + ".verdict.json", encoding="utf-8").read()
    # The record holds random hexadecimal digests: a bare "0284" in one is chance, and it made this test red.
    # So each text here has a character that no digest holds.
    leaks = [t for t in (*SEALED, "Polar", "H10", "_0284", "0284_", '"0284"') if t in text]
    assert leaks == []
    key = sealbox.card_key_for(store, 1)
    want = sorted(hmac.new(key, b"tepna-captured-name:" + n.encode(), hashlib.sha256).hexdigest()[:16] for n in SEALED)
    assert json.loads(text)["result"]["names"] == want == sealbox.captured_names(night, key)
    assert not set(want) & set(sealbox.captured_names(night, bytes(32)))


def test_a_name_of_a_write_in_progress_and_a_box_record_do_not_count_as_a_captured_name(tmp_path):
    _kd, _ob, _k, _store, night = _box(tmp_path)
    before = sealbox.captured_names(night, bytes(32))
    assert len(before) == 1  # the night holds a QC summary as well
    for name in ("a_ECG.txt.part", "a_ECG.txt.tmp"):
        _record(night, name, "x")
    assert sealbox.captured_names(night, bytes(32)) == before
    _record(night, "a_ECG.txt", "x")
    assert len(sealbox.captured_names(night, bytes(32))) == 2


@pytest.mark.parametrize("case", ["old record", "no card key"])
def test_with_no_names_to_compare_the_counts_decide(tmp_path, case):
    """The limit of the check: a record from before the names, or a card key that the store no longer holds."""
    (_kd, ob, k, store, night), sp, sha = _three(tmp_path)
    os.unlink(os.path.join(night, LOST))
    _record(night, "Polar_H10_0284_20260913_ACC.txt", "x;y\n3;4\n5;6\n")
    if case == "old record":
        obj = json.load(open(sp + ".verdict.json", encoding="utf-8"))
        del obj["result"]["names"]
        json.dump(obj, open(sp + ".verdict.json", "w", encoding="utf-8"))
        o = _run(tmp_path, ob, k, store, night)
        assert o["status"] == "PASS" and o["result"]["revision"] == 3 and len(o["result"]["names"]) == 3
    else:
        record = open(sp + ".verdict.json", encoding="utf-8").read()
        o = _run(tmp_path, ob, k, {**store, "keys": {}}, night)
        _both(o)
        assert o["status"] == "NOT_RUN" and "no longer holds" in o["reason"]
        assert sealbox._sha256_file(sp) == sha and open(sp + ".verdict.json", encoding="utf-8").read() == record


# ── a killed seal child leaves no temp file in the outbox (Heron, read 30 B2) ────────────────────────

PARTIALS = [
    "box1-2026-09-19.tepna.part",
    "box1-2026-09-19.tepna.part.part",
    "box1-2026-09-19.tepna.rev.part",
    "box1-2026-09-19.tepna.rev.part.part",
]
KEPT = [
    "box1-2026-09-19.tepna",
    "box1-2026-09-19.tepna.verdict.json",
    "box2-2026-09-19.tepna.part",
    "xbox1-2026-09-19.tepna.part",
    "box1-2026-09-19.tepna.part.bak",
    "box1-2026-9-19.tepna.part",
    "box1-2026-09-19.tepna.part.part.part",
    "box12026-09-19.tepna.part",
]


def test_remove_partials_takes_the_temp_names_of_this_box_only(tmp_path):
    ob = tmp_path / "outbox"
    ob.mkdir()
    for n in PARTIALS + KEPT:
        (ob / n).write_text("x")
    assert sealbox.remove_partials(str(ob), "box1") == sorted(PARTIALS)
    assert sorted(os.listdir(ob)) == sorted(KEPT)
    assert sealbox.remove_partials(str(tmp_path / "absent"), "box1") == []


def test_remove_partials_skips_a_name_that_went_between_the_list_and_the_unlink(tmp_path, monkeypatch):
    monkeypatch.setattr(sealbox.os, "listdir", lambda d: [PARTIALS[0]])
    assert sealbox.remove_partials(str(tmp_path), "box1") == []


@pytest.mark.parametrize("end", ["timeout", "exit"])
def test_a_child_killed_in_its_write_leaves_no_temp_file_and_none_waits_before_the_next(tmp_path, end, caplog):
    import subprocess

    job = _job(tmp_path)
    os.makedirs(job["outbox"])
    left = os.path.join(job["outbox"], "box1-2026-09-18.tepna.rev.part.part")  # an older child's
    open(left, "w").write("x")
    seen = []

    def child(*a, **k):
        seen.append(os.path.exists(left))
        open(os.path.join(job["outbox"], PARTIALS[1]), "w").write("half")  # killed in its write
        if end == "timeout":
            raise subprocess.TimeoutExpired(cmd="x", timeout=k.get("timeout"))

        class _R:
            returncode, stdout, stderr = -9, "", ""

        return _R()

    kw = {k: job[k] for k in ("outbox", "box_id", "night", "key_dir", "cfg", "version", "commit")}
    with caplog.at_level(logging.WARNING, logger=sealbox.log.name):
        o = sealbox.seal_in_subprocess(job["night_dir"], run=child, **kw)
    assert o["status"] == "UNKNOWN" and seen == [False]
    assert [n for n in os.listdir(job["outbox"]) if n.endswith(".part")] == []
    assert "removed 1 temp file(s) of an unfinished seal write: " + PARTIALS[1] in caplog.text


def test_a_temp_file_that_cannot_be_removed_is_logged_and_the_seal_still_runs(tmp_path, monkeypatch, caplog):
    job = _job(tmp_path)

    def denied(outbox, box_id):
        raise PermissionError("denied")

    monkeypatch.setattr(sealbox, "remove_partials", denied)
    kw = {k: job[k] for k in ("outbox", "box_id", "night", "key_dir", "cfg", "version", "commit")}
    with caplog.at_level(logging.WARNING, logger=sealbox.log.name):
        o = sealbox.seal_in_subprocess(job["night_dir"], **kw)
    assert o["status"] == "PASS"
    assert f"the temp files in {job['outbox']} were not removed (denied)" in caplog.text


def test_a_name_that_went_does_not_hide_the_temp_files_after_it(tmp_path, monkeypatch, caplog):
    """The listing is sorted, so the name that went is the FIRST one; the log names each removed file."""
    for name in sorted(PARTIALS)[1:]:
        (tmp_path / name).write_bytes(b"x")
    monkeypatch.setattr(os, "listdir", lambda path: list(PARTIALS))
    with caplog.at_level("WARNING"):
        sealbox._clear_partials(str(tmp_path), "box1")
    assert [name for name in PARTIALS if (tmp_path / name).exists()] == []
    left = sorted(PARTIALS)[1:]
    assert f"removed {len(left)} temp file(s) of an unfinished seal write: {', '.join(left)}" in caplog.text


class _Child:
    def __init__(self, returncode, stdout="", stderr=""):
        self.returncode, self.stdout, self.stderr = returncode, stdout, stderr


def _spawned(tmp_path, child, cfg, **kw):
    """One call with a stand-in for `subprocess.run`: (the verdict, the job on stdin, the keywords)."""
    seen = {}

    def run(argv, **k):
        seen.update(k)
        if isinstance(child, BaseException):
            raise child
        return child

    ob = tmp_path / "ob"
    ob.mkdir(exist_ok=True)
    o = sealbox.seal_in_subprocess(
        str(tmp_path),
        outbox=str(ob),
        box_id="box1",
        night="2026-09-19",
        key_dir="k",
        cfg=cfg,
        version="2.6.0",
        commit="abc1234",
        run=run,
        **kw,
    )
    return o, json.loads(seen["input"]), seen


def test_the_child_gets_the_two_config_blocks_the_time_limit_and_its_own_directory(tmp_path):
    cfg = {"devices": [{"kind": "h10"}], "seal": {"research_consent": True}, "other": 1}
    _, job, seen = _spawned(tmp_path, _Child(1), cfg, timeout_s=7)
    assert job["cfg"] == {"devices": [{"kind": "h10"}], "seal": {"research_consent": True}}
    assert seen["timeout"] == 7
    assert seen["cwd"] == os.path.dirname(os.path.abspath(sealbox.__file__))
    _, job, seen = _spawned(tmp_path, _Child(1), {})
    assert job["cfg"] == {"devices": [], "seal": {}}
    assert seen["timeout"] == sealbox.SEAL_SUBPROCESS_TIMEOUT_S


def test_each_failed_child_names_the_commit_and_the_files_it_speaks_for(tmp_path):
    import subprocess

    failed = [_Child(1), _Child(0, "not json"), subprocess.TimeoutExpired(cmd="x", timeout=7), OSError("no")]
    for child in failed:
        o, _, _ = _spawned(tmp_path, child, {})
        _both(o)
        assert o["status"] == "UNKNOWN" and o["producedBy"]["commit"] == "abc1234", repr(child)
        assert o["evidence"] == [
            sealbox.TOOL,
            "capture-host/seal.py",
            "capture-host/unseal.py",
            str(tmp_path / "ob" / "box1-2026-09-19.tepna"),
        ], repr(child)


def test_a_dead_child_is_quoted_by_its_last_line_up_to_200_characters(tmp_path):
    o, _, _ = _spawned(tmp_path, _Child(1, "", "first\nsecond\n" + "e" * 300), {})
    assert o["reason"] == "the seal child exited 1: " + "e" * 200
    o, _, _ = _spawned(tmp_path, _Child(1), {})
    assert o["reason"] == "the seal child exited 1: (no stderr)"


@pytest.mark.parametrize("header", [None, {"keyId": 1}, {"_unreadable": "OSError: once"}])
def test_one_failed_read_of_the_seal_keeps_its_record_for_the_next_pass(tmp_path, monkeypatch, header):
    (_kd, ob, k, store, night), sp, sha = _three(tmp_path)
    if header is not None:  # None is the control: no failed read
        with monkeypatch.context() as m:
            m.setattr(sealbox, "existing_header", lambda _p: header)
            for _ in range(2):  # the second refusal reads the record out of the first one
                o = _run(tmp_path, ob, k, store, night)
                _both(o)
                assert o["status"] == "UNKNOWN" and o["result"]["standing"]["captured"]["files"] == 3
    os.unlink(os.path.join(night, "Polar_H10_0284_20260912_ACC.txt"))
    _record(night, "Polar_H10_0284_20260913_ACC.txt", "x;y\n" + "3;4\n" * 50)
    o = _run(tmp_path, ob, k, store, night)
    assert o["status"] == "UNKNOWN" and "than seal revision 2" in o["reason"]
    assert sealbox._sha256_file(sp) == sha and unseal.read_header(sp)["revision"] == 2


def test_a_kept_record_of_another_revision_does_not_speak_for_a_seal_that_reads_again(tmp_path, monkeypatch):
    (_kd, ob, k, store, night), sp, _sha = _three(tmp_path)
    with monkeypatch.context() as m:
        m.setattr(sealbox, "existing_header", lambda _p: {"_unreadable": "OSError: once"})
        _run(tmp_path, ob, k, store, night)
    vpath = sp + ".verdict.json"
    assert sealbox.sealed_record(vpath, {"revision": 2})["revision"] == 2
    assert sealbox.sealed_record(vpath, {"revision": 1}) is None
