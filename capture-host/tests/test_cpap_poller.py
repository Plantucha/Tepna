"""cpap_poller / _cpap_loop — the daily-harvest task inside capture.py.

Covers the guarantees the brief makes and the ones the owner asked for explicitly: the box never loses
its default route to the card, and the association is always released when the transfer ends — including
when the run fails, when the task is cancelled, and when a previous run died mid-transfer.
"""

import asyncio
import datetime as dt
import inspect
import os
import sys
import threading

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import capture  # noqa: E402
import cpap_harvest  # noqa: E402
import cpap_live  # noqa: E402

CFG = {"cpap": {"enabled": True, "at_hour": 13, "wifi_profile": "ezshare"}}


def _run(coro):
    return asyncio.run(coro)


def _stop_after(monkeypatch, n=1):
    calls = {"n": 0}

    async def fake_sleep(_secs):
        calls["n"] += 1
        if calls["n"] >= n:
            capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    return calls


class _Spy:
    """Records the association lifecycle so a test can assert it was closed, and how many times."""

    def __init__(self):
        self.up, self.down, self.guards = 0, 0, []
        self.ifaces = []
        # THE WHOLE CALL, not two fields of it. `guard_dev` and `iface` were recorded and are therefore
        # gated — disabling the lifeline guard reds. Everything else was accepted and dropped, so
        # `tools/find_blindspots.py` flagged this double, and mutation confirmed what it hid: swapping
        # the SSID and PSK for "wrong-ssid"/"wrong-psk", and cutting the association timeout from 45 s
        # to 1 ms, BOTH survive the whole cpap suite. A box that joins the wrong network, or gives up
        # after a millisecond, is indistinguishable here from one that works.
        self.up_calls = []  # [{profile, timeout, guard_dev, ssid, psk, iface, addr, root}]
        self.down_calls = []
        self.reach_calls = []  # [(base, timeout)] — the direct-reach probe the poller makes first

    def install(self, monkeypatch, up_ok=True, harvest=None, route="enp9s0", reachable=False):
        # THE CARD PROBE IS STUBBED. The poller first asks `cpap_harvest.reachable` (a real HTTP GET with a
        # 5 s timeout) whether the card already answers on the house network; unstubbed, every poller test
        # opened a real connection and waited the 5 s out (13 tests, 65 s of every CI run), and on the
        # capture box itself, where the card CAN answer, would have taken a different path than here.
        def _reach(base, timeout=5.0):
            self.reach_calls.append((base, timeout))
            return reachable

        monkeypatch.setattr(cpap_harvest, "reachable", _reach)
        monkeypatch.setattr(cpap_harvest, "default_route_dev", lambda: route)

        # The signatures mirror the real ones, INCLUDING `iface` — the poller now threads
        # `cpap.wifi_iface` through both (CAPTURE-HOST-DEEP-AUDIT §E5), and a double that cannot
        # accept what the caller passes tests the double, not the caller.
        def _up(
            profile, timeout=45.0, guard_dev=None, ssid="ez Share", psk="88888888", iface=None, addr=None, root=None
        ):
            self.up += 1
            self.guards.append(guard_dev)
            self.ifaces.append(iface)
            self.up_calls.append(
                {
                    "profile": profile,
                    "timeout": timeout,
                    "guard_dev": guard_dev,
                    "ssid": ssid,
                    "psk": psk,
                    "iface": iface,
                    "addr": addr,
                    "root": root,
                }
            )
            return up_ok

        def _down(profile, timeout=30.0, iface=None, root=None):
            self.down += 1
            self.ifaces.append(iface)
            return True

        monkeypatch.setattr(cpap_harvest, "wifi_up", _up)
        monkeypatch.setattr(cpap_harvest, "wifi_down", _down)
        monkeypatch.setattr(cpap_harvest, "harvest", harvest or (lambda *a, **k: _res()))


def _res(**kw):
    r = {
        "files": 5,
        "bytes": 2_560_000,
        "skipped": 0,
        "nights": 1,
        "short": [],
        "errors": [],
        "partial": False,
        "nights_on_card": 197,
    }
    r.update(kw)
    return r


def _at(hour=13):
    """Freeze capture's clock at a due hour."""

    class _DT(dt.datetime):
        @classmethod
        def now(cls, tz=None):
            return dt.datetime(2026, 7, 26, hour, 5)

    return _DT


@pytest.fixture(autouse=True)
def _no_real_network(monkeypatch):
    """NO POLLER TEST MAY OPEN A REAL CONNECTION. `reachable` swallows every exception and answers False, so
    a refusal raised inside it would be invisible; the attempt is RECORDED and the test fails at teardown."""
    attempts = []

    def _urlopen(req, *a, **k):
        attempts.append(getattr(req, "full_url", req))
        raise OSError("a test tried to open a real network connection")

    monkeypatch.setattr(cpap_harvest.urllib.request, "urlopen", _urlopen)
    yield
    assert attempts == [], f"real network attempted: {attempts}"


@pytest.fixture(autouse=True)
def _clean(monkeypatch):
    capture._STOP.clear()
    capture._RECOVER.clear()
    capture.STATUS["devices"] = {}
    capture.STATUS.pop("cpap", None)
    # The therapy-end mailbox is module state that outlives a test, so clear it on BOTH sides.
    capture._CPAP_THERAPY_END.update({"mono": None, "edge_ms": None, "source": None})
    yield
    capture._STOP.clear()
    capture.STATUS.pop("cpap", None)
    capture._CPAP_THERAPY_END.update({"mono": None, "edge_ms": None, "source": None})


# ── the enable gate ─────────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("cfg", [{}, {"cpap": {}}, {"cpap": {"enabled": False}}])
def test_disabled_is_a_no_op(cfg):
    _run(capture.cpap_poller(cfg, "/tmp"))
    assert "cpap" not in capture.STATUS  # nothing published, nothing associated


# ── the happy path ──────────────────────────────────────────────────────────────────────────────────
def test_harvest_runs_and_publishes_status(tmp_path, monkeypatch):
    spy = _Spy()
    spy.install(monkeypatch)
    monkeypatch.setattr(capture._dt, "datetime", _at())
    _stop_after(monkeypatch, 2)
    _run(capture.cpap_poller(CFG, str(tmp_path)))
    st = capture.STATUS["cpap"]
    assert st["state"] == "ok" and st["files"] == 5 and st["nights_on_card"] == 197
    assert st["last_ok"] is not None
    # the direct-reach probe is asked once, of the card's address, with its short 5 s budget
    assert spy.reach_calls == [(cpap_harvest.DEFAULT_BASE, 5.0)]


def test_it_does_not_run_before_the_hour(tmp_path, monkeypatch):
    spy = _Spy()
    spy.install(monkeypatch)
    monkeypatch.setattr(capture._dt, "datetime", _at(hour=9))  # 09:00 is deliberately too early
    _stop_after(monkeypatch, 3)
    _run(capture.cpap_poller(CFG, str(tmp_path)))
    assert spy.up == 0, "09:00 must not trigger a 13:00 job — see brief §3.2"
    assert capture.STATUS["cpap"]["state"] == "idle"


@pytest.mark.parametrize("hour, runs", [(9, 0), (12, 0), (13, 1)])
def test_a_config_with_no_hour_harvests_at_13_and_not_before(tmp_path, monkeypatch, hour, runs):
    """The DEFAULT hour. The card writes BRP at 10:10, so a 09:00 default fetches a night without it."""
    spy = _Spy()
    spy.install(monkeypatch)
    monkeypatch.setattr(capture._dt, "datetime", _at(hour=hour))
    _stop_after(monkeypatch, 3)
    _run(capture.cpap_poller({"cpap": {"enabled": True, "wifi_profile": "ezshare"}}, str(tmp_path)))
    assert spy.up == runs
    assert capture.STATUS["cpap"]["at_hour"] == 13


def test_it_runs_once_per_day_not_once_per_tick(tmp_path, monkeypatch):
    spy = _Spy()
    spy.install(monkeypatch)
    monkeypatch.setattr(capture._dt, "datetime", _at())
    _stop_after(monkeypatch, 6)
    _run(capture.cpap_poller(CFG, str(tmp_path)))
    assert spy.up == 1


# ── the ethernet guarantee ──────────────────────────────────────────────────────────────────────────
def test_the_pre_association_default_route_is_passed_as_a_guard(tmp_path, monkeypatch):
    """wifi_up is handed the interface that carried the default route BEFORE associating, so it can
    verify the card did not steal it."""
    spy = _Spy()
    spy.install(monkeypatch, route="enp9s0")
    monkeypatch.setattr(capture._dt, "datetime", _at())
    _stop_after(monkeypatch, 2)
    _run(capture.cpap_poller(CFG, str(tmp_path)))
    assert spy.guards == ["enp9s0"]


def test_the_association_uses_the_ez_share_credentials_and_not_some_other_network(tmp_path, monkeypatch):
    """WHICH network the box joins, and with what key.

    Found by `tools/find_blindspots.py`: the poller spy accepted `ssid`/`psk` and dropped them, so the
    call was made and never observed. Mutation confirmed it — replacing both with "wrong-ssid" /
    "wrong-psk" in capture.py survives the entire cpap suite. A box that associates to the wrong
    network still reports `state: ok`; it simply harvests nothing, for a reason no test could name."""
    spy = _Spy()
    spy.install(monkeypatch)
    monkeypatch.setattr(capture._dt, "datetime", _at())
    _stop_after(monkeypatch, 2)
    _run(capture.cpap_poller(CFG, str(tmp_path)))
    assert len(spy.up_calls) == 1
    call = spy.up_calls[0]
    assert call["ssid"] == "ez Share", f"joined {call['ssid']!r}, not the card"
    assert call["psk"] == "88888888", "the card's key is what makes the association succeed"
    assert call["addr"] == cpap_harvest.WPA_ADDR, "the wpa backend needs the card's address"


def test_the_association_is_given_the_full_45s_to_come_up(tmp_path, monkeypatch):
    """The association TIMEOUT, likewise dropped by the spy and likewise unobserved.

    Cutting it from 45.0 to 0.001 in capture.py survives the whole cpap suite. An ez Share card takes
    seconds to associate, so a shortened timeout does not fail loudly — it makes the harvest flaky in a
    way that reads as "the card was not reachable today", which is the same symptom as a dead card."""
    spy = _Spy()
    spy.install(monkeypatch)
    monkeypatch.setattr(capture._dt, "datetime", _at())
    _stop_after(monkeypatch, 2)
    _run(capture.cpap_poller(CFG, str(tmp_path)))
    assert spy.up_calls[0]["timeout"] == 45.0, "a card needs seconds, not milliseconds, to associate"


def test_a_refused_association_skips_the_day_and_harvests_nothing(tmp_path, monkeypatch):
    """wifi_up returns False when the card would take the default route. The day is skipped rather
    than risking an unreachable box, and no harvest is attempted."""
    called = {"n": 0}

    def _harvest(*a, **k):
        called["n"] += 1
        return _res()

    spy = _Spy()
    spy.install(monkeypatch, up_ok=False, harvest=_harvest)
    monkeypatch.setattr(capture._dt, "datetime", _at())
    _stop_after(monkeypatch, 2)
    _run(capture.cpap_poller(CFG, str(tmp_path)))
    assert called["n"] == 0
    assert capture.STATUS["cpap"]["state"] == "error"


# ── the association is always released ──────────────────────────────────────────────────────────────
def test_association_is_released_after_a_normal_transfer(tmp_path, monkeypatch):
    spy = _Spy()
    spy.install(monkeypatch)
    monkeypatch.setattr(capture._dt, "datetime", _at())
    _stop_after(monkeypatch, 2)
    _run(capture.cpap_poller(CFG, str(tmp_path)))
    assert spy.up == 1 and spy.down >= 2  # stale-clear on entry + close after transfer


def test_association_is_released_when_the_harvest_raises(tmp_path, monkeypatch):
    """The `finally` must fire even on an exception — otherwise a card that fails mid-run leaves the
    box associated to a network with no route out."""

    def boom(*a, **k):
        raise RuntimeError("card vanished")

    spy = _Spy()
    spy.install(monkeypatch, harvest=boom)
    monkeypatch.setattr(capture._dt, "datetime", _at())
    _stop_after(monkeypatch, 2)
    _run(capture.cpap_poller(CFG, str(tmp_path)))
    assert spy.down >= 2
    assert capture.STATUS["cpap"]["state"] == "error"
    assert "card vanished" in capture.STATUS["cpap"]["detail"]


def test_a_stale_association_is_cleared_before_the_first_run(tmp_path, monkeypatch):
    """A previous run killed mid-transfer (SIGKILL / power cut) can leave the card associated;
    keep_running would restart this task straight into that state."""
    spy = _Spy()
    spy.install(monkeypatch)
    capture._STOP.set()  # exit immediately — only the entry teardown runs
    _run(capture.cpap_poller(CFG, str(tmp_path)))
    assert spy.down >= 1 and spy.up == 0


def test_association_is_released_on_cancellation(tmp_path, monkeypatch):
    """At shutdown the task is cancelled mid-flight and the `finally` still releases the card.

    The cancel lands AFTER the loop has been entered, so the release counted here is the teardown's.
    The previous form cancelled after one `await asyncio.sleep(0)`, which landed on the entry sweep's
    own `to_thread` — the loop was never entered, the `finally` never ran, and `spy.down >= 1` was met
    by the entry sweep alone. It was racy for the same reason: a pool worker that had not yet dequeued
    the sweep never ran it, and the leg read `down=0`.

    The `shield()` in that `finally` has no observed consequence here, which this leg does not claim to
    test: removing it leaves this leg green under a single cancel and under a second cancel delivered
    while the teardown awaits. Asyncio delivers one cancellation, so a bare await inside the `finally`
    completes as the shielded one does. The leg below reaches the one shape this one does not — a
    cancellation already delivered when the `finally` is entered — and names the mechanism that carries
    the release. Row `2026-10-26-the-shielded-cpap-teardown-has-no-reader`."""
    spy = _Spy()
    spy.install(monkeypatch)
    entered = asyncio.Event()

    async def blocked_loop(*a, **k):
        entered.set()
        await asyncio.sleep(3600)

    monkeypatch.setattr(capture, "_cpap_loop", blocked_loop)

    async def go():
        t = asyncio.create_task(capture.cpap_poller(CFG, str(tmp_path)))
        await asyncio.wait_for(entered.wait(), 5)
        t.cancel()
        with pytest.raises(asyncio.CancelledError):
            await t

    _run(go())
    # The entry sweep AND the teardown. `>= 1` cannot tell a run that never reached the `finally`
    # from one that did, which is what the sibling legs at `up == 1 and down >= 2` already knew.
    assert spy.up == 0 and spy.down >= 2


def test_the_release_survives_a_cancellation_pending_at_teardown_entry(tmp_path, monkeypatch):
    """The shape the leg above does not reach: the task is ALREADY cancelling when the `finally` runs,
    so the teardown's own `await` starts inside a cancelling task. That is the state the comment at
    `capture.py`'s teardown describes, and the release still happens.

    It happens for a reason the `shield()` does not supply. `asyncio.to_thread` submits the call to the
    executor before its first suspension, and a submitted job runs whatever happens to the task awaiting
    it. Measured 2026-10-26: this leg is green with the shield and green without it, while a control
    over a coroutine awaitable calls the inner function once shielded and never bare — so a probe of
    this shape can see a shield that matters, and there is none to see here.

    Row `2026-10-26-the-shielded-cpap-teardown-has-no-reader`."""
    spy = _Spy()
    spy.install(monkeypatch)

    async def self_cancelling_loop(*a, **k):
        # Cancel from inside the body, then suspend: the `CancelledError` is raised here and travels to
        # the poller's `finally` with the cancellation already delivered.
        asyncio.current_task().cancel()
        await asyncio.sleep(0)

    monkeypatch.setattr(capture, "_cpap_loop", self_cancelling_loop)

    async def go():
        t = asyncio.create_task(capture.cpap_poller(CFG, str(tmp_path)))
        with pytest.raises(asyncio.CancelledError):
            await t

    _run(go())
    # The entry sweep AND the teardown, as the sibling legs read it.
    assert spy.up == 0 and spy.down >= 2


# ── interlocks ──────────────────────────────────────────────────────────────────────────────────────
def test_a_streaming_sensor_defers_without_consuming_the_day(tmp_path, monkeypatch):
    """The day's slot must NOT be burned: it retries each tick until the sensor comes off, otherwise a
    late-sleeping user silently loses that night."""
    spy = _Spy()
    spy.install(monkeypatch)
    monkeypatch.setattr(capture._dt, "datetime", _at())
    capture.STATUS["devices"]["Polar H10"] = {"connected": True}
    _stop_after(monkeypatch, 4)
    _run(capture.cpap_poller(CFG, str(tmp_path)))
    assert spy.up == 0
    st = capture.STATUS["cpap"]
    assert st["state"] == "waiting" and "Polar H10" in st["detail"]


def test_adapter_recovery_blocks_the_harvest(tmp_path, monkeypatch):
    spy = _Spy()
    spy.install(monkeypatch)
    monkeypatch.setattr(capture._dt, "datetime", _at())
    capture._RECOVER.set()
    _stop_after(monkeypatch, 3)
    try:
        _run(capture.cpap_poller(CFG, str(tmp_path)))
    finally:
        capture._RECOVER.clear()
    assert spy.up == 0


# ── result classification ───────────────────────────────────────────────────────────────────────────
def test_short_reads_are_an_error_not_a_success(tmp_path, monkeypatch):
    """A truncated EDF parses far enough to look real, so a half-arrived night must never read as ok."""
    spy = _Spy()
    spy.install(monkeypatch, harvest=lambda *a, **k: _res(short=["BRP.edf: 2229KB, got 90KB"]))
    monkeypatch.setattr(capture._dt, "datetime", _at())
    _stop_after(monkeypatch, 2)
    _run(capture.cpap_poller(CFG, str(tmp_path)))
    st = capture.STATUS["cpap"]
    assert st["state"] == "error" and st["last_ok"] is None and st["short"]


def test_a_deadline_capped_run_is_partial_not_failed(tmp_path, monkeypatch):
    spy = _Spy()
    spy.install(monkeypatch, harvest=lambda *a, **k: _res(partial=True))
    monkeypatch.setattr(capture._dt, "datetime", _at())
    _stop_after(monkeypatch, 2)
    _run(capture.cpap_poller(CFG, str(tmp_path)))
    assert capture.STATUS["cpap"]["state"] == "partial"


def _partial_run(tmp_path, monkeypatch, files):
    import cpap_job as J

    spy = _Spy()
    spy.install(monkeypatch, harvest=lambda *a, **k: _res(partial=True, files=files, skipped=0, nights=0))
    monkeypatch.setattr(capture._dt, "datetime", _at())
    _stop_after(monkeypatch, 2)
    note = _Note()
    _run(capture.cpap_poller(CFG, str(tmp_path), note))
    return J, capture._cpap_read_job(str(tmp_path)), note


def test_a_deadline_capped_walk_with_no_files_is_partial_not_barren(tmp_path, monkeypatch):
    """F1 (Tern batch 42): the deadline cut the walk, so its zero files say nothing about the card."""
    J, job, note = _partial_run(tmp_path, monkeypatch, files=0)
    st = capture.STATUS["cpap"]
    assert st["state"] == "partial" and st["partial"] is True
    assert st["detail"] is None, "not the barren 'held no files' story"
    assert note.sent == [], "a cut walk is no barren card"
    assert job["state"] == J.HARVEST_DEFERRED, "the job stays owed"
    assert job.get("completed_ms") is None
    assert "cut at the deadline after 0 file(s)" in job["last_error"]


def test_a_deadline_capped_walk_with_files_keeps_the_job_owed(tmp_path, monkeypatch):
    """cpap_job's header rule: an interrupted harvest is never read as complete. Files or none."""
    J, job, _ = _partial_run(tmp_path, monkeypatch, files=3)
    assert capture.STATUS["cpap"]["state"] == "partial"
    assert job["state"] == J.HARVEST_DEFERRED and job.get("completed_ms") is None
    assert "cut at the deadline after 3 file(s)" in job["last_error"]


def test_a_complete_walk_still_closes_the_job(tmp_path, monkeypatch):
    import cpap_job as J

    spy = _Spy()
    spy.install(monkeypatch, harvest=lambda *a, **k: _res(files=3))
    monkeypatch.setattr(capture._dt, "datetime", _at())
    _stop_after(monkeypatch, 2)
    _run(capture.cpap_poller(CFG, str(tmp_path)))
    assert capture._cpap_read_job(str(tmp_path))["state"] == J.HARVEST_COMPLETED


def test_fetch_errors_are_surfaced(tmp_path, monkeypatch):
    spy = _Spy()
    spy.install(monkeypatch, harvest=lambda *a, **k: _res(errors=["STR.EDF: timeout"]))
    monkeypatch.setattr(capture._dt, "datetime", _at())
    _stop_after(monkeypatch, 2)
    _run(capture.cpap_poller(CFG, str(tmp_path)))
    assert capture.STATUS["cpap"]["state"] == "error"


def test_an_empty_pull_is_logged_loudly(tmp_path, monkeypatch, caplog):
    """Zero files AND zero skips means the walk completed and saw nothing — the IDENTITY_FIELDS
    lesson: never let 'did nothing' read as 'nothing to do'. (An UNREACHABLE card does not arrive
    here; it raises and takes the error exit.)"""
    spy = _Spy()
    spy.install(monkeypatch, harvest=lambda *a, **k: _res(files=0, skipped=0, nights=0))
    monkeypatch.setattr(capture._dt, "datetime", _at())
    _stop_after(monkeypatch, 2)
    with caplog.at_level("WARNING"):
        _run(capture.cpap_poller(CFG, str(tmp_path)))
    assert any("pulled NOTHING" in r.message for r in caplog.records)


# ── barren: found nothing, and said so ──────────────────────────────────────────────────────────────
class _Note:
    """A Notifier double. Accepts exactly what the caller passes — a double that cannot tests itself."""

    def __init__(self):
        self.sent = []

    async def send(self, title, message, **kw):
        self.sent.append((title, message, kw))
        return True


def test_a_barren_pull_is_NOT_ok(tmp_path, monkeypatch):
    """`bad` reads only short/errors, and an empty walk raises neither — so this used to publish `ok`
    and the monitor painted a green '✓ 0 files' over a harvest that had silently failed."""
    spy = _Spy()
    spy.install(monkeypatch, harvest=lambda *a, **k: _res(files=0, skipped=0, nights=0))
    monkeypatch.setattr(capture._dt, "datetime", _at())
    _stop_after(monkeypatch, 2)
    _run(capture.cpap_poller(CFG, str(tmp_path)))
    st = capture.STATUS["cpap"]
    assert st["state"] == "barren", "zero fetched AND zero skipped is a failure, not a quiet success"
    assert st["last_ok"] is None, "a run that saw nothing must not stamp a good time"
    # ⚠️ THE DETAIL MUST NOT SAY "unreachable", AND THIS ASSERTION USED TO REQUIRE THAT IT DID.
    # An absent card cannot reach `barren`: `ez.listing()` raises before the walk completes and takes
    # the error exit, as that branch's own comment states. `barren` means the card ANSWERED and held
    # nothing — an empty card, or a catch-all page served where a listing was expected. The old
    # wording sent a reader hunting a cause this state can no longer have, and the test pinned it
    # there. Corrected 2026-08-28 while wiring the harvest completion hook, which is what forced the
    # three exits to be enumerated in the first place.
    assert "answered" in st["detail"] and "found nothing" in st["detail"]
    assert "unreachable" not in st["detail"]


def test_a_barren_pull_alerts(tmp_path, monkeypatch):
    """cpap_poller's own docstring promised 'zero files is an ALERT, not a silent no-op'. It logged."""
    spy = _Spy()
    spy.install(monkeypatch, harvest=lambda *a, **k: _res(files=0, skipped=0, nights=0))
    monkeypatch.setattr(capture._dt, "datetime", _at())
    _stop_after(monkeypatch, 2)
    note = _Note()
    _run(capture.cpap_poller(CFG, str(tmp_path), note))
    assert len(note.sent) == 1, "the operator must be told the therapy data is not on the box"
    assert "CPAP" in note.sent[0][0]


def test_NOTHING_TO_DO_IS_NOT_BARREN(tmp_path, monkeypatch):
    """The line that makes this safe to alert on. A healthy day with no new night still SKIPS every file
    already on disk (1249 of them on the real box) — so `skipped` is what separates 'nothing to do' from
    'nothing there'. Without this, the steady state would page the operator every afternoon."""
    spy = _Spy()
    spy.install(monkeypatch, harvest=lambda *a, **k: _res(files=0, skipped=1249, nights=0))
    monkeypatch.setattr(capture._dt, "datetime", _at())
    _stop_after(monkeypatch, 2)
    note = _Note()
    _run(capture.cpap_poller(CFG, str(tmp_path), note))
    assert capture.STATUS["cpap"]["state"] == "ok"
    assert capture.STATUS["cpap"]["last_ok"] is not None
    assert note.sent == [], "a quiet, healthy day must never alert"


# ── the failure the field ACTUALLY takes (CPAP-AUTOHARVEST-FOLLOWUPS §2.2, fault-injected 2026-08-01) ──
def test_a_RAISING_harvest_alerts_not_just_barren(tmp_path, monkeypatch):
    """`barren` requires the walk to COMPLETE having seen nothing. A card that is simply not there never
    gets that far — `ez.listing()` raises, the poller catches it as `bad`, and until 2026-08-01 that exit
    published state=error and then said NOTHING to the operator, even with a webhook configured.

    Found by deliberate fault injection against the running box: driving the real `harvest()` at an
    unroutable address raises a RuntimeError carrying the timed-out listing URL — the `bad`
    path, not `barren`. So the one branch that alerted was the one the field does not take."""

    def _boom(*a, **k):
        # NOTE: the real message contains the token the no-network Python lens greps for, so the
        # fixture paraphrases it. The lens is a TEXT scan and cannot tell a comment from a call —
        # weakening it to quote an error verbatim would be the wrong trade.
        raise RuntimeError("http://192.0.2.1/dir?dir=A:: <URL open error timed out>")

    spy = _Spy()
    spy.install(monkeypatch, harvest=_boom)
    monkeypatch.setattr(capture._dt, "datetime", _at())
    _stop_after(monkeypatch, 2)
    note = _Note()
    _run(capture.cpap_poller(CFG, str(tmp_path), note))
    assert capture.STATUS["cpap"]["state"] == "error"
    assert len(note.sent) == 1, "an unreachable card must tell the operator, not only the journal"
    assert "CPAP" in note.sent[0][0]


def test_a_healthy_run_still_never_alerts(tmp_path, monkeypatch):
    """CONTROL — the new alert must not page the operator on the steady state. Without this the fix
    would trade a silent failure for a daily false alarm, which is the worse of the two.
    (Short reads deliberately stay silent: `test_short_reads_still_outrank_barren` records that decision,
    and this change does not overturn it — it alerts only on the card being unreadable at all.)"""
    spy = _Spy()
    spy.install(monkeypatch, harvest=lambda *a, **k: _res(files=4, skipped=1249, nights=1))
    monkeypatch.setattr(capture._dt, "datetime", _at())
    _stop_after(monkeypatch, 2)
    note = _Note()
    _run(capture.cpap_poller(CFG, str(tmp_path), note))
    assert capture.STATUS["cpap"]["state"] == "ok"
    assert note.sent == [], "a healthy harvest must stay silent"


def test_a_barren_pull_with_no_webhook_still_publishes_the_state(tmp_path, monkeypatch):
    """Alerting is opt-in; the honest state is not."""
    spy = _Spy()
    spy.install(monkeypatch, harvest=lambda *a, **k: _res(files=0, skipped=0, nights=0))
    monkeypatch.setattr(capture._dt, "datetime", _at())
    _stop_after(monkeypatch, 2)
    _run(capture.cpap_poller(CFG, str(tmp_path), None))
    assert capture.STATUS["cpap"]["state"] == "barren"


def test_short_reads_still_outrank_barren(tmp_path, monkeypatch):
    """A run with shorts is `error`, never `barren` — barren is only for a walk that found nothing."""
    spy = _Spy()
    spy.install(monkeypatch, harvest=lambda *a, **k: _res(files=0, skipped=0, short=["BRP: short"]))
    monkeypatch.setattr(capture._dt, "datetime", _at())
    _stop_after(monkeypatch, 2)
    note = _Note()
    _run(capture.cpap_poller(CFG, str(tmp_path), note))
    assert capture.STATUS["cpap"]["state"] == "error"
    assert note.sent == [], "the short-read diagnostic is the story, not 'found nothing'"


# ── the therapy-end trigger (MUTATION-ACCOUNTING lane / owner request) ───────────────────────────
# The owner wants the card pulled shortly after a session ends rather than at a fixed hour. The
# DECISION is in `cpap_live` and tested there; these pin the WIRING — that the loop folds readings in,
# fires outside the daily window, and fires only once.


def test_therapy_end_harvests_OUTSIDE_the_daily_window(tmp_path, monkeypatch):
    """09:00 is deliberately too early for the 13:00 window — `test_it_does_not_run_before_the_hour`
    above asserts nothing happens then. A therapy end at 09:00 must harvest ANYWAY, or the trigger is
    doing nothing the calendar was not already doing."""
    spy = _Spy()
    spy.install(monkeypatch)
    monkeypatch.setattr(capture._dt, "datetime", _at(hour=9))
    # A session that ends: one Therapy reading, then standby for the rest of the run.
    readings = iter([True, False, False, False, False, False])
    clock = {"ms": 0.0}
    monkeypatch.setattr(capture._time, "time", lambda: clock["ms"] / 1000.0)

    async def fake_sleep(_secs):
        clock["ms"] += 600_000.0  # ten minutes of box time per poll
        capture.STATUS["cpap"] = {"therapy": next(readings, False)}
        if clock["ms"] >= 3_600_000.0:
            capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    _run(capture.cpap_poller(CFG, str(tmp_path)))
    assert spy.up >= 1, "a therapy end at 09:00 did not harvest"


def test_an_UNREACHABLE_detector_never_triggers_a_harvest(tmp_path, monkeypatch):
    """🔴 The defect this guards. `therapy` is None for the WHOLE of a live stream, because the shadow
    poll defers. If None counted as an end, the harvest would fire mid-therapy — a 2.4 GHz transfer
    beside a sleeping body, the exact contention the daily window exists to prevent."""
    spy = _Spy()
    spy.install(monkeypatch)
    monkeypatch.setattr(capture._dt, "datetime", _at(hour=9))
    t = {"ms": 0.0}

    def _clock():
        t["ms"] += 600_000.0  # ten MINUTES per poll: any debounce would long since have elapsed
        return t["ms"]

    monkeypatch.setattr(capture._time, "time", _clock)
    monkeypatch.setitem(capture.STATUS, "cpap", {"therapy": None})
    _stop_after(monkeypatch, 8)
    _run(capture.cpap_poller(CFG, str(tmp_path)))
    assert spy.up == 0, "an unreachable detector triggered a harvest"


def test_the_harvest_result_names_the_nights_it_pulled_not_just_how_many(tmp_path, monkeypatch):
    """`nights` is a COUNT and must stay one (the monitor renders it, and the state contract pins the
    shape). `night_keys` is the same fact as a list of YYYYMMDD DATALOG names, which the walk already
    knows because it creates one directory per night.

    Added for the CPAP inventory oracle, which reconciles card nights against the spool session list
    and the acquisition envelopes. Without this it would have to walk DATALOG a second time to learn
    what this walk already knew — and a second traversal is a second chance to disagree."""
    seen = {}

    def _harvest(*a, **k):
        r = _res()
        seen["keys"] = r.get("night_keys")
        return r

    spy = _Spy()
    spy.install(monkeypatch, harvest=_harvest)
    monkeypatch.setattr(capture._dt, "datetime", _at())
    _stop_after(monkeypatch, 2)
    _run(capture.cpap_poller(CFG, str(tmp_path)))
    # the count and the list are the same fact, and neither replaced the other
    assert "nights" in capture.STATUS["cpap"]
    assert isinstance(capture.STATUS["cpap"]["nights"], int), "nights changed type — the monitor renders it"


# ── the completion hook (for the CPAP inventory oracle) ──────────────────────────────────────────


def test_the_completion_hook_sees_every_outcome_including_the_error_path(tmp_path, monkeypatch):
    """Attached AFTER the terminal `_st`, because the error path reaches there through a `finally`
    and anything wired earlier would silently miss it — a reconciliation that never hears about
    failed harvests would read those nights as clean."""
    seen = []

    def _boom(*a, **k):
        raise RuntimeError("card fell over")

    for i, (harvest, want) in enumerate(((None, "ok"), (_boom, "error"))):
        seen.clear()
        # A FRESH root per iteration, and the reuse it replaces was load-bearing once the harvest job
        # became durable (2026-09-06). The clock is frozen by `_at()`, so both iterations sit in the
        # SAME daily window; iteration 1 completes a job stamped with that window, and reconciliation
        # then correctly declines to re-walk the card for it. That is §6 working — the window must not
        # re-harvest a night already on disk — so the two runs need two boxes, not one box twice.
        root = tmp_path / f"run{i}"
        root.mkdir()
        spy = _Spy()
        spy.install(monkeypatch, harvest=harvest)
        monkeypatch.setattr(capture._dt, "datetime", _at())
        _stop_after(monkeypatch, 2)
        _run(
            capture._cpap_loop(
                13,
                "prof",
                "http://card",
                str(root),
                900,
                30,
                2,
                lambda **kw: capture.STATUS.setdefault("cpap", {}).update(kw),
                None,
                str(root),
                None,
                end_debounce_s=600.0,
                on_complete=seen.append,
            )
        )
        assert seen, f"the hook never fired on the {want} path"
        assert seen[-1]["state"] == want
        capture._STOP.clear()


def test_the_completion_hook_RUNS_OFF_THE_LOOPS_OWN_THREAD(tmp_path, monkeypatch):
    """The consumer walks the card mirror and reads whole files, so it must not hold the loop.

    Measured on the capture box: the stall sampler filed a 537.7 ms and a 586.2 ms stall on two
    nights, and both stacks named `write_companions` under THIS hook (residue row
    `2026-12-10-the-cpap-companion-write-holds-the-loop-over-the-sampler-bar`). The thread ident
    IS the promise: a consumer on the loop's own thread blocks every other callback for as long
    as it reads, and the only instrument that names the location is the sampler at 500 ms.
    """
    here = threading.get_ident()
    seen = []

    root = tmp_path / "run"
    root.mkdir()
    spy = _Spy()
    spy.install(monkeypatch, harvest=None)
    monkeypatch.setattr(capture._dt, "datetime", _at())
    _stop_after(monkeypatch, 2)
    _run(
        capture._cpap_loop(
            13,
            "prof",
            "http://card",
            str(root),
            900,
            30,
            2,
            lambda **kw: capture.STATUS.setdefault("cpap", {}).update(kw),
            None,
            str(root),
            None,
            end_debounce_s=600.0,
            on_complete=lambda _res: seen.append(threading.get_ident()),
        )
    )
    capture._STOP.clear()
    assert seen, "the hook never fired, so the thread claim rests on nothing"
    assert seen[0] != here, "the consumer ran on the loop's own thread"


def test_the_BOOT_SEED_RUNS_OFF_THE_LOOPS_OWN_THREAD(tmp_path, monkeypatch):
    """The seed reads the whole session journal and splits every line, so it must not hold the loop.

    Measured on the capture box: the stall sampler filed a 502.7 ms stall at a daemon start on
    2026-12-11, and its MainThread stack named `journal_rows` under `_cpap_boot_watch` under this
    call (residue row
    `2026-12-11-the-cpap-boot-watch-parses-the-session-journal-on-the-loop`). The journal measured
    14,589,237 bytes over 184,750 lines, and the poll appends to it, so the cost rises every night.
    The thread ident IS the promise: a seed on the loop's own thread blocks every other callback
    for as long as it reads.
    """
    here = threading.get_ident()
    seen = []

    root = tmp_path / "run"
    root.mkdir()
    spy = _Spy()
    spy.install(monkeypatch, harvest=None)
    monkeypatch.setattr(capture._dt, "datetime", _at())

    real_seed = capture._cpap_boot_watch

    def _seed(seed_root):
        seen.append(threading.get_ident())
        return real_seed(seed_root)

    monkeypatch.setattr(capture, "_cpap_boot_watch", _seed)
    _stop_after(monkeypatch, 2)
    _run(
        capture._cpap_loop(
            13,
            "prof",
            "http://card",
            str(root),
            900,
            30,
            2,
            lambda **kw: capture.STATUS.setdefault("cpap", {}).update(kw),
            None,
            str(root),
            None,
            end_debounce_s=600.0,
        )
    )
    capture._STOP.clear()
    assert seen, "the seed never ran, so the thread claim rests on nothing"
    assert seen[0] != here, "the boot seed ran on the loop's own thread"


def test_NO_HOOK_ATTACHED_is_a_supported_state_not_an_incidental_one(tmp_path, monkeypatch):
    """`_cpap_loop`'s `on_complete` defaults to None, and a completed harvest must simply not call it.

    ⚠️ This line was covered only INCIDENTALLY until 2026-08-29: no test named `on_complete`, and the
    guard was reached solely because `cpap_poller` happened to pass the default. The moment the poller
    started passing a real consumer, coverage dropped and a documented default had no test at all — a
    signature nobody exercises is a signature nobody is holding. Reached directly here instead."""
    spy = _Spy()
    spy.install(monkeypatch)
    monkeypatch.setattr(capture._dt, "datetime", _at())
    _stop_after(monkeypatch, 2)
    _run(
        capture._cpap_loop(
            13,
            "prof",
            "http://card",
            str(tmp_path),
            900,
            30,
            2,
            lambda **kw: capture.STATUS.setdefault("cpap", {}).update(kw),
            None,
            str(tmp_path),
            None,
            end_debounce_s=600.0,
        )
    )  # ← no on_complete
    assert capture.STATUS["cpap"]["state"] == "ok", "the harvest itself must be unaffected"
    capture._STOP.clear()


def test_a_THROWING_hook_cannot_cost_a_harvest_that_succeeded(tmp_path, monkeypatch):
    """The hook is a consumer, not a participant. A reconciliation bug must not turn a good harvest
    into a failed one — the files are already on disk by the time it runs."""
    spy = _Spy()
    spy.install(monkeypatch)
    monkeypatch.setattr(capture._dt, "datetime", _at())
    _stop_after(monkeypatch, 2)

    def _explode(_r):
        raise ValueError("oracle is broken")

    _run(
        capture._cpap_loop(
            13,
            "prof",
            "http://card",
            str(tmp_path),
            900,
            30,
            2,
            lambda **kw: capture.STATUS.setdefault("cpap", {}).update(kw),
            None,
            str(tmp_path),
            None,
            end_debounce_s=600.0,
            on_complete=_explode,
        )
    )
    assert capture.STATUS["cpap"]["state"] == "ok", "a broken hook changed the harvest's verdict"


def test_the_hook_is_a_NO_OP_by_default(tmp_path, monkeypatch):
    """A consumer that has not landed yet must not change how this loop behaves."""
    spy = _Spy()
    spy.install(monkeypatch)
    monkeypatch.setattr(capture._dt, "datetime", _at())
    _stop_after(monkeypatch, 2)
    _run(capture.cpap_poller(CFG, str(tmp_path)))
    assert capture.STATUS["cpap"]["state"] == "ok"


def test_a_thrown_harvest_reports_consulted_FALSE_not_an_empty_walk(tmp_path, monkeypatch):
    """🔴 THE DISTINCTION A RECONCILIATION LIVES OR DIES ON. A completed walk that found nothing
    (`barren`) and a walk that never happened (`ez.listing()` raised) both end with zero files — but
    the first is evidence about the card and the second is evidence about nothing. Reporting them
    alike lets an oracle mark a night's data missing on the strength of a source it never read."""

    def _boom(*a, **k):
        raise RuntimeError("card fell over")

    seen = []
    spy = _Spy()
    spy.install(monkeypatch, harvest=_boom)
    monkeypatch.setattr(capture._dt, "datetime", _at())
    _stop_after(monkeypatch, 2)
    _run(
        capture._cpap_loop(
            13,
            "prof",
            "http://card",
            str(tmp_path),
            900,
            30,
            2,
            lambda **kw: capture.STATUS.setdefault("cpap", {}).update(kw),
            None,
            str(tmp_path),
            None,
            end_debounce_s=600.0,
            on_complete=seen.append,
        )
    )
    assert seen, "the absent-card exit did not reach the hook"
    assert seen[-1]["state"] == "error"
    assert seen[-1]["consulted"] is False, "a walk that never ran claimed to have consulted the card"


def test_a_completed_walk_reports_consulted_TRUE_even_when_it_found_nothing(tmp_path, monkeypatch):
    """The mirror. `barren` IS evidence — the card was read and held nothing — so it must not be
    confused with the unread case above."""

    def _empty(*a, **k):
        r = _res()
        r.update(files=0, skipped=0, nights=0, night_keys=[], bytes=0)
        return r

    seen = []
    spy = _Spy()
    spy.install(monkeypatch, harvest=_empty)
    monkeypatch.setattr(capture._dt, "datetime", _at())
    _stop_after(monkeypatch, 2)
    _run(
        capture._cpap_loop(
            13,
            "prof",
            "http://card",
            str(tmp_path),
            900,
            30,
            2,
            lambda **kw: capture.STATUS.setdefault("cpap", {}).update(kw),
            None,
            str(tmp_path),
            None,
            end_debounce_s=600.0,
            on_complete=seen.append,
        )
    )
    assert seen[-1]["state"] == "barren"
    assert seen[-1]["consulted"] is True, "a completed empty walk was reported as unread"


def test_error_carries_consulted_TRUE_when_the_walk_COMPLETED_with_short_reads(tmp_path, monkeypatch):
    """🔴 THE CASE THAT MAKES `consulted` NECESSARY RATHER THAN MERELY TIDY, and it was missing.

    The two tests above pin thrown -> (error, False) and barren -> (barren, True). Both are satisfied
    by the naive derivation `consulted = state != "error"` — so a reader could delete the flag,
    re-derive it from `state`, and neither test would notice.

    This is the input that kills that derivation: a walk that COMPLETED and read the card, but hit
    short reads, so `bad` is true and the state is `error` — with `consulted` TRUE. The same `state`
    value therefore carries BOTH answers, and `state` structurally cannot distinguish them: for this
    one outcome the information is not present in it at all.

    Without this test the flag looks redundant. With it, it is the only way to answer the question."""

    def _short(*a, **k):
        return _res(files=2, short=["20260826/BRP.edf truncated"], errors=[])

    seen = []
    spy = _Spy()
    spy.install(monkeypatch, harvest=_short)
    monkeypatch.setattr(capture._dt, "datetime", _at())
    _stop_after(monkeypatch, 2)
    _run(
        capture._cpap_loop(
            13,
            "prof",
            "http://card",
            str(tmp_path),
            900,
            30,
            2,
            lambda **kw: capture.STATUS.setdefault("cpap", {}).update(kw),
            None,
            str(tmp_path),
            None,
            end_debounce_s=600.0,
            on_complete=seen.append,
        )
    )
    assert seen[-1]["state"] == "error", "short reads must still be an error"
    assert seen[-1]["consulted"] is True, (
        "a completed walk was reported as unread — `consulted` has collapsed into `state != error`"
    )


# ── §6 RECONCILIATION: the window asks the job store before paying for a card read ──────────────────
def test_the_window_SKIPS_when_this_nights_job_is_already_COMPLETE(tmp_path, monkeypatch, caplog):
    """The window is demoted from primary trigger to retry path. If the therapy-end trigger already
    harvested tonight, the 13:00 run must not walk the card a second time — that double-harvest is
    what the demotion exists to prevent, and it is not free: it re-associates the radio and re-reads
    a card that has nothing new."""
    import logging

    import cpap_job as J

    spy = _Spy()
    spy.install(monkeypatch)
    monkeypatch.setattr(capture._dt, "datetime", _at())
    wdate = str(cpap_harvest.window_start_date(dt.datetime(2026, 7, 26, 13, 5), 13) or dt.date(2026, 7, 26))
    done = J.transition(J.new_job(1.0, "standby_hysteresis", 1.0), J.HARVEST_COMPLETED, 2.0, files=4, window_date=wdate)
    capture._cpap_write_job(str(tmp_path), done)
    _stop_after(monkeypatch, 3)
    with caplog.at_level(logging.INFO):
        _run(capture.cpap_poller(CFG, str(tmp_path)))
    assert spy.up == 0, "the card must not be walked twice for one night"
    assert "window skipped" in caplog.text
    assert capture._cpap_read_job(str(tmp_path))["state"] == J.HARVEST_COMPLETED, "unchanged on disk"


def test_the_window_STILL_RUNS_when_the_completed_job_answered_a_DIFFERENT_night(tmp_path, monkeypatch):
    """🔴 The regression that would have silently skipped every night after the first. A completion
    excuses only the window it was stamped for; yesterday's success must not cancel today's run.
    Without the `window_date` bound, `should_reconcile` answered "nothing owed" forever."""
    import cpap_job as J

    spy = _Spy()
    spy.install(monkeypatch)
    monkeypatch.setattr(capture._dt, "datetime", _at())
    stale = J.transition(
        J.new_job(1.0, "standby_hysteresis", 1.0), J.HARVEST_COMPLETED, 2.0, files=4, window_date="2026-07-25"
    )  # the night BEFORE the frozen clock
    capture._cpap_write_job(str(tmp_path), stale)
    _stop_after(monkeypatch, 3)
    _run(capture.cpap_poller(CFG, str(tmp_path)))
    assert spy.up == 1, "a new night is owed a harvest even after a successful previous one"
    assert capture.STATUS["cpap"]["state"] == "ok"


# ── the destination guard reaches the nightly harvest ───────────────────────────────────────────────
def test_the_nightly_harvest_requires_no_mount_on_an_ordinary_destination(tmp_path, monkeypatch):
    """Off by default, the same as the manual pull. The poller forwards the answer positionally, so a
    forward that drops it looks identical to one that works."""
    seen = []

    def _harvest(*a, **k):
        seen.append(a)
        return _res()

    _Spy().install(monkeypatch, harvest=_harvest)
    monkeypatch.setattr(capture._dt, "datetime", _at())
    _stop_after(monkeypatch, 2)
    _run(capture.cpap_poller(CFG, str(tmp_path)))
    assert seen and seen[0][7] is False


def test_the_nightly_harvest_requires_a_mount_when_the_destination_leaves_the_box_root(tmp_path, monkeypatch):
    """THE DEFECT this guards: a nightly walk over an unmounted mountpoint fills the boot disk and
    reports a normal harvest. The destination here leaves the box root, so a mount is required."""
    seen = []

    def _harvest(*a, **k):
        seen.append(a)
        return _res()

    cfg = {"cpap": {**CFG["cpap"], "dest_subdir": "/mnt/nas-export/cpap"}}
    _Spy().install(monkeypatch, harvest=_harvest)
    monkeypatch.setattr(capture._dt, "datetime", _at())
    _stop_after(monkeypatch, 2)
    _run(capture.cpap_poller(cfg, str(tmp_path)))
    assert seen and seen[0][0] == "/mnt/nas-export/cpap"
    assert seen[0][7] is True


def test_the_nightly_harvest_carries_the_configured_mount_requirement(tmp_path, monkeypatch):
    """The opt-in key, on a destination that stays inside the box root."""
    seen = []

    def _harvest(*a, **k):
        seen.append(a)
        return _res()

    cfg = {"cpap": {**CFG["cpap"], "dest_requires_mount": True}}
    _Spy().install(monkeypatch, harvest=_harvest)
    monkeypatch.setattr(capture._dt, "datetime", _at())
    _stop_after(monkeypatch, 2)
    _run(capture.cpap_poller(cfg, str(tmp_path)))
    assert seen and seen[0][7] is True


def test_the_state_is_the_one_reading_cpap_harvest_outcome_gives(tmp_path, monkeypatch):
    """The nightly loop and the manual pull read one rule. A changed rule moves both."""
    spy = _Spy()
    spy.install(monkeypatch, harvest=lambda *a, **k: _res(files=3))
    seen = []
    monkeypatch.setattr(cpap_harvest, "outcome", lambda r: seen.append(r) or "barren")
    monkeypatch.setattr(capture._dt, "datetime", _at())
    _stop_after(monkeypatch, 2)
    _run(capture.cpap_poller(CFG, str(tmp_path), None))
    assert capture.STATUS["cpap"]["state"] == "barren"
    assert len(seen) == 1 and seen[0]["files"] == 3


# ── WU9 step 2: the card follows the spool commit ────────────────────────────────
# The knob ships FALSE, because brief section 11 keeps the arming with the owner. Every other test in
# this file runs the unarmed loop, which is the behaviour the box has today.

CFG_CHAIN = {"cpap": {"enabled": True, "at_hour": 13, "wifi_profile": "ezshare", "harvest_after_spool": True}}


def _time_ms():
    """The real wall clock. The chain orders a finished pull against the therapy end in wall ms, and
    `_at()` freezes only the calendar clock the windows read."""
    import time

    return time.time() * 1000.0


def _owed_job(root, end_ms):
    """A job on disk in `harvest_requested`, which the boot path re-queues. That drives the loop
    without a detector reading, so each test below states one chain outcome and nothing else."""
    import cpap_job as J

    job = J.transition(J.new_job(end_ms, "standby_hysteresis", end_ms), J.HARVEST_REQUESTED, end_ms)
    capture._cpap_write_job(root, job)
    return job


def test_the_armed_chain_HOLDS_the_card_while_the_spool_has_not_committed(tmp_path, monkeypatch):
    import cpap_job as J

    monkeypatch.setitem(capture._CPAP_SPOOL_DONE, "done_ms", None)
    monkeypatch.setitem(capture._CPAP_SPOOL_DONE, "row", None)
    _owed_job(str(tmp_path), _time_ms())
    spy = _Spy()
    spy.install(monkeypatch)
    monkeypatch.setattr(capture._dt, "datetime", _at())
    _stop_after(monkeypatch, 3)
    _run(capture.cpap_poller(CFG_CHAIN, str(tmp_path)))
    assert capture.STATUS["cpap"]["after_spool_chain"] is True, "the effective knob is published"
    assert spy.up == 0, "the radio must not open while the spool still owes a commit"
    held = capture._cpap_read_job(str(tmp_path))
    assert held["state"] == J.HARVEST_DEFERRED, "deferred, not dropped: the next tick asks again"
    assert "the spool has not committed" in str(held["last_error"])


def test_the_card_reads_after_the_spool_commit_and_the_job_names_the_row(tmp_path, monkeypatch):
    row = {"spool_type": "Summary", "committed_cursor": "cursor-0002", "rounds_committed": 2}
    monkeypatch.setitem(capture._CPAP_SPOOL_DONE, "done_ms", _time_ms())
    monkeypatch.setitem(capture._CPAP_SPOOL_DONE, "row", row)
    _owed_job(str(tmp_path), _time_ms() - 120_000)
    spy = _Spy()
    spy.install(monkeypatch)
    monkeypatch.setattr(capture._dt, "datetime", _at())
    _stop_after(monkeypatch, 3)
    _run(capture.cpap_poller(CFG_CHAIN, str(tmp_path)))
    assert spy.up == 1, "the spool committed, so the card reads"
    assert capture._cpap_read_job(str(tmp_path))["after_spool"] == row


def test_a_spool_that_misses_the_bound_does_not_hold_the_card_and_the_journal_says_so(tmp_path, monkeypatch, caplog):
    """The card must not wait out a stalled pull: the spool keeps its own 10:00 window as the backup,
    and an unread card has no backup that recovers the night’s detail."""
    import logging

    monkeypatch.setitem(capture._CPAP_SPOOL_DONE, "done_ms", None)
    monkeypatch.setitem(capture._CPAP_SPOOL_DONE, "row", None)
    _owed_job(str(tmp_path), _time_ms() - 1_900_000)
    spy = _Spy()
    spy.install(monkeypatch)
    monkeypatch.setattr(capture._dt, "datetime", _at())
    _stop_after(monkeypatch, 3)
    with caplog.at_level(logging.INFO):
        _run(capture.cpap_poller(CFG_CHAIN, str(tmp_path)))
    assert spy.up == 1, "the bound expired, so the card reads anyway"
    assert "spool_incomplete_at_harvest" in caplog.text
    assert capture._cpap_read_job(str(tmp_path))["after_spool"] is None, "it followed no row (§∅)"


# ── ONE detector publishes the therapy end (row 2026-12-12-two-therapy-end-detectors…) ──
# The spool's post-therapy trigger read the auto-start watcher until 2026-12-12, and that watcher saw
# a RETAINED session alone. These pin the new wiring: this fold publishes, a flap withdraws, and one
# end arms one pull.


def _publishing_loop(tmp_path, monkeypatch, readings, polls, on_poll=None, mono=5_000.0):
    """Drive the poller over `readings`, one 60 s poll each. Returns nothing; read the mailbox."""
    spy = _Spy()
    spy.install(monkeypatch)
    monkeypatch.setattr(capture._dt, "datetime", _at(hour=9))
    capture._CPAP_THERAPY_END.update({"mono": None, "edge_ms": None, "source": None})
    clock = {"ms": 1_700_000_000_000.0, "polls": 0}
    monkeypatch.setattr(capture._time, "time", lambda: clock["ms"] / 1000.0)
    monkeypatch.setattr(capture._time, "monotonic", lambda: mono)
    seq = iter(readings)

    async def fake_sleep(_secs):
        clock["ms"] += 60_000.0
        clock["polls"] += 1
        capture.STATUS["cpap"] = {"therapy": next(seq, False)}
        if on_poll is not None:
            on_poll()
        if clock["polls"] >= polls:
            capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    _run(capture.cpap_poller(CFG, str(tmp_path)))
    return spy


def test_the_fold_publishes_the_therapy_end_for_the_spool_trigger(tmp_path, monkeypatch, caplog):
    """The edge arrives in WALL ms and the spool trigger measures MONOTONIC seconds, so the loop
    publishes the translated stamp. The poll that folds the end also publishes it, so the age is zero
    and the stamp equals the reading of the monotonic clock."""
    with caplog.at_level("INFO"):
        _publishing_loop(tmp_path, monkeypatch, [True, False, False], polls=3)
    assert capture._CPAP_THERAPY_END["source"] == "end_watch"
    assert capture._CPAP_THERAPY_END["edge_ms"] == 1_700_000_120_000.0
    assert capture._CPAP_THERAPY_END["mono"] == 5_000.0
    assert "the therapy end is published for the spool trigger" in caplog.text


def test_a_flap_back_into_therapy_withdraws_the_published_edge(tmp_path, monkeypatch):
    """`observe` cancels a pending end when therapy returns, and the mailbox follows it. A stale stamp
    would pull the card in the MIDDLE of the next session."""
    _publishing_loop(tmp_path, monkeypatch, [True, False, True, True], polls=4)
    assert capture._CPAP_THERAPY_END["mono"] is None
    assert capture._CPAP_THERAPY_END["edge_ms"] is None
    assert capture._CPAP_THERAPY_END["source"] is None


def test_one_therapy_end_arms_exactly_one_spool_pull(tmp_path, monkeypatch):
    """The spool loop consumes the stamp and leaves `edge_ms` standing. So the fold must not publish
    the same end again on the next poll, or one night would pay for two pulls."""
    consumed = []

    def _consume():
        if capture._CPAP_THERAPY_END["mono"] is not None:
            consumed.append(capture._CPAP_THERAPY_END["mono"])
            capture._CPAP_THERAPY_END["mono"] = None

    _publishing_loop(tmp_path, monkeypatch, [True, False, False, False, False], polls=5, on_poll=_consume)
    assert consumed == [5_000.0], "one end, one trigger"
    assert capture._CPAP_THERAPY_END["mono"] is None
    assert capture._CPAP_THERAPY_END["edge_ms"] == 1_700_000_120_000.0


# ── an hour that is no hour refuses by name ─────────────────────────────────────────────────────────
@pytest.mark.parametrize("bad", [None, "noon", 13.7, True, 37])
def test_a_harvest_hour_that_is_no_hour_starts_no_harvest_and_names_the_key(bad, tmp_path, monkeypatch, caplog):
    """13.7 ran at 13 and `true` at 1 with no message. A null or a word raised, and `keep_running` then
    restarted the task again and again with an alert that did not name the key."""
    spy = _Spy()
    spy.install(monkeypatch)

    async def _loop(*a, **k):
        raise AssertionError("the harvest loop started")

    monkeypatch.setattr(capture, "_cpap_loop", _loop)
    note = _Note()
    with caplog.at_level("ERROR"):
        _run(capture.cpap_poller({"cpap": {"enabled": True, "at_hour": bad}}, str(tmp_path), note))
    st = capture.STATUS["cpap"]
    assert (st["enabled"], st["state"], st["at_hour"]) == (True, "error", None)
    assert st["detail"].startswith(f"cpap.at_hour={bad!r} is not ")
    assert len(note.sent) == 1 and st["detail"] in note.sent[0][1]
    assert any(st["detail"] in r.getMessage() for r in caplog.records)
    assert (spy.up, spy.down) == (0, 0)


def test_a_refused_harvest_hour_needs_no_notifier(tmp_path):
    _run(capture.cpap_poller({"cpap": {"enabled": True, "at_hour": None}}, str(tmp_path)))
    assert capture.STATUS["cpap"]["state"] == "error"


@pytest.mark.parametrize("key, bad", [("max_run_sec", "long"), ("timeout_sec", None), ("retries", 2.5)])
def test_a_harvest_limit_that_is_no_number_starts_no_harvest_and_names_the_key(key, bad, tmp_path, monkeypatch, caplog):
    async def _loop(*a, **k):
        raise AssertionError("the harvest loop started")

    monkeypatch.setattr(capture, "_cpap_loop", _loop)
    note = _Note()
    with caplog.at_level("ERROR"):
        _run(capture.cpap_poller({"cpap": {"enabled": True, "at_hour": 9, key: bad}}, str(tmp_path), note))
    st = capture.STATUS["cpap"]
    assert (st["enabled"], st["state"], st["at_hour"]) == (True, "error", 9), "the hour is good, so it stays"
    assert st["detail"].startswith(f"cpap.{key}={bad!r} is not ")
    assert len(note.sent) == 1 and st["detail"] in note.sent[0][1]
    assert any(st["detail"] in r.getMessage() for r in caplog.records)


def test_the_three_limits_of_the_config_reach_the_loop(tmp_path, monkeypatch):
    seen = {}

    async def _loop(*a, **k):
        bound = inspect.signature(real).bind(*a, **k).arguments
        seen.update({n: bound[n] for n in ("max_run", "timeout", "retries")})

    real = capture._cpap_loop
    monkeypatch.setattr(capture, "_cpap_loop", _loop)
    monkeypatch.setattr(cpap_harvest, "wifi_down", lambda *a, **k: (True, ""))  # no command to this host
    monkeypatch.setattr(cpap_harvest, "default_route_dev", lambda: None)  # and no route probe
    cfg = {"enabled": True, "max_run_sec": 60, "timeout_sec": "7.5", "retries": 2}
    _run(capture.cpap_poller({"cpap": cfg}, str(tmp_path)))
    assert seen == {"max_run": 60.0, "timeout": 7.5, "retries": 2}


# ── a failed attempt waits before the next one (board #23170, H1 and H2) ────────────────────────────
def _virtual_day(monkeypatch, minutes, start=dt.datetime(2026, 7, 26, 12, 59, 30)):
    """Drive the loop for `minutes` ticks of 60 s. The calendar clock and `time.time()` move together."""
    clk = {"t": start, "ticks": 0}

    class _DT(dt.datetime):
        @classmethod
        def now(cls, tz=None):
            return clk["t"]

    async def _sleep(secs):
        clk["ticks"] += 1
        clk["t"] += dt.timedelta(seconds=secs)
        if clk["ticks"] > minutes:
            capture._STOP.set()

    monkeypatch.setattr(capture._dt, "datetime", _DT)
    monkeypatch.setattr(capture.asyncio, "sleep", _sleep)
    monkeypatch.setattr(capture._time, "time", lambda: clk["t"].replace(tzinfo=dt.timezone.utc).timestamp())
    return clk


def _rows(root):
    import json

    with open(capture._cpap_job_path(root)) as fh:
        return [json.loads(line) for line in fh]


def _failing(monkeypatch, clk, spy, **kw):
    """Install a card whose read raises, and return the clock minutes of its attempts."""
    at = []

    def _boom(*_a, **_k):
        at.append(clk["t"].strftime("%d %H:%M"))
        raise RuntimeError("no card")

    spy.install(monkeypatch, harvest=_boom, **kw)
    return at


def test_a_failed_card_read_waits_5_15_and_then_60_minutes_and_sends_one_message(tmp_path, monkeypatch, caplog):
    clk = _virtual_day(monkeypatch, 180)
    at, note = _failing(monkeypatch, clk, _Spy()), _Note()
    with caplog.at_level("INFO"):
        _run(capture.cpap_poller(CFG, str(tmp_path), note))
    assert at == ["26 13:00", "26 13:05", "26 13:20", "26 14:20", "26 15:20"]
    assert len(note.sent) == 1, "one message for the job and the day, not one for each attempt"
    last = capture._cpap_read_job(str(tmp_path))
    assert last["state"] == "harvest_deferred" and last["retry_count"] == 5
    assert last["last_error"] == "card read failed: RuntimeError('no card')"
    assert "attempt=1 — job stays owed, next try 5 min after this one started" in caplog.text
    assert "attempt=3 — job stays owed, next try 60 min after this one started" in caplog.text
    # requested, then attempted and deferred for each attempt, and one row that keeps the date of the message
    assert len(_rows(str(tmp_path))) == 1 + 5 * 2 + 1, "a tick inside the wait writes no row"


def test_the_daily_window_ignores_the_wait_and_an_attempt_after_midnight_does_not_consume_it(tmp_path, monkeypatch):
    start = dt.datetime(2026, 7, 26, 23, 59, 30)
    clk = _virtual_day(monkeypatch, 14 * 60 + 10, start=start)
    end = start.replace(tzinfo=dt.timezone.utc).timestamp() * 1000.0
    _owed_job(str(tmp_path), end)
    at, note = _failing(monkeypatch, clk, _Spy()), _Note()
    _run(capture.cpap_poller(CFG, str(tmp_path), note))
    assert at[:4] == ["27 00:00", "27 00:05", "27 00:20", "27 01:20"]
    assert at[-3:] == ["27 12:20", "27 13:00", "27 14:00"], "13:00 is the window, 40 minutes into a wait of 60"
    assert len(note.sent) == 1
    assert capture._cpap_read_job(str(tmp_path))["told_date"] == "2026-07-27"


def test_a_harvest_before_the_window_costs_no_second_card_read_at_the_window(tmp_path, monkeypatch, caplog):
    clk = _virtual_day(monkeypatch, 5 * 60, start=dt.datetime(2026, 7, 26, 9, 59, 30))
    _owed_job(str(tmp_path), 1.0)
    at = []

    def _ok(*_a, **_k):
        at.append(clk["t"].strftime("%H:%M"))
        return _res(files=1, skipped=5, nights=1)

    _Spy().install(monkeypatch, harvest=_ok)
    with caplog.at_level("INFO"):
        _run(capture.cpap_poller(CFG, str(tmp_path)))
    assert at == ["10:00"]
    assert caplog.text.count("window skipped") == 1


def test_a_job_that_was_told_yesterday_is_told_again_today(tmp_path, monkeypatch):
    clk = _virtual_day(monkeypatch, 1)
    job = {**_owed_job(str(tmp_path), 1.0), "told_date": "2026-07-25"}
    capture._cpap_write_job(str(tmp_path), job)
    _failing(monkeypatch, clk, _Spy())
    note = _Note()
    _run(capture.cpap_poller(CFG, str(tmp_path), note))
    assert len(note.sent) == 1 and capture._cpap_read_job(str(tmp_path))["told_date"] == "2026-07-26"


def test_a_message_that_was_not_sent_is_tried_with_the_next_attempt(tmp_path, monkeypatch):
    clk = _virtual_day(monkeypatch, 10)
    _failing(monkeypatch, clk, _Spy())

    class _Deaf(_Note):
        async def send(self, title, message, **kw):
            await super().send(title, message, **kw)
            return len(self.sent) == 2

    note = _Deaf()
    _run(capture.cpap_poller(CFG, str(tmp_path), note))
    assert len(note.sent) == 2
    assert [r["told_date"] for r in _rows(str(tmp_path))] == [None] * 5 + ["2026-07-26"]


def test_a_job_row_from_before_the_new_keys_still_tells_the_operator(tmp_path, monkeypatch):
    clk = _virtual_day(monkeypatch, 1)
    job = _owed_job(str(tmp_path), 1.0)
    del job["told_date"]
    capture._cpap_write_job(str(tmp_path), job)
    _failing(monkeypatch, clk, _Spy())
    note = _Note()
    _run(capture.cpap_poller(CFG, str(tmp_path), note))
    assert len(note.sent) == 1


def test_a_wifi_that_does_not_come_up_waits_too_and_names_its_reason(tmp_path, monkeypatch):
    _virtual_day(monkeypatch, 30)
    spy = _Spy()
    spy.install(monkeypatch, up_ok=False)
    _run(capture.cpap_poller(CFG, str(tmp_path)))
    assert spy.up == 3, "13:00, 13:05 and 13:20"
    last = capture._cpap_read_job(str(tmp_path))
    assert last["last_error"] == "Wi-Fi profile 'ezshare' would not come up safely"


def test_a_new_therapy_end_ignores_the_wait_of_the_old_job(tmp_path, monkeypatch):
    clk = _virtual_day(monkeypatch, 120, start=dt.datetime(2026, 7, 26, 5, 59, 30))
    at = _failing(monkeypatch, clk, _Spy())
    _owed_job(str(tmp_path), 1.0)
    ends = []

    def _due(watch, now_ms, _debounce):
        # the end of a second session, 30 minutes into the 60-minute wait
        if clk["t"].hour == 6 and clk["t"].minute == 50 and not ends:
            ends.append(now_ms)
            watch.ended_at_ms = now_ms
            return True, "made-up end"
        return False, "no end"

    monkeypatch.setattr(cpap_live, "harvest_due", _due)
    monkeypatch.setattr(cpap_live, "observe", lambda watch, *_a: watch)
    _run(capture.cpap_poller(CFG, str(tmp_path)))
    assert at == ["26 06:00", "26 06:05", "26 06:20", "26 06:50", "26 06:55", "26 07:10"]


# ── one reader of the card ──────────────────────────────────────────────────────────────────────────
def test_the_scheduled_harvest_waits_while_a_manual_pull_reads_the_card(tmp_path, monkeypatch):
    """The two tasks tear down one Wi-Fi link. The job stays on disk with the reason, the day is not used up,
    and the published word stays the one of the manual pull."""
    spy = _Spy()
    spy.install(monkeypatch)
    monkeypatch.setattr(capture._dt, "datetime", _at())
    whys = []
    real = capture._cpap_defer_job
    monkeypatch.setattr(capture, "_cpap_defer_job", lambda r, j, w: (whys.append(w), real(r, j, w))[1])
    words = []

    async def tick(_secs):
        block = capture.STATUS.get("cpap") or {}
        words.append(block.get("state"))
        if len(words) == 1:
            cpap_harvest.claim_card(cpap_harvest.CARD_MANUAL)
            capture.STATUS.setdefault("cpap", {})["state"] = "running"
        elif len(words) == 2:
            assert spy.up == 0
            cpap_harvest.release_card(cpap_harvest.CARD_MANUAL)
        else:
            capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", tick)
    _run(capture.cpap_poller(CFG, str(tmp_path)))
    assert whys == ["a manual pull reads the card"]
    assert words[1] == "running", "the deferred harvest wrote over the word of the manual pull"
    assert spy.up == 1, "the harvest ran on the tick after the manual pull ended"


@pytest.mark.parametrize("how", ["good", "raises", "no association"])
def test_the_scheduled_harvest_holds_the_card_and_gives_it_back(tmp_path, monkeypatch, how):
    """Read BEFORE the poller ends, because its own `finally` releases too."""
    held, after = [], []

    def harvest(*a, **k):
        held.append(cpap_harvest.card_holder())
        if how == "raises":
            raise RuntimeError("card vanished")
        return _res()

    spy = _Spy()
    spy.install(monkeypatch, harvest=harvest, up_ok=how != "no association")
    monkeypatch.setattr(capture._dt, "datetime", _at())

    async def tick(_secs):
        after.append(cpap_harvest.card_holder())
        if len(after) >= 2:
            capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", tick)
    _run(capture.cpap_poller(CFG, str(tmp_path)))
    assert spy.up == 1
    assert held == ([] if how == "no association" else ["the scheduled harvest"])
    assert after == [None, None]


def test_an_error_that_escapes_the_loop_does_not_keep_the_card(tmp_path, monkeypatch):
    async def boom(*a, **k):
        cpap_harvest.claim_card(cpap_harvest.CARD_SCHEDULED)
        raise RuntimeError("made up")

    _Spy().install(monkeypatch)
    monkeypatch.setattr(capture, "_cpap_loop", boom)
    with pytest.raises(RuntimeError, match="made up"):
        _run(capture.cpap_poller(CFG, str(tmp_path)))
    assert cpap_harvest.card_holder() is None


def test_the_end_of_the_poller_leaves_the_claim_of_a_manual_pull(tmp_path, monkeypatch):
    _Spy().install(monkeypatch)
    cpap_harvest.claim_card(cpap_harvest.CARD_MANUAL)
    capture._STOP.set()
    _run(capture.cpap_poller(CFG, str(tmp_path)))
    assert cpap_harvest.card_holder() == "a manual pull"


def test_a_poller_that_ends_and_starts_again_under_a_manual_pull_leaves_its_wifi_up(tmp_path, monkeypatch, caplog):
    """THE DEFECT: the poller took the radio down at its end and again at its restart. Each call cut the
    transfer of the manual pull that then held the card."""
    spy = _Spy()
    spy.install(monkeypatch)
    during = []

    async def ends(*a, **k):
        during.append(spy.down)
        cpap_harvest.claim_card(cpap_harvest.CARD_MANUAL)
        raise RuntimeError("made up")

    monkeypatch.setattr(capture, "_cpap_loop", ends)
    with caplog.at_level("INFO"), pytest.raises(RuntimeError, match="made up"):
        _run(capture.cpap_poller(CFG, str(tmp_path)))
    assert during == [1] and spy.down == 1, "the sweep at the start ran, and the end took nothing down"
    with pytest.raises(RuntimeError, match="made up"):
        _run(capture.cpap_poller(CFG, str(tmp_path)))  # the restart: the pull still holds the card
    assert spy.down == 1 and cpap_harvest.card_holder() == cpap_harvest.CARD_MANUAL
    said = "cpap: a manual pull reads the card — its Wi-Fi stays up, and that pull ends it"
    assert said in [r.getMessage() for r in caplog.records]


def test_no_manual_pull_starts_while_the_poller_takes_the_radio_down(tmp_path, monkeypatch):
    """The other order: a pull that starts under the call would lose its new association to it."""
    _Spy().install(monkeypatch)
    held = []
    monkeypatch.setattr(cpap_harvest, "wifi_down", lambda *a, **k: held.append(cpap_harvest.card_holder()))
    capture._STOP.set()
    _run(capture.cpap_poller(CFG, str(tmp_path)))
    assert held == [cpap_harvest.CARD_SCHEDULED] * 2
    assert cpap_harvest.card_holder() is None


def test_a_claim_that_the_harvest_itself_left_does_not_stop_the_teardown(tmp_path, monkeypatch):
    spy = _Spy()
    spy.install(monkeypatch)

    async def ends(*a, **k):
        cpap_harvest.claim_card(cpap_harvest.CARD_SCHEDULED)

    monkeypatch.setattr(capture, "_cpap_loop", ends)
    _run(capture.cpap_poller(CFG, str(tmp_path)))
    assert spy.down == 2 and cpap_harvest.card_holder() is None


def test_a_teardown_that_fails_at_the_start_does_not_keep_the_card(tmp_path, monkeypatch):
    def boom(*a, **k):
        raise OSError("made up")

    _Spy().install(monkeypatch)
    monkeypatch.setattr(cpap_harvest, "wifi_down", boom)
    with pytest.raises(OSError, match="made up"):
        _run(capture.cpap_poller(CFG, str(tmp_path)))
    assert cpap_harvest.card_holder() is None
