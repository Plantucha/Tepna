# tepna-capture — tests/test_probe_verity_offline.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# The Phase-1 probe that proved the Verity can be forced to record to its own flash. It WRITES to a
# device, so the properties worth pinning are the safety ones, not the happy path:
#
#   * a bare run must never write — read-only unless --force-record;
#   * it must STOP in a `finally`, including when the start raises, because a probe that can start
#     something it cannot stop fills the device's flash and trips the auto-stop at the memory limit;
#   * `in_charger` must be reported as a DEVICE STATE, not as a failed experiment — a Polar on its dock
#     refuses every PMD start, and reading that as "the mechanism does not work" is how the earlier USB
#     dead end happened;
#   * the verdict must come from the DEVICE's own status, never from the start ACK. An ACK says the
#     request was accepted; only `status` says a recording exists.

import json
import asyncio
import types

import pytest

import polar_pmd as pmd
import probe_verity_offline as probe


def _ack(status=0x00, op=0x02, meas=pmd.ACC):
    return bytes([0xF0, op, meas, status, 0x00])


def _status(**states):
    """Build a status reply from {measurement name: state}."""
    return bytes([(st << 6) | _MEAS[name] for name, st in states.items()])


_MEAS = {v: k for k, v in pmd.MEAS_NAME.items()}


@pytest.fixture(autouse=True)
def _short_reply_timeout(monkeypatch):
    """A fake that has no more answers makes the probe wait. Six real seconds for each took minutes."""
    monkeypatch.setattr(probe, "CP_REPLY_TIMEOUT_S", 0.05)


class _FakeClient:
    """A PMD control point that answers from a scripted queue and records what was written."""

    def __init__(self, replies):
        self.replies, self.writes, self._cb = list(replies), [], None
        self.exit_args = None
        self.calls: list[tuple[str, bytes, bool]] = []  # (characteristic, data, response) per write
        self.notify_chars: list[str] = []

    async def __aenter__(self):
        return self

    async def __aexit__(self, *a):
        # ⚠️ ARITY IS THE CONTRACT. `__aexit__(exc_type, exc, tb)` takes THREE; the probe owns the exit
        # by hand (it entered by hand, because entering twice raises "Client is already connected"), so
        # nothing but this records that it hands over three. `*a` accepted two just as happily, and two
        # mutants lived there.
        self.exit_args = a
        return False

    async def start_notify(self, char, cb):
        self.notify_chars.append(char)
        self._cb = cb

    async def write_gatt_char(self, char, data, response=False):
        self.writes.append(bytes(data))
        self.calls.append((char, bytes(data), response))
        reply = self.replies.pop(0) if self.replies else None
        if reply is not None and self._cb:
            self._cb(0, bytearray(reply))


# ⚠️ THE FAKES ASSERT WHAT THEY ARE HANDED. A `lambda dev, **kw: client` cannot tell `BleakClient(dev)`
# from `BleakClient(None)`, so the whole point of the bonded-address fallback — that the ADDRESS is what
# gets connected when no advertisement was seen — was unobservable. The mutation gate found exactly that
# (`dev = address` → `dev = None` survived), and it is the third time in one session that a fake
# ignoring its arguments hid a real hole. `_seen` records the value so a test can assert on it.
def _install(monkeypatch, client, found=True, addr="AA:BB"):
    seen = {}

    async def find(a, timeout=0):
        assert a == addr, f"the scanner must be asked for {addr}, got {a!r}"
        # A BOUND, AND A SPECIFIC ONE. `timeout=20.0` → `21.0` survived while this only asked whether a
        # timeout was truthy; `None` would scan forever, which for a probe run against a device that is
        # simply switched off means it never reports the diagnosis it exists to report.
        assert timeout == 20.0, f"the advertisement scan must be bounded at 20 s, got {timeout!r}"
        seen["scanned"] = a
        return seen.setdefault("advertised", object()) if found else None

    def _mk(dev, **kw):
        seen["connected_to"] = dev
        seen["kwargs"] = kw
        return client

    monkeypatch.setattr(probe.BleakScanner, "find_device_by_address", find)
    monkeypatch.setattr(probe, "BleakClient", _mk)
    return seen


def _run(coro):
    return asyncio.run(coro)


def _bonded_says(value, expect="AA:BB"):
    """The bond read must be asked about the DEVICE, not about None — `_is_bonded(address)` →
    `_is_bonded(None)` survived until this asserted it."""

    async def _f(addr):
        assert addr == expect, f"the bond read must be asked about {expect}, got {addr!r}"
        return value

    return _f


# ── read-only by default ─────────────────────────────────────────────────────────────────────────────


def test_a_bare_run_asks_status_and_writes_nothing_else(monkeypatch):
    c = _FakeClient([_status(acc=pmd.NO_MEASUREMENT)])
    _install(monkeypatch, c)
    out = _run(probe.run("AA:BB", None, pmd.ACC, force=False, seconds=1))
    assert out["status_before"]["acc"] == "none"
    assert c.writes == [pmd.status_cmd()], "a read-only run must issue exactly one, read-only command"
    assert "--force-record" in out["verdict"]


def test_no_advertisement_is_NOT_absence_the_bonded_address_still_connects(monkeypatch):
    """A bonded+trusted Polar sitting idle emits no advertisement, so `find_device_by_address` returns
    None while the device is perfectly reachable — BlueZ knows it by path. This used to be reported as
    "device not found — is it advertising, and is the daemon stopped?", sending the operator to inspect
    a daemon that was never involved. Measured 2026-08-10: 20 s scan silent, `bluetoothctl info` saying
    Bonded: yes."""
    seen = _install(monkeypatch, _FakeClient([_status(acc=pmd.NO_MEASUREMENT)]), found=False)
    out = _run(probe.run("AA:BB", None, pmd.ACC, force=False, seconds=1))
    assert "error" not in out, f"a reachable bonded device must not be reported as an error: {out}"
    assert out["reached_by"] == "bonded address (no advertisement seen)"
    assert seen["connected_to"] == "AA:BB", (
        "the ADDRESS is what must be connected when no advertisement was seen — that is the fallback"
    )
    assert out["status_before"]["acc"] == "none", "…and the run proceeds normally"


def test_a_device_that_DID_advertise_is_reached_by_the_scanned_object(monkeypatch):
    """The other half of the fallback, and the half no test asserted. `reached_by` is the operator's only
    way to tell "the radio heard it" from "BlueZ remembered it" — and when the scan DOES return a device
    object, that object is what must be connected, not the bare address: it carries the resolved path."""
    seen = _install(monkeypatch, _FakeClient([_status(acc=pmd.NO_MEASUREMENT)]), found=True)
    out = _run(probe.run("AA:BB", None, pmd.ACC, force=False, seconds=1))
    assert out["reached_by"] == "advertisement"
    assert seen["connected_to"] is seen["advertised"], (
        "the scanned device object is what carries the resolved path — not the bare address"
    )


def test_an_explicit_adapter_reaches_the_client_and_a_bare_run_does_not_invent_one(monkeypatch):
    """`--adapter hci1` exists because this box has two radios and the capture daemon owns one. Passing
    it to the wrong one probes a radio the sensor is not bonded to. The `if adapter` branch matters in
    both directions: bleak must NOT be handed `adapter=None`, which is not the same as not passing it."""
    c = _FakeClient([_status(acc=pmd.NO_MEASUREMENT)])
    seen = _install(monkeypatch, c)
    _run(probe.run("AA:BB", "hci1", pmd.ACC, force=False, seconds=1))
    assert seen["kwargs"] == {"adapter": "hci1"}
    assert seen["connected_to"] is seen["advertised"], (
        "naming an adapter must not cost the device — the two branches differ ONLY in the adapter"
    )

    c2 = _FakeClient([_status(acc=pmd.NO_MEASUREMENT)])
    seen2 = _install(monkeypatch, c2)
    _run(probe.run("AA:BB", None, pmd.ACC, force=False, seconds=1))
    assert seen2["kwargs"] == {}, "no adapter asked for ⇒ let bleak choose, don't pass None"


def test_the_link_is_handed_the_full_three_argument_exit(monkeypatch):
    """The probe enters and exits the client by hand — `async with` would call `__aenter__` a second
    time and bleak raises "Client is already connected". Owning the exit means owning the protocol:
    `__aexit__(exc_type, exc, tb)` is three arguments, and a short call is a TypeError against the real
    bleak client that no fake with `*a` can see."""
    c = _FakeClient([_status(acc=pmd.NO_MEASUREMENT)])
    _install(monkeypatch, c)
    _run(probe.run("AA:BB", None, pmd.ACC, force=False, seconds=1))
    assert c.exit_args == (None, None, None)


def test_a_genuinely_unreachable_device_gets_a_DIAGNOSIS_not_a_traceback(monkeypatch):
    """⚠️ THE FALLBACK MUST NOT COST THE CLEAN FAILURE. Handing BleakClient a bare address for an absent
    device raises BleakDeviceNotFoundError out of `__aenter__`; the first cut of the fallback let that
    escape as a stack dump, replacing an actionable sentence. The two states need OPPOSITE actions —
    idle on a wrist (do nothing) vs powered off (press the button) — so the bond state is READ, not
    guessed."""

    class _Refuses:
        async def __aenter__(self):
            raise probe.BleakError("Device with address AA:BB was not found.")

        async def __aexit__(self, *a):
            return False

    _install(monkeypatch, _Refuses(), found=False)
    monkeypatch.setattr(probe, "_is_bonded", _bonded_says(True))
    out = _run(probe.run("AA:BB", None, pmd.ACC, force=False, seconds=1))
    assert out["error"] == "could not reach the device: BleakError: Device with address AA:BB was not found.", (
        "the error names the exception's own type and text, so the operator reads what BlueZ said"
    )
    assert out["bonded"] is True
    assert "POWERED OFF" in out["diagnosis"], "the actionable half — press its button"

    _install(monkeypatch, _Refuses(), found=False)
    monkeypatch.setattr(probe, "_is_bonded", _bonded_says(False))
    out = _run(probe.run("AA:BB", None, pmd.ACC, force=False, seconds=1))
    assert "not bonded" in out["diagnosis"], "an unpaired device needs pairing, not a button press"


# ── the forced path ──────────────────────────────────────────────────────────────────────────────────


def test_a_confirmed_recording_is_confirmed_by_the_DEVICE_not_by_the_ack(monkeypatch):
    c = _FakeClient(
        [
            _status(acc=pmd.NO_MEASUREMENT),  # status_before
            _ack(0x00, op=0x03),  # pre-stop
            b"\xf0\x01\x02\x00\x00",  # get_settings (empty -> fixed START)
            _ack(0x00),  # start
            _status(acc=pmd.OFFLINE_ACTIVE),  # status_during — AND the verdict's evidence
            _ack(0x00, op=0x03),  # stop
            _status(acc=pmd.NO_MEASUREMENT),  # status_after
        ]
    )
    _install(monkeypatch, c)
    out = _run(probe.run("AA:BB", None, pmd.ACC, force=True, seconds=0))
    assert out["recording_confirmed_by_device"] is True
    assert "CONFIRMED" in out["verdict"]
    assert out["status_after"]["acc"] == "none", "it must leave the device as it found it"


def test_an_ok_ack_without_a_recording_is_not_reported_as_success(monkeypatch):
    """The dangerous false positive: the device accepts the request and records nothing."""
    c = _FakeClient(
        [
            _status(acc=pmd.NO_MEASUREMENT),
            _ack(0x00, op=0x03),
            b"\xf0\x01\x02\x00\x00",
            _ack(0x00),
            _status(acc=pmd.NO_MEASUREMENT),
            _ack(0x00, op=0x03),
            _status(acc=pmd.NO_MEASUREMENT),
        ]
    )
    _install(monkeypatch, c)
    out = _run(probe.run("AA:BB", None, pmd.ACC, force=True, seconds=0))
    assert out["recording_confirmed_by_device"] is False
    assert "CONFIRMED" not in out["verdict"]
    assert "does not report recording" in out["verdict"]


def test_PLANT_a_silent_status_read_is_not_a_device_saying_no(monkeypatch):
    """§∅ — the same defect as the survey's, in the file that already had the honest form.

    `parse_status_response(b"")` is `{}` and `is_recording({}, meas)` is False, so a status query the
    device never answered published `recording_confirmed_by_device: False` AND the verdict "the device
    does not report recording" — an assertion about the device drawn from silence. `_status_of`, eighty
    lines above, has returned `{"error": "no reply to status"}` for exactly this case all along.
    """
    monkeypatch.setattr(probe, "CP_REPLY_TIMEOUT_S", 0.05)
    c = _FakeClient(
        [
            _status(acc=pmd.NO_MEASUREMENT),
            _ack(0x00, op=0x03),
            b"\xf0\x01\x02\x00\x00",
            _ack(0x00),
            None,  # the status read goes UNANSWERED
            _ack(0x00, op=0x03),
            _status(acc=pmd.NO_MEASUREMENT),
        ]
    )
    _install(monkeypatch, c)
    out = _run(probe.run("AA:BB", None, pmd.ACC, force=True, seconds=0))
    assert out["recording_confirmed_by_device"] is None, (
        f"unanswered is not the device saying no: got {out['recording_confirmed_by_device']!r}"
    )
    assert out["status_during"] == {"error": "no reply to status"}, (
        "and the published status must show the silence, not an empty reading"
    )
    assert "does not report recording" not in out["verdict"], out["verdict"]
    assert "NOT established" in out["verdict"], out["verdict"]


def test_PLANT_the_published_status_is_the_evidence_for_the_verdict(monkeypatch):
    """A PLANT, not a control: it cannot pass on main, because main read status twice.

    One read, not two. The status this probe PUBLISHES must be the one the boolean was drawn from —
    it used to send `status_cmd()` twice, so a disagreement between them was unobservable."""
    c = _FakeClient(
        [
            _status(acc=pmd.NO_MEASUREMENT),
            _ack(0x00, op=0x03),
            b"\xf0\x01\x02\x00\x00",
            _ack(0x00),
            _status(acc=pmd.OFFLINE_ACTIVE),  # the ONLY status read of the forced path
            _ack(0x00, op=0x03),
            _status(acc=pmd.NO_MEASUREMENT),
        ]
    )
    _install(monkeypatch, c)
    out = _run(probe.run("AA:BB", None, pmd.ACC, force=True, seconds=0))
    assert out["recording_confirmed_by_device"] is True
    assert out["status_during"]["acc"] == "offline", out["status_during"]
    assert [w for w in c.writes if w == pmd.status_cmd()] != [], "it must ask for status"
    assert out["status_after"]["acc"] == "none", "the queue must still line up for the stop + re-read"


def test_in_charger_is_reported_as_a_device_state_not_a_protocol_failure(monkeypatch):
    c = _FakeClient(
        [
            _status(acc=pmd.NO_MEASUREMENT),
            _ack(0x00, op=0x03),
            b"\xf0\x01\x02\x00\x00",
            _ack(0x0D),
            _ack(0x00, op=0x03),
            _status(acc=pmd.NO_MEASUREMENT),
        ]
    )
    _install(monkeypatch, c)
    out = _run(probe.run("AA:BB", None, pmd.ACC, force=True, seconds=0))
    assert "IN THE CHARGER" in out["verdict"]
    assert "not a protocol failure" in out["verdict"]
    assert out["start_ack"] == "in_charger"


def test_the_start_command_carries_the_recording_bit(monkeypatch):
    c = _FakeClient(
        [
            _status(acc=pmd.NO_MEASUREMENT),
            _ack(0x00, op=0x03),
            b"\xf0\x01\x02\x00\x00",
            _ack(0x00),
            _status(acc=pmd.OFFLINE_ACTIVE),
            _status(acc=pmd.OFFLINE_ACTIVE),
            _ack(0x00, op=0x03),
            _status(acc=pmd.NO_MEASUREMENT),
        ]
    )
    _install(monkeypatch, c)
    out = _run(probe.run("AA:BB", None, pmd.ACC, force=True, seconds=0))
    sent = bytes.fromhex(out["start_cmd"])
    assert sent[0] == 0x02 and sent[1] == pmd.ACC | 0x80


def _assert_stopped_after_starting(c):
    """⚠️ A STOP BEFORE THE START DOES NOT COUNT, and for a long time it did. The probe issues a
    pre-stop (idempotent, and it proves STOP works before asking the device to start), so `any(w ==
    stop)` is satisfied by a write that happened BEFORE anything was recording. Deleting the final stop
    entirely left both stop tests green — the mutation gate found it as `_ack_status(None)`, i.e. the
    send in the `finally` never happens. What must hold is ORDERING: a stop after the last start."""
    starts = [i for i, w in enumerate(c.writes) if w and w[0] == 0x02]
    stops = [i for i, w in enumerate(c.writes) if w == bytes([0x03, pmd.ACC])]
    assert starts, "no start was issued, so this test is not testing what it says"
    assert any(i > starts[-1] for i in stops), (
        "nothing stopped the recording AFTER it started — the flash fills until the device auto-stops"
    )


_FORCED = [
    _status(acc=pmd.NO_MEASUREMENT),
    _ack(0x00, op=0x03),
    b"\xf0\x01\x02\x00\x00",
    _ack(0x00),
    _status(acc=pmd.OFFLINE_ACTIVE),
    _status(acc=pmd.OFFLINE_ACTIVE),
    _ack(0x00, op=0x03),
    _status(acc=pmd.NO_MEASUREMENT),
]


def test_the_hold_is_capped_at_a_minute_however_long_was_asked(monkeypatch):
    """`min(seconds, 60.0)`. The cap is not politeness: while the device records it refuses file transfer
    (SYSTEM_BUSY), and every second held is a second the operator cannot pull what was recorded. A
    `--seconds 3600` typo must not park the sensor for an hour."""
    slept = []

    async def _sleep(s):
        slept.append(s)

    monkeypatch.setattr(probe.asyncio, "sleep", _sleep)

    _install(monkeypatch, _FakeClient(list(_FORCED)))
    _run(probe.run("AA:BB", None, pmd.ACC, force=True, seconds=3600))
    assert slept == [60.0], "an hour was asked for and the cap did not hold"

    slept.clear()
    _install(monkeypatch, _FakeClient(list(_FORCED)))
    _run(probe.run("AA:BB", None, pmd.ACC, force=True, seconds=5))
    assert slept == [5], "…and a short hold is honoured verbatim, not rounded up to the cap"


def test_the_start_is_built_for_the_REQUESTED_type_from_the_DEVICE_s_settings(monkeypatch):
    """Two arguments and a fallback, all three of which had mutants nothing could see. The settings must
    be the ones this device just reported (a Verity's PPG menu differs in SDK mode); the type must be the
    one asked for; and `build_start(...) or START[...]` is an OR — the negotiated command wins, and the
    fixed table is only the fallback when negotiation yields nothing."""
    seen = {}
    negotiated = bytes([0x02, pmd.ACC, 0xAB])

    def spy(meas, settings):
        seen["args"] = (meas, settings)
        return negotiated

    monkeypatch.setattr(probe.pmd, "build_start", spy)
    _install(monkeypatch, _FakeClient(list(_FORCED)))
    out = _run(probe.run("AA:BB", None, pmd.ACC, force=True, seconds=0))
    assert seen["args"] == (pmd.ACC, pmd.parse_settings_response(b"\xf0\x01\x02\x00\x00")), (
        "the start must be built for the requested type, from what the device just answered"
    )
    assert bytes.fromhex(out["start_cmd"]) == pmd.as_offline(negotiated), (
        "the NEGOTIATED command must win over the fixed table"
    )

    monkeypatch.setattr(probe.pmd, "build_start", lambda *a, **k: None)
    _install(monkeypatch, _FakeClient(list(_FORCED)))
    out = _run(probe.run("AA:BB", None, pmd.ACC, force=True, seconds=0))
    assert bytes.fromhex(out["start_cmd"]) == pmd.as_offline(pmd.START[pmd.ACC]), (
        "…and with nothing negotiated it falls back to the fixed command FOR THAT TYPE"
    )


def test_every_stop_written_is_the_bare_type(monkeypatch):
    """Hardware refuses `03 82` with GATT Unlikely Error. Pinned here so the probe can never re-learn
    it the expensive way."""
    c = _FakeClient(
        [
            _status(acc=pmd.NO_MEASUREMENT),
            _ack(0x00, op=0x03),
            b"\xf0\x01\x02\x00\x00",
            _ack(0x00),
            _status(acc=pmd.OFFLINE_ACTIVE),
            _status(acc=pmd.OFFLINE_ACTIVE),
            _ack(0x00, op=0x03),
            _status(acc=pmd.NO_MEASUREMENT),
        ]
    )
    _install(monkeypatch, c)
    _run(probe.run("AA:BB", None, pmd.ACC, force=True, seconds=0))
    stops = [w for w in c.writes if w and w[0] == 0x03]
    assert stops, "no stop was issued"
    for w in stops:
        assert w == bytes([0x03, pmd.ACC]), f"stop carried the recording bit: {w.hex()}"
    _assert_stopped_after_starting(c)


def test_the_device_is_stopped_even_when_the_run_raises(monkeypatch):
    """The property that matters most: a probe that starts a recording it cannot stop leaves the flash
    filling until the device auto-stops mid-night."""
    c = _FakeClient(
        [
            _status(acc=pmd.NO_MEASUREMENT),
            _ack(0x00, op=0x03),
            b"\xf0\x01\x02\x00\x00",
            _ack(0x00),
        ]
    )
    _install(monkeypatch, c)

    monkeypatch.setattr(probe, "CP_REPLY_TIMEOUT_S", 0.05)

    async def boom(_):
        raise RuntimeError("link dropped mid-recording")

    monkeypatch.setattr(probe.asyncio, "sleep", boom)
    with pytest.raises(RuntimeError):
        _run(probe.run("AA:BB", None, pmd.ACC, force=True, seconds=5))
    _assert_stopped_after_starting(c)


def test_a_measurement_with_no_start_command_is_refused(monkeypatch):
    c = _FakeClient([_status(), _ack(0x00, op=0x03), b"\xf0\x01\x02\x00\x00"])
    _install(monkeypatch, c)
    monkeypatch.setattr(probe.pmd, "build_start", lambda *a, **k: None)
    monkeypatch.setattr(probe.pmd, "START", {})
    out = _run(probe.run("AA:BB", None, pmd.ACC, force=True, seconds=0))
    assert "no START command" in out["error"]


# ── the small pure helpers ───────────────────────────────────────────────────────────────────────────


def test_a_missing_reply_is_no_response_not_a_guess():
    assert probe._ack_status(None) == (pmd.NO_ACK, "no_response")
    assert probe._status_of(None) == {"error": "no reply to status"}


def test_the_ack_status_is_read_from_the_envelope_when_present():
    assert probe._ack_status(_ack(0x0D))[1] == "in_charger"
    assert probe._ack_status(b"\x00")[1] == "ok", "a bare reply falls back to its last byte"


def test_an_unknown_status_code_is_named_rather_than_hidden():
    assert "unknown_0x7f" in probe._ack_status(_ack(0x7F))[1]


def test_a_control_timeout_yields_none_rather_than_hanging(monkeypatch):
    c = _FakeClient([])  # never answers
    ctl = probe._Control(c)
    _run(ctl.start())
    assert _run(ctl.send(b"\x05", timeout=0.01)) is None


def test_stale_replies_are_dropped_before_the_next_command(monkeypatch):
    c = _FakeClient([_ack(0x00, op=0x05)])
    ctl = probe._Control(c)
    _run(ctl.start())
    ctl.q.put_nowait(b"\xff\xff")  # a leftover from a previous command
    got = _run(ctl.send(b"\x05"))
    assert got == _ack(0x00, op=0x05), "a stale reply was returned as this command's answer"
    assert ctl.report == {"other_replies": ["ffff"]}, "and what was left out is named"


# ── CLI ──────────────────────────────────────────────────────────────────────────────────────────────


def test_main_prints_the_verdict_and_exits_zero(monkeypatch, capsys):
    async def fake(*a, **k):
        return {"verdict": "FORCED RECORDING CONFIRMED"}

    monkeypatch.setattr(probe, "run", fake)
    assert probe.main(["--address", "AA:BB"]) == 0
    assert "CONFIRMED" in capsys.readouterr().out


def test_main_exits_nonzero_when_the_probe_could_not_run(monkeypatch, capsys):
    async def fake(*a, **k):
        return {"error": "device not found"}

    monkeypatch.setattr(probe, "run", fake)
    assert probe.main(["--address", "AA:BB"]) == 1
    assert "not found" in capsys.readouterr().out


def test_the_default_target_is_acc_because_recording_removes_the_live_stream(monkeypatch):
    """Defaulting to PPG would silently kill the stream the whole backup exists to protect (§2)."""
    seen = {}

    async def fake(address, adapter, meas, force, seconds):
        seen["meas"] = meas
        return {"verdict": "x"}

    monkeypatch.setattr(probe, "run", fake)
    probe.main(["--address", "AA:BB"])
    assert seen["meas"] == pmd.ACC


# ── the bond read itself ─────────────────────────────────────────────────────────────────────────────
# The tests above monkeypatch `_is_bonded`, so its own body never ran. That body is what decides
# between "press the button" and "pair it first" — opposite ends of the room for the operator — so it
# needs its own cases, including the one where bluetoothctl cannot be asked at all.


def _bluetoothctl(monkeypatch, *, stdout="", raises=None):
    def _run(cmd, capture_output=False, text=False, timeout=None):
        assert cmd[:2] == ["bluetoothctl", "info"], f"unexpected command {cmd}"
        # A SPECIFIC bound, not merely a truthy one. `timeout=15` → `16` survived against `assert
        # timeout`; the value is the contract, because an unbounded (or absurdly long) bluetoothctl
        # hangs the very diagnosis it exists to produce.
        assert timeout == 15, f"the bond read must be bounded at 15 s, got {timeout!r}"
        assert capture_output is True, "the bond read must capture bluetoothctl's output"
        if raises:
            raise raises
        # Honour text=: without it subprocess hands back BYTES, and `"Bonded: yes" in bytes` raises.
        return types.SimpleNamespace(stdout=stdout if text else stdout.encode())

    monkeypatch.setattr(probe.subprocess, "run", _run)


def test_bond_read_reports_TRUE_on_a_bonded_device(monkeypatch):
    _bluetoothctl(monkeypatch, stdout="Device AA:BB\n\tPaired: yes\n\tBonded: yes\n\tTrusted: yes\n")
    assert _run(probe._is_bonded("AA:BB")) is True


def test_bond_read_reports_FALSE_when_paired_but_not_bonded(monkeypatch):
    """`Paired: yes` is not `Bonded: yes` — polar_mirror's header records that the two diverge and that
    PS-FTP fails on the difference. Matching the wrong word here would call an unpairable device ready."""
    _bluetoothctl(monkeypatch, stdout="Device AA:BB\n\tPaired: yes\n\tBonded: no\n")
    assert _run(probe._is_bonded("AA:BB")) is False


def test_bond_read_reports_UNKNOWN_when_bluetoothctl_cannot_be_asked(monkeypatch):
    """⚠️ None, not False. "I could not find out" and "it is not bonded" prescribe different actions,
    and defaulting to False would tell the operator to re-pair a device that is already paired."""
    _bluetoothctl(monkeypatch, raises=FileNotFoundError("bluetoothctl"))
    assert _run(probe._is_bonded("AA:BB")) is None


# ── Tern batch 39 · M5 — the probe's own contract, pinned by value (F1-F6) ───────────────────────────


def test_M5_F1_the_bond_read_asks_for_text_so_a_bonded_device_reads_as_bonded(monkeypatch):
    """The fake honours `text=`: with `text` dropped it returns bytes, the substring test raises, and the
    broad `except` turns a bonded device into `None` — "could not ask" — which sends the operator to pair."""
    _bluetoothctl(monkeypatch, stdout="Device AA:BB\n\tBonded: yes\n")
    assert _run(probe._is_bonded("AA:BB")) is True


def test_M5_F2_a_bare_run_is_refused_because_the_address_is_required(capsys):
    with pytest.raises(SystemExit) as e:
        probe.main([])
    assert e.value.code == 2
    assert "--address" in capsys.readouterr().err


def test_M5_F3_the_options_have_their_declared_kinds_and_defaults(monkeypatch):
    seen = {}

    async def fake(address, adapter, meas, force, seconds):
        seen.update(address=address, adapter=adapter, meas=meas, force=force, seconds=seconds)
        return {"verdict": "x"}

    monkeypatch.setattr(probe, "run", fake)
    probe.main(["--address", "AA:BB"])
    assert seen == {"address": "AA:BB", "adapter": None, "meas": pmd.ACC, "force": False, "seconds": 20.0}
    assert isinstance(seen["seconds"], float)
    probe.main(["--address", "AA:BB", "--force-record", "--seconds", "5", "--meas", "ppg", "--adapter", "hci1"])
    assert seen == {"address": "AA:BB", "adapter": "hci1", "meas": pmd.PPG, "force": True, "seconds": 5.0}
    assert isinstance(seen["seconds"], float) and seen["force"] is True


def test_M5_F3_a_measurement_outside_the_menu_and_a_flag_with_a_value_are_refused(monkeypatch, capsys):
    async def fake(*a, **k):
        raise AssertionError("run must not be reached")

    monkeypatch.setattr(probe, "run", fake)
    for argv in (["--address", "A", "--meas", "bogus"], ["--address", "A", "--force-record", "yes"]):
        with pytest.raises(SystemExit) as e:
            probe.main(argv)
        assert e.value.code == 2
    capsys.readouterr()
    menu = sorted(probe._MEAS_BY_NAME)
    assert "acc" in menu and "bogus" not in menu


def test_M5_F4_every_write_goes_to_the_control_point_with_a_response_and_the_indication_is_subscribed(monkeypatch):
    c = _FakeClient(
        [
            _status(acc=pmd.NO_MEASUREMENT),
            _ack(0x00, op=0x03),
            b"\xf0\x01\x02\x00\x00",
            _ack(0x00),
            _status(acc=pmd.OFFLINE_ACTIVE),
            _ack(0x00, op=0x03),
            _status(acc=pmd.NO_MEASUREMENT),
        ]
    )
    _install(monkeypatch, c)
    _run(probe.run("AA:BB", None, pmd.ACC, force=True, seconds=0))
    assert len(c.calls) == 7
    assert {(ch, resp) for ch, _, resp in c.calls} == {(pmd.PMD_CONTROL, True)}
    assert c.notify_chars == [pmd.PMD_CONTROL]


def test_M5_F4_an_unanswered_command_waits_the_default_budget_and_an_explicit_one_overrides_it(monkeypatch):
    waits = []

    async def fake_wait_for(coro, timeout):
        waits.append(timeout)
        coro.close()
        raise asyncio.TimeoutError

    monkeypatch.setattr(probe.asyncio, "wait_for", fake_wait_for)
    monkeypatch.setattr(probe, "CP_REPLY_TIMEOUT_S", 6.0)
    cp = probe._Control(_FakeClient([]))
    assert _run(cp.send(b"\x05")) is None
    assert _run(cp.send(b"\x05", timeout=0.5)) is None
    assert _run(cp.send(b"\x05", timeout=0)) is None
    assert waits == [6.0, 0.5, 0]


def test_M5_F5_a_forced_run_reports_exactly_these_keys_and_values(monkeypatch):
    c = _FakeClient(
        [
            _status(acc=pmd.NO_MEASUREMENT),
            _ack(0x00, op=0x03),
            b"\xf0\x01\x02\x00\x00",
            _ack(0x00),
            _status(acc=pmd.OFFLINE_ACTIVE),
            _ack(0x00, op=0x03),
            _status(acc=pmd.NO_MEASUREMENT),
        ]
    )
    _install(monkeypatch, c)
    out = _run(probe.run("AA:BB", None, pmd.ACC, force=True, seconds=0))
    assert set(out) == {
        "address",
        "measurement",
        "forced",
        "reached_by",
        "status_before",
        "pre_stop_ack",
        "start_cmd",
        "start_source",
        "start_ack",
        "status_during",
        "recording_confirmed_by_device",
        "verdict",
        "stop_ack",
        "status_after",
        "recording_at_end",
    }
    assert out["recording_at_end"] is False
    assert out["address"] == "AA:BB" and out["measurement"] == "acc" and out["forced"] is True
    assert (out["pre_stop_ack"], out["start_ack"], out["stop_ack"]) == ("ok", "ok", "ok")
    assert out["status_before"] == {"acc": "none"}
    assert out["status_during"] == {"acc": "offline"}
    assert out["start_cmd"] == c.writes[3].hex()


def test_M5_F5_a_read_only_run_reports_exactly_these_keys(monkeypatch):
    _install(monkeypatch, _FakeClient([_status(acc=pmd.NO_MEASUREMENT)]))
    out = _run(probe.run("AA:BB", None, pmd.ACC, force=False, seconds=1))
    assert set(out) == {"address", "measurement", "forced", "reached_by", "status_before", "verdict"}
    assert out["forced"] is False


def test_M5_F6_an_ack_code_outside_the_table_is_reported_raw_and_the_length_bounds_hold():
    assert probe._ack_status(None) == (pmd.NO_ACK, "no_response")
    assert probe._ack_status(bytes([0xF0, 0x02, 0x04, 0x7F, 0x00])) == (0x7F, "unknown_0x7f")
    # Four bytes is the shortest reply with a status at index 3; three fall through to the last byte.
    assert probe._ack_status(bytes([0xF0, 0x02, 0x04, 0x0D])) == (0x0D, "in_charger")
    assert probe._ack_status(bytes([0xF0, 0x02, 0x0D])) == (0x0D, "in_charger")
    # Not an ACK header: the last byte answers, never index 3.
    assert probe._ack_status(bytes([0x01, 0x02, 0x03, 0x04, 0x0C])) == (0x0C, "invalid_state")


def test_M5_F6_a_status_state_outside_the_table_is_reported_as_its_raw_code(monkeypatch):
    monkeypatch.setattr(pmd, "parse_status_response", lambda reply: {pmd.ACC: 9, pmd.PPG: 1})
    assert probe._status_of(b"\x00") == {"ppg": "online", "acc": 9}
    assert probe._status_of(None) == {"error": "no reply to status"}


def test_PLANT_an_unanswered_settings_query_is_published_beside_the_fixed_start(monkeypatch):
    """∅ `cp.send(...) or b""` read an unanswered settings query as an empty menu, and the run published a
    fixed-table START with nothing beside it (Magpie #13758). The command stays; the source says why."""
    monkeypatch.setattr(probe, "CP_REPLY_TIMEOUT_S", 0.05)
    replies = list(_FORCED)
    replies[2] = None  # the settings query goes UNANSWERED
    _install(monkeypatch, _FakeClient(replies))
    out = _run(probe.run("AA:BB", None, pmd.ACC, force=True, seconds=0))
    assert bytes.fromhex(out["start_cmd"]) == pmd.as_offline(pmd.START[pmd.ACC])
    assert out["start_source"] == "fixed table: the settings query got no reply", out["start_source"]

    _install(monkeypatch, _FakeClient(list(_FORCED)))
    out = _run(probe.run("AA:BB", None, pmd.ACC, force=True, seconds=0))
    assert out["start_source"] == pmd.start_for_reply(pmd.ACC, b"\xf0\x01\x02\x00\x00")[1], (
        "an answered query is published as answered, never as no reply"
    )


def test_an_unanswered_bond_query_gives_no_pairing_instruction(monkeypatch):
    """API sweep, 2026-12-13 — probe_verity_offline.py `run`, the connect-failure diagnosis. `_is_bonded` is
    None when bluetoothctl cannot be asked; that unknown must not read as "not bonded — pair it first"
    beside the `bonded: null` it publishes."""

    class _Refuses:
        async def __aenter__(self):
            raise probe.BleakError("Device with address AA:BB was not found.")

        async def __aexit__(self, *a):
            return False

    _install(monkeypatch, _Refuses(), found=False)
    monkeypatch.setattr(probe, "_is_bonded", _bonded_says(None))
    out = _run(probe.run("AA:BB", None, pmd.ACC, force=False, seconds=1))
    assert out["bonded"] is None
    assert "UNKNOWN" in out["diagnosis"]
    assert "pair it first" not in out["diagnosis"] and "POWERED OFF" not in out["diagnosis"]


# ── U36-3 (Dipper, board #19556): the stop must not depend on the link that failed ─────────────────────


class _Verity:
    """A device that keeps its recording state across links, as the real one does.

    `link(n)` names what the n-th link does: "ok", "drop" (each write fails while it records),
    "drop-stop" (only the STOP fails while it records) or "dead" (the connect fails). `mute_stops` STOP commands get no answer and have no effect."""

    def __init__(self, links=("ok",), mute_stops=0, deaf_status=False, drop_exc=None, bad_exit=False):
        self.links, self.mute_stops, self.deaf_status = links, mute_stops, deaf_status
        self.drop_exc = drop_exc or probe.BleakError("Not connected")
        self.bad_exit = bad_exit
        self.recording, self.opened, self.writes, self.connected = False, [], [], []

    def client(self, dev, **kw):
        self.opened.append((dev, kw))
        return _VerityLink(self, len(self.opened))


class _VerityLink:
    def __init__(self, dev, n):
        self.dev, self.n = dev, n
        self.mode = dev.links[min(n, len(dev.links)) - 1]

    async def __aenter__(self):
        if self.mode == "dead":
            raise probe.BleakError("device not found")
        self.dev.connected.append(self.n)
        return self

    async def __aexit__(self, *a):
        assert len(a) == 3
        if self.dev.bad_exit:
            raise probe.BleakError("already gone")
        return False

    async def start_notify(self, _char, cb):
        self.cb = cb

    async def write_gatt_char(self, _char, data, response=False):
        d = self.dev
        if self.mode == "drop" and d.recording:
            raise d.drop_exc
        if self.mode == "drop-stop" and d.recording and data[0] == 0x03:
            raise d.drop_exc
        d.writes.append((self.n, bytes(data)))
        op, meas = data[0], data[1] & 0x3F if len(data) > 1 else None
        if op == 0x05:
            if d.deaf_status == "error":
                self.cb(0, bytearray(b"\xf0\x05\x00\x01"))  # ERROR_INVALID_OP_CODE, as measured on an H10
            elif not d.deaf_status:
                self.cb(0, bytearray(_status(acc=pmd.OFFLINE_ACTIVE if d.recording else pmd.NO_MEASUREMENT)))
        elif op == 0x01:
            self.cb(0, bytearray(b"\xf0\x01\x02\x00\x00"))
        elif op == 0x03:
            if d.mute_stops:
                d.mute_stops -= 1
                return
            d.recording = False
            self.cb(0, bytearray(_ack(0x00, op=0x03, meas=meas)))
        elif op == 0x02:
            d.recording = True
            self.cb(0, bytearray(_ack(0x00, meas=meas)))


def _forced(monkeypatch, dev, adapter=None):
    seen = _install(monkeypatch, None)
    monkeypatch.setattr(probe, "BleakClient", dev.client)
    monkeypatch.setattr(probe, "CP_REPLY_TIMEOUT_S", 0.02)
    return _run(probe.run("AA:BB", adapter, pmd.ACC, force=True, seconds=0)), seen


def test_U36_3_a_healthy_run_takes_one_link_and_leaves_nothing_recording(monkeypatch):
    dev = _Verity()
    out, _ = _forced(monkeypatch, dev)
    assert (out["start_ack"], out["stop_ack"]) == ("ok", "ok")
    assert dev.recording is False and out["recording_at_end"] is False
    assert dev.connected == [1] and "stop_on_new_link" not in out and "error" not in out


@pytest.mark.parametrize("exc", [None, OSError("bus gone"), EOFError("bus closed")])
def test_U36_3_PLANT_a_link_drop_after_the_start_keeps_the_report_and_stops_on_a_new_link(monkeypatch, exc):
    dev = _Verity(links=("drop", "ok"), drop_exc=exc)
    out, seen = _forced(monkeypatch, dev, adapter="hci1")
    assert dev.recording is False, "the device must not record after the probe ends"
    assert out["start_ack"] == "ok", "the operator must learn what was started"
    assert out["recording_at_end"] is False
    assert out["error"] == f"the link failed: {type(dev.drop_exc).__name__}: {dev.drop_exc}"
    assert out["stop_on_new_link"] == [{"stop_ack": "ok", "status_after": {"acc": "none"}}]
    # the same device and the same radio, and no fourth link
    assert dev.opened == [(seen["advertised"], {"adapter": "hci1"})] * 2


def test_U36_3_a_defect_keeps_its_exception_when_the_last_stop_fails_too(monkeypatch):
    """Heron, board #20081: the link error of the STOP replaced the first exception."""
    dev, real, calls = _Verity(links=("drop", "ok")), probe._ack_status, []

    def ack(reply):
        calls.append(reply)
        if len(calls) == 2:  # the answer of the START
            raise ValueError("a defect")
        return real(reply)

    monkeypatch.setattr(probe, "_ack_status", ack)
    with pytest.raises(ValueError, match="a defect"):
        _forced(monkeypatch, dev)
    assert dev.connected == [1, 2] and dev.recording is False, "the device is stopped on a new link first"


def test_U36_3_a_link_that_fails_only_at_the_last_STOP_names_its_error(monkeypatch):
    """No earlier error exists here, so the text of this STOP is the only record of the link loss."""
    dev = _Verity(links=("drop-stop", "ok"))
    out, _ = _forced(monkeypatch, dev)
    assert out["start_ack"] == "ok" and out["verdict"]
    assert out["error"] == "the link failed: BleakError: Not connected"
    assert dev.connected == [1, 2] and out["recording_at_end"] is False


def test_U36_3_a_new_link_that_fails_is_tried_again_and_each_try_is_published(monkeypatch):
    dev = _Verity(links=("drop", "dead", "ok"))
    out, seen = _forced(monkeypatch, dev)
    assert dev.recording is False and out["recording_at_end"] is False
    assert [sorted(t) for t in out["stop_on_new_link"]] == [["error"], ["status_after", "stop_ack"]]
    assert out["stop_on_new_link"][0]["error"] == "BleakError: device not found"
    assert dev.opened == [(seen["advertised"], {})] * 3


def test_U36_3_a_device_that_never_comes_back_is_reported_as_possibly_recording(monkeypatch):
    dev = _Verity(links=("drop", "dead"))
    out, _ = _forced(monkeypatch, dev)
    assert dev.recording is True
    assert out["recording_at_end"] is None, "no answer is not a stopped recording"
    assert len(out["stop_on_new_link"]) == probe.STOP_LINKS == 3
    assert out["error"] == (
        "the link failed: BleakError: Not connected; after 3 new links the device did not say whether it "
        "records — stop it by hand before the night"
    )


def test_U36_3_a_stop_that_the_device_ignores_is_not_a_stop(monkeypatch):
    dev = _Verity()
    _install(monkeypatch, None)
    monkeypatch.setattr(probe, "BleakClient", dev.client)
    monkeypatch.setattr(probe, "CP_REPLY_TIMEOUT_S", 0.02)

    async def hold(_):  # from here on each STOP is ignored; the pre-stop was answered
        dev.mute_stops = 99

    monkeypatch.setattr(probe.asyncio, "sleep", hold)
    out = _run(probe.run("AA:BB", None, pmd.ACC, force=True, seconds=1))
    assert dev.recording is True and out["recording_at_end"] is True
    assert out["stop_ack"] == "no_response"
    assert out["error"] == "after 3 new links the device still reports a recording — stop it by hand before the night"


@pytest.mark.parametrize("deaf", [True, "error"])
def test_U36_3_a_device_that_does_not_say_its_state_is_not_called_stopped(monkeypatch, deaf):
    dev = _Verity(deaf_status=deaf)
    out, _ = _forced(monkeypatch, dev)
    assert out["stop_ack"] == "ok" and out["recording_at_end"] is None
    assert out["error"] == (
        "after 3 new links the device did not say whether it records — stop it by hand before the night"
    )


def test_U36_3_PLANT_no_START_is_sent_when_the_STOP_before_it_gets_no_answer(monkeypatch):
    dev = _Verity(mute_stops=1)
    out, _ = _forced(monkeypatch, dev)
    assert out["pre_stop_ack"] == "no_response"
    assert not [w for _, w in dev.writes if w[0] == 0x02], "STOP is proven before START, or START is not sent"
    assert out["error"] == "the STOP before the START got no answer, so no START was sent"
    assert "recording_at_end" not in out and dev.connected == [1]


def test_U36_3_a_link_that_fails_before_the_start_is_a_report_and_takes_no_second_link(monkeypatch):
    dev = _Verity(links=("drop",))
    dev.recording = True  # a recording of someone else: each write fails from the first one on
    out, _ = _forced(monkeypatch, dev)
    assert out["error"] == "the link failed: BleakError: Not connected"
    assert "recording_at_end" not in out and dev.connected == [1]


def test_U36_3_a_disconnect_that_raises_does_not_lose_the_report(monkeypatch):
    dev = _Verity(bad_exit=True)
    out, _ = _forced(monkeypatch, dev)
    assert out["disconnect_error"] == "BleakError: already gone"
    assert out["recording_at_end"] is False and "error" not in out


def test_U36_3_main_prints_the_report_and_exits_1_after_a_link_drop(monkeypatch, capsys):
    dev = _Verity(links=("drop", "ok"))
    _install(monkeypatch, None)
    monkeypatch.setattr(probe, "BleakClient", dev.client)
    monkeypatch.setattr(probe, "CP_REPLY_TIMEOUT_S", 0.02)
    assert probe.main(["--address", "AA:BB", "--force-record", "--seconds", "0"]) == 1
    assert json.loads(capsys.readouterr().out)["start_ack"] == "ok"


# ── Wren, board #27544 B2 and B3: whose reply is it, and does it say anything ────────────────────────

_ERROR_STATUS = bytes.fromhex("f0050001")  # ERROR_INVALID_OP_CODE, as `parse_status_response` records it


class _LateClient(_FakeClient):
    """Like `_FakeClient`, but one entry of the script can hold several frames, in order of arrival."""

    async def write_gatt_char(self, char, data, response=False):
        self.writes.append(bytes(data))
        for frame in self.replies.pop(0) if self.replies else ():
            self._cb(0, bytearray(frame))


def _script(during=None, pre_stop=None):
    none, stop = _status(acc=pmd.NO_MEASUREMENT), _ack(0x00, op=0x03)
    return [
        [none],
        [stop] if pre_stop is None else pre_stop,
        [b"\xf0\x01\x02\x00\x00"],
        [_ack(0x00)],
        [_status(acc=pmd.OFFLINE_ACTIVE)] if during is None else during,
        [stop],
        [none],
    ]


def _forced_run(monkeypatch, script):
    c = _LateClient(script)
    _install(monkeypatch, c)
    return c, _run(probe.run("AA:BB", None, pmd.ACC, force=True, seconds=0))


def test_B2_PLANT_an_error_reply_to_the_status_is_not_a_device_saying_no(monkeypatch):
    _, out = _forced_run(monkeypatch, _script(during=[_ERROR_STATUS]))
    assert out["recording_confirmed_by_device"] is None
    assert out["status_during"] == {"error": "the status reply names no measurement: f0050001"}
    assert out["verdict"] == (
        "start was answered 'ok' but the status query got no measurement state, so whether it is recording "
        "was NOT established"
    )


def test_B2_an_empty_status_reply_is_named_as_empty():
    assert probe._status_of(b"") == {"error": "the status reply names no measurement: empty"}


def test_B3_control_a_clean_run_leaves_no_reply_out(monkeypatch):
    _, out = _forced_run(monkeypatch, _script())
    assert out["recording_confirmed_by_device"] is True and "other_replies" not in out


@pytest.mark.parametrize("late", [_status(acc=pmd.NO_MEASUREMENT), _ack(0x00, op=0x05, meas=0)])
def test_B3_PLANT_a_late_status_reply_does_not_prove_the_STOP(monkeypatch, late):
    c, out = _forced_run(monkeypatch, _script(pre_stop=[late]))
    assert out["pre_stop_ack"] == "no_response"
    assert out["error"] == "the STOP before the START got no answer, so no START was sent"
    assert not [w for w in c.writes if w[0] == 0x02], "a START went out with no proof of the STOP"
    assert out["other_replies"] == [late.hex()]


def test_B3_the_true_reply_behind_a_late_one_is_still_read(monkeypatch):
    late = _status(acc=pmd.NO_MEASUREMENT)
    _, out = _forced_run(monkeypatch, _script(pre_stop=[late, _ack(0x00, op=0x03)]))
    assert out["pre_stop_ack"] == "ok" and out["recording_confirmed_by_device"] is True
    assert out["other_replies"] == [late.hex()]


def test_B3_a_reply_left_out_on_a_new_link_is_named_in_that_try(monkeypatch):
    late = _ack(0x00, op=0x01)
    script = _script()
    script[6:] = [[], [late, _ack(0x00, op=0x03)], [_status(acc=pmd.NO_MEASUREMENT)]]
    _, out = _forced_run(monkeypatch, script)
    assert out["stop_on_new_link"] == [
        {"other_replies": [late.hex()], "stop_ack": "ok", "status_after": {"acc": "none"}}
    ]
    assert out["recording_at_end"] is False and "other_replies" not in out


def test_B3_a_marker_with_no_opcode_answers_nothing():
    assert probe._answers(pmd.status_cmd(), b"\xf0") is False
    assert probe._answers(pmd.status_cmd(), b"") is True  # a bare reply that names no measurement
    assert probe._answers(pmd.stop_cmd(pmd.ACC), b"\x00") is False


def test_B3_frames_that_answer_nothing_do_not_extend_the_budget(monkeypatch):
    """Other frames keep coming. The command still ends on its ONE budget, not on one per frame."""
    monkeypatch.setattr(probe, "CP_REPLY_TIMEOUT_S", 0.2)

    async def go():
        ctl = probe._Control(_FakeClient([]))
        loop = asyncio.get_running_loop()

        async def chatter():
            for _ in range(40):
                ctl.q.put_nowait(_ack(0x00, op=0x01))
                await asyncio.sleep(0.05)

        task = loop.create_task(chatter())
        t0 = loop.time()
        got = await ctl.send(pmd.status_cmd())
        took = loop.time() - t0
        task.cancel()
        return got, took

    got, took = _run(go())
    assert got is None and took < 1.0, f"the wait took {took:.2f} s of a budget of 0.2 s"
