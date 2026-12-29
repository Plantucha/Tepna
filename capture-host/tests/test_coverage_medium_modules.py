# tepna-capture — tests/test_coverage_medium_modules.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# Closes the remaining branches in writers (fsync + the OSError/ValueError close guards), link_rssi
# (the hci resolver + its cache eviction), pull_session (the best-effort MTU acquire), and bonding's
# timed-script reader. Each asserts the behaviour of the specific edge — a durability fsync, a vanished
# adapter, a raising _acquire_mtu — that the happy path never reaches.

import asyncio
import datetime as dt

import pytest

import bonding
import link_rssi
import pull_session
import writers


def _run(coro):
    return asyncio.run(coro)


# ── writers: fsync path + double-close/flush-after-close guards ─────────────────────────────────────
WHEN = dt.datetime(2026, 7, 19, 3, 4, 5, 678000)


def test_stream_writer_fsync_path_and_idempotent_close(tmp_path):
    """fsync=True forces the durability path (flush + os.fsync). close() twice, and flush after close,
    must not raise — the OSError/ValueError guards catch the already-closed handle."""
    p = tmp_path / "x_ECG.txt"
    w = writers.StreamWriter(str(p), "ecg", fsync=True)  # real fsync on a real fd
    w.write_ecg(WHEN, 1_000_000_000, 0.0, 42)
    w.flush()
    w.close()
    w.close()  # -> the except guard
    w.flush()  # flush after close -> guard
    assert p.exists()


@pytest.mark.parametrize(
    "make,write",
    [
        (lambda p: writers.OxyFrameLogWriter(p, fsync=True), lambda w: w.write(WHEN, {"spo2": 95})),
        (lambda p: writers.HostClockLogWriter(p, fsync=True), lambda w: w.write(WHEN, {"trust": "ntp"})),
        (lambda p: writers.LinkLogWriter(p, fsync=True), lambda w: w.write(WHEN, "D", True, -50, 90)),
        (lambda p: writers.Spo2CsvWriter(p, fsync=True), lambda w: w.write(WHEN, 96, 54, 0)),
        # Joined here rather than given a bespoke test: this list IS the contract every sidecar writer is
        # held to, and a new writer that sits outside it is one nobody notices has stopped meeting it.
        (
            lambda p: writers.PmdArrivalLogWriter(p, fsync=True),
            lambda w: w.write(WHEN, "D", "ECG", 1_000_000_000, 1_069_000_000, 10),
        ),
    ],
)
def test_every_sidecar_fsyncs_and_survives_double_close(tmp_path, make, write):
    w = make(str(tmp_path / "s.csv"))
    write(w)
    w.flush()
    w.close()
    w.close()
    w.flush()


# ── link_rssi.resolve_hci ───────────────────────────────────────────────────────────────────────────
def test_parse_hci_dev():
    assert link_rssi.parse_hci_dev("Devices:\n\thci0\tAA:BB:CC:DD:E0:1F\n\thci2\tAA:BB:CC:DD:E0:56\n") == {
        "AA:BB:CC:DD:E0:1F": "hci0",
        "AA:BB:CC:DD:E0:56": "hci2",
    }


def _stub_hcitool(monkeypatch, out):
    async def fake(cmd, timeout=4.0):
        return out

    monkeypatch.setattr(link_rssi, "_run", fake)


def test_resolve_hci_maps_a_configured_mac_and_caches_it(monkeypatch):
    link_rssi._HCI_CACHE.clear()
    _stub_hcitool(monkeypatch, "\thci2\tAA:BB:CC:DD:E0:1F\n")
    assert _run(link_rssi.resolve_hci("AA:BB:CC:DD:E0:1F")) == "hci2"
    assert link_rssi._HCI_CACHE.get("AA:BB:CC:DD:E0:1F") == "hci2"  # cached


def test_resolve_hci_uses_the_cache_without_refresh(monkeypatch):
    link_rssi._HCI_CACHE.clear()
    link_rssi._HCI_CACHE["AA:BB:CC:DD:EE:FF"] = "hci9"
    called = {"n": 0}

    async def fake(cmd, timeout=4.0):
        called["n"] += 1
        return ""

    monkeypatch.setattr(link_rssi, "_run", fake)
    assert _run(link_rssi.resolve_hci("AA:BB:CC:DD:EE:FF")) == "hci9"
    assert called["n"] == 0, "a cached lookup must not shell out"


def test_resolve_hci_none_adapter_takes_the_first_controller(monkeypatch):
    link_rssi._HCI_CACHE.clear()
    _stub_hcitool(monkeypatch, "\thci0\tAA:AA:AA:AA:AA:AA\n")
    assert _run(link_rssi.resolve_hci(None)) == "hci0"


def test_resolve_hci_none_adapter_takes_the_first_of_several_controllers(monkeypatch):
    """One listed controller cannot tell the first from the last (Tern HXT-32)."""
    link_rssi._HCI_CACHE.clear()
    monkeypatch.setattr(link_rssi, "sysfs_hci", lambda: {})
    _stub_hcitool(monkeypatch, "\thci1\tAA:AA:AA:AA:AA:AA\n\thci0\tBB:BB:BB:BB:BB:BB\n\thci3\tCC:CC:CC:CC:CC:CC\n")
    assert _run(link_rssi.resolve_hci(None)) == "hci1"


def test_resolve_hci_returns_none_when_no_controllers(monkeypatch):
    link_rssi._HCI_CACHE.clear()
    _stub_hcitool(monkeypatch, "")
    assert _run(link_rssi.resolve_hci("AA:BB:CC:DD:E0:1F")) is None


def test_resolve_hci_evicts_a_vanished_adapter_from_the_cache(monkeypatch):
    """A configured adapter that used to resolve but is now absent must be dropped from the cache, not
    keep serving a stale index — the exact 2026-07-18 hci re-enumeration bug."""
    link_rssi._HCI_CACHE.clear()
    link_rssi._HCI_CACHE["AA:BB:CC:DD:E0:1F"] = "hci2"  # stale entry
    _stub_hcitool(monkeypatch, "\thci0\tAA:BB:CC:DD:E0:56\n")  # our adapter no longer listed
    assert _run(link_rssi.resolve_hci("AA:BB:CC:DD:E0:1F", refresh=True)) is None
    assert "AA:BB:CC:DD:E0:1F" not in link_rssi._HCI_CACHE, "stale index must be evicted"


def test_read_rssi_returns_none_without_a_helper_or_device(monkeypatch):
    monkeypatch.setattr(link_rssi.os.path, "exists", lambda _p: False)
    assert _run(link_rssi.read_rssi("AA:BB:CC:DD:E0:1F", "AA:BB:CC:DD:E0:1A")).dbm is None
    assert _run(link_rssi.read_rssi("AA:BB:CC:DD:E0:1F", "")).dbm is None


# ── pull_session: the best-effort MTU acquire ───────────────────────────────────────────────────────
def test_pull_acquires_mtu_when_the_backend_offers_it(tmp_path, monkeypatch):
    """The _backend._acquire_mtu() call (best-effort, reporting only). Both the success and the
    raising path must leave the pull unaffected."""
    from tests.test_pull_session import FakeRing, FakeDevice

    class _Backend:
        def __init__(self, boom):
            self.boom = boom

        async def _acquire_mtu(self):
            if self.boom:
                raise RuntimeError("mtu nope")

    for boom in (False, True):
        ring = FakeRing(["20260719010000"], b"\x01\x03" + b"z" * 90)
        ring._backend = _Backend(boom)

        async def find(*a, **k):
            return FakeDevice()

        monkeypatch.setattr(pull_session.BleakScanner, "find_device_by_filter", find)
        monkeypatch.setattr(pull_session, "BleakClient", lambda dev, **kw: ring)

        async def no_sleep(_s):
            return None

        monkeypatch.setattr(pull_session.asyncio, "sleep", no_sleep)
        # A per-iteration out dir: the two iterations pull the SAME session stamp, and the pull now skips
        # a session already on disk at the same size (idempotency) — so a shared dir would make the second
        # pull a no-op. Independent dirs keep each iteration a real pull, which is what this test checks.
        outdir = tmp_path / f"boom{boom}"
        outdir.mkdir()  # _pull_once (unlike pull()) doesn't makedirs
        got = _run(pull_session._pull_once("A", str(outdir), "latest", 0, None, "0000"))
        assert len(got) == 1, f"acquire boom={boom} must not affect the pull"


# ── bonding._delayed_script: data drain + timeout kill ──────────────────────────────────────────────
def test_delayed_script_collects_stdout_and_survives_a_wait_timeout(monkeypatch):
    reads = [b"Device AA:BB Polar\n", b""]  # one chunk then EOF

    class _P:
        returncode = None

        class _S:
            async def read(self, _n):
                return reads.pop(0)  # strict: a read after EOF raises instead of spinning

        stdout = _S()

        class _I:
            def write(self, _b):
                pass

            async def drain(self):
                pass

            def close(self):
                pass

        stdin = _I()

        async def wait(self):
            raise asyncio.TimeoutError  # -> the except: proc.kill()

        def kill(self):
            pass

    async def fake(*a, **k):
        return _P()

    monkeypatch.setattr(bonding.asyncio, "create_subprocess_exec", fake)

    async def no_sleep(_s):
        return None

    monkeypatch.setattr(bonding.asyncio, "sleep", no_sleep)
    out = _run(bonding._delayed_script([(0.1, "scan on"), (0, "quit")]))
    assert "Polar" in out, "collected stdout must survive the wait-timeout kill path"


# ── writers: periodic-flush cadence + the close-guard excepts ────────────────────────────────────────
class _RaisingFh:
    """A file handle that raises on flush/close/fileno — drives the writers' OSError/ValueError guards,
    which closing an already-closed real file cannot (Python's fh.close() is idempotent, never raises)."""

    def write(self, _s):
        pass

    def flush(self):
        raise OSError("disk gone")

    def fileno(self):
        raise ValueError("closed")

    def close(self):
        raise OSError("close failed")


@pytest.mark.parametrize(
    "make,write",
    [
        (lambda p: writers.StreamWriter(p, "ecg", fsync=False), lambda w: w.write_ecg(WHEN, 1, 0.0, 1)),
        (lambda p: writers.OxyFrameLogWriter(p, fsync=False), lambda w: w.write(WHEN, {"spo2": 95})),
        (lambda p: writers.HostClockLogWriter(p, fsync=False), lambda w: w.write(WHEN, {"trust": "x"})),
        (lambda p: writers.LinkLogWriter(p, fsync=False), lambda w: w.write(WHEN, "D", True, -1, 1)),
        (lambda p: writers.Spo2CsvWriter(p, fsync=False), lambda w: w.write(WHEN, 96, 54, 0)),
        (
            lambda p: writers.PmdArrivalLogWriter(p, fsync=False),
            lambda w: w.write(WHEN, "D", "ECG", 1_000_000_000, 1_069_000_000, 10),
        ),
    ],
)
def test_a_writer_close_swallows_a_raising_handle(tmp_path, make, write):
    """close() must never propagate — a failing flush/fsync/close during teardown would mask the real
    error that caused the shutdown."""
    w = make(str(tmp_path / "w.txt"))
    write(w)
    w._fh = _RaisingFh()
    w.close()  # must not raise despite the handle raising on flush AND close


@pytest.mark.parametrize(
    "make,write",
    [
        (lambda p: writers.OxyFrameLogWriter(p, flush_interval=0, fsync=False), lambda w: w.write(WHEN, {"spo2": 9})),
        (
            lambda p: writers.HostClockLogWriter(p, flush_interval=0, fsync=False),
            lambda w: w.write(WHEN, {"trust": "x"}),
        ),
        (lambda p: writers.LinkLogWriter(p, flush_interval=0, fsync=False), lambda w: w.write(WHEN, "D", True, -1, 1)),
        (lambda p: writers.Spo2CsvWriter(p, flush_interval=0, fsync=False), lambda w: w.write(WHEN, 96, 54, 0)),
        (
            lambda p: writers.PmdArrivalLogWriter(p, flush_interval=0, fsync=False),
            lambda w: w.write(WHEN, "D", "ECG", 1_000_000_000, 1_069_000_000, 10),
        ),
    ],
)
def test_zero_flush_interval_flushes_on_every_write(tmp_path, make, write):
    """flush_interval=0 means the periodic-flush branch fires on EVERY write — counted on `flush()`
    itself, before `close()` gets its own flush in. (Until 2026-09-25 nothing here was asserted, so
    a writer that never flushed until close passed as 'flushes on every write'.)"""
    w = make(str(tmp_path / "w.txt"))
    flushes = []
    real_flush = w.flush
    w.flush = lambda: (flushes.append(1), real_flush())[1]
    write(w)
    write(w)
    assert len(flushes) == 2, "two writes at interval 0 must flush twice"
    w.close()


# ── link_rssi.read_rssi full path ───────────────────────────────────────────────────────────────────
def test_read_rssi_parses_a_helper_reading(monkeypatch):
    monkeypatch.setattr(link_rssi.os.path, "exists", lambda _p: True)

    async def fake_resolve(mac, refresh=False):
        return "hci0"

    monkeypatch.setattr(link_rssi, "resolve_hci", fake_resolve)

    async def fake_run(cmd, timeout=4.0):
        return "RSSI return value: -63", None

    monkeypatch.setattr(link_rssi, "_run_why", fake_run)
    monkeypatch.setattr(link_rssi, "_MODE", None)
    v = _run(link_rssi.read_rssi("AA:BB:CC:DD:E0:1F", "AA:BB:CC:DD:E0:1A")).dbm
    assert v == -63


def test_read_rssi_none_when_the_adapter_cannot_be_resolved(monkeypatch):
    monkeypatch.setattr(link_rssi.os.path, "exists", lambda _p: True)

    async def no_hci(mac, refresh=False):
        return None

    monkeypatch.setattr(link_rssi, "resolve_hci", no_hci)
    assert _run(link_rssi.read_rssi("AA:BB:CC:DD:E0:1F", "AA:BB:CC:DD:E0:1A")).dbm is None


def test_read_rssi_none_when_both_privilege_modes_fail(monkeypatch):
    monkeypatch.setattr(link_rssi.os.path, "exists", lambda _p: True)

    async def fake_resolve(mac, refresh=False):
        return "hci0"

    monkeypatch.setattr(link_rssi, "resolve_hci", fake_resolve)

    async def fake_run(cmd, timeout=4.0):
        return "", None  # helper yields nothing -> parse None

    monkeypatch.setattr(link_rssi, "_run_why", fake_run)
    monkeypatch.setattr(link_rssi, "_MODE", "direct")
    assert _run(link_rssi.read_rssi("AA:BB:CC:DD:E0:1F", "AA:BB:CC:DD:E0:1A")).dbm is None
    assert link_rssi._MODE is None, "both modes failing must clear the cached mode for a fresh re-probe"


def test_pull_session_main_parses_argv_and_drives_pull(monkeypatch):
    """Every argv value must reach pull() at the RIGHT POSITION, and every default must be the
    documented one. The previous version of this test recorded all seven arguments and asserted two
    (address, which), so `out`, the offset, `adapter`, `serial` and `wait` were captured and discarded —
    the exact shape that leaves code unobservable while coverage still reads 100% because the line
    ran. Mutation testing found ~30 survivors here: every argparse default, both `type=int` casts,
    `required=True` on both mandatory flags, and six re-orderings of the positional call.
    """
    seen = {}

    async def fake_pull(*a, **k):
        seen["args"] = a
        seen["kwargs"] = k
        return []

    monkeypatch.setattr(pull_session, "pull", fake_pull)
    import sys as _sys

    # ── 1 · minimal argv: pins every DEFAULT, and the position each lands in ──────────────────────
    monkeypatch.setattr(_sys, "argv", ["pull_session.py", "--address", "AA:BB", "--out", "/tmp/x"])
    pull_session.main()
    assert seen["args"] == ("AA:BB", "/tmp/x", "latest", 0, None, "0000", 0), (
        "argv -> pull() must preserve (address, out, which, ftype, adapter, serial, wait) with the "
        "documented defaults; a changed default or a swapped position lands here"
    )
    assert seen["kwargs"] == {"report": {"incomplete": []}}, (
        "main passes positionally, plus the one report dict that decides its exit code"
    )
    # types, not just values: `type=int` dropped would deliver the string "0"
    assert isinstance(seen["args"][3], int) and not isinstance(seen["args"][3], bool)
    assert isinstance(seen["args"][6], int) and not isinstance(seen["args"][6], bool)

    # ── 2 · full argv: pins that each flag reaches its OWN position, not merely that some did ─────
    monkeypatch.setattr(
        _sys,
        "argv",
        [
            "pull_session.py",
            "--address",
            "CC:DD",
            "--out",
            "/tmp/y",
            "--which",
            "all",
            "--adapter",
            "hci1",
            "--serial",
            "1234",
            "--wait",
            "45",
        ],
    )
    pull_session.main()
    # ⚠️ POSITION 3 IS NOW A CONSTANT 0, not an argv value. `--ftype` is gone: it was never a file
    # type, it was this frame's byte OFFSET, and the daemon has no reason to resume mid-file. The
    # position is still pinned — a transposition moving another value into it would fail — but this
    # test no longer proves that slot is WIRED to anything, because nothing selects it.
    assert seen["args"] == ("CC:DD", "/tmp/y", "all", 0, "hci1", "1234", 45)
    # every value distinct above, so a transposition cannot pass by coincidence
    assert len(set(map(str, seen["args"]))) == 7


@pytest.mark.parametrize("missing", ["--address", "--out"])
def test_pull_session_main_requires_address_and_out(monkeypatch, missing):
    """Both flags are required=True. Dropping either requirement makes argparse hand pull() a None
    instead of exiting, which is how a pull silently runs against no device or writes nowhere."""
    argv = ["pull_session.py", "--address", "AA:BB", "--out", "/tmp/x"]
    i = argv.index(missing)
    del argv[i : i + 2]

    called = False

    async def fake_pull(*a, **k):
        nonlocal called
        called = True
        return []

    monkeypatch.setattr(pull_session, "pull", fake_pull)
    import sys as _sys

    monkeypatch.setattr(_sys, "argv", argv)
    with pytest.raises(SystemExit) as e:
        pull_session.main()
    assert e.value.code == 2, "argparse exits 2 on a missing required flag"
    assert not called, "pull() must not run when a required flag is absent"


def test_pull_session_main_routes_the_ppg_probe_and_leaves_pull_UNTOUCHED(monkeypatch):
    """`--probe-ppg-list` is the owner-authorised first contact with the raw-PPG family, and it must
    reach `probe_ppg_list` with the argv values at the right positions — while `pull()` is never
    called. Routing it into the ordinary pull would send FILE_START frames to an unprobed family,
    which is the one thing the dry-path guard exists to prevent."""
    seen = {}

    async def fake_probe(*a, **k):
        seen["args"], seen["kwargs"] = a, k
        return []

    def boom_pull(*a, **k):
        raise AssertionError("the probe path must NOT drive pull()")

    monkeypatch.setattr(pull_session, "probe_ppg_list", fake_probe)
    monkeypatch.setattr(pull_session, "pull", boom_pull)
    import sys as _sys

    monkeypatch.setattr(
        _sys,
        "argv",
        [
            "pull_session.py",
            "--address",
            "EE:FF",
            "--out",
            "/tmp/z",
            "--adapter",
            "hci1",
            "--serial",
            "4321",
            "--probe-ppg-list",
        ],
    )
    with pytest.raises(SystemExit) as exc:
        pull_session.main()
    assert exc.value.code == 0, "a completed probe exits clean"
    assert seen["args"] == ("EE:FF", "hci1", "4321"), "argv -> probe_ppg_list must preserve (address, adapter, serial)"


def test_pull_session_main_still_REFUSES_family_ppg_without_the_probe_flag(monkeypatch):
    """The guard stays the default. Without `--probe-ppg-list`, `--family ppg` prints what it WOULD
    send and exits without connecting — so an ordinary run can never become a live first contact by
    accident, which is what deleting the guard would have allowed."""

    def boom(*a, **k):
        raise AssertionError("nothing may reach the ring on the dry path")

    monkeypatch.setattr(pull_session, "pull", boom)
    monkeypatch.setattr(pull_session, "probe_ppg_list", boom)
    import sys as _sys

    monkeypatch.setattr(
        _sys, "argv", ["pull_session.py", "--address", "EE:FF", "--out", "/tmp/z", "--family", "ppg", "--list"]
    )
    with pytest.raises(SystemExit) as exc:
        pull_session.main()
    assert exc.value.code == 0
