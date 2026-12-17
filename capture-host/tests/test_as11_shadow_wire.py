# tepna-capture — tests/test_as11_shadow_wire.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# The daemon wiring for the AS11 shadow detector: capture._maybe_start_as11_shadow. Covers all three
# branches (disabled → None, enabled-but-no-creds → None, enabled → task) with the seams injected, so
# no radio and no live loop are needed. The bleak connect closure it would build is the only pragma'd
# edge.

from types import SimpleNamespace

import capture


def test_cpap_ble_connect_disconnects_when_start_notify_fails(monkeypatch):
    """THE 27-MINUTE WEDGE, 2026-08-25. `_cpap_ble_connect` opens the BLE link and only LATER returns
    the `disconnect` callable, so anything raising in between leaks the link — and a CONNECTED
    peripheral stops advertising, so every later poll dies BleakDeviceNotFoundError forever. The real
    box needed a manual `bluetoothctl disconnect` to recover. #1770's broad retry made it worse: it
    faithfully retried a link that could never succeed. This asserts the link is CLOSED on the way out."""
    import asyncio as _a
    import sys
    import types

    import capture
    import pytest as _p

    calls = []

    class _FakeClient:
        mtu_size = 23

        def __init__(self, *a, **k):
            pass

        async def connect(self):
            calls.append("connect")

        async def start_notify(self, *a, **k):
            raise RuntimeError("notify refused by the controller")

        async def disconnect(self):
            calls.append("disconnect")

    fake = types.ModuleType("bleak")
    fake.BleakClient = _FakeClient
    monkeypatch.setitem(sys.modules, "bleak", fake)

    with _p.raises(RuntimeError):
        _a.run(capture._cpap_ble_connect("AA:BB:CC:DD:EE:FF", "hci0"))

    assert calls == ["connect", "disconnect"], (
        "the link was opened and NOT closed — this is the leak that wedged the detector; got " + str(calls)
    )


def test_disabled_is_a_noop(tmp_path):
    tasks = []
    assert capture._maybe_start_as11_shadow({}, "cfg.yaml", str(tmp_path), object(), tasks) is None
    assert tasks == []


def test_disabled_starts_nothing_even_with_credentials_present(tmp_path):
    """Tern HXT-29: with no credentials the creds branch also returns None, so the test above passes
    without the `enabled` gate. Here every seam would start a task, so only the gate can stop it."""
    for cfg in ({}, {"as11_detector": {}}, {"as11_detector": {"enabled": False}}, {"as11_detector": None}):
        tasks, creds_reads, started = [], [], []

        def load_creds(p):
            creds_reads.append(p)
            return {"key": "k"}

        def create_task(coro):
            coro.close()
            started.append(1)
            return "TASK"

        r = capture._maybe_start_as11_shadow(
            cfg,
            str(tmp_path / "cfg.yaml"),
            str(tmp_path),
            SimpleNamespace(_busy=False),
            tasks,
            load_creds=load_creds,
            connect_factory=lambda: None,
            create_task=create_task,
        )
        assert r is None and tasks == [] and started == [], cfg
        assert creds_reads == [], cfg
        assert not (tmp_path / "SESSIONDETECT.csv").exists(), cfg


def test_enabled_but_no_creds_skips(tmp_path):
    tasks = []
    r = capture._maybe_start_as11_shadow(
        {"as11_detector": {"enabled": True}},
        str(tmp_path / "cfg.yaml"),
        str(tmp_path),
        object(),
        tasks,
        load_creds=lambda _p: None,
    )
    assert r is None and tasks == []


def test_enabled_starts_shadow_task_and_opens_sidecars(tmp_path):
    tasks = []
    made = []

    def fake_create_task(coro):
        coro.close()  # create the coroutine but do NOT run the loop
        made.append(coro)
        return "TASK"

    async def fake_connect():  # never called (task isn't run), just satisfies the seam
        return None

    # `_busy` as well as `_running`: the shadow defers on BUSY now, which begins at start-INTENT
    # rather than at capturing — a double standing in for the controller has to carry the method
    # the daemon actually binds, or this test passes against a wiring that cannot work.
    ctl = SimpleNamespace(_running=lambda: False, _busy=lambda: False)
    r = capture._maybe_start_as11_shadow(
        {"as11_detector": {"enabled": True, "poll_interval_sec": 10}, "cpap": {"ble_stream": {}}},
        str(tmp_path / "cfg.yaml"),
        str(tmp_path),
        ctl,
        tasks,
        load_creds=lambda _p: {"masterPairKey": "00ff", "clientId": "c1", "ble_addr": "AA:BB"},
        connect_factory=fake_connect,
        create_task=fake_create_task,
    )
    assert r == "TASK" and tasks == ["TASK"] and len(made) == 1
    # both sidecars were opened under root (headers are buffered until the task runs)
    assert (tmp_path / "SESSIONDETECT.csv").exists()
    assert (tmp_path / "AS11CLOCK.csv").exists()
    assert (tmp_path / "SESSIONDETECT.version.csv").read_text().startswith("host_wall;")


def test_publish_therapy_state_maps_the_machine_state():
    """The monitor could not answer 'is therapy running?' — active/effFs measure PACKET ARRIVAL and
    the AS11 emits 25 Hz of zeros in standby, while `cpap.state` belongs to the SD-harvest job."""
    import capture
    from cpap_supervisor import CPAPSessionSupervisor, Observation, TherapyState

    capture.STATUS.pop("cpap", None)
    sup = CPAPSessionSupervisor()

    d = sup.observe(Observation(host_ms=1000, reachable=True, fg_state=TherapyState.THERAPY, last_therapy_use=5))
    capture._publish_therapy_state(d, None)
    assert capture.STATUS["cpap"]["therapy"] is True
    assert capture.STATUS["cpap"]["fg_state"] == "Therapy"  # the enum VALUE, not the NAME

    d = sup.observe(Observation(host_ms=61000, reachable=True, fg_state=TherapyState.STANDBY, last_therapy_use=5))
    capture._publish_therapy_state(d, None)
    assert capture.STATUS["cpap"]["therapy"] is False

    # UNREACHABLE must be None, NOT False — the shadow poll defers entirely while the stream runs, so
    # "no reading" is the COMMON case and must never render as "not in therapy" (§2.6).
    d = sup.observe(Observation(host_ms=121000, reachable=False))
    capture._publish_therapy_state(d, None)
    assert capture.STATUS["cpap"]["therapy"] is None
    capture.STATUS.pop("cpap", None)


def test_therapy_end_factory_is_off_unless_configured():
    import capture

    assert capture._therapy_end_factory({}) is None  # absent  -> OFF
    assert capture._therapy_end_factory({"auto_stop": {}}) is None  # present -> still OFF
    assert capture._therapy_end_factory({"auto_stop": {"enabled": False}}) is None


def test_therapy_end_factory_builds_a_sink_with_the_configured_hold():
    import asyncio

    import capture

    f = capture._therapy_end_factory({"auto_stop": {"enabled": True, "flow_eps_lpm": 0.4, "hold_sec": 90}})
    assert f is not None
    sink = f(asyncio.Event())
    assert sink._flow_eps == 0.4 and sink._hold_s == 90.0


def test_resolve_cpap_adapter_maps_a_MAC_to_the_CURRENT_hci(monkeypatch):
    """PERMANENT FIX for adapter renumbering. One reboot on 2026-08-25 moved the Sena hci3 -> hci1 and
    the Intel hci1 -> hci2, so a config saying `hci1` silently changed which radio served the CPAP.
    bleak needs an hciN, so the config may state a MAC and this resolves it EVERY connect."""
    import asyncio

    import capture

    seen = {}

    async def fake_resolve(mac, refresh=False):
        seen["mac"], seen["refresh"] = mac, refresh
        return {"AA:BB:CC:DD:E0:24": "hci1"}.get(mac)

    monkeypatch.setattr(capture.link_rssi, "resolve_hci", fake_resolve)

    assert asyncio.run(capture._resolve_cpap_adapter("AA:BB:CC:DD:E0:24")) == "hci1"
    assert seen["refresh"] is True, "a cached index is exactly the bug — must bypass the cache"

    # A plain hciN name is passed through untouched (back-compat with every existing config).
    assert asyncio.run(capture._resolve_cpap_adapter("hci0")) == "hci0"
    assert asyncio.run(capture._resolve_cpap_adapter(None)) is None

    # An ABSENT radio returns None (BlueZ default) rather than pretending the pin worked.
    assert asyncio.run(capture._resolve_cpap_adapter("AA:BB:CC:DD:EE:FF")) is None


def test_therapy_end_factory_accepts_the_new_flow_eps_lps_key():
    import asyncio

    import capture

    f = capture._therapy_end_factory({"auto_stop": {"enabled": True, "flow_eps_lps": 0.3}})
    assert f(asyncio.Event())._flow_eps == 0.3


def test_therapy_end_factory_prefers_lps_and_ignores_legacy_lpm_when_both_set(caplog):
    import asyncio
    import logging

    import capture

    with caplog.at_level(logging.WARNING):
        f = capture._therapy_end_factory({"auto_stop": {"enabled": True, "flow_eps_lps": 0.3, "flow_eps_lpm": 0.9}})
    assert f(asyncio.Event())._flow_eps == 0.3  # _lps wins; _lpm is NOT averaged or converted
    assert "ignoring flow_eps_lpm" in caplog.text


def test_therapy_end_factory_reads_legacy_lpm_as_Ls_unchanged_with_deprecation_warning(caplog):
    """LOAD-BEARING: the legacy key keeps TODAY's semantics exactly — value read as L/s, never /60.
    vigil's live config sets flow_eps_lpm tuned as L/s, so converting would move the clinical stop
    threshold 60x (the exact harm this migration exists to avoid)."""
    import asyncio
    import logging

    import capture

    with caplog.at_level(logging.WARNING):
        f = capture._therapy_end_factory({"auto_stop": {"enabled": True, "flow_eps_lpm": 0.1}})
    assert f(asyncio.Event())._flow_eps == 0.1  # 0.1 stays 0.1 — NOT 0.1/60
    assert "deprecated" in caplog.text


def test_therapy_end_factory_defaults_flow_eps_when_neither_key_is_set():
    import asyncio

    import capture

    f = capture._therapy_end_factory({"auto_stop": {"enabled": True}})
    assert f(asyncio.Event())._flow_eps == 0.5


# ══ NEVER RUN A KEY HANDSHAKE ON AN UNMEASURED MTU (2026-10-05) ════════════════════════════════════
# At 10:00:22, the first connect after a daemon restart, this path logged `MTU=unknown` — the only
# non-247 connect since 09-20. The handshake that followed ended in a transport error at 10:00:44, and
# from 10:01:17 the AS11 refused the stored key on every poll for a day. Undoing it took physical access.
#
# ⚠️ These tests do NOT assert that fragmentation caused the key rejection. The device's reassembly rule
# is not ours to know, and `MTU=unknown` has two causes (`_acquire_mtu()` raised, or `mtu_size` was
# absent/None/0) so it does not even establish WHICH fired. What is asserted is narrower and sufficient:
# on an unmeasured link, a frame that would be split is refused rather than guessed at.


def _fake_bleak(monkeypatch, *, mtu_size, acquire_raises=0):
    """A `bleak` whose client reports `mtu_size` and whose `_acquire_mtu` fails `acquire_raises` times."""
    import sys
    import types

    state = {"acquires": 0, "writes": []}

    class _Backend:
        async def _acquire_mtu(self):
            state["acquires"] += 1
            if state["acquires"] <= acquire_raises:
                raise RuntimeError("acquire refused")

    class _FakeClient:
        def __init__(self, *a, **k):
            self._backend = _Backend()
            self.mtu_size = mtu_size

        async def connect(self):
            pass

        async def start_notify(self, *a, **k):
            pass

        async def write_gatt_char(self, _ch, data, response=True):
            state["writes"].append(bytes(data))

        async def disconnect(self):
            pass

    fake = types.ModuleType("bleak")
    fake.BleakClient = _FakeClient
    monkeypatch.setitem(sys.modules, "bleak", fake)
    return state


def _frame_163():
    """The real `CheckSessionIntegrity` frame — 163 bytes, built by the shipped builders rather than
    typed, so the size this test reasons about is the size the wire carries."""
    import as11_link as L

    return L.fig_frame(L.VCID_PLAIN_TX, L.check_session_integrity((b"\xab" * 32).hex(), 11))


def test_a_measured_link_sends_the_handshake_frame_in_ONE_write(monkeypatch):
    """The control, and the baseline the 10-05 connect departed from: at a negotiated 247 the 163-byte
    proof frame is a SINGLE ATT write, which is how every successful poll since 09-20 sent it."""
    import asyncio as _a

    import capture

    state = _fake_bleak(monkeypatch, mtu_size=247)
    write, _recv, _dc = _a.run(capture._cpap_ble_connect("AA:BB:CC:DD:EE:FF", "hci0"))
    _a.run(write(_frame_163()))
    assert len(state["writes"]) == 1, f"a measured 247 must not fragment: {len(state['writes'])} writes"


def test_an_UNMEASURED_link_REFUSES_the_handshake_frame_instead_of_splitting_it_nine_ways(monkeypatch):
    """🔴 THE UNIT. `_acquire_mtu` fails every time and `mtu_size` is absent, so the MTU was never
    measured — and the 163-byte frame must be REFUSED, not split into nine writes on a guess.

    The refusal carries the numbers so the journal says what was declined and why, and it is an
    `As11Error`, which the shadow loop already catches — so this is recorded as an ordinary poll failure,
    counted and journalled, and NOT as a key rejection, which it is not."""
    import asyncio as _a

    import as11_pull
    import capture
    import pytest as _p

    state = _fake_bleak(monkeypatch, mtu_size=None, acquire_raises=99)
    write, _recv, _dc = _a.run(capture._cpap_ble_connect("AA:BB:CC:DD:EE:FF", "hci0"))
    with _p.raises(as11_pull.As11Error) as ei:
        _a.run(write(_frame_163()))
    msg = str(ei.value)
    assert "never" in msg and "measured" in msg, msg
    assert "163" in msg and "9 ATT writes" in msg, f"the refusal must name what it declined: {msg}"
    assert state["writes"] == [], "nothing may reach the wire once the frame is refused"
    # 🔴 AND THE RETRY BOUND IS PINNED HERE, not in the retry test — because that one lets the SECOND
    # attempt succeed, so its `break` makes a bound of 2 and a bound of 3 indistinguishable. I planted
    # `(1, 2, 3)` and it survived a suite that claimed to pin "one retry, not a loop". An always-failing
    # acquire is the only input that can see the bound: exactly two attempts, then refuse.
    assert state["acquires"] == 2, (
        "the acquire must be attempted exactly twice before the link is refused — a link that cannot "
        f"report its MTU must not be retried into the night; got {state['acquires']}"
    )


def test_an_unmeasured_link_still_passes_a_frame_that_needs_NO_guess(monkeypatch):
    """The refusal is bounded on purpose. A frame that fits in one write needs no assumption about the
    MTU, so it goes out — refusing the whole link would turn a bad guess into a dead CPAP, which is a
    worse failure than the one being fixed."""
    import asyncio as _a

    import capture

    state = _fake_bleak(monkeypatch, mtu_size=None, acquire_raises=99)
    write, _recv, _dc = _a.run(capture._cpap_ble_connect("AA:BB:CC:DD:EE:FF", "hci0"))
    _a.run(write(b"x" * 20))
    assert state["writes"] == [b"x" * 20], state["writes"]


def test_a_TRANSIENT_acquire_failure_is_RETRIED_and_the_link_is_not_refused(monkeypatch):
    """Re-acquire once, because of what the failure now costs. Before the refusal, a failed acquire only
    made the log vaguer; now it costs the session, so a first failure must get a second chance.

    ⚠️ ONE retry, not a loop: a link that genuinely cannot report its MTU must be refused promptly
    rather than retried into the night. The second attempt succeeding means the frame goes out in one
    write — the fault healed and nothing downstream sees it."""
    import asyncio as _a

    import capture

    state = _fake_bleak(monkeypatch, mtu_size=247, acquire_raises=1)
    write, _recv, _dc = _a.run(capture._cpap_ble_connect("AA:BB:CC:DD:EE:FF", "hci0"))
    _a.run(write(_frame_163()))
    assert state["acquires"] == 2, f"the acquire must be retried exactly once: {state['acquires']}"
    assert len(state["writes"]) == 1, "after a successful re-acquire the link is measured and sends one write"


def _shadow_line(tmp_path, caplog, ble_stream):
    import logging

    async def fake_connect():  # pragma: no cover — the task never runs
        return None

    def fake_create_task(coro):
        coro.close()
        return object()

    ctl = SimpleNamespace(_running=lambda: False, _busy=lambda: False)
    with caplog.at_level(logging.INFO):
        capture._maybe_start_as11_shadow(
            {"as11_detector": {"enabled": True, "poll_interval_sec": 10}, "cpap": {"ble_stream": ble_stream}},
            str(tmp_path / "cfg.yaml"),
            str(tmp_path),
            ctl,
            [],
            load_creds=lambda _p: {"masterPairKey": "00ff", "clientId": "c1", "ble_addr": "AA:BB"},
            connect_factory=fake_connect,
            create_task=fake_create_task,
        )
    return next(r.getMessage() for r in caplog.records if "SHADOW enabled" in r.getMessage())


def test_the_shadow_line_names_NO_radio_as_the_BlueZ_default_never_a_literal_hci1(tmp_path, caplog):
    """API sweep, 2026-12-14: an unconfigured radio used to read as `hci1`, a name nobody chose."""
    line = _shadow_line(tmp_path, caplog, {})
    assert "SHADOW enabled on the BlueZ default radio (poll 10.0s)" in line, line


def test_the_shadow_line_names_the_CONFIGURED_radio(tmp_path, caplog):
    assert "SHADOW enabled on hci2 (poll 10.0s)" in _shadow_line(tmp_path, caplog, {"adapter": "hci2"})
