# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Michal Planicka
"""`session_end`: why a live session ended, and the envelope that says so.

The live envelopes read each ending as clean unless the daemon was stopping. A stream that fell silent
at 02:00 thus gave a file named COMPLETE. The drives below run the real session loops on fake devices."""

import asyncio
import contextlib
import json

import pytest
import session_end as S


@pytest.mark.parametrize(
    "flags, want",
    [
        ({"daemon_stop": True}, ("daemon-stop", False)),
        ({"cancelled": True}, ("cancelled", False)),
        ({"charging": True}, ("charging", True)),
        ({"not_worn": True}, ("not-worn", True)),
        ({"stalled": True}, ("stalled", False)),
        ({"storm_hold": True}, ("storm-hold", False)),
        ({"error": True}, ("error", None)),
        ({"adapter_recover": True}, ("adapter-recover", False)),
        ({"paused": True}, ("paused", False)),
        ({}, ("link-lost", None)),
    ],
)
def test_each_reason_has_its_own_verdict(flags, want):
    assert S.session_end(**{"daemon_stop": False, **flags}) == want


def test_the_first_reason_wins_in_the_order_of_the_table():
    """Each flag set together with every later one still names the earlier reason."""
    flags = ["daemon_stop", "cancelled", "charging", "not_worn", "stalled", "storm_hold", "error"]
    flags += ["adapter_recover", "paused"]
    for i, name in enumerate(flags):
        later = {f: f in flags[i:] for f in flags}
        assert S.session_end(**later)[0] == name.replace("_", "-")


def _evidence(root):
    metas = list((root / "captures").rglob("*.meta.json"))
    assert len(metas) == 1, metas
    ev = json.loads(metas[0].read_text())["acquisition_evidence"]
    return ev["provenance"]["ended"], ev["provenance"]["stopped_cleanly"], ev["completeness"]


def _drive(monkeypatch, capture, name, step):
    """Run each sleep of the session loop through `step(n)`, and stop the daemon at the first RETRY wait.

    That wait comes after the envelope, so a session that ended by itself never sees the daemon stop."""
    calls = {"n": 0}

    async def sleep(_secs):
        calls["n"] += 1
        assert calls["n"] < 400, "the session never ended"
        if (capture.STATUS["devices"].get(name) or {}).get("retry"):
            capture._STOP.set()
        else:
            step(calls["n"])

    monkeypatch.setattr(capture.asyncio, "sleep", sleep)


def _polar(monkeypatch, tmp_path, step):
    import capture
    import test_capture_runners as T
    import test_retry_sleep_connected as R

    R._fresh("H10")
    T._polar_common(monkeypatch)
    client = T.FlexPolarClient(data_frames=[T._ecg_frame()], start_status=0x00)
    T._inject_connect(monkeypatch, client)
    monkeypatch.setattr(capture, "_STREAM_STALL_S", 90.0)  # pinned: the settings loader assigns it
    clock = T._stepping_clock(monkeypatch)
    dev = T._pdev()
    _drive(monkeypatch, capture, "H10", lambda n: step(capture, client, clock, dev))
    try:
        with contextlib.suppress(asyncio.CancelledError):
            T._run(capture.run_polar(dev, str(tmp_path)))
    finally:
        capture._POLAR_PAUSED.discard(dev["address"])
        capture._RECOVER.clear()
    return _evidence(tmp_path)


def _ring(monkeypatch, tmp_path, step):
    import capture
    import test_absence_drain_g4 as G
    import test_capture_runners as T
    import test_retry_sleep_connected as R
    from capture import oxyii

    R._fresh("Ring")
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    client = T.FakeGattClient()
    replies = [G._live_reply_vitals(1)]
    client.on_live = lambda d: client.notify(0, replies.pop(0)) if d[1] == oxyii.OP_LIVE and replies else None
    T._inject_connect_scan(monkeypatch, client)
    monkeypatch.setattr(capture, "_STREAM_STALL_S", 90.0)  # pinned: the settings loader assigns it
    clock = T._stepping_clock(monkeypatch)
    dev = T._o2dev()
    _drive(monkeypatch, capture, "Ring", lambda n: None if replies else step(capture, client, clock, dev))
    try:
        with contextlib.suppress(asyncio.CancelledError):
            T._run(capture.run_oxyii(dev, str(tmp_path)))
    finally:
        capture._OXYII_PAUSE.clear()
        capture._RECOVER.clear()
    return _evidence(tmp_path)


def _silence(_capture, _client, clock, _dev):
    clock["t"] += 50.0


def _daemon_stop(capture, _client, _clock, _dev):
    capture._STOP.set()


def _link_drops(_capture, client, _clock, _dev):
    client._connected = False


def _raises(_capture, _client, _clock, _dev):
    raise OSError("the write failed")


def _cancelled(_capture, _client, _clock, _dev):
    """What `register_runner` and `unregister_runner` do to a task that sleeps."""
    raise asyncio.CancelledError


def _cancelled_at_the_daemon_stop(capture, _client, _clock, _dev):
    capture._STOP.set()
    raise asyncio.CancelledError


def _recovery(capture, _client, _clock, _dev):
    capture._RECOVER.set()


def _pull(capture, _client, _clock, dev):
    capture._POLAR_PAUSED.add(dev["address"])
    capture._OXYII_PAUSE.set()


@pytest.mark.sets_capture_events
@pytest.mark.parametrize("session", [_polar, _ring])
@pytest.mark.parametrize(
    "step, want",
    [
        (_silence, ("stalled", False, "PARTIAL")),
        (_daemon_stop, ("daemon-stop", False, "PARTIAL")),
        (_link_drops, ("link-lost", None, "UNKNOWN")),
        (_raises, ("error", None, "UNKNOWN")),
        (_cancelled, ("cancelled", False, "PARTIAL")),
        (_cancelled_at_the_daemon_stop, ("daemon-stop", False, "PARTIAL")),
        (_recovery, ("adapter-recover", False, "PARTIAL")),
        (_pull, ("paused", False, "PARTIAL")),
    ],
)
def test_the_envelope_of_a_real_session_loop_names_the_ending(session, step, want, tmp_path, monkeypatch):
    """Each of these endings except the daemon stop read COMPLETE."""
    assert session(monkeypatch, tmp_path, step) == want


@pytest.mark.sets_capture_events
def test_a_strap_that_nobody_wears_ends_a_COMPLETE_file(tmp_path, monkeypatch):
    """The control for the drives above: an ending that the wearer chose still reads COMPLETE."""
    import capture

    monkeypatch.setattr(capture, "should_drop_not_worn", lambda *_a, **_k: True)
    assert _polar(monkeypatch, tmp_path, lambda *_a: None) == ("not-worn", True, "COMPLETE")


@pytest.mark.sets_capture_events
def test_the_hold_after_a_restart_storm_cuts_the_recording_of_the_ring(tmp_path, monkeypatch):
    """The host drops the link here, so the envelope must not read as a link that was lost."""
    import test_capture_runners as T
    from capture import oxyii

    T._clear_storm_state()

    def storm(capture, client, _clock, _dev):
        polls = {"n": 0}

        def reply(data):
            if data[1] == oxyii.OP_LIVE:
                polls["n"] += 1
                client.notify(0, T._o2ring_live_reply(duration=900 * (polls["n"] % 2)))

        if capture.STATUS["devices"]["Ring"]["connected"]:
            client.on_live = client.on_live if getattr(client, "storms", False) else reply
            client.storms = True
        else:
            capture._STOP.set()  # the session is over, and the runner waits for the end of the hold

    try:
        assert _ring(monkeypatch, tmp_path, storm) == ("storm-hold", False, "PARTIAL")
    finally:
        T._clear_storm_state()


@pytest.mark.sets_capture_events
def test_a_live_poll_that_fails_ends_the_recording_with_an_error(tmp_path, monkeypatch):
    """The link still reads as connected, so the host cannot tell a ring that left from a bad write."""
    from capture import oxyii

    def refuse(_capture, client, _clock, _dev):
        def reply(data):
            if data[1] == oxyii.OP_LIVE:
                raise OSError("the write failed")

        client.on_live = reply

    assert _ring(monkeypatch, tmp_path, refuse) == ("error", None, "UNKNOWN")
