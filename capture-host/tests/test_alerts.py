# tepna-capture — tests/test_alerts.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
import types
import sys
import asyncio

import pytest
from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

import alerts


def _run(coro):
    return asyncio.run(coro)


# ⚠️ BOTH of these assert that NO POST WAS ATTEMPTED, not merely that `send` returned False. The
# result alone cannot tell the two paths apart: `send` swallows every exception from the poster and
# returns False, so "returned early because disabled" and "tried to post and it failed" are the same
# False. Measured 2026-09-27 — with the outcome-only assertion, a mutant turning `not (enabled and
# url)` into `not (enabled or url)` let a DISABLED notifier reach the real `_http_post` and both tests
# still passed (and, in a sandbox, made a live network call whose failure was swallowed).
def test_notifier_disabled_without_a_url():
    tried = []

    async def never(url, payload):
        tried.append(url)
        return True

    n = alerts.Notifier(url=None, enabled=True, _post=never)
    assert n.enabled is False
    assert _run(n.send("t", "m")) is False  # disabled → never posts
    assert tried == [], "a notifier with no URL must not reach the poster at all"


def test_notifier_disabled_when_flag_off():
    tried = []

    async def never(url, payload):
        tried.append(url)
        return True

    n = alerts.Notifier(url="https://x", enabled=False, _post=never)
    assert n.enabled is False
    assert _run(n.send("t", "m")) is False
    assert tried == [], "a CONFIGURED but disabled notifier must not reach the poster either"


def test_notifier_sends_via_the_injected_poster():
    sent = []

    async def fake_post(url, payload):
        sent.append((url, payload))
        return True

    n = alerts.Notifier(url="https://hook", enabled=True, _post=fake_post)
    assert _run(n.send("Title", "Body")) is True
    assert sent == [("https://hook", {"title": "Title", "message": "Body"})]


def test_notifier_dedupes_within_the_window():
    calls = {"n": 0}

    async def fake_post(url, payload):
        calls["n"] += 1
        return True

    n = alerts.Notifier(url="https://hook", enabled=True, _post=fake_post)
    assert _run(n.send("t", "m", key="H10", dedupe_sec=60, now=100.0)) is True
    assert _run(n.send("t", "m", key="H10", dedupe_sec=60, now=130.0)) is False  # 30 s < 60 s → suppressed
    assert _run(n.send("t", "m", key="H10", dedupe_sec=60, now=200.0)) is True  # window elapsed → fires
    assert calls["n"] == 2


def _failing(how, until):
    """A poster that fails `until` times, then delivers, and the count of its calls."""
    calls = {"n": 0}

    async def post(url, payload):
        calls["n"] += 1
        if calls["n"] > until:
            return True
        if how == "raises":
            raise OSError("no route")
        return False

    return post, calls


@pytest.mark.parametrize("how", ["raises", "non-2xx"])
def test_an_alert_that_did_not_arrive_is_tried_again_before_its_window_ends(how):
    """The stamp stood before the post, so one failed post held each repeat for the whole window."""
    post, calls = _failing(how, until=2)
    n = alerts.Notifier(url="https://hook", enabled=True, _post=post)
    wait = alerts.FAILED_ALERT_RETRY_SEC

    def at(t):
        return _run(n.send("t", "m", key="H10", dedupe_sec=3600, now=t))

    assert at(100.0) is False and calls["n"] == 1
    assert at(100.0 + wait - 1) is False and calls["n"] == 1, "a dead webhook is not tried at each poll"
    assert at(100.0 + wait) is False and calls["n"] == 2
    second = 100.0 + 2 * wait
    assert at(second) is True and calls["n"] == 3
    assert at(second + wait) is False and calls["n"] == 3, "after a delivery the full window runs"
    assert at(second + 3600) is True
    assert (n.failed, n.suppressed) == (2, 2)


def test_a_failure_never_makes_a_short_window_longer():
    post, calls = _failing("raises", until=1)
    n = alerts.Notifier(url="https://hook", enabled=True, _post=post)
    assert _run(n.send("t", "m", key="H10", dedupe_sec=60, now=100.0)) is False
    assert _run(n.send("t", "m", key="H10", dedupe_sec=60, now=160.0)) is True


@pytest.mark.parametrize("during", ["reset", "newer"])
def test_a_failed_post_does_not_undo_what_happened_to_the_key_meanwhile(during):
    async def post(url, payload):
        if during == "reset":
            n.reset("H10")
        else:
            n._last["H10"] = 5000.0
        return False

    n = alerts.Notifier(url="https://hook", enabled=True, _post=post)
    assert _run(n.send("t", "m", key="H10", dedupe_sec=3600, now=100.0)) is False
    assert n._last == ({} if during == "reset" else {"H10": 5000.0})


def test_notifier_reset_reopens_the_dedupe_window():
    calls = {"n": 0}

    async def fake_post(url, payload):
        calls["n"] += 1
        return True

    n = alerts.Notifier(url="https://hook", enabled=True, _post=fake_post)
    _run(n.send("t", "m", key="H10", dedupe_sec=60, now=100.0))
    n.reset("H10")
    assert _run(n.send("t", "m", key="H10", dedupe_sec=60, now=110.0)) is True  # reset → immediate re-fire
    assert calls["n"] == 2


def test_notifier_swallows_a_poster_exception():
    async def boom(url, payload):
        raise RuntimeError("network down")

    n = alerts.Notifier(url="https://hook", enabled=True, _post=boom)
    assert _run(n.send("t", "m")) is False  # a webhook failure must never propagate


def test_offline_alert_due():
    assert alerts.offline_alert_due(None, 100.0, 300) is False  # connected → never due
    assert alerts.offline_alert_due(100.0, 200.0, 300) is False  # 100 s < 300 s
    assert alerts.offline_alert_due(100.0, 500.0, 300) is True  # 400 s ≥ 300 s


def _serve(handler):
    """Run a one-route aiohttp server and POST to it via the REAL _http_post, returning its verdict."""

    async def go():
        app = web.Application()
        app.router.add_post("/hook", handler)
        srv = TestServer(app)
        cl = TestClient(srv)
        await cl.start_server()
        try:
            url = str(cl.make_url("/hook"))
            return await alerts._http_post(url, {"title": "T", "message": "M"})
        finally:
            await cl.close()

    return _run(go())


def test_http_post_returns_true_on_2xx():
    got = {}

    async def handler(req):
        got["body"] = await req.json()
        return web.json_response({"ok": True})  # 200

    assert _serve(handler) is True
    assert got["body"] == {"title": "T", "message": "M"}


def test_http_post_returns_false_on_5xx():
    async def handler(req):
        return web.Response(status=503)

    assert _serve(handler) is False


def test_offline_alert_suppressed():
    """Known answers. Only an OPTIONAL device that never joined stays quiet.

    The real 2026-07-29 case: a COOSPO strap nobody was wearing made the box contradict itself six
    minutes apart — "optional backup device not present — keeping a quiet eye out", then "has been
    offline for ~5 min — capture is missing it" plus a webhook, on every service start."""
    assert alerts.offline_alert_suppressed(True, False) is True  # optional, never joined → quiet
    assert alerts.offline_alert_suppressed(True, True) is False  # optional but WAS contributing → alert
    assert alerts.offline_alert_suppressed(False, False) is False  # required and absent → the whole point
    assert alerts.offline_alert_suppressed(False, True) is False
    # `optional` arrives straight from YAML, so absent/None must read as "not optional" — a required
    # device silently demoted to quiet would be the worst possible way to get this wrong.
    assert alerts.offline_alert_suppressed(None, False) is False


# ── mutation-audit leads, 2026-08-02 (tools/mutate.py) ───────────────────────────────────────────────
# alerts.py measured 87/110 mutants killed at 100% statement+branch coverage. Two survivors were real
# gaps rather than untestable noise, and both are on the fail-safe side of the module — the side that
# decides whether a box with no webhook configured stays silent. Each test below kills one named mutant.


def test_a_notifier_constructed_without_a_flag_defaults_to_DISABLED():
    """Kills Notifier.__init__ `enabled: bool = False` → `True`.

    Every existing test passes `enabled=` explicitly, so nothing pinned the DEFAULT — and the default
    is what stands between "no webhook configured" (the shipped state, and the box's state until
    2026-08-01) and every install quietly attempting POSTs. A caller that forgets the kwarg must get
    silence, not traffic."""
    n = alerts.Notifier(url="https://hook")
    assert n.enabled is False, "the default must be OFF — opt in to sending, never opt out"
    assert _run(n.send("t", "m")) is False


def test_un_keyed_alerts_do_not_dedupe_against_each_other():
    """Kills Notifier.send `key is not None and dedupe_sec > 0` → `or`.

    With `or`, a `key=None` alert enters the dedupe block and stores itself under the None key — so the
    NEXT un-keyed alert, of an entirely different kind, is suppressed as a repeat of it. Two unrelated
    events collapse into one delivery. Dedupe is supposed to be opt-in per key; without a key there is
    nothing to dedupe against."""
    sent = []

    async def fake_post(url, payload):
        sent.append(payload["title"])
        return True

    n = alerts.Notifier(url="https://hook", enabled=True, _post=fake_post)
    assert _run(n.send("disk low", "m", dedupe_sec=300, now=1000.0)) is True
    assert _run(n.send("sensor offline", "m", dedupe_sec=300, now=1001.0)) is True
    assert sent == ["disk low", "sensor offline"], f"an un-keyed alert suppressed an unrelated one: {sent}"


# ── _http_post: the bound and the accepted status range ─────────────────────────────────────────────
# `Notifier._post` is injectable, so every existing test replaces it — which means the ONE function
# that actually talks to the network was never executed by anything. Its timeout and its status test
# were entirely unobserved.


def test_the_webhook_post_is_bounded_and_only_2xx_counts_as_delivered(monkeypatch):
    """Two separate things, both invisible from `send()`'s return value.

    THE BOUND. A webhook is an operator-supplied URL that may be a black hole; unbounded, the POST
    parks a task inside the capture daemon forever. It is set in TWO places — the ClientTimeout and the
    session that receives it — and dropping either leaves aiohttp's default (5 minutes, or none).

    THE RANGE. 2xx is delivered; 3xx is NOT. A redirect means the webhook moved, and reporting that as
    delivered latches the caller and tells the operator nothing was wrong — the same
    silently-lost-alert failure §C1 already had to fix once in the except arm below."""
    seen = {}

    class _Resp:
        def __init__(self, status):
            self.status = status

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

    class _Session:
        def __init__(self, timeout=None):
            seen["session_timeout"] = timeout

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

        def post(self, url, json=None, headers=None):
            seen["url"], seen["json"], seen["headers"] = url, json, headers
            return _Resp(seen["status"])

    class _Timeout:
        def __init__(self, total=None):
            seen["total"] = total

    fake = types.SimpleNamespace(ClientTimeout=_Timeout, ClientSession=_Session)
    monkeypatch.setitem(sys.modules, "aiohttp", fake)

    seen["status"] = 204
    assert _run(alerts._http_post("http://hook", {"title": "t", "message": "m"})) is True
    assert seen["total"] == 10, "the bound must be 10s — aiohttp's own default is minutes"
    assert seen["session_timeout"] is not None, "the timeout must reach the SESSION, not just be built"
    assert seen["url"] == "http://hook" and seen["json"] == {"title": "t", "message": "m"}

    for status, delivered in ((200, True), (299, True), (300, False), (301, False), (500, False)):
        seen["status"] = status
        assert _run(alerts._http_post("http://hook", {})) is delivered, f"{status} must read as delivered={delivered}"


def test_a_failed_delivery_is_logged_not_just_swallowed(caplog):
    """CAPTURE-HOST-DEEP-AUDIT §C1: the exception must not take down capture, but it must leave a
    record — a delivery that never happened was previously indistinguishable from one that did."""

    async def boom(url, payload):
        raise OSError("no route to host")

    n = alerts.Notifier(url="http://hook", enabled=True, _post=boom)
    with caplog.at_level("WARNING"):
        assert _run(n.send("disk full", "1 GB left")) is False
    joined = " ".join(r.getMessage() for r in caplog.records)
    assert "disk full" in joined, "the lost alert must be named"
    assert "no route to host" in joined, "and so must the reason it was lost"


def test_a_non_2xx_rejection_is_also_logged(caplog):
    async def rejected(url, payload):
        return False

    n = alerts.Notifier(url="http://hook", enabled=True, _post=rejected)
    with caplog.at_level("WARNING"):
        assert _run(n.send("strap off", "H10")) is False
    assert "strap off" in " ".join(r.getMessage() for r in caplog.records)


# ── delivery is RECORDED, not merely attempted ──────────────────────────────────────────────────────
# 32 alerts fired on the box in 24 h and the journal held exactly ONE delivery outcome in 48 h — a
# failure. Nothing said whether the other 32 landed, because success was silent and nothing was
# published. These pin the three states apart, because collapsing them is the whole defect.


def test_a_delivered_alert_is_recorded_with_a_timestamp():
    async def ok_post(url, payload):
        return True

    n = alerts.Notifier(url="https://hook", enabled=True, _post=ok_post)
    assert asyncio.run(n.send("t", "m")) is True
    st = n.stats()
    assert st["delivered"] == 1 and st["failed"] == 0
    assert st["last_ok"] is not None, "a delivery with no timestamp cannot be told from no delivery"
    assert st["last_error"] is None
    assert st["last_title"] == "t"


def test_ENABLED_BUT_NEVER_DELIVERED_is_its_own_state_not_healthy():
    """The state the box was actually in. `last_ok is None` with no error means the transport is
    UNPROVEN — rendering that as ok is how a dead webhook reads as a working one."""
    n = alerts.Notifier(url="https://hook", enabled=True, _post=None)
    st = n.stats()
    assert st["enabled"] is True and st["last_ok"] is None and st["last_error"] is None
    assert st["delivered"] == 0


def test_a_FAILED_send_records_why_and_does_not_look_delivered():
    async def boom(url, payload):
        raise TimeoutError()

    n = alerts.Notifier(url="https://hook", enabled=True, _post=boom)
    assert asyncio.run(n.send("t", "m")) is False
    st = n.stats()
    assert st["failed"] == 1 and st["delivered"] == 0 and st["last_ok"] is None
    assert "TimeoutError" in (st["last_error"] or ""), st


def test_a_NON_2XX_is_a_failure_not_a_silent_success():
    async def rejected(url, payload):
        return False

    n = alerts.Notifier(url="https://hook", enabled=True, _post=rejected)
    assert asyncio.run(n.send("t", "m")) is False
    assert n.stats()["failed"] == 1 and n.stats()["last_ok"] is None


def test_a_SUPPRESSED_alert_is_counted_and_never_counted_as_sent():
    """Dedupe returning a bare False was indistinguishable from a failed send. It is neither: nothing
    was attempted, and the operator was still not told."""
    calls = []

    async def ok_post(url, payload):
        calls.append(payload)
        return True

    n = alerts.Notifier(url="https://hook", enabled=True, _post=ok_post)
    assert asyncio.run(n.send("t", "m", key="k", dedupe_sec=60, now=100.0)) is True
    assert asyncio.run(n.send("t", "m", key="k", dedupe_sec=60, now=110.0)) is False
    st = n.stats()
    assert len(calls) == 1
    assert st["delivered"] == 1 and st["suppressed"] == 1 and st["failed"] == 0


def test_a_LATER_success_clears_the_error_so_the_card_recovers():
    """Otherwise one transient timeout paints FAILING for the rest of the daemon's life."""
    state = {"fail": True}

    async def flaky(url, payload):
        if state["fail"]:
            raise TimeoutError()
        return True

    n = alerts.Notifier(url="https://hook", enabled=True, _post=flaky)
    asyncio.run(n.send("t", "m"))
    assert n.stats()["last_error"] is not None
    state["fail"] = False
    asyncio.run(n.send("t", "m"))
    assert n.stats()["last_error"] is None and n.stats()["last_ok"] is not None


# ── ring_identity_mismatch — the audit §6.2 Mitigation C pure check ─────────────────────────────────
def test_identity_check_is_INERT_when_no_serial_is_configured():
    """Detection the operator opts into. Nothing configured ⇒ nothing to compare ⇒ never fires, whatever
    the peer said — including a peer that said nothing."""
    assert alerts.ring_identity_mismatch(None, "2592302100") is None
    assert alerts.ring_identity_mismatch("", "2592302100") is None
    assert alerts.ring_identity_mismatch("   ", "") is None
    assert alerts.ring_identity_mismatch(None, None) is None


def test_a_matching_wire_serial_is_silent_and_yaml_ints_count_as_a_match():
    """`serial: 2592302100` parses as an int in YAML; the ring answers a string. One ring, one verdict."""
    assert alerts.ring_identity_mismatch("2592302100", "2592302100") is None
    assert alerts.ring_identity_mismatch(2592302100, "2592302100") is None
    assert alerts.ring_identity_mismatch(" 2592302100 ", "2592302100") is None


def test_a_different_serial_names_both_sides():
    msg = alerts.ring_identity_mismatch("2592302100", "2592399999")
    assert msg is not None
    assert "2592399999" in msg and "2592302100" in msg, "the operator must see what answered AND what was expected"


def test_the_filename_id_is_NOT_the_wire_serial_and_the_check_says_so_by_mismatching():
    """The audit brief's first draft compared against `S8AW2100`, the BLE-name id. Configured that way, the
    real ring would read as an impostor every night — a false alarm that teaches the operator to ignore
    the alert. The docstring names the right field; this pins that the two strings really do differ."""
    assert alerts.ring_identity_mismatch("S8AW2100", "2592302100") is not None


def test_an_EMPTY_or_ABSENT_reply_against_a_configured_serial_is_a_mismatch():
    """A peer that answers the identity query with no identity is the impostor shape, not a pass."""
    for seen in ("", None, "   "):
        msg = alerts.ring_identity_mismatch("2592302100", seen)
        assert msg is not None, f"seen={seen!r} must not read as a match"
        assert "no serial at all" in msg


# ── ring_barren_connects — clause 2 of the same mitigation ──────────────────────────────────────────
def test_a_short_run_of_barren_connects_says_nothing():
    """One is a dropped link; two is a reconnect landing on a drop. Neither is a finding, and an alarm
    that fires on them is one an operator learns to ignore — which costs the alarms that matter."""
    assert alerts.ring_barren_connects(0) is None
    assert alerts.ring_barren_connects(1) is None
    assert alerts.ring_barren_connects(2) is None


def test_the_run_that_reaches_the_threshold_names_its_length_and_what_it_means():
    msg = alerts.ring_barren_connects(alerts.RING_BARREN_ALERT_N)
    assert msg is not None
    assert str(alerts.RING_BARREN_ALERT_N) in msg, "the operator is owed the count, not just the verdict"
    assert "delivered no frames" in msg
    longer = alerts.ring_barren_connects(9)
    assert longer is not None and "9" in longer


def test_the_threshold_is_a_parameter_not_a_literal_in_the_body():
    """The default is stated once, as RING_BARREN_ALERT_N, so a box that wants to be twitchier can be
    without a second copy of the number appearing anywhere."""
    assert alerts.ring_barren_connects(1, threshold=1) is not None
    assert alerts.ring_barren_connects(5, threshold=99) is None


def test_a_barren_run_during_a_known_storm_names_the_STORM_not_an_impostor():
    """The misattribution this branch exists to prevent. An O2Ring restart storm produces exactly the
    clause-2 shape — connect, identity, the ring restarts, no frames — so the alarm is a true positive
    either way; what must not happen is an operator sent after an impostor when a known storm is the
    cause. The firing is unchanged; only the sentence branches."""
    msg = alerts.ring_barren_connects(3, storm_age_s=420.0)
    assert msg is not None
    assert "restart storm tripped 7 min ago" in msg
    assert "not an impostor" in msg
    assert "reaches something that is not serving data" not in msg


def test_recent_restarts_short_of_a_storm_still_name_the_ring_first():
    """Below the storm threshold the ring can still be restarting — 3 restarts in the window is not a
    storm but is a better explanation than an impostor, and saying so costs nothing."""
    msg = alerts.ring_barren_connects(3, restarts_recent=3)
    assert msg is not None and "3 session restart(s) recently" in msg


def test_with_no_storm_and_no_restarts_the_wording_stays_neutral():
    """No storm in evidence ⇒ no exoneration invented. The text says what was observed and does not
    claim an impostor either — clause 1 is the field that can speak to identity, and only when the
    owner has configured a serial to compare against."""
    msg = alerts.ring_barren_connects(3)
    assert msg is not None and "this link reaches something that is not serving data" in msg
    assert "impostor" not in msg and "storm" not in msg


def test_the_storm_branch_does_not_change_WHETHER_it_fires():
    """Attribution, not suppression: a storm must never silence the alarm. Below threshold stays
    silent with a storm in evidence; at threshold fires with or without one."""
    assert alerts.ring_barren_connects(2, storm_age_s=10.0) is None
    assert alerts.ring_barren_connects(2, restarts_recent=99) is None
    assert alerts.ring_barren_connects(3, storm_age_s=10.0) is not None
    assert alerts.ring_barren_connects(3) is not None


# ── the ring's post-doff power-off is not an outage ─────────────────────────────────────────────────
def test_a_ring_that_powered_off_after_a_SUCCESSFUL_pull_is_expected_not_missing():
    """Measured 2026-09-07: the ring powered off on its own idle timer four minutes after a completed
    pull, and the box alerted "capture is missing it". It was missing nothing — the pull had already
    taken the night off the device."""
    assert alerts.powered_off_after_pull(1000.0, 1000.0 + 300) is True


def test_a_pull_BEFORE_the_stream_began_does_not_license_its_silence():
    """MEASURED on the capture box 2026-11-08: the Sense pull completed at 21:10 and its stream began at
    21:19. At about 04:16 the box sent "powered off after a completed pull" for a night that no pull had
    collected. A pull licenses only the silence of a stream it followed."""
    assert alerts.powered_off_after_pull(1000.0, 1300.0, stream_began_sec=1001.0) is False
    assert alerts.powered_off_after_pull(1000.0, 1300.0, stream_began_sec=1000.0) is True, "the same instant"
    assert alerts.powered_off_after_pull(1000.0, 1300.0, stream_began_sec=999.0) is True
    assert alerts.powered_off_after_pull(1000.0, 1300.0, stream_began_sec=None) is True, "no stream known"


def test_a_pull_that_never_SUCCEEDED_keeps_the_alert():
    """🔴 The licence is the COMPLETED pull, not the doff. A doff whose pull failed or ran partial
    leaves the night on the ring, so its silence is precisely the thing worth alerting about —
    suppressing on the doff alone would silence the one night that mattered."""
    assert alerts.powered_off_after_pull(None, 5000.0) is False


def test_the_expected_state_EXPIRES_so_a_flat_ring_still_alerts():
    """🔴 The second half, and it fails in the opposite direction. Without a bound, one quiet night
    would silence this device forever: a ring left in a bag or with a dead cell would read as "expected"
    indefinitely. A false alarm is noise; a false all-clear is the absence of the alarm."""
    t0 = 1000.0
    assert alerts.powered_off_after_pull(t0, t0 + alerts.RING_IDLE_EXPECT_MAX_S - 1) is True
    assert alerts.powered_off_after_pull(t0, t0 + alerts.RING_IDLE_EXPECT_MAX_S) is False
    assert alerts.powered_off_after_pull(t0, t0 + alerts.RING_IDLE_EXPECT_MAX_S + 3600) is False


def test_a_pull_stamped_in_the_FUTURE_is_not_expected():
    """A negative age is a clock that moved, not evidence of a recent pull. The predicate refuses it
    rather than treating an unusable stamp as a licence — same instinct as the §∅ rule one layer up."""
    assert alerts.powered_off_after_pull(2000.0, 1000.0) is False


def test_the_measured_window_is_PLANTED_not_asserted_in_prose():
    """The 121.9 s figure is the ring's own timer, measured over 244 sessions (n=23, sd 1.18) — and it
    is only a HARDWARE figure because every observation of it predates 2026-08-27, after which our own
    not-worn drop at ~48 s fires first and the ring's timer is never reached. Pinned so a later edit
    cannot quietly relax it into the 40-60 s band, which would be measuring ourselves."""
    assert 116.0 < alerts.RING_IDLE_TIMER_S < 124.0
    assert alerts.RING_IDLE_EXPECT_MAX_S > alerts.RING_IDLE_TIMER_S * 200, "expiry must outlast a night"


def test_notifier_appends_context_footer_when_configured():
    seen = {}

    async def fake_post(url, payload):
        seen.update(payload)
        return True

    n = alerts.Notifier(url="https://hook", enabled=True, _post=fake_post, context="Host: testbox")
    assert _run(n.send("Tepna: disk low", "Only 1 GB free.")) is True
    assert seen["message"] == "Only 1 GB free.\n\nHost: testbox"


def test_notifier_without_context_sends_message_byte_identical():
    seen = {}

    async def fake_post(url, payload):
        seen.update(payload)
        return True

    n = alerts.Notifier(url="https://hook", enabled=True, _post=fake_post)
    assert _run(n.send("Tepna: disk low", "Only 1 GB free.")) is True
    assert seen["message"] == "Only 1 GB free."


def test_on_charger_reads_the_charge_flag_only_while_linked():
    assert alerts.on_charger(True, True) is True
    assert alerts.on_charger(True, False) is False
    assert alerts.on_charger(True, None) is False
    # a disconnected device keeps its last flag, which can be stale
    assert alerts.on_charger(False, True) is False


def test_quiet_licence_has_no_timer_and_ends_when_a_night_begins():
    """Board #2972 removed the 8 h expiry; `tests/test_alert_why.py` holds the measurement."""
    assert alerts.quiet_licence_holds(None, None) is False
    assert alerts.quiet_licence_holds(0.0, None) is True
    assert alerts.quiet_licence_holds(0.0, alerts.RING_IDLE_EXPECT_MAX_S) is False


def test_quiet_state_round_trips_through_the_wall_clock():
    saved = alerts.quiet_state_to_save({"B": 1000.0, "A": 400.0}, {"A": 900.0}, 1060.0, 5_000_000.0)
    assert saved == {
        "pull_ok": {"A": 4_999_340.0, "B": 4_999_940.0},
        "ended": {"A": 4_999_840.0},
        "night_began": None,
        "spans": {},
    }
    # a restart: the monotonic clock starts again at 10.0, and 100 s of wall time passed
    pull_ok, ended = alerts.quiet_state_restored(saved, 10.0, 5_000_100.0)
    assert pull_ok == {"A": 10.0 - 760.0, "B": 10.0 - 160.0}
    assert ended == {"A": 10.0 - 260.0}


def test_quiet_state_restored_drops_what_it_cannot_trust():
    assert alerts.quiet_state_restored(None, 0.0, 100.0) == ({}, {})
    assert alerts.quiet_state_restored([1], 0.0, 100.0) == ({}, {})
    assert alerts.quiet_state_restored({"pull_ok": [1], "ended": "x"}, 0.0, 100.0) == ({}, {})
    # A bad pull_ok section does not hide a good ended section.
    assert alerts.quiet_state_restored({"pull_ok": [1], "ended": {"ring": 90.0}}, 0.0, 100.0) == (
        {},
        {"ring": -10.0},
    )
    wall = 1_000_000.0
    saved = {
        "pull_ok": {
            "bool": True,
            "text": "5",
            "future": wall + 1,
            "stale": wall - 8 * 3600,
            "edge": wall - (8 * 3600 - 1),
        },
        "ended": {"now": wall},
    }
    pull_ok, ended = alerts.quiet_state_restored(saved, 50.0, wall)
    assert pull_ok == {"edge": 50.0 - (8 * 3600 - 1)}
    assert ended == {"now": 50.0}


# ── `silence_owner` — the box's OWN reason a device is silent, NAMED ─────────────────────────────
#
# The defect it closes: `powered_off_after_pull` answers True for its whole 8 h window, so it says
# "expected" for the seconds while the NEXT stored pull holds the very same device's link. Measured on
# the box: 16 of 88 `powered off — idle timer` lines and 3 of 5 `night ended` deliveries landed inside
# an open pull, 1.1 s to 35.2 s in, against a 121.9 s timer.
def test_silence_owner_names_the_stored_pull_that_holds_this_device():
    """The offline slot is entered with the DEVICE'S OWN NAME, so the answer is per-device."""
    assert alerts.silence_owner("ring", offline_slot="ring") == "stored-pull"


def test_silence_owner_is_silent_about_a_pull_of_a_DIFFERENT_device():
    """The slot is global but its holder is named. Another device's pull explains nothing about this one,
    and answering True there would trade a false alarm for a false all-clear."""
    assert alerts.silence_owner("ring", offline_slot="H10") is None


def test_silence_owner_names_a_polar_offline_op_by_address():
    """`gate_state()` publishes `polar_paused` as ADDRESSES, not names, so the match is on the address.

    The WORD is the point: it read `charger-pull` until 2026-11-02, while `explained_silence` read
    `offline-op` off the same set and the same test (residue
    `2026-11-01-two-predicates-name-one-polar-pause-differently`)."""
    assert (
        alerts.silence_owner("H10", paused_addrs=["AA:BB:CC:DD:EE:01"], addr="AA:BB:CC:DD:EE:01")
        == alerts.POLAR_PAUSE_NAME
    )
    assert alerts.POLAR_PAUSE_NAME == "offline-op"


def test_silence_owner_is_silent_when_a_DIFFERENT_address_is_paused():
    assert alerts.silence_owner("H10", paused_addrs=["AA:BB:CC:DD:EE:01"], addr="AA:BB:CC:DD:EE:02") is None


def test_silence_owner_returns_None_when_the_box_holds_nothing():
    """Every gate free: the device's silence is the device's own, and the clauses below it must speak."""
    assert alerts.silence_owner("ring", offline_slot=None, paused_addrs=[], addr="AA:BB:CC:DD:EE:01") is None


def test_silence_owner_needs_an_address_before_it_reads_the_pause_set():
    """A device configured without an address cannot match a pause set, and `None in {...}` must not be
    the thing that decides it — an absent address is UNKNOWN, never a member."""
    assert alerts.silence_owner("H10", paused_addrs=["AA:BB:CC:DD:EE:01"], addr=None) is None


def test_silence_owner_does_not_match_a_nameless_device_against_a_free_slot():
    """A device with no name must not collide with a slot that is also falsy. The real poller skips a
    nameless device earlier, so this pins the predicate's own guard rather than the caller's."""
    assert alerts.silence_owner("", offline_slot="") is None


# ── `polar_pause_reason` — ONE pause, ONE name ───────────────────────────────────────────────────
#
# The defect it closes: two predicates applied one membership test to `gate_state()["polar_paused"]`
# and gave the result two different names, so one pause read as two subsystems. `_POLAR_PAUSED` is
# added to in one place only, inside `capture.polar_offline_op`, so the op is what owns the device.
def test_the_pause_reason_names_the_op_that_actually_holds_the_address():
    """The set's one writer is the offline op, and the journal has called it that all along."""
    assert alerts.polar_pause_reason("AA:BB:CC:DD:EE:01", ["AA:BB:CC:DD:EE:01"]) == "offline-op"


def test_the_pause_reason_is_silent_about_an_address_outside_the_set():
    assert alerts.polar_pause_reason("AA:BB:CC:DD:EE:02", ["AA:BB:CC:DD:EE:01"]) is None


def test_an_absent_address_is_unknown_rather_than_paused():
    """`None in {...}` must not be the thing that decides it — an unanswerable question is not a pause."""
    assert alerts.polar_pause_reason(None, ["AA:BB:CC:DD:EE:01"]) is None
    assert alerts.polar_pause_reason("", ["AA:BB:CC:DD:EE:01"]) is None


def test_an_absent_pause_set_is_unknown_rather_than_paused():
    """A caller that cannot read `gate_state()` knows nothing about pauses, which is not a clean bill."""
    assert alerts.polar_pause_reason("AA:BB:CC:DD:EE:01", None) is None


def test_both_predicates_give_one_pause_one_word():
    """THE ROW ITSELF: the same address in the same set, read through the two consumers that disagreed."""
    addr = "AA:BB:CC:DD:EE:01"
    assert alerts.explained_silence({"address": addr, "connected": True}, [addr]) == alerts.silence_owner(
        "H10", offline_slot=None, paused_addrs=[addr], addr=addr
    )
    assert alerts.explained_silence({"address": addr, "connected": True}, [addr]) == "offline-op"
