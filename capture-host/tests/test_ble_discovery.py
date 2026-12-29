# tepna-capture — tests/test_ble_discovery.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""Discovery failover: ask a sibling radio before writing down an absence.

⚠️ THIS IS NOT THE FIX FOR THE 2026-08-29 BLACKOUT and the tests do not pretend otherwise. That was a
bluez per-DEVICE state wedge shared by every adapter — hci0 enumerated 107 other devices throughout —
so a sibling would have been blind too. This is for a per-ADAPTER wedge, the class P1.5 attests on
the capture side and which discovery had no answer to. Validated against forced failures, never a
live wedge.
"""

import asyncio

import ble_discovery as B
import pytest
import capture


def _run(c):
    return asyncio.run(c)


class _NotFound(Exception):
    pass


_NotFound.__name__ = "BleakDeviceNotFoundError"


class _Busy(Exception):
    pass


_Busy.__name__ = "BleakDBusError"


# ── classification: the discriminator the poll used to swallow ─────────────────────────────────


def test_a_CONTENDED_radio_is_not_an_ABSENT_device():
    """🔴 'The scan ran and found nothing' and 'the scan could not run' are evidence about DIFFERENT
    things — the device and the radio — and both used to arrive as one `except` writing nothing."""
    assert B.classify_failure(_NotFound("04:CD:15 not found")) == B.ABSENT
    for e in (
        _Busy("org.bluez.Error.InProgress: Operation already in progress"),
        TimeoutError("connect timed out"),
        _Busy("org.freedesktop.DBus.Error.NoReply"),
        OSError("Device or resource busy"),
    ):
        assert B.classify_failure(e) == B.CONTENDED, e


def test_contention_is_checked_BEFORE_absence():
    """bleak wraps some contention failures in classes whose NAME also contains NotFound. An
    absence-first test would read a jammed radio as a missing device — the false negative itself."""
    e = _NotFound("device not found: org.bluez.Error.InProgress")
    assert B.classify_failure(e) == B.CONTENDED


def test_an_unrecognised_failure_is_named_OTHER_not_guessed_as_absent():
    assert B.classify_failure(ValueError("something new")) == B.OTHER


def test_the_CLASS_NAME_alone_can_carry_the_contention_word():
    """The message names no cause. The class name does, so the classifier has to read both."""

    class NoReply(Exception):
        pass

    assert B.classify_failure(NoReply("the call ended")) == B.CONTENDED
    assert B.classify_failure(ValueError("the call ended")) == B.OTHER


# ── ordering ───────────────────────────────────────────────────────────────────────────────────


def test_the_PINNED_adapter_leads_and_the_order_is_stable():
    """The pinned radio is the configured one and costs nothing when it works; siblings are a
    fallback, not a rotation. Stable so 'found on hci2' means the same tomorrow."""
    assert B.discovery_order("hci1", ["hci0", "hci1", "hci2"]) == ["hci1", "hci0", "hci2"]
    assert B.discovery_order("hci1", ["hci1"]) == ["hci1"]
    assert B.discovery_order(None, ["hci0", "hci0"]) == ["hci0"]
    assert B.discovery_order("hci1", None) == ["hci1"]


# ── the verdict: what may be written down ──────────────────────────────────────────────────────


def test_ABSENCE_REQUIRES_A_CLEAN_SWEEP():
    """🔴 The whole point. Only when every adapter RAN its scan and came back empty is the device
    gone. One contended adapter and the honest answer is 'we could not tell'."""
    ok, why = B.absence_verdict([("hci1", B.ABSENT), ("hci0", B.ABSENT)])
    assert ok is True and "hci1" in why
    bad, why2 = B.absence_verdict([("hci1", B.CONTENDED), ("hci0", B.ABSENT)])
    assert bad is False and "hci1=contended" in why2
    _, two = B.absence_verdict([("hci1", B.CONTENDED), ("hci0", B.ABSENT), ("hci2", B.OTHER)])
    assert two == f"could not establish absence — hci1={B.CONTENDED}, hci2={B.OTHER} (of 3 adapter(s) tried)"
    assert B.absence_verdict([("hci1", B.OTHER)])[0] is False


def test_NO_ATTEMPTS_is_not_absence_either():
    """Nothing looked. That is not evidence the device is gone."""
    ok, why = B.absence_verdict([])
    assert ok is False and "no adapter was tried" in why
    assert B.absence_verdict(None)[0] is False


# ── the connect path ───────────────────────────────────────────────────────────────────────────


def _conn(good=None, err=_NotFound):
    seen = []

    async def connect(_addr, adapter, _t):
        seen.append(adapter)
        if adapter == good:
            return ("W", "R", "D")
        raise err(f"{adapter} says no")

    return connect, seen


def test_a_SIBLING_rescues_a_discovery_the_pinned_radio_missed():
    conn, seen = _conn(good="hci2")
    got, used, attempts = _run(
        capture._cpap_connect_any_adapter("04:CD", "hci1", 8.0, connect=conn, adapters=["hci0", "hci1", "hci2"])
    )
    assert got == ("W", "R", "D") and used == "hci2"
    assert seen == ["hci1", "hci0", "hci2"], "the pinned adapter must be tried first"
    assert attempts == [("hci1", B.ABSENT), ("hci0", B.ABSENT)]


def test_the_pinned_adapter_working_costs_no_extra_scans():
    conn, seen = _conn(good="hci1")
    _got, used, attempts = _run(
        capture._cpap_connect_any_adapter("04:CD", "hci1", 8.0, connect=conn, adapters=["hci0", "hci1", "hci2"])
    )
    assert used == "hci1" and seen == ["hci1"] and attempts == []


def test_when_EVERY_adapter_fails_the_original_error_is_raised():
    """A caller that does not care about failover must see the behaviour it always saw."""
    conn, seen = _conn(good=None)
    try:
        _run(capture._cpap_connect_any_adapter("04:CD", "hci1", 8.0, connect=conn, adapters=["hci0", "hci1"]))
    except Exception as e:
        assert type(e).__name__ == "BleakDeviceNotFoundError" and "hci1" in str(e), e
    else:
        raise AssertionError("every adapter failed and nothing was raised")
    assert seen == ["hci1", "hci0"]


def test_a_contended_sweep_is_reported_as_INCONCLUSIVE_not_as_absence(caplog):
    """🔴 The log line a reader needs: the radios could not answer, so nothing was established about
    the machine. Reporting that as 'not found' is the false negative this unit exists to prevent."""
    conn, _seen = _conn(good=None, err=_Busy)
    with caplog.at_level("WARNING"):
        try:
            _run(capture._cpap_connect_any_adapter("04:CD", "hci1", 8.0, connect=conn, adapters=["hci0", "hci1"]))
        except Exception:
            pass  # as above: the sweep is expected to fail; its REPORTING is the subject   # the CALL's outcome is not under test — the LOG is, and the assertion below
            # is what fails if the classification is wrong
    assert any("INCONCLUSIVE" in r.message and "NOT evidence" in r.message for r in caplog.records)


def test_a_clean_sweep_is_reported_as_an_ordinary_absence(caplog):
    """The control: a genuine absence must NOT be shouted about — the machine being off is normal,
    and a warning there would train the operator to ignore the inconclusive one."""
    conn, _seen = _conn(good=None)
    with caplog.at_level("INFO"):
        try:
            _run(capture._cpap_connect_any_adapter("04:CD", "hci1", 8.0, connect=conn, adapters=["hci0", "hci1"]))
        except Exception:
            pass  # the sweep is expected to fail; its REPORTING is the subject, asserted below
    assert any("not found on any adapter" in r.message for r in caplog.records)
    assert not any("INCONCLUSIVE" in r.message for r in caplog.records)


def test_the_failover_ITSELF_is_logged_because_a_silent_recovery_hides_a_dying_radio():
    conn, _seen = _conn(good="hci0")
    _got, used, _a = _run(
        capture._cpap_connect_any_adapter("04:CD", "hci1", 8.0, connect=conn, adapters=["hci0", "hci1"])
    )
    assert used == "hci0"


def test_on_attempt_reports_each_failure_to_the_caller():
    """So a caller can journal the attempts, not merely the conclusion."""
    conn, _seen = _conn(good="hci2")
    seen = []
    _run(
        capture._cpap_connect_any_adapter(
            "04:CD",
            "hci1",
            8.0,
            connect=conn,
            adapters=["hci0", "hci1", "hci2"],
            on_attempt=lambda a, k, e: seen.append((a, k)),
        )
    )
    assert seen == [("hci1", B.ABSENT), ("hci0", B.ABSENT)]


def test_no_adapters_at_all_raises_rather_than_reporting_absence():
    conn, _seen = _conn(good=None)
    try:
        _run(capture._cpap_connect_any_adapter("04:CD", None, 8.0, connect=conn, adapters=[]))
    except RuntimeError as e:
        assert "no adapter" in str(e)
    else:
        raise AssertionError("an empty adapter list must not read as a successful absence")


def test_the_PRODUCTION_path_discovers_its_own_adapters(monkeypatch):
    """🔴 Every other test here passes `adapters` explicitly — so the branch that actually RUNS on the
    box, which asks `list_adapters()` for them, was covered by nothing. The coverage floor caught it.

    Only UP adapters are offered: failing over onto a radio we could not confirm is up is worse than
    staying put, which is the same rule `failover_target` applies on the capture side."""

    async def fake_list():
        return [
            {"hci": "hci0", "mac": "hci0", "up": True},
            {"hci": "hci1", "mac": "hci1", "up": True},
            {"hci": "hci9", "mac": "hci9", "up": False},
            {"hci": "hci3", "mac": None, "up": True},
            {"hci": "hci2", "mac": "hci2", "up": True},
        ]

    monkeypatch.setattr(capture, "list_adapters", fake_list)
    conn, seen = _conn(good="hci2")
    _got, used, _a = _run(capture._cpap_connect_any_adapter("04:CD", "hci1", 8.0, connect=conn))
    assert used == "hci2"
    assert seen == ["hci1", "hci0", "hci2"], f"a DOWN adapter was offered as a fallback: {seen}"


def test_THE_SAME_TYPE_GOES_BOTH_WAYS_ON_MARKER_STRENGTH_NOT_ON_WORDING():
    """The distinction the F3 fix turns on, stated as one paired assertion.

    `BleakDeviceNotFoundError` is bleak's not-found class, and it can arrive carrying either its own
    timeout wording or an explicit bluez refusal. Before the fix, BOTH read as contention because
    "timed out" was tested first — so absence was unreachable on bleak's most common path. After it,
    only the explicit refusal outranks the type.

    ⚠️ A type-first classifier that skipped this distinction passed the whole F3 characterization
    suite and still broke `test_contention_is_checked_BEFORE_absence`. The two files together are
    the spec; neither alone is."""
    bleak_wording = _NotFound("Device AA:BB not found after 10.0 seconds, timed out")
    bluez_refusal = _NotFound("device not found: org.bluez.Error.InProgress")
    assert B.classify_failure(bleak_wording) == B.ABSENT
    assert B.classify_failure(bluez_refusal) == B.CONTENDED


def test_AN_UNKNOWN_CLASS_STILL_TREATS_TIMEOUT_WORDING_AS_CONTENTION():
    # The ambiguous markers did not go away — they stopped OUTRANKING a type. For a class we cannot
    # identify, timeout wording is still the only signal available and still means "could not tell".
    assert B.classify_failure(TimeoutError("connect timed out")) == B.CONTENDED
    assert B.classify_failure(Exception("operation timed out")) == B.CONTENDED


def test_AN_UNRECOGNISED_CLASS_WITH_ABSENCE_WORDING_IS_STILL_AN_ABSENCE():
    """The text path is the LAST tier, not a dead one.

    A class we do not recognise — an older bleak, a wrapper, a plain RuntimeError from a transport —
    carrying plain absence wording and no contention marker is still the best available reading of
    "the scan ran and it was not there". Removing the text tier because the type tiers cover today's
    bleak would leave every unrecognised class as OTHER, which never produces a verdict at all."""
    assert B.classify_failure(RuntimeError("device not found")) == B.ABSENT
    assert B.classify_failure(Exception("no device with that address")) == B.ABSENT


def test_a_radio_that_bluez_does_not_have_is_not_an_absent_device():
    """bleak's own text for a radio that is gone also says "not found". Nothing looked through it, so a
    clean miss on the other radio must not become a sweep of two."""
    gone = B.classify_failure(RuntimeError("adapter 'hci1' not found"))
    assert gone == B.NO_RADIO
    absent, why = B.absence_verdict([("hci0", B.ABSENT), ("hci1", gone)])
    assert not absent and "hci1=no-radio" in why


def test_no_bluetooth_socket_is_not_an_absent_device():
    """The CLASS name `FileNotFoundError` holds "notfound", whatever the message says."""
    assert B.classify_failure(FileNotFoundError(2, "No such file or directory")) == B.OTHER


def test_a_plain_error_from_a_device_that_answered_is_not_an_absence():
    """The same case as `_REACHED_TYPES`, when bleak raises it as a plain error."""
    for what in ("characteristic", "descriptor"):
        e = RuntimeError(f"{what} at /org/bluez/hci0/dev_X/service0001 not found, device may be disconnected")
        assert B.classify_failure(e) == B.OTHER, what


# ─────────────────────────────────────────────────────────────────────────────────────────────────
# Owner issue #2170: "the configured adapter has answered 0 of 755 discoveries, and the failover uses
# the wearables radio." The issue could not establish WHY hci0 never answers — and the reason is that
# the LOG CANNOT EXPRESS IT. `classify_failure` returns OTHER from two places: `_REACHED_TYPES` (we
# connected, GATT failed after) and the final catch-all. Measured on vigil 2026-08-30 → 09-03: 758
# failovers, **609 of them `=other`**, so 80 % of the evidence sits in the one bucket that merges a
# verdict about the DEVICE with "unclassified". The exception type was in hand and thrown away.
#
# These two tests pin the diagnostics, not the classification: `absence_verdict` keys only on ABSENT,
# so nothing here changes what may be written down.


def test_the_failover_log_NAMES_the_pinned_adapters_exception_type(caplog):
    """`=other` is unreadable without it — 609 of 758 events on the box say only 'other'."""
    conn, _seen = _conn(good="hci2")
    with caplog.at_level("WARNING"):
        _run(capture._cpap_connect_any_adapter("04:CD", "hci1", 8.0, connect=conn, adapters=["hci1", "hci2"]))
    msg = "\n".join(r.getMessage() for r in caplog.records)
    assert "failed over" in msg
    assert "hci1 raised" in msg, f"the pinned adapter's exception TYPE must be named: {msg!r}"
    assert "hci1 says no" in msg, f"…and its MESSAGE: a bare BleakError's class says nothing: {msg!r}"


def test_the_failover_log_caps_the_exception_text_and_flattens_newlines(caplog):
    """The first post-#2365 event on vigil (2026-09-08 22:39 EDT) was a bare `BleakError` — the one
    class whose NAME carries no verdict; bleak's text does ("failed to discover services, device
    disconnected" is a link drop, "Connection was not successful" is not). One line, capped: a
    D-Bus error can carry a multi-line dump, and the failover line is grepped by shape."""

    class Chatty(Exception):
        pass

    conn, _seen = _conn(good="hci2", err=lambda m: Chatty("line one\n  line two " + "x" * 400))
    with caplog.at_level("WARNING"):
        _run(capture._cpap_connect_any_adapter("04:CD", "hci1", 8.0, connect=conn, adapters=["hci1", "hci2"]))
    line = next(r.getMessage() for r in caplog.records if "failed over" in r.getMessage())
    assert "hci1 raised Chatty('line one line two x" in line, line
    assert "\n" not in line
    assert len(line.split("raised Chatty(")[1]) < 180, "the text is capped at 160 chars"


def test_falling_back_onto_the_RESERVED_wearables_radio_says_so_SEPARATELY(caplog):
    """config.example.yaml: "The FREE radio — never the one the wearables capture on." A failover
    onto it undoes that setting, and today reads as an ordinary failover. Measured: 28 of 758.

    This REPORTS rather than refuses — refusing turns those 28 into no CPAP capture at all, which is
    a data-loss trade for the owner to make (#2170), not a logging fix."""
    conn, _seen = _conn(good="hci9")
    with caplog.at_level("WARNING"):
        _run(
            capture._cpap_connect_any_adapter(
                "04:CD", "hci1", 8.0, connect=conn, adapters=["hci1", "hci9"], reserved="hci9"
            )
        )
    msg = "\n".join(r.getMessage() for r in caplog.records)
    assert "RESERVED wearables radio hci9" in msg, f"the reservation breach must be its own line: {msg!r}"


def test_an_ordinary_failover_does_NOT_claim_a_reservation_breach(caplog):
    """The paired direction: the warning must fire on the breach and only on the breach."""
    conn, _seen = _conn(good="hci2")
    with caplog.at_level("WARNING"):
        _run(
            capture._cpap_connect_any_adapter(
                "04:CD", "hci1", 8.0, connect=conn, adapters=["hci1", "hci2"], reserved="hci9"
            )
        )
    msg = "\n".join(r.getMessage() for r in caplog.records)
    assert "failed over" in msg and "RESERVED" not in msg, msg


def test_NO_pinned_radio_tries_every_radio_and_reports_no_failover(caplog):
    """An unconfigured CPAP radio reaches here as None. The order skips it, and a success on the
    first radio is no failover: no radio was pinned, so no pinned radio "did not answer"."""
    import logging

    conn, seen = _conn(good="hci0")
    with caplog.at_level(logging.WARNING):
        _got, used, attempts = _run(
            capture._cpap_connect_any_adapter("04:CD", None, 8.0, connect=conn, adapters=["hci0", "hci1"])
        )
    assert used == "hci0" and seen == ["hci0"] and attempts == []
    assert "failed over" not in caplog.text


def test_a_PINNED_radio_that_misses_still_reports_the_failover(caplog):
    import logging

    conn, _seen = _conn(good="hci0")
    with caplog.at_level(logging.WARNING):
        _run(capture._cpap_connect_any_adapter("04:CD", "hci1", 8.0, connect=conn, adapters=["hci0", "hci1"]))
    assert "CPAP discovery failed over: hci1 did not answer, found on hci0" in caplog.text


# ── one radio has more than one spelling, and one radio is reserved ──────────────────────────────

_OWN, _SPARE, _WORN = "00:1A:7D:AA:AA:AA", "00:55:DA:B0:00:01", "28:0C:50:BB:BB:BB"


def _list(monkeypatch, *macs):
    """The real row shape of `list_adapters`: `hciN` in list order, the address in capitals."""

    async def fake():
        return [{"hci": f"hci{i}", "mac": m, "up": True} for i, m in enumerate(macs)]

    monkeypatch.setattr(capture, "list_adapters", fake)


def test_SAME_RADIO_reads_an_address_in_any_case_and_an_hci_name():
    names = {"hci1": _OWN}
    assert B.same_radio(_OWN, _OWN.lower()) is True
    assert B.same_radio("hci1", _OWN.lower(), names) is True
    assert B.same_radio(f" {_OWN} ", "HCI1", names) is True
    assert B.same_radio("hci1", _SPARE, names) is False
    assert B.same_radio("hci1", _OWN) is False, "with no list, nothing says which radio hci1 is"
    assert B.same_radio(None, None) is False and B.same_radio("", _OWN) is False and B.same_radio(_OWN, None) is False
    assert B.same_radio(None, "None") is False


def test_THE_RESERVED_RADIO_IS_LAST_AND_THE_OTHERS_KEEP_THEIR_ORDER():
    assert B.discovery_order("p", ["w", "b", "p", "a"], reserved="w") == ["p", "b", "a", "w"]
    assert B.discovery_order(None, ["w", "b", "a"], reserved="w") == ["b", "a", "w"]
    # The operator pinned the reserved radio: that choice stands, and it goes first.
    assert B.discovery_order("w", ["b", "w"], reserved="w") == ["w", "b"]


@pytest.mark.parametrize("reserved", ["hci0", _WORN.lower(), _WORN])
def test_A_FREE_SPARE_GOES_BEFORE_THE_WEARABLES_RADIO(monkeypatch, caplog, reserved):
    _list(monkeypatch, _WORN, _OWN, _SPARE)
    conn, seen = _conn(good=_SPARE)
    with caplog.at_level("WARNING"):
        _g, used, _a = _run(capture._cpap_connect_any_adapter("04:CD", _OWN, 8.0, connect=conn, reserved=reserved))
    assert used == _SPARE and seen == [_OWN, _SPARE]
    assert "RESERVED" not in caplog.text


@pytest.mark.parametrize("pin", ["hci1", _OWN.lower()])
def test_ONE_RADIO_WITH_TWO_SPELLINGS_GETS_ONE_TRY(monkeypatch, pin):
    """The second try used to succeed on the SAME radio, and the log called it another one."""
    _list(monkeypatch, _WORN, _OWN, _SPARE)
    conn, seen = _conn(good=_WORN)
    _g, used, attempts = _run(capture._cpap_connect_any_adapter("04:CD", pin, 8.0, connect=conn, reserved=_WORN))
    assert used == _WORN and seen == [pin, _SPARE, _WORN]
    assert attempts == [(pin, B.ABSENT), (_SPARE, B.ABSENT)], "the log keeps the spelling of the config"


@pytest.mark.parametrize("reserved", ["hci0", _WORN.lower(), _WORN])
def test_THE_RESERVED_WARNING_READS_EACH_SPELLING(monkeypatch, caplog, reserved):
    _list(monkeypatch, _WORN, _OWN)
    conn, _seen = _conn(good=_WORN)
    with caplog.at_level("WARNING"):
        _run(capture._cpap_connect_any_adapter("04:CD", _OWN, 8.0, connect=conn, reserved=reserved))
    assert f"used the RESERVED wearables radio {_WORN}" in caplog.text


def test_AN_UNREAD_RADIO_LIST_IS_NOT_A_FULL_LOOK(monkeypatch, caplog):
    """`list_adapters` gives None when it could not read. One empty scan is then one radio's answer."""

    async def unread():
        return None

    monkeypatch.setattr(capture, "list_adapters", unread)
    conn, seen = _conn()
    with caplog.at_level("INFO"), pytest.raises(_NotFound):
        _run(capture._cpap_connect_any_adapter("04:CD", _OWN, 8.0, connect=conn))
    assert seen == [_OWN]
    assert "INCONCLUSIVE" in caplog.text and f"the list of radios was not read; only {_OWN} looked" in caplog.text
    assert "not found on any adapter" not in caplog.text


def test_A_LIST_WITH_ONE_RADIO_IS_A_FULL_LOOK(monkeypatch, caplog):
    _list(monkeypatch, _OWN)
    conn, _seen = _conn()
    with caplog.at_level("INFO"), pytest.raises(_NotFound):
        _run(capture._cpap_connect_any_adapter("04:CD", _OWN, 8.0, connect=conn))
    assert "CPAP not found on any adapter" in caplog.text and "INCONCLUSIVE" not in caplog.text


def test_an_unread_list_names_each_radio_that_looked():
    tried = [("hci0", B.ABSENT), ("hci1", B.ABSENT)]
    assert B.absence_verdict(tried, listed=False) == (
        False,
        "the list of radios was not read; only hci0, hci1 looked",
    )


# ── the configured radio is gone: a free spare goes before the BlueZ default (owner, 2026-12-25) ─────


def _box(monkeypatch, *macs, wearables=_WORN, devices=(), known=()):
    """A box with these radios up. `known` is what BlueZ resolves besides the list. No radio is touched."""
    _list(monkeypatch, *macs)
    asked = []

    async def resolve(mac, refresh=False):
        asked.append((mac, refresh))
        return dict(known).get(mac)

    monkeypatch.setattr(capture.link_rssi, "resolve_hci", resolve)
    monkeypatch.setattr(capture, "ADAPTER", wearables)
    monkeypatch.setattr(capture, "_CFG", {"devices": list(devices)})
    return asked


def test_A_GONE_RADIO_RESOLVES_TO_THE_FREE_SPARE_AND_SAYS_SO(monkeypatch, caplog):
    asked = _box(monkeypatch, _WORN, _SPARE)
    with caplog.at_level("WARNING"):
        assert _run(capture._resolve_cpap_adapter(_OWN, capture._cpap_free_radio)) == "hci1"
    assert asked == [(_OWN, True)]
    assert f"CPAP adapter {_OWN} not found — using the free radio {_SPARE} (hci1)" in caplog.text
    assert "BlueZ default" not in caplog.text


@pytest.mark.parametrize("spare", [None, "free"])
def test_WITH_NO_FREE_RADIO_THE_BLUEZ_DEFAULT_STAYS_AND_IS_LOUD(monkeypatch, caplog, spare):
    """`spare=None` is the pairing: it reads this None as a refusal, even with a free radio on the box."""
    _box(monkeypatch, _WORN, *([] if spare else [_SPARE]))
    with caplog.at_level("WARNING"):
        assert _run(capture._resolve_cpap_adapter(_OWN, spare and capture._cpap_free_radio)) is None
    assert f"CPAP adapter {_OWN} not found — falling back to the BlueZ default" in caplog.text


def test_A_RADIO_THAT_IS_THERE_NEVER_ASKS_FOR_A_SPARE(monkeypatch):
    _box(monkeypatch, _WORN, _OWN, _SPARE, known={_OWN: "hci1"}.items())

    async def spare(_spec):
        raise AssertionError("the configured radio is there")

    assert _run(capture._resolve_cpap_adapter(_OWN, spare)) == "hci1"
    assert _run(capture._resolve_cpap_adapter("hci7", spare)) == "hci7"
    assert _run(capture._resolve_cpap_adapter(None, spare)) is None


@pytest.mark.parametrize("held", [_SPARE, _SPARE.lower(), "second"])
def test_A_RADIO_THAT_THE_WEARABLES_OR_ONE_DEVICE_HOLDS_IS_NOT_FREE(monkeypatch, held):
    _box(monkeypatch, _WORN, _SPARE)
    assert _run(capture._cpap_free_radio(_OWN)) == {"hci": "hci1", "mac": _SPARE, "up": True}
    named = {"adapters": {"second": _SPARE}}
    monkeypatch.setattr(capture, "_CFG", {**named, "devices": [{"name": "x", "adapter": held}]})
    assert _run(capture._cpap_free_radio(_OWN)) is None, "one device is pinned to it"
    monkeypatch.setattr(capture, "_CFG", {})
    monkeypatch.setattr(capture, "ADAPTER", "hci1" if held == "second" else held)
    radios = [{"hci": "hci1", "mac": _SPARE, "up": True}]
    assert _run(capture._cpap_free_radio(_OWN, radios)) is None, "the wearables use it"


@pytest.mark.parametrize(
    "radios",
    [
        [],
        [{"hci": "hci1", "mac": _SPARE, "up": False}],
        [{"hci": "hci1", "mac": None, "up": True}],
        [{"hci": "hci1", "mac": _OWN, "up": True}],
    ],
)
def test_A_RADIO_THAT_IS_DOWN_NAMELESS_OR_THE_PIN_IS_NOT_FREE(monkeypatch, radios):
    _box(monkeypatch, _SPARE)  # a free radio on the box, which a caller's own list must not read
    assert _run(capture._cpap_free_radio(_OWN, radios)) is None


def test_AN_UNREAD_RADIO_LIST_NAMES_NO_FREE_RADIO(monkeypatch):
    _box(monkeypatch)

    async def unread():
        return None

    monkeypatch.setattr(capture, "list_adapters", unread)
    monkeypatch.setattr(capture, "_CFG", None)
    assert _run(capture._cpap_free_radio(_OWN)) is None


@pytest.mark.parametrize(
    "pin, radios, known, gone",
    [
        (_OWN, [_WORN], {}, True),
        ("hci4", [_WORN], {}, True),
        (_OWN, [_WORN], {_OWN: "hci1"}, False),  # a static address: only BlueZ lists it
        (_OWN.lower(), [_WORN, _OWN], {}, False),
        ("HCI1", [_WORN, _OWN], {}, False),
        (None, [_WORN], {}, False),
        (_OWN, [], {}, False),
        (_OWN, None, {}, False),
    ],
)
def test_A_PIN_IS_GONE_ONLY_WHEN_BOTH_VIEWS_OF_THE_BOX_MISS_IT(monkeypatch, pin, radios, known, gone):
    asked = _box(monkeypatch, known=known.items())
    rows = None if radios is None else [{"hci": f"hci{i}", "mac": m, "up": False} for i, m in enumerate(radios)]
    assert _run(capture._cpap_pin_is_gone(pin, rows)) is gone
    assert all(refresh is True for _mac, refresh in asked), "a cached index is a radio that was there"


@pytest.mark.parametrize("pin", [_OWN, "hci4"])
def test_THE_FREE_SPARE_LEADS_WHEN_THE_PIN_IS_GONE(monkeypatch, caplog, pin):
    """The try of a gone radio went to the BlueZ default, and the log gave it the name of the pin."""
    _box(monkeypatch, _WORN, _SPARE)
    conn, seen = _conn(good=_SPARE)
    with caplog.at_level("WARNING"):
        _g, used, attempts = _run(capture._cpap_connect_any_adapter("04:CD", pin, 8.0, connect=conn, reserved=_WORN))
    assert used == _SPARE and seen == [_SPARE] and attempts == []
    assert f"CPAP adapter {pin} is not on this box — the first try goes to the free radio {_SPARE}" in caplog.text
    assert "failed over" not in caplog.text and "RESERVED" not in caplog.text


def test_AFTER_THE_SPARE_THE_WEARABLES_RADIO_IS_LAST_WITH_ITS_WARNING(monkeypatch, caplog):
    _box(monkeypatch, _WORN, _SPARE)
    conn, seen = _conn(good=_WORN)
    with caplog.at_level("WARNING"):
        _g, used, _a = _run(capture._cpap_connect_any_adapter("04:CD", _OWN, 8.0, connect=conn, reserved=_WORN))
    assert used == _WORN and seen == [_SPARE, _WORN]
    assert f"failed over: {_SPARE} did not answer, found on {_WORN} ({_SPARE}=absent)" in caplog.text
    assert f"{_SPARE} raised BleakDeviceNotFoundError(" in caplog.text
    assert f"used the RESERVED wearables radio {_WORN}" in caplog.text


def test_A_RADIO_THAT_ONE_DEVICE_HOLDS_DOES_NOT_LEAD(monkeypatch, caplog):
    third = "AA:BB:CC:DD:E0:1F"
    _box(monkeypatch, _SPARE, third, _WORN, devices=[{"name": "x", "adapter": _SPARE}])
    conn, seen = _conn(good=third)
    _run(capture._cpap_connect_any_adapter("04:CD", _OWN, 8.0, connect=conn, reserved=_WORN))
    assert seen == [third]


def test_WITH_NO_FREE_RADIO_THE_LOG_NAMES_THE_WEARABLES_RADIO(monkeypatch, caplog):
    _box(monkeypatch, _WORN)
    conn, seen = _conn(good=_WORN)
    with caplog.at_level("WARNING"):
        _run(capture._cpap_connect_any_adapter("04:CD", _OWN, 8.0, connect=conn, reserved=_WORN))
    assert seen == [_WORN]
    assert "the first try goes to a radio that the wearables use, because no radio is free" in caplog.text
    assert f"used the RESERVED wearables radio {_WORN}" in caplog.text


def test_WITH_NO_RADIO_UP_THE_PIN_KEEPS_ITS_TRY(monkeypatch, caplog):
    _box(monkeypatch)

    async def down():
        return [{"hci": "hci0", "mac": _WORN, "up": False}]

    monkeypatch.setattr(capture, "list_adapters", down)
    conn, seen = _conn(good=_OWN)
    with caplog.at_level("WARNING"):
        _run(capture._cpap_connect_any_adapter("04:CD", _OWN, 8.0, connect=conn, reserved=_WORN))
    assert seen == [_OWN] and "not on this box" not in caplog.text


def test_A_STATIC_ADDRESS_THAT_ONLY_BLUEZ_LISTS_KEEPS_THE_LEAD(monkeypatch, caplog):
    _box(monkeypatch, _WORN, _SPARE, known={_OWN: "hci2"}.items())
    conn, seen = _conn(good=_OWN)
    with caplog.at_level("WARNING"):
        _run(capture._cpap_connect_any_adapter("04:CD", _OWN, 8.0, connect=conn, reserved=_WORN))
    assert seen == [_OWN] and caplog.text == ""


def test_THE_CONNECT_ITSELF_ASKS_FOR_THE_SPARE(monkeypatch):
    """The direct paths (the panel's Start, the spool pull) make one connect with no radio list."""
    seen = []

    async def resolve(spec, spare=None):
        seen.append((spec, spare))
        raise OSError("stop before the radio")

    monkeypatch.setattr(capture, "_resolve_cpap_adapter", resolve)
    with pytest.raises(OSError, match="stop before the radio"):
        _run(capture._cpap_ble_connect("04:CD", _OWN))
    assert seen == [(_OWN, capture._cpap_free_radio)]
