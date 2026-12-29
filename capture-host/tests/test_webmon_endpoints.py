# tepna-capture — tests/test_webmon_endpoints.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# The webmon endpoints not exercised by test_webmon_api.py: the index page, scan/bond/forget, the clock
# surface (get/set/sync/tz), timesync_all, the Polar recordings/pull path, the SSE keep-alive, and
# start(). Each stubs only the module boundary it crosses (bonding / clockcfg / polar_psftp), so no BLE
# or root privilege is touched. Driven with the same TestServer pattern as test_webmon_api.

import asyncio
import yaml

import bonding
import muse_athena
import telemetry
import webmon
from aiohttp.test_utils import TestClient, TestServer

from tests.test_webmon_api import H10, RING, _mk, _serve
from _srcscan import block_source, module_source, split_segment, until_anchor

# A COMPLETE enumeration, for a stub standing in for `polar_psftp.list_recordings_ex` in a test
# whose subject is not the walk. The four keys are that function's published shape.
_COMPLETE = {"truncated_dirs": [], "unreadable_dirs": [], "unlisted": 0, "complete": True}


import pytest


@pytest.fixture(autouse=True)
def _no_real_bluetoothctl(monkeypatch):
    """Every _polar_run calls bonding.ensure_bonded, which shells out to bluetoothctl (~23 s of real
    scan/pair). Stub it fast for the whole module — these are HTTP-surface tests, not bonding tests."""

    async def fake_bond(*a, **k):
        return True

    async def fake_sync(*a, **k):
        return {"ok": True}

    monkeypatch.setattr(webmon.bonding, "ensure_bonded", fake_bond)
    monkeypatch.setattr(webmon.clockcfg, "sync_now", fake_sync)  # host sync in timesync_all


def test_index_serves_the_monitor_page(tmp_path):
    app, *_ = _mk(tmp_path)

    async def go(c):
        r = await c.get("/")
        return r.status, await r.text()

    status, body = _serve(app, go)
    assert status == 200 and "Tepna Vigil" in body


def test_index_is_served_no_cache(tmp_path):
    """The monitor is the operator's window onto a LIVE capture, so a stale copy is a WRONG ANSWER about
    whether tonight is recording — not a cosmetic issue. Measured 2026-08-25: after a box reboot the
    owner's tab showed an EMPTY stream grid while 15 streams were live; the page's boot had died on a
    rejected first fetch, and a soft refresh did not reliably pick up the repaired script because
    Etag/Last-Modified alone let the browser reuse the cached HTML heuristically. Re-fetching ~190 KB
    over the LAN costs nothing that matters; being unable to trust the page costs the night."""
    app, *_ = _mk(tmp_path)

    async def go(c):
        r = await c.get("/")
        return r.status, r.headers.get("Cache-Control", "")

    status, cc = _serve(app, go)
    assert status == 200
    assert "no-cache" in cc, f"monitor.html must not be heuristically cached; got {cc!r}"


def test_scan_bond_forget(tmp_path, monkeypatch):
    async def fake_scan(*a, **k):
        return [bonding.Found("11:22:33:44:55:66", "Polar H10", rssi=-50, health=True)]

    async def fake_bond(*a, **k):
        return {"ok": True, "detail": "paired", "address": a[0]}

    async def fake_forget(*a, **k):
        return {"ok": True, "address": a[0]}

    monkeypatch.setattr(webmon.bonding, "scan", fake_scan)
    monkeypatch.setattr(webmon.bonding, "bond", fake_bond)
    monkeypatch.setattr(webmon.bonding, "forget", fake_forget)
    app, cfg, *_ = _mk(tmp_path)

    async def go(c):
        s = await (await c.post("/api/scan", json={})).json()
        b = await (await c.post("/api/bond", json={"address": "11:22:33:44:55:66"})).json()
        f = await (await c.post("/api/forget", json={"address": H10["address"]})).json()
        return s, b, f

    s, b, f = _serve(app, go)
    assert (s["found"] if isinstance(s, dict) else s)[0]["address"] == "11:22:33:44:55:66"
    assert b["ok"] is True and f["ok"] is True


def test_clock_endpoints(tmp_path, monkeypatch):
    async def status():
        return {"available": True, "synchronized": True, "timezone": "UTC"}

    async def set_ntp(servers, poll, sudo=True):
        return {"ok": True, "servers": servers}

    async def sync_now(sudo=True):
        return {"ok": True}

    async def set_tz(zone, sudo=True):
        return {"ok": True, "timezone": zone}

    for n, f in [("status", status), ("set_ntp", set_ntp), ("sync_now", sync_now), ("set_tz", set_tz)]:
        monkeypatch.setattr(webmon.clockcfg, n, f)
    app, *_ = _mk(tmp_path)

    async def go(c):
        g = await (await c.get("/api/clock")).json()
        n = await (await c.post("/api/clock", json={"servers": "pool.ntp.org", "poll_max_sec": 1024})).json()
        s = await (await c.post("/api/clock/sync", json={})).json()
        t = await (await c.post("/api/clock/tz", json={"timezone": "Europe/Prague"})).json()
        return g, n, s, t

    g, n, s, t = _serve(app, go)
    assert g["synchronized"] is True and n["ok"] and s["ok"] and t["timezone"] == "Europe/Prague"


def test_timesync_all_summarises_every_device(tmp_path, monkeypatch):
    async def sync_now(sudo=True):
        return {"ok": True}

    monkeypatch.setattr(webmon.clockcfg, "sync_now", sync_now)

    async def sync_time(addr):
        return {"ok": True, "address": addr}

    app, *_ = _mk(tmp_path, devices=[H10, RING], sync_time=sync_time)

    async def go(c):
        return await (await c.post("/api/timesync/all", json={})).json()

    out = _serve(app, go)
    assert out["host"]["ok"] is True
    names = [d.get("address") or d.get("name") for d in out["devices"]]
    assert H10["address"] in names or "H10" in str(out["devices"])


def test_timesync_all_records_a_host_sync_failure(tmp_path, monkeypatch):
    async def boom(sudo=True):
        raise RuntimeError("no ntp")

    monkeypatch.setattr(webmon.clockcfg, "sync_now", boom)
    app, *_ = _mk(tmp_path, devices=[H10])

    async def go(c):
        return await (await c.post("/api/timesync/all", json={})).json()

    assert _serve(app, go)["host"]["ok"] is False


def test_polar_recordings_lists_via_the_offline_path(tmp_path, monkeypatch):
    async def fake_list(address, adapter=None):
        return [{"session": "/U/0/1/", "size": 1234}], _COMPLETE

    monkeypatch.setattr(webmon.polar_psftp, "list_recordings_ex", fake_list)

    async def pause(addr, fn):
        return await fn()

    app, *_ = _mk(tmp_path, polar_pause=pause)

    async def go(c):
        r = await c.post("/api/polar/recordings", json={"address": H10["address"]})
        return r.status, await r.json()

    status, body = _serve(app, go)
    assert status == 200 and body["ok"] is True and body["recordings"][0]["size"] == 1234
    assert body["complete"] is True, "a complete walk says so, or the flag is no signal"


# §∅ RESIDUE row `2026-11-07-list-recordings-publishes-a-partial-list-as-ok`. The browser branches
# on `ok`, and `ok` is about the TRANSPORT: a cut walk still reached the device. So the population
# travels on its own key, and a reader can tell "that is all there is" from "that is all we saw".
def test_polar_recordings_says_so_when_the_walk_came_back_CUT(tmp_path, monkeypatch):
    cut = {"truncated_dirs": ["/U/0/"], "unreadable_dirs": [], "unlisted": 1, "complete": False}

    async def fake_list(address, adapter=None):
        return [{"session": "/U/0/1/", "size": 1234}], cut

    monkeypatch.setattr(webmon.polar_psftp, "list_recordings_ex", fake_list)
    app, *_ = _mk(tmp_path, polar_pause=None)

    async def go(c):
        r = await c.post("/api/polar/recordings", json={"address": H10["address"]})
        return r.status, await r.json()

    status, body = _serve(app, go)
    assert status == 200, "the device answered, so this is not a transport failure"
    assert body["ok"] is True, "`ok` keeps its transport meaning — the link worked"
    assert body["complete"] is False, "and the population says the list is a floor"
    assert body["listing"] == cut, "the two lists say WHICH absence it was, not merely that there was one"
    assert body["recordings"][0]["size"] == 1234, "what DID arrive is still returned"


# The API half above has been tested since #4569. The RENDER half had no test at all, and that is
# where the key went unread: `pullRec` drew `r.recordings` alone, so the panel showed a count over a
# walk that may have been cut (row `2026-11-08-the-monitor-page-reads-no-polar-enumeration-completeness`).
# These three scan the page the daemon serves, because no browser runs under this gate.
_PULLREC = "monitor.html pullRec"
_EMPTY_ARM = "if(!recs.length)"


def _before_the_empty_arm(fn: str) -> str:
    return until_anchor(fn, _EMPTY_ARM, where=_PULLREC)


def _the_empty_arm(fn: str) -> str:
    arm = split_segment(fn, _EMPTY_ARM, 1, where=_PULLREC)
    return until_anchor(arm, "return;", where=_PULLREC + " empty arm")


def test_THE_RECORDINGS_PANEL_READS_THE_COMPLETENESS_KEY_THE_API_PUBLISHES():
    fn = block_source("monitor.html", "async function pullRec(")
    assert "r.complete" in fn, "the panel still draws a count over a walk it never asked about"
    assert "r.listing" in fn, "and never names WHICH directories went unread"
    assert "truncated_dirs" in fn
    assert "unreadable_dirs" in fn


def test_A_CUT_WALK_DRAWS_A_FLOOR_AND_NOT_A_TOTAL():
    fn = block_source("monitor.html", "async function pullRec(")
    assert "FLOOR" in fn, "a reader cannot tell a floor from a total"
    assert "hint warn" in fn, "the floor note wears the ordinary grey hint"
    # The note must reach BOTH arms. A floor over an empty list is the sharper of the two.
    assert "floorNote" in _before_the_empty_arm(fn), "the note is computed after the branch that needs it"
    assert "floorNote" in _the_empty_arm(fn), "the empty arm drops the floor note"


def test_AN_UNREADABLE_WALK_IS_NOT_AN_EMPTY_DEVICE():
    fn = block_source("monitor.html", "async function pullRec(")
    empty = _the_empty_arm(fn)
    assert "NOT an empty device" in empty, "an unreadable walk still reads as a measured zero"
    assert "no onboard recordings stored" in empty, "the genuinely empty device lost its own sentence"


def test_THE_WARN_HINT_THIS_PAGE_ASSIGNS_HAS_A_CSS_RULE():
    # The sibling finding from #4699, in its own class: an absent rule reads as a value. A `hint warn`
    # with no rule draws the ordinary grey, so the floor note would look like any other hint.
    src = module_source("monitor.html")
    assert ".hint.warn{" in src, "`hint warn` falls through to the grey `.card .hint` rule"


def test_polar_pull_downloads_via_the_offline_path(tmp_path, monkeypatch):
    async def fake_pull(address, session, out_dir, adapter=None, on_progress=None, device_id=None):
        return {"files": [out_dir + "/x.dat"]}

    monkeypatch.setattr(webmon.polar_psftp, "pull_recording", fake_pull)

    async def pause(addr, fn):
        return await fn()

    app, *_ = _mk(tmp_path, polar_pause=pause)

    async def go(c):
        r = await c.post("/api/polar/pull", json={"address": H10["address"], "session": "/U/0/1/"})
        return r.status, await r.json()

    status, body = _serve(app, go)
    assert status == 200 and body["ok"] is True


def test_polar_run_without_a_pause_hook_runs_directly(tmp_path, monkeypatch):
    """When the daemon supplies no polar_pause, _polar_run must still execute the op directly."""

    async def fake_list(address, adapter=None):
        return [{"session": "/U/0/1/", "size": 1}], _COMPLETE

    monkeypatch.setattr(webmon.polar_psftp, "list_recordings_ex", fake_list)
    app, *_ = _mk(tmp_path, polar_pause=None)

    async def go(c):
        r = await c.post("/api/polar/recordings", json={"address": H10["address"]})
        return r.status

    assert _serve(app, go) == 200


def test_settings_rejects_rates_for_an_unknown_device(tmp_path):
    app, *_ = _mk(tmp_path)

    async def go(c):
        r = await c.post("/api/settings", json={"rates": {"00:00:00:00:00:00": {"acc": 50}}})
        return r.status, await r.json()

    status, body = _serve(app, go)
    assert status == 400 and "unknown device" in body["error"]


def test_timesync_reports_unavailable_for_a_polar_without_a_sync_hook(tmp_path):
    app, *_ = _mk(tmp_path, devices=[H10], sync_time=None)

    async def go(c):
        r = await c.post("/api/timesync", json={"address": H10["address"]})
        return r.status, await r.json()

    status, body = _serve(app, go)
    assert status == 400 and "unavailable" in body["error"]


def test_timesync_surfaces_a_busy_offline_slot(tmp_path):
    import offline_lock

    async def busy(addr):
        raise offline_lock.OfflineBusy("Polar H10")

    app, *_ = _mk(tmp_path, devices=[H10], sync_time=busy)

    async def go(c):
        r = await c.post("/api/timesync", json={"address": H10["address"]})
        return r.status, await r.json()

    status, body = _serve(app, go)
    assert status == 409 and body["busy"] == "Polar H10"


def test_polar_recordings_surfaces_a_generic_error_as_502(tmp_path, monkeypatch):
    async def boom(a, adapter=None):
        raise RuntimeError("psftp died")

    monkeypatch.setattr(webmon.polar_psftp, "list_recordings_ex", boom)
    app, *_ = _mk(tmp_path, polar_pause=None)  # direct path, no pause wrapper

    async def go(c):
        r = await c.post("/api/polar/recordings", json={"address": H10["address"]})
        return r.status, await r.json()

    status, body = _serve(app, go)
    assert status == 502 and "psftp died" in body["error"]


def test_polar_pull_surfaces_a_generic_error_as_502(tmp_path, monkeypatch):
    async def boom(a, s, o, adapter=None, on_progress=None, device_id=None):
        raise RuntimeError("pull died")

    monkeypatch.setattr(webmon.polar_psftp, "pull_recording", boom)
    app, *_ = _mk(tmp_path, polar_pause=None)

    async def go(c):
        r = await c.post("/api/polar/pull", json={"address": H10["address"], "session": "/U/0/1/"})
        return r.status

    assert _serve(app, go) == 502


def test_timesync_all_records_a_per_device_error(tmp_path):
    async def boom(addr):
        raise RuntimeError("device died")

    app, *_ = _mk(tmp_path, devices=[H10], sync_time=boom)

    async def go(c):
        return await (await c.post("/api/timesync/all", json={})).json()

    out = _serve(app, go)
    assert any("error" in d for d in out["devices"])


def test_pull_stored_surfaces_a_generic_error_as_502(tmp_path):
    async def boom(which):
        raise RuntimeError("pull exploded")  # ONE arg — capture._pull's real signature

    app, *_ = _mk(tmp_path, pull_stored=boom)

    async def go(c):
        r = await c.post("/api/pull", json={})
        return r.status, await r.json()

    status, body = _serve(app, go)
    assert status == 500 and "pull exploded" in str(body)


def test_polar_pull_surfaces_a_busy_slot_as_409(tmp_path, monkeypatch):
    import offline_lock

    async def busy(a, s, o, adapter=None, on_progress=None, device_id=None):
        raise offline_lock.OfflineBusy("H10")

    monkeypatch.setattr(webmon.polar_psftp, "pull_recording", busy)

    async def pause(addr, fn):
        return await fn()

    app, *_ = _mk(tmp_path, polar_pause=pause)

    async def go(c):
        r = await c.post("/api/polar/pull", json={"address": H10["address"], "session": "/U/0/1/"})
        return r.status, await r.json()

    status, body = _serve(app, go)
    assert status == 409 and body["busy"] == "H10"


def test_start_binds_and_cleans_up(tmp_path):
    app, *_ = _mk(tmp_path)

    async def go():
        runner = await webmon.start(app, "127.0.0.1", 0)  # port 0 = any free port
        assert runner is not None
        await runner.cleanup()

    asyncio.run(go())


def test_polar_recordings_surfaces_a_busy_slot_as_409(tmp_path, monkeypatch):
    import offline_lock

    async def busy(a, adapter=None):
        raise offline_lock.OfflineBusy("H10")

    monkeypatch.setattr(webmon.polar_psftp, "list_recordings_ex", busy)
    app, *_ = _mk(tmp_path, polar_pause=None)

    async def go(c):
        r = await c.post("/api/polar/recordings", json={"address": H10["address"]})
        return r.status, await r.json()

    status, body = _serve(app, go)
    assert status == 409 and body["busy"] == "H10"


def test_timesync_all_names_a_synced_polar(tmp_path):
    async def sync_time(addr):
        return {"ok": True, "address": addr}

    app, *_ = _mk(tmp_path, devices=[H10], sync_time=sync_time)

    async def go(c):
        return await (await c.post("/api/timesync/all", json={})).json()

    out = _serve(app, go)
    assert any(d.get("name") == "H10" for d in out["devices"])


def test_pull_malformed_body_is_tolerated(tmp_path):
    async def puller(which):
        return {"files": []}  # ONE arg — capture._pull's real signature

    app, *_ = _mk(tmp_path, pull_stored=puller)

    async def go(c):
        r = await c.post("/api/pull", data=b"{bad json", headers={"Content-Type": "application/json"})
        return r.status

    assert _serve(app, go) == 200  # malformed body -> defaults, not a 500


def test_polar_pull_reports_progress(tmp_path, monkeypatch):
    seen = {}

    async def fake_pull(address, session, out_dir, adapter=None, on_progress=None, device_id=None):
        if on_progress:
            on_progress(50, 100)  # drives the _prog closure (line 392-393)
            seen["fired"] = True
        return {"files": []}

    monkeypatch.setattr(webmon.polar_psftp, "pull_recording", fake_pull)
    app, *_ = _mk(tmp_path, polar_pause=None)

    async def go(c):
        r = await c.post("/api/polar/pull", json={"address": H10["address"], "session": "/U/0/1/"})
        return r.status

    assert _serve(app, go) == 200 and seen.get("fired")  # the progress callback executed


def test_settings_save_failure_is_reported(tmp_path):
    """_save() must never RAISE into the handler — and must never be silently ignored either.

    ⚠️ THE ASSERTION CHANGE IS THE FIX (CAPTURE-HOST-DEEP-AUDIT §D2). This test was named
    `..._is_swallowed` and asserted `== 200  # save failed silently, request still succeeded`, which is
    what locked the defect in place: `/api/settings` answered `ok:true, changed:[…]` while the config
    write had failed, so the UI showed the new value, the disk kept the old one, and the setting
    silently reverted at the next restart. Its three siblings — /api/remember, /api/forget,
    /api/storage — all report 500 (commits 6a3f981, 12e6a44); this one was left behind.

    Recorded against `VIGIL-DEEP-ANALYSIS §2A` as its last partially-executed caller, not as a new
    finding — that brief is still PROPOSED and named all three."""
    app, cfg, _st, _p, _bus = _mk(tmp_path)
    # point cfg_path at a directory so open(path,'w') raises -> the _save except
    app2 = webmon.make_app(_bus, cfg, str(tmp_path), "AA", {"devices": {}}, None)  # cfg_path IS a dir

    async def go(c):
        r = await c.post("/api/settings", json={"settings": {"watchdog.interval_sec": 90}})
        return r.status

    from aiohttp.test_utils import TestServer, TestClient

    async def serve():
        srv = TestServer(app2)
        cl = TestClient(srv)
        await cl.start_server()
        try:
            r = await cl.post("/api/settings", json={"settings": {"watchdog.interval_sec": 90}})
            return r.status
        finally:
            await cl.close()

    assert asyncio.run(serve()) == 500, "a failed config write must not report success"


def test_sse_stream_forwards_a_pushed_frame():
    """Drive the /api/stream SSE forward path (dequeue -> filter -> write), then disconnect."""
    import tempfile

    with tempfile.TemporaryDirectory() as d:
        app, _cfg, _st, _p, bus = _mk(__import__("pathlib").Path(d))

        async def go():
            srv = TestServer(app)
            cl = TestClient(srv)
            await cl.start_server()
            try:
                resp = await cl.get("/api/stream/hr")  # single-stream key
                await resp.content.readuntil(b"\n\n")  # the initial snapshot frame
                bus.push("hr", [72], fs=1.0)  # a matching frame -> forwarded (L130)
                bus.push("acc", [1, 2, 3], fs=50.0)  # a non-matching frame -> filtered (L128)
                bus.push("hr", [73], fs=1.0)
                data = await asyncio.wait_for(resp.content.readuntil(b"\n\n"), timeout=2)
                return data
            finally:
                await cl.close()  # disconnect -> CancelledError caught

        frame = asyncio.run(go())
        assert b"data:" in frame and b"72" in frame


# ── web-control auth (optional shared-secret on the POST control surface) ──────────────────────────────
def _mk_token(tmp_path, token):
    """An app whose config sets web.token, so the auth middleware is armed."""
    cfg = {"root": str(tmp_path), "clock": {"sudo": False}, "web": {"token": token}, "devices": [dict(H10)]}
    st = {"host_clock": {"source": "ntp"}, "devices": {}}
    app = webmon.make_app(telemetry.TelemetryBus(), cfg, str(tmp_path / "config.yaml"), "AA:AA:AA:AA:AA:AA", st, None)
    return app


_GOOD_BODY = {"settings": {"watchdog.interval_sec": 90}}  # a valid settings POST (200 when authorized)


def test_auth_allows_a_post_with_the_right_token_header(tmp_path):
    app = _mk_token(tmp_path, "s3cret")

    async def go(c):
        r = await c.post("/api/settings", json=_GOOD_BODY, headers={"X-Tepna-Token": "s3cret"})
        return r.status

    assert _serve(app, go) == 200


def test_auth_allows_a_post_with_a_bearer_token(tmp_path):
    app = _mk_token(tmp_path, "s3cret")

    async def go(c):
        r = await c.post("/api/settings", json=_GOOD_BODY, headers={"Authorization": "Bearer s3cret"})
        return r.status

    assert _serve(app, go) == 200


def test_auth_rejects_a_post_with_no_token(tmp_path):
    app = _mk_token(tmp_path, "s3cret")

    async def go(c):
        r = await c.post("/api/settings", json=_GOOD_BODY)
        return r.status

    assert _serve(app, go) == 401


def test_auth_rejects_a_post_with_the_wrong_token(tmp_path):
    app = _mk_token(tmp_path, "s3cret")

    async def go(c):
        r = await c.post("/api/settings", json=_GOOD_BODY, headers={"X-Tepna-Token": "nope"})
        return r.status

    assert _serve(app, go) == 401


def test_auth_leaves_get_reads_open(tmp_path):
    app = _mk_token(tmp_path, "s3cret")

    async def go(c):
        r = await c.get("/api/state")  # a GET read needs no token, even with auth armed
        return r.status

    assert _serve(app, go) == 200


def test_no_token_configured_leaves_posts_open(tmp_path):
    app, *_ = _mk(tmp_path)  # default cfg has no web.token → middleware is a pass-through

    async def go(c):
        r = await c.post("/api/settings", json=_GOOD_BODY)
        return r.status

    assert _serve(app, go) == 200


def test_state_surfaces_storage_and_qc_blocks(tmp_path):
    """/api/state exposes the guardrail pollers' storage + qc blocks so the monitor can render them."""
    st = {
        "host_clock": {"source": "ntp"},
        "devices": {},
        "storage": {"free_gb": 12.3, "free_pct": 41.0, "low": False, "keep_nights": 30},
        "qc": {"night": "2026-07-19", "ok": False, "missing": ["H10:acc"], "total_rows": 5},
    }
    cfg = {"root": str(tmp_path), "clock": {"sudo": False}, "devices": [dict(H10)]}
    app = webmon.make_app(telemetry.TelemetryBus(), cfg, str(tmp_path / "config.yaml"), "AA:AA:AA:AA:AA:AA", st, None)

    async def go(c):
        r = await c.get("/api/state")
        return await r.json()

    body = _serve(app, go)
    assert body["storage"]["free_gb"] == 12.3 and body["qc"]["missing"] == ["H10:acc"]


def test_state_storage_and_qc_absent_before_the_pollers_run(tmp_path):
    app, *_ = _mk(tmp_path)  # default status has neither block yet

    async def go(c):
        return await (await c.get("/api/state")).json()

    body = _serve(app, go)
    assert body["storage"] is None and body["qc"] is None


def test_sse_stream_survives_an_abrupt_client_disconnect():
    """A browser tab yanked mid-stream (socket reset, no graceful close) must not raise out of the
    handler — the write into the dead socket is caught and the subscriber unregistered. Distinct from
    the shutdown path, where the daemon ends the stream deliberately."""
    import tempfile

    with tempfile.TemporaryDirectory() as d:
        app, _cfg, _st, _p, bus = _mk(__import__("pathlib").Path(d))

        async def go():
            srv = TestServer(app)
            cl = TestClient(srv)
            await cl.start_server()
            try:
                resp = await cl.get("/api/stream/_all")
                await resp.content.readuntil(b"\n\n")  # snapshot received; stream is live
                resp.close()  # ABRUPT: reset the connection, server up
                for _ in range(30):  # keep writing into the dead socket
                    bus.push("hr", [70], fs=1.0)
                    await asyncio.sleep(0.01)
            finally:
                await cl.close()

        asyncio.run(go())  # must not raise


# ── VIGIL-DEEP-ANALYSIS §2A — MAC validation, honest config-persist, guarded bodies ──
def test_bond_rejects_a_newline_injected_address(tmp_path, monkeypatch):
    """A device address is f-string-interpolated into the bluetoothctl stdin script (bonding.py), so a
    newline could inject control commands. The webmon boundary must 400 a malformed MAC before bonding."""
    called = {"n": 0}

    async def fake_bond(*a, **k):
        called["n"] += 1
        return {"ok": True, "detail": "paired", "address": a[0]}

    monkeypatch.setattr(webmon.bonding, "bond", fake_bond)
    app, *_ = _mk(tmp_path)

    async def go(c):
        r = await c.post("/api/bond", json={"address": "AA:BB:CC:DD:EE:FF\npower off"})
        return r.status

    status = _serve(app, go)
    assert status == 400 and called["n"] == 0  # never reached bonding.bond


def test_bond_accepts_a_valid_mac(tmp_path, monkeypatch):
    async def fake_bond(*a, **k):
        return {"ok": True, "detail": "paired", "address": a[0]}

    monkeypatch.setattr(webmon.bonding, "bond", fake_bond)
    app, *_ = _mk(tmp_path)

    async def go(c):
        r = await c.post("/api/bond", json={"address": "11:22:33:44:55:66"})
        return r.status

    assert _serve(app, go) == 200


def test_remember_rejects_a_bad_address_before_persisting(tmp_path):
    app, cfg, cfg_path, *_ = _mk(tmp_path)
    dev = {"name": "X", "vendor": "Polar", "model": "H10", "device_id": "1", "address": "not-a-mac", "streams": ["ecg"]}

    async def go(c):
        r = await c.post("/api/remember", json=dev)
        return r.status

    assert _serve(app, go) == 400
    assert all(d.get("address") != "not-a-mac" for d in cfg.get("devices", []))  # not persisted


def test_forget_surfaces_a_failed_config_write_as_500(tmp_path, monkeypatch):
    """A full/read-only disk must not answer ok:true after _save() fails silently (the box's own E6)."""

    async def fake_forget(*a, **k):
        return {"ok": True, "address": a[0]}

    monkeypatch.setattr(webmon.bonding, "forget", fake_forget)
    app, cfg, cfg_path, *_ = _mk(tmp_path, devices=[dict(H10, address="11:22:33:44:55:66")])

    def boom(*a, **k):
        raise OSError("No space left on device")

    # Patches yaml.safe_dump, not `open`. The intent is unchanged — a disk failure during the config
    # write must surface as 500 — but the MECHANISM moved: _save is now an atomic
    # mkstemp/fsync/os.replace (VIGIL-HARDENING-II §2) and never calls the module-level `open`, so the
    # old patch silently stopped intercepting anything and the test would have passed on a write that
    # actually succeeded. safe_dump is the serialization step the atomic path genuinely goes through.
    monkeypatch.setattr(webmon.yaml, "safe_dump", boom)

    async def go(c):
        r = await c.post("/api/forget", json={"address": "11:22:33:44:55:66"})
        return r.status

    assert _serve(app, go) == 500


def test_a_malformed_json_body_is_400_not_500(tmp_path):
    app, *_ = _mk(tmp_path)

    async def go(c):
        r = await c.post("/api/bond", data=b"not json", headers={"content-type": "application/json"})
        return r.status

    assert _serve(app, go) == 400  # invalid address (empty body → {}), not a 500 traceback


# ── A Muse remembered from the Devices page records through the native Athena recorder ─────────────
MUSE = {
    "name": "Muse S Athena",
    "vendor": "Muse",
    "model": "S-Athena",
    "device_id": "DABBF026",
    "address": "AA:BB:CC:DD:E0:6F",
    "streams": ["eeg"],
}


def test_remember_gives_a_new_muse_the_athena_protocol(tmp_path):
    app, cfg, *_ = _mk(tmp_path, devices=[])

    async def go(c):
        r = await c.post("/api/remember", json=MUSE)
        return r.status

    assert _serve(app, go) == 200
    saved = next(d for d in cfg["devices"] if d["address"] == MUSE["address"])
    assert saved["protocol"] == "athena"


def test_remember_makes_a_new_muse_optional(tmp_path):
    """The solid-night judge has no stream map for a Muse, and a required device it cannot read made
    every night UNKNOWN (vigil 2026-11-16: 32 of 78 stored verdicts). The page sends no `optional` key (`_KEYS`
    drops one), so the remember path sets it, and a config edit is the way to make a Muse required."""
    app, cfg, *_ = _mk(tmp_path, devices=[])

    async def go(c):
        r = await c.post("/api/remember", json=MUSE)
        return r.status

    assert _serve(app, go) == 200
    saved = next(d for d in cfg["devices"] if d["address"] == MUSE["address"])
    assert saved["optional"] is True


def test_remember_keeps_the_protocol_of_a_known_muse_and_adds_none_to_other_vendors(tmp_path):
    known = dict(MUSE, protocol="legacy-test")
    app, cfg, *_ = _mk(tmp_path, devices=[known])
    h10 = dict(H10, address="11:22:33:44:55:77")

    async def go(c):
        a = await c.post("/api/remember", json=MUSE)
        b = await c.post("/api/remember", json=h10)
        return a.status, b.status

    assert _serve(app, go) == (200, 200)
    by_addr = {d["address"]: d for d in cfg["devices"]}
    assert by_addr[MUSE["address"]]["protocol"] == "legacy-test"
    assert "optional" not in by_addr[MUSE["address"]], "a known Muse keeps its own entry"
    assert "protocol" not in by_addr[h10["address"]] and "optional" not in by_addr[h10["address"]]


# ── The Muse preset picker on the Devices page ─────────────────────────────────────────────────────
MUSE_ATHENA = dict(MUSE, protocol="athena")


def _muse_row(body):
    return next(d for d in body["devices"] if d["address"] == MUSE["address"])


def test_settings_offers_a_native_muse_only_the_accepted_presets_and_keeps_request_and_report_apart(tmp_path):
    app, *_ = _mk(tmp_path, devices=[MUSE_ATHENA, H10], status={"Muse S Athena": {"preset_active": 0x1041}})

    async def go(c):
        return await (await c.get("/api/settings")).json()

    body = _serve(app, go)
    row = _muse_row(body)
    assert row["muse_preset"] == "p1045"  # nothing configured → the recorder's default
    assert row["muse_preset_actual"] == "p1041"  # what the headband said, NOT the request
    assert set(row["muse_preset_options"]) == set(muse_athena.PRESETS)
    assert "p20" not in row["muse_preset_options"]  # refused with rc 69 in the probe
    h10 = next(d for d in body["devices"] if d["address"] == H10["address"])
    assert "muse_preset" not in h10


def test_settings_reports_an_unconfirmed_preset_as_null_and_offers_nothing_to_a_legacy_muse(tmp_path):
    legacy = dict(MUSE, address="AA:BB:CC:DD:E0:70", name="Muse old")
    app, *_ = _mk(tmp_path, devices=[dict(MUSE_ATHENA, preset="p1022"), legacy])

    async def go(c):
        return await (await c.get("/api/settings")).json()

    body = _serve(app, go)
    row = _muse_row(body)
    assert row["muse_preset"] == "p1022"
    assert row["muse_preset_actual"] is None  # no `ps` reply yet: unknown, never the request
    assert "muse_preset" not in next(d for d in body["devices"] if d["name"] == "Muse old")


def test_a_preset_save_writes_the_config_and_asks_for_a_reconnect(tmp_path):
    app, cfg, *_ = _mk(tmp_path, devices=[MUSE_ATHENA])

    async def go(c):
        return await (await c.post("/api/settings", json={"muse_preset": {MUSE["address"]: "p1041"}})).json()

    body = _serve(app, go)
    assert body["ok"] is True
    assert body["restart_needed"] is True
    assert "Muse S Athena.preset" in body["changed"]
    assert cfg["devices"][0]["preset"] == "p1041"


def test_saving_the_preset_already_in_force_changes_nothing(tmp_path):
    app, cfg, *_ = _mk(tmp_path, devices=[MUSE_ATHENA])

    async def go(c):
        return await (await c.post("/api/settings", json={"muse_preset": {MUSE["address"]: "p1045"}})).json()

    body = _serve(app, go)
    assert body["ok"] is True
    assert body["changed"] == []
    assert "preset" not in cfg["devices"][0]


@pytest.mark.parametrize(
    ("devices", "addr", "want", "msg"),
    [
        ([MUSE_ATHENA], MUSE["address"], "p20", "not one the headband accepted"),
        ([MUSE_ATHENA], "00:00:00:00:00:01", "p1041", "unknown device"),
        ([dict(MUSE)], MUSE["address"], "p1041", "not a Muse on the native recorder"),
        ([H10], H10["address"], "p1041", "not a Muse on the native recorder"),
    ],
)
def test_a_bad_preset_request_is_refused_before_the_config_moves(tmp_path, devices, addr, want, msg):
    app, cfg, *_ = _mk(tmp_path, devices=devices)

    async def go(c):
        r = await c.post("/api/settings", json={"muse_preset": {addr: want}})
        return r.status, await r.json()

    status, body = _serve(app, go)
    assert status == 400
    assert msg in body["error"]
    assert all("preset" not in d for d in cfg["devices"])


@pytest.mark.parametrize(
    ("ps", "name"),
    [(0x1041, "p1041"), (0x21, "p21"), (None, None), (True, None), (0, "p0"), (-1, None), ("4161", None)],
)
def test_preset_name_reads_the_ps_reply_and_nulls_what_is_not_a_preset(ps, name):
    assert muse_athena.preset_name(ps) == name


# ── #23980 WM3 · a token that is not plain ASCII text ────────────────────────────────────────────────
def _token_statuses(app, *headers, get="/api/state"):
    async def go(c):
        out = [(await c.post("/api/settings", json=_GOOD_BODY, headers=h)).status for h in headers]
        return [*out, (await c.get(get)).status]

    return _serve(app, go)


def test_a_token_with_letters_outside_ascii_admits_its_owner_and_refuses_others(tmp_path):
    """`hmac.compare_digest` refuses text that is not ASCII, so each control request answered 500."""
    good = {"X-Tepna-Token": "hesló-ž"}
    bearer = {"Authorization": "Bearer hesló-ž"}
    assert _token_statuses(_mk_token(tmp_path, "hesló-ž"), good, bearer, {"X-Tepna-Token": "heslo-z"}) == [
        200,
        200,
        401,
        200,
    ]
    assert _token_statuses(_mk_token(tmp_path, "s3cret"), {"X-Tepna-Token": "hesló"}) == [401, 200]


def test_a_header_that_is_not_utf_8_is_a_wrong_token_and_not_a_fault():
    """aiohttp hands the byte 0xE9 to the handler as a lone surrogate."""
    assert webmon._token_bytes("caf\udce9") == (b"caf\xed\xb3\xa9", None)
    assert webmon._token_bytes("é") == ("é".encode(), None)


@pytest.mark.parametrize("raw", [0, False, 83, True, ["s3cret"], b"s3cret", {}], ids=repr)
def test_a_token_that_is_not_text_closes_the_control_surface_and_says_why(tmp_path, caplog, raw):
    """`0` and `false` read as "no token", so they left each control request open. No text form of the value
    is accepted either: YAML reads `0123` as 83, and the operator never wrote 83."""
    with caplog.at_level("ERROR", logger=webmon._log.name):
        app = _mk_token(tmp_path, raw)
    why = "web.token in config.yaml is not text, so each control request is refused: put it in quotes"
    assert [r.getMessage() for r in caplog.records] == [why]

    async def go(c):
        r = await c.post("/api/settings", json=_GOOD_BODY, headers={"X-Tepna-Token": str(raw)})
        card = await c.get("/api/seal/card")
        return r.status, await r.json(), card.status, (await c.get("/api/state")).status

    assert _serve(app, go) == (401, {"ok": False, "error": why}, 401, 200)


@pytest.mark.parametrize("raw", [None, ""])
def test_an_absent_or_empty_token_is_no_token(tmp_path, caplog, raw):
    assert _token_statuses(_mk_token(tmp_path, raw), {}) == [200, 200]
    assert [r for r in caplog.records if "web.token" in r.getMessage()] == []


# ── #23980 WM4 · one form of an address ──────────────────────────────────────────────────────────────
_LOW = str(H10["address"]).lower()


def test_entry_of_prefers_the_exact_spelling_and_finds_the_other_case():
    a, b = {"address": _LOW, "name": "low"}, {"address": H10["address"], "name": "up"}
    mixed = H10["address"][:8] + _LOW[8:]
    assert webmon._entry_of([a, b], H10["address"]) is b
    assert webmon._entry_of([b, a], _LOW) is a
    assert webmon._entry_of([a, b], mixed) is a, "no exact spelling: the first entry of the device"
    assert webmon._entry_of([{"name": "no address"}, a], H10["address"]) is a
    assert webmon._entry_of([{"name": "no address"}, a], None) is None
    assert webmon._entry_of([{"name": "no address"}], "not an address") is None
    assert webmon._entry_of(None, _LOW) is None


def test_the_radio_gets_an_address_in_upper_case(tmp_path, monkeypatch):
    """bluetoothctl prints upper case, so a request in lower case found no line of its own device."""
    got = []

    async def fake(address, adapter):
        got.append((address, adapter))
        return {"ok": True}

    async def fake_scan(adapter):
        got.append(("scan", adapter))
        return []

    async def pair(action, **kw):
        got.append((action, kw["ble_addr"], kw["adapter"]))
        return {"ok": True}

    monkeypatch.setattr(webmon.bonding, "bond", fake)
    monkeypatch.setattr(webmon.bonding, "forget", fake)
    monkeypatch.setattr(webmon.bonding, "scan", fake_scan)
    app, *_ = _mk(tmp_path, cpap_pair=pair)

    async def go(c):
        for path, body in (
            ("/api/bond", {"address": _LOW}),
            ("/api/unbond", {"address": _LOW}),
            ("/api/scan", {"adapter": _LOW}),
            ("/api/scan", {}),
            ("/api/cpap/pair", {"action": "start", "ble_addr": _LOW, "adapter": _LOW}),
            ("/api/cpap/pair", {"action": "start", "adapter": "hci1"}),
        ):
            assert (await c.post(path, json=body)).status == 200, path

    _serve(app, go)
    up, own = H10["address"], "AA:AA:AA:AA:AA:AA"
    assert got == [
        (up, own),
        (up, own),
        ("scan", up),
        ("scan", own),
        ("start", up, up),
        ("start", "", "hci1"),
    ]


@pytest.mark.parametrize("held,sent", [(_LOW, H10["address"]), (H10["address"], _LOW)], ids=["low", "up"])
def test_a_request_reaches_the_daemon_in_the_spelling_of_the_config(tmp_path, held, sent):
    """The runners and the ring queues are keyed by the text of config.yaml. A buzz in the other case
    answered `queued` and no poll ever read it."""
    got = []

    async def sync(address):
        got.append(("sync", address))
        return {"ok": True}

    app, cfg, *_ = _mk(
        tmp_path,
        devices=[{**H10, "address": held}],
        ring_buzz=lambda a: got.append(("buzz", a)),
        ring_config=lambda a, f, v: got.append(("ring", a, f, v)),
        sync_time=sync,
    )

    async def go(c):
        for path, body in (
            ("/api/ring/buzz", {}),
            ("/api/ring/config", {"field": "brightness", "value": 1}),
            ("/api/timesync", {}),
            ("/api/settings", {"streams": {sent: ["ecg", "hr"]}, "rates": {sent: {"ecg": 130}}}),
            ("/api/settings", {"sdk_mode": {sent: True}}),
        ):
            r = await c.post(path, json={"address": sent, **body})
            assert r.status == 200, (path, await r.text())

    _serve(app, go)
    assert got == [("buzz", held), ("ring", held, "brightness", 1), ("sync", held)]
    (dev,) = cfg["devices"]
    assert (dev["address"], dev["streams"], dev["rates"], dev["sdk_mode"]) == (held, ["ecg", "hr"], {"ecg": 130}, True)


def test_a_ring_command_for_a_device_that_is_not_in_the_config_uses_the_one_form(tmp_path):
    got = []
    app, *_ = _mk(tmp_path, devices=[], ring_buzz=got.append)

    async def go(c):
        return (await c.post("/api/ring/buzz", json={"address": _LOW})).status

    assert _serve(app, go) == 200 and got == [H10["address"]]


def test_a_muse_preset_finds_its_device_in_either_case(tmp_path):
    muse = {**H10, "name": "Muse", "vendor": "Muse", "protocol": "athena"}
    app, cfg, *_ = _mk(tmp_path, devices=[muse])
    want = next(p for p in webmon.muse_athena.PRESETS if p != webmon.muse_athena.DEFAULT_PRESET)

    async def go(c):
        return (await c.post("/api/settings", json={"muse_preset": {_LOW: want}})).status

    assert _serve(app, go) == 200 and cfg["devices"][0]["preset"] == want


# ── #23980 WM5 · the write comes before the change ───────────────────────────────────────────────────
def _forget_app(tmp_path, monkeypatch, devices):
    done = []

    async def fake(address, adapter):
        done.append(("bond", address))
        return {"ok": True}

    monkeypatch.setattr(webmon.bonding, "forget", fake)
    app, cfg, _st, path, _bus = _mk(tmp_path, devices=devices, forget_device=lambda a: done.append(("runner", a)))

    async def go(c):
        r = await c.post("/api/forget", json={"address": H10["address"]})
        return r.status

    return app, cfg, path, done, go


def test_forget_removes_each_spelling_of_the_device_and_keeps_the_rest(tmp_path, monkeypatch):
    app, cfg, path, done, go = _forget_app(tmp_path, monkeypatch, [{**H10, "address": _LOW}, dict(RING), H10])
    assert _serve(app, go) == 200
    assert [d["name"] for d in cfg["devices"]] == [d["name"] for d in yaml.safe_load(open(path))["devices"]] == ["Ring"]
    assert done == [("runner", _LOW), ("runner", H10["address"]), ("bond", H10["address"])]


def test_forget_of_a_device_that_is_not_in_the_config_still_stops_its_runner(tmp_path, monkeypatch):
    app, _cfg, _path, done, go = _forget_app(tmp_path, monkeypatch, [])
    assert _serve(app, go) == 200
    assert done == [("runner", H10["address"]), ("bond", H10["address"])]


def test_a_failed_write_of_a_forget_changes_nothing(tmp_path, monkeypatch):
    """The bond went first, so a full disk left a device in the config that had no bond."""
    app, cfg, _path, done, go = _forget_app(tmp_path, monkeypatch, [H10, RING])
    monkeypatch.setattr(webmon.os, "replace", _no_space)
    assert _serve(app, go) == 500
    assert [d["name"] for d in cfg["devices"]] == ["H10", "Ring"] and done == []


def _no_space(*_a):
    raise OSError(28, "No space left on device")


@pytest.mark.parametrize("devices", [[], [H10]], ids=["new", "known"])
def test_a_failed_write_of_a_remember_changes_nothing(tmp_path, monkeypatch, devices):
    spawned = []
    app, cfg, *_ = _mk(tmp_path, devices=devices, spawn_device=spawned.append)
    before = [dict(d) for d in cfg["devices"]]
    monkeypatch.setattr(webmon.os, "replace", _no_space)

    async def go(c):
        return (await c.post("/api/remember", json={**H10, "name": "Strap"})).status

    assert _serve(app, go) == 500
    assert cfg["devices"] == before and spawned == []


def test_remember_knows_its_device_in_either_case(tmp_path):
    """A second entry for one device starts a second runner on the one BLE link."""
    spawned = []
    app, cfg, _st, path, _bus = _mk(
        tmp_path, devices=[{**H10, "address": _LOW, "rates": {"acc": 50}}], spawn_device=spawned.append
    )

    async def go(c):
        a = await (await c.post("/api/remember", json=H10)).json()
        b = await (await c.post("/api/remember", json={**RING, "address": str(RING["address"]).lower()})).json()
        return a, b

    a, b = _serve(app, go)
    assert (a["remembered"], b["remembered"]) == (1, 2)
    assert [d["address"] for d in cfg["devices"]] == [_LOW, RING["address"]] == [d["address"] for d in spawned]
    assert cfg["devices"][0]["rates"] == {"acc": 50}
    assert yaml.safe_load(open(path))["devices"] == cfg["devices"]
