# tepna-capture — tests/test_seal_poller.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""capture.seal_poller — OFF by default and says so; ARMED generates keys once, writes the card, seals
settled nights only, and publishes what it did to STATUS."""

import asyncio
import json
import os

import pytest

import capture
from tests.test_capture_coverage_100 import _run, _stop_after


def test_seal_poller_is_off_by_default_and_says_so(tmp_path, caplog):
    capture._STOP = asyncio.Event()
    with caplog.at_level("INFO"):
        _run(capture.seal_poller({}, str(tmp_path)))
    assert any("seal: OFF" in r.getMessage() for r in caplog.records)
    assert not os.path.exists(str(tmp_path / "keys"))
    capture._STOP.clear()


def test_seal_poller_arms_seals_a_settled_night_and_skips_the_active_one(tmp_path, monkeypatch, caplog):
    root = tmp_path
    for n in ("2026-09-18", "2026-09-19"):
        d = root / "captures" / n
        d.mkdir(parents=True)
        (d / "Polar_H10_0284_20260919_ECG.txt").write_text("a;b\n1;2\n")
    monkeypatch.setattr(capture.diskguard, "active_nights", lambda captures, settle: {"2026-09-19"})
    monkeypatch.setattr(capture.sealbox.socket, "gethostname", lambda: "vigil")
    capture._STOP = asyncio.Event()
    _stop_after(monkeypatch, 1)
    cfg = {"seal": {"enabled": True, "poll_sec": 1, "research_consent": None}, "devices": []}
    with caplog.at_level("INFO"):
        _run(capture.seal_poller(cfg, str(root)))
    ob = root / "outbox"
    assert (root / "keys" / "seal-signing.pem").exists() and (root / "keys" / "seal-card.json").exists()
    # the card carries the key, so it never sits beside the seals it opens
    assert (root / "card" / "vigil-card-k1.html").exists()
    assert sorted(p.name for p in ob.iterdir() if "card" in p.name) == []
    assert (ob / "vigil-2026-09-18.tepna").exists() and not (ob / "vigil-2026-09-19.tepna").exists()
    v = json.load(open(str(ob / "vigil-2026-09-18.tepna.verdict.json")))
    assert v["status"] == "PASS" and v["gate"] == "night-seal"
    st = capture.STATUS["seal"]
    assert st["armed"] is True and st["box_id"] == "vigil" and st["key_id"] == 1 and st["consent"] is None
    assert st["card"] == str(root / "card" / "vigil-card-k1.html") and st["card_in_outbox"] == []
    assert "holds the key" not in caplog.text
    assert st["nights"]["2026-09-18"]["status"] == "PASS" and "2026-09-19" not in st["nights"]
    assert any("seal: ARMED" in r.getMessage() and "signing key generated" in r.getMessage() for r in caplog.records)
    # second run: keys reused, card kept, the night reads NOT_APPLICABLE, nothing rewritten. An old version
    # left a card beside the seals: the poller names it, and leaves it for the operator to remove.
    (ob / "vigil-card-k1.html").write_text("an old card")
    card_before = os.stat(st["card"]).st_mtime_ns
    capture._STOP = asyncio.Event()
    _stop_after(monkeypatch, 1)
    before = os.stat(str(ob / "vigil-2026-09-18.tepna")).st_mtime_ns
    _run(capture.seal_poller(cfg, str(root)))
    assert capture.STATUS["seal"]["nights"]["2026-09-18"]["status"] == "NOT_APPLICABLE"
    assert capture.STATUS["seal"]["card_in_outbox"] == ["vigil-card-k1.html"]
    assert f"seal: vigil-card-k1.html in {ob} holds the key" in caplog.text
    assert (ob / "vigil-card-k1.html").read_text() == "an old card"
    assert os.stat(st["card"]).st_mtime_ns == card_before, "a card that exists is not written again"
    assert os.stat(str(ob / "vigil-2026-09-18.tepna")).st_mtime_ns == before
    # the upgrade itself: the key is old, the only card is the one beside the seals, and a new one is owed
    os.unlink(st["card"])
    capture._STOP = asyncio.Event()
    _stop_after(monkeypatch, 1)
    _run(capture.seal_poller(cfg, str(root)))
    assert os.path.exists(str(root / "card" / "vigil-card-k1.html"))
    capture._STOP.clear()


def test_seal_poller_holds_each_night_while_the_consent_word_is_unknown(tmp_path, monkeypatch, caplog):
    d = tmp_path / "captures" / "2026-09-18"
    d.mkdir(parents=True)
    (d / "Polar_H10_0284_20260918_ECG.txt").write_text("a;b\n1;2\n")
    monkeypatch.setattr(capture.diskguard, "active_nights", lambda captures, settle: set())
    capture._STOP = asyncio.Event()
    _stop_after(monkeypatch, 1)
    cfg = {"seal": {"enabled": True, "box_id": "vigil", "research_consent": "Yes"}}
    with caplog.at_level("INFO"):
        _run(capture.seal_poller(cfg, str(tmp_path)))
    st = capture.STATUS["seal"]
    word = "seal.research_consent is 'Yes', and the config takes true, false or null"
    assert (st["armed"], st["consent"], st["consent_error"]) == (True, None, word)
    assert f"seal: {word} — no night is sealed until it is corrected" in caplog.text
    night = st["nights"]["2026-09-18"]
    assert night["status"] == "UNKNOWN" and night["held_until"] and word in night["reason"]
    assert not (tmp_path / "outbox" / "vigil-2026-09-18.tepna").exists()
    # the corrected word seals the same night
    capture._STOP = asyncio.Event()
    _stop_after(monkeypatch, 1)
    cfg["seal"]["research_consent"] = False
    _run(capture.seal_poller(cfg, str(tmp_path)))
    st = capture.STATUS["seal"]
    assert (st["consent"], st["consent_error"]) == ("no", None)
    assert st["nights"]["2026-09-18"]["status"] == "PASS"
    capture._STOP.clear()


def test_seal_poller_refuses_on_a_bad_key_store_and_survives_a_failing_poll(tmp_path, monkeypatch, caplog):
    root = tmp_path
    (root / "keys").mkdir()
    (root / "keys" / "seal-card.json").write_text("{broken")
    (root / "keys" / capture.sealbox.PENDING_NAME).touch()  # a torn first run: the key loader completes it
    capture._STOP = asyncio.Event()
    with caplog.at_level("ERROR"):
        _run(capture.seal_poller({"seal": {"enabled": True}}, str(root)))
    assert capture.STATUS["seal"]["armed"] is False and "REFUSED" in caplog.text
    (root / "keys" / "seal-card.json").unlink()
    # Shrike report 844 F2: the store alone gone beside the signing key the first run made is a LOSS,
    # and the poller refuses rather than minting keyId 1. The operator's fix removes both.
    caplog.clear()
    capture._STOP = asyncio.Event()
    with caplog.at_level("ERROR"):
        _run(capture.seal_poller({"seal": {"enabled": True}}, str(root)))
    assert capture.STATUS["seal"]["armed"] is False and "absent beside an existing signing key" in caplog.text
    assert not (root / "keys" / "seal-card.json").exists()
    (root / "keys" / capture.sealbox.SIGNING_NAME).unlink()
    monkeypatch.setattr(capture.diskguard, "active_nights", lambda captures, settle: 1 / 0)
    capture._STOP = asyncio.Event()
    _stop_after(monkeypatch, 1)
    with caplog.at_level("WARNING"):
        _run(capture.seal_poller({"seal": {"enabled": True, "poll_sec": 1}}, str(root)))
    assert any("seal: poll failed" in r.getMessage() for r in caplog.records)
    capture._STOP.clear()


@pytest.mark.parametrize("fault", ["key", "store", "card"])
def test_a_read_or_write_fault_at_the_start_gets_a_new_try_at_each_poll(tmp_path, monkeypatch, caplog, fault):
    """The disk fails two starts with one text and the third with another one, and then it works."""
    keys = tmp_path / "keys"
    capture.sealbox.load_or_create_signing_key(str(keys))
    left = ["EIO", "EIO", "ESTALE"]
    slept = []
    real_open, real_write = open, capture.sealbox.write_card

    def failing_open(path, *a, **k):
        name = {"key": capture.sealbox.SIGNING_NAME, "store": capture.sealbox.CARD_STORE_NAME}.get(fault)
        if name and str(path).endswith(name) and left:
            raise OSError(left.pop(0))
        return real_open(path, *a, **k)

    def failing_write(*a, **k):
        if fault == "card" and left:
            raise OSError(left.pop(0))
        return real_write(*a, **k)

    seen = []

    async def sleep(sec):
        slept.append(sec)
        seen.append(dict(capture.STATUS["seal"]))
        if len(slept) == 4:
            capture._STOP.set()

    monkeypatch.setattr(capture.sealbox, "open", failing_open, raising=False)
    monkeypatch.setattr(capture.sealbox, "write_card", failing_write)
    monkeypatch.setattr(capture.asyncio, "sleep", sleep)
    monkeypatch.setattr(capture.diskguard, "list_nights", lambda _c: [])
    capture._STOP = asyncio.Event()
    with caplog.at_level("WARNING"):
        _run(capture.seal_poller({"seal": {"enabled": True, "poll_sec": 60}}, str(tmp_path)))
    capture._STOP.clear()
    assert slept == [60.0] * 4 and [s["armed"] for s in seen] == [False, False, False, True]
    assert "EIO" in seen[0]["error"] and seen[0]["error"].endswith("; a new try comes every 60 s")
    said = [r.getMessage() for r in caplog.records if "NOT ARMED" in r.getMessage()]
    assert len(said) == 2 and "EIO" in said[0] and "ESTALE" in said[1], "one line for each fault"
    assert "REFUSED" not in caplog.text


def test_a_stop_ends_the_wait_for_the_next_try(tmp_path, monkeypatch):
    def fails(_key_dir):
        raise OSError("EIO")

    monkeypatch.setattr(capture.sealbox, "load_or_create_signing_key", fails)
    capture._STOP = asyncio.Event()
    _stop_after(monkeypatch, 1)
    _run(capture.seal_poller({"seal": {"enabled": True}}, str(tmp_path)))
    capture._STOP.clear()
    assert capture.STATUS["seal"] == {"armed": False, "error": "EIO; a new try comes every 600 s"}


def test_seal_poller_logs_a_fail_verdict(tmp_path, monkeypatch, caplog):
    root = tmp_path
    d = root / "captures" / "2026-09-18"
    d.mkdir(parents=True)
    (d / "x_ECG.txt").write_text("a\n1\n")
    monkeypatch.setattr(capture.diskguard, "active_nights", lambda captures, settle: set())
    monkeypatch.setattr(
        capture.sealbox,
        "seal_in_subprocess",
        lambda *a, **kw: {
            "status": "FAIL",
            "at": "2026-09-21T00:00:00Z",
            "result": {"revision": 1},
            "reason": "signature: planted",
        },
    )
    capture._STOP = asyncio.Event()
    _stop_after(monkeypatch, 1)
    with caplog.at_level("WARNING"):
        _run(capture.seal_poller({"seal": {"enabled": True, "poll_sec": 1}}, str(root)))
    assert any("2026-09-18 → FAIL" in r.getMessage() for r in caplog.records)
    assert capture.STATUS["seal"]["nights"]["2026-09-18"]["revision"] == 1
    capture._STOP.clear()


def test_suite_version_reads_the_manifest_or_none(tmp_path, monkeypatch):
    assert capture._suite_version(str(tmp_path)) is not None  # the real repo root above capture-host/
    monkeypatch.setattr(capture.os.path, "dirname", lambda p: str(tmp_path))
    assert capture._suite_version(str(tmp_path)) is None


def test_a_failed_night_is_HELD_not_retried_every_tick_until_it_changes_or_the_window_passes(
    tmp_path, monkeypatch, caplog
):
    """A night whose child timed out must not burn a 30-minute child every 10 minutes forever."""
    root = tmp_path
    d = root / "captures" / "2026-09-18"
    d.mkdir(parents=True)
    (d / "x_ECG.txt").write_text("a\n1\n")
    monkeypatch.setattr(capture.diskguard, "active_nights", lambda captures, settle: set())
    calls = []

    def unknown(*a, **kw):
        calls.append(1)
        return {
            "status": "UNKNOWN",
            "at": "2026-09-21T00:00:00Z",
            "result": None,
            "reason": "the seal child exceeded 1800 s and was killed — nothing swapped in",
        }

    monkeypatch.setattr(capture.sealbox, "seal_in_subprocess", unknown)
    capture._STOP = asyncio.Event()
    _stop_after(monkeypatch, 3)  # three ticks
    with caplog.at_level("WARNING"):
        _run(capture.seal_poller({"seal": {"enabled": True, "poll_sec": 1, "retry_sec": 3600}}, str(root)))
    assert len(calls) == 1, "one attempt, then held — not one per tick"
    e = capture.STATUS["seal"]["nights"]["2026-09-18"]
    assert e["status"] == "UNKNOWN" and e["held_until"] and "exceeded 1800 s" in e["reason"]
    assert sum("held for 1 h unless the night changes" in r.getMessage() for r in caplog.records) == 1
    # the night changes ⇒ tried again on the next tick
    (d / "late.txt").write_text("more")
    capture._STOP = asyncio.Event()
    _stop_after(monkeypatch, 1)
    _run(capture.seal_poller({"seal": {"enabled": True, "poll_sec": 1, "retry_sec": 3600}}, str(root)))
    assert len(calls) == 2
    # the window passes ⇒ tried again even unchanged, and a PASS clears the hold — three ticks in ONE run
    # (the hold lives in the poller's loop; a restart forgets it, which is the right default)
    mono = [0.0]
    monkeypatch.setattr(capture._time, "monotonic", lambda: mono[0])
    calls.clear()

    def scripted(*a, **kw):  # first attempt UNKNOWN, every later one PASS
        n = len(calls)
        calls.append(1)
        if n == 0:
            return {
                "status": "UNKNOWN",
                "at": "2026-09-21T00:00:00Z",
                "result": None,
                "reason": "the seal child exceeded 1800 s",
            }
        return {"status": "PASS", "at": "2026-09-21T00:00:00Z", "result": {"revision": 1}}

    monkeypatch.setattr(capture.sealbox, "seal_in_subprocess", scripted)
    capture._STOP = asyncio.Event()
    _stop_after(monkeypatch, 3)
    ticking = capture.asyncio.sleep

    async def sleep_and_age(secs):  # every tick is 6 s of monotonic time
        mono[0] += 6.0
        await ticking(secs)

    monkeypatch.setattr(capture.asyncio, "sleep", sleep_and_age)
    _run(capture.seal_poller({"seal": {"enabled": True, "poll_sec": 1, "retry_sec": 10}}, str(root)))
    # tick 1 (t=6): UNKNOWN → held; tick 2 (t=12): 6 s < 10, skipped; tick 3 (t=18): 12 s ≥ 10 → PASS
    assert len(calls) == 2 and capture.STATUS["seal"]["nights"]["2026-09-18"]["status"] == "PASS"
    assert "held_until" not in capture.STATUS["seal"]["nights"]["2026-09-18"]
    capture._STOP.clear()


@pytest.mark.parametrize(
    ("where", "error"),
    [("seal_in_subprocess", RuntimeError("made up")), ("night_signature", PermissionError("made up"))],
    ids=["the attempt", "the folder"],
)
def test_a_night_that_raises_is_held_by_name_and_each_other_night_gets_its_seal(
    tmp_path, monkeypatch, caplog, where, error
):
    """One error used to leave the loop. The first night then kept each later one without a seal, at every
    poll, and the status named none."""
    nights = ["2026-09-17", "2026-09-18", "2026-09-19"]
    for n in nights:
        (tmp_path / "captures" / n).mkdir(parents=True)
        (tmp_path / "captures" / n / "x_ECG.txt").write_text("a\n1\n")
    monkeypatch.setattr(capture.diskguard, "active_nights", lambda captures, settle: set())
    mono, asked = [0.0], []
    monkeypatch.setattr(capture._time, "monotonic", lambda: mono[0])

    def answer(night_dir, **_kw):
        night = os.path.basename(night_dir)
        asked.append(night)
        if night == nights[0]:
            raise error
        return (1, 4) if where == "night_signature" else {"status": "PASS", "at": "T", "result": {"revision": 1}}

    monkeypatch.setattr(capture.sealbox, where, answer)
    sealed = asked
    if where == "night_signature":
        sealed = []

        def seal(_night_dir, *, night, **_kw):
            sealed.append(night)
            return {"status": "PASS", "at": "T", "result": {"revision": 1}}

        monkeypatch.setattr(capture.sealbox, "seal_in_subprocess", seal)
    monkeypatch.setattr(capture, "_STOP", asyncio.Event())
    _stop_after(monkeypatch, 3)
    ticking = capture.asyncio.sleep

    async def sleep_and_age(secs):  # each poll is 6 s of monotonic time
        mono[0] += 6.0
        await ticking(secs)

    monkeypatch.setattr(capture.asyncio, "sleep", sleep_and_age)
    with caplog.at_level("WARNING"):
        _run(capture.seal_poller({"seal": {"enabled": True, "poll_sec": 1, "retry_sec": 10}}, str(tmp_path)))
    st = capture.STATUS["seal"]["nights"]
    assert [st[n]["status"] for n in nights] == ["UNKNOWN", "PASS", "PASS"]
    assert st[nights[0]]["reason"] == f"the attempt raised {error!r}"
    assert st[nights[0]]["held_until"] and st[nights[0]]["revision"] is None
    # the polls are at 6, 12 and 18 s, and the hold is 10 s: the bad night is tried at 6 and at 18
    if where == "seal_in_subprocess":
        assert sealed == nights + nights[1:] + nights
    else:
        assert sealed == nights[1:] * 3
    assert sum("held for" in r.getMessage() for r in caplog.records) == 2
    assert "poll failed" not in caplog.text


def test_an_attempt_that_raised_is_unknown_and_names_its_error():
    got = capture.sealbox.attempt_raised(ValueError("made up"))
    assert got.pop("at").endswith("Z")
    assert got == {"status": "UNKNOWN", "result": None, "reason": "the attempt raised ValueError('made up')"}
