# tepna-capture — pytest bootstrap
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
# Put capture-host/ on sys.path so tests can `import oxyii` etc. regardless of pytest version/cwd.
import os
import shutil
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

# A caller can hold `GIT_DIR`, and a `git init` in a test would then write to that repository and not to its
# `tmp_path` (tools/git-env.mjs, board #21989). Git names the variables. A box with no git runs no git test.
if shutil.which("git"):
    for _name in subprocess.run(
        ["git", "rev-parse", "--local-env-vars"], check=True, capture_output=True, text=True
    ).stdout.split():
        os.environ.pop(_name, None)


# ── recording subprocess double ──────────────────────────────────────────────────────────────────────
# CAPTURE-HOST-SUBPROCESS-SURFACE-2026-08-04 §2. The whole privileged surface of cpap_harvest reaches
# the outside world through `subprocess.run` or, for a `sudo` command, `proc_util.run_sudo`. So one double for
# both is the unit of work — but only if it RECORDS. A double that accepts an argument and discards it makes the code computing that argument
# unobservable while coverage still reads 100 %, which is the defect this campaign keeps finding.
#
# Note what is deliberately NOT defaulted: `capture_output`, `text` and `timeout` are REQUIRED keyword
# arguments here even though the real `subprocess.run` defaults them. Production passes all three; if a
# change drops one, the real call would silently inherit a default (uncaptured output, bytes instead of
# str, no deadline) and every assertion about the RESULT would still pass. Requiring them turns that
# into a TypeError at the call site instead.
import subprocess as _subprocess

import pytest as _pytest


class RecordedRun:
    """One recorded `subprocess.run` call."""

    def __init__(self, argv, kw):
        self.argv, self.kw = list(argv) if argv is not None else argv, dict(kw)

    @property
    def program(self):
        return self.argv[0] if self.argv else None

    @property
    def sudo(self):
        return bool(self.argv) and self.argv[:2] == ["sudo", "-n"]


class SubprocessRecorder:
    """Replaces `subprocess.run`. `reply` is a callable taking the argv and returning a completed-process
    stand-in, or an exception INSTANCE to raise (so the caller's except-arms can be driven)."""

    def __init__(self):
        self.calls = []
        self.reply = lambda argv: _Completed(0, "", "")

    def __call__(self, argv=None, *, capture_output, text, timeout, **rest):
        self.calls.append(RecordedRun(argv, dict(capture_output=capture_output, text=text, timeout=timeout, **rest)))
        r = self.reply(argv)
        if isinstance(r, BaseException):
            raise r
        return r

    def argv_for(self, program):
        return [c.argv for c in self.calls if c.argv and program in c.argv]

    @property
    def last(self):
        return self.calls[-1]


class _Completed:
    def __init__(self, returncode=0, stdout="", stderr=""):
        self.returncode, self.stdout, self.stderr = returncode, stdout, stderr


@_pytest.fixture(autouse=True)
def _fresh_power_engines():
    """`capture._POWER` holds one per-ring power engine per process — the same object the daemon keeps
    for a whole night. Left alone, a test that drives "Ring" into storm cooldown / backoff / synced-idle
    silently DEFERS the next test's pull and that test fails on a gate it never touched. Guarded: many
    test files never import capture (bleak-free lanes), and the fixture must not become the importer."""
    mod = sys.modules.get("capture")
    if mod is not None and hasattr(mod, "_POWER"):
        mod._POWER.clear()
    yield
    mod = sys.modules.get("capture")
    if mod is not None and hasattr(mod, "_POWER"):
        mod._POWER.clear()


@_pytest.fixture
def recorded_run(monkeypatch):
    """Patches `subprocess.run` in the cpap_harvest module namespace and hands back the recorder."""
    import cpap_harvest

    rec = SubprocessRecorder()
    monkeypatch.setattr(
        cpap_harvest._subprocess if hasattr(cpap_harvest, "_subprocess") else cpap_harvest.subprocess, "run", rec
    )
    # A `sudo` command goes through `proc_util.run_sudo`, which always captures. Without this line a test of
    # a root step starts the real `sudo` of the host.
    monkeypatch.setattr(
        cpap_harvest.proc_util, "run_sudo", lambda argv, **kw: rec(argv, **{"capture_output": True, **kw})
    )
    return rec


@_pytest.fixture
def completed():
    """Factory for a completed-process stand-in, so tests do not each define one."""
    return _Completed


@_pytest.fixture
def timeout_error():
    return _subprocess.TimeoutExpired


# ── recording ASYNC subprocess double ────────────────────────────────────────────────────────────────
# The sibling of SubprocessRecorder for `storage_targets._run`, which goes through
# `asyncio.create_subprocess_exec` rather than `subprocess.run`.
# CAPTURE-HOST-SUBPROCESS-SURFACE-2026-08-04 §4 step 4.
#
# Same rule about defaults: `stdout` and `stderr` are REQUIRED here. The real
# create_subprocess_exec defaults both to None, which means INHERIT — the child would write straight to
# the daemon's own stdout and `communicate()` would hand back None. Every assertion about the returned
# text still passes in that world, because "" and None both stringify to nothing useful. Requiring them
# turns a dropped redirect into a TypeError instead of a silently unread stream.


class _FakeProc:
    def __init__(self, returncode=0, out=b"", err=b""):
        self.returncode, self._out, self._err = returncode, out, err
        self.killed = False

    async def communicate(self, stdin=None):
        return self._out, self._err

    def kill(self):
        self.killed = True

    async def wait(self):
        return self.returncode


class AsyncSubprocessRecorder:
    """Replaces `asyncio.create_subprocess_exec`. `reply` takes the argv list and returns a _FakeProc,
    or an exception INSTANCE to raise so the caller's except-arms are drivable."""

    def __init__(self):
        self.calls = []
        self.reply = lambda argv: _FakeProc(0, b"", b"")

    async def __call__(self, *argv, stdout, stderr, **rest):
        self.calls.append(RecordedRun(list(argv), dict(stdout=stdout, stderr=stderr, **rest)))
        r = self.reply(list(argv))
        if isinstance(r, BaseException):
            raise r
        return r

    def argv_for(self, program):
        return [c.argv for c in self.calls if c.argv and program in c.argv]

    @property
    def last(self):
        return self.calls[-1]


@_pytest.fixture
def recorded_exec(monkeypatch):
    """Patches `asyncio.create_subprocess_exec` in the storage_targets namespace."""
    import storage_targets

    rec = AsyncSubprocessRecorder()
    monkeypatch.setattr(storage_targets.asyncio, "create_subprocess_exec", rec)
    return rec


@_pytest.fixture
def fake_proc():
    return _FakeProc


# ── the alert notifier double ───────────────────────────────────────────────────────────────────────
# THIRTEEN ad-hoc `async def send(self, title, message, **kw): sent.append(title)` doubles existed in
# this suite, and every one of them threw the message and the keywords away. `tools/find_blindspots.py`
# found them by reading the tests; a mutation run then confirmed what it cost — swapping `free_gb` and
# `free_pct` in the "disk low" alert body survives the WHOLE suite (2851 passed), i.e. an alert reading
# "Only 3 GB free (87%)" for a box at 87 GB / 3% is unobservable. So is inverting the sentence that
# capture.py:3243 calls "actively misleading" in its own comment.
#
# The cure is the one `SubprocessRecorder` already uses: record every argument, and let the test assert
# on the ones it cares about. `.titles` keeps the old call sites' shape so converting a test is a
# rename, not a rewrite.
class AlertRecorder:
    """Stands in for the notifier. Records the FULL call — title, message and keywords.

    `deliver` decides the return value (alerts.Notifier.send returns True only when actually sent), so a
    caller that branches on the result can still be driven. Dedupe keys arrive in `kw` and are recorded
    rather than dropped: `key`/`dedupe_sec` are what make an alert fire once per episode instead of once
    per poll, and a double that swallows them cannot tell those two behaviours apart."""

    def __init__(self, deliver=True):
        self.calls = []  # [(title, message, kwargs)]
        self.deliver = deliver

    async def send(self, title, message, **kw):
        self.calls.append((title, message, dict(kw)))
        return self.deliver

    @property
    def titles(self):
        return [t for t, _m, _k in self.calls]

    @property
    def messages(self):
        return [m for _t, m, _k in self.calls]

    @property
    def last(self):
        return self.calls[-1]


@_pytest.fixture
def alert_recorder():
    """Factory, not an instance — several tests need more than one notifier, or one that refuses."""
    return AlertRecorder


# ── leaked module-global events (residue `2026-09-06-runner-gate-events-leak-between-tests`) ─────────
# `capture` carries three module-global `asyncio.Event`s — `_STOP`, `_RECOVER`, `_OXYII_PAUSE` — and
# tests `.set()` them DIRECTLY rather than through `monkeypatch`, so nothing restores them. All three
# gate the runners' loops (`while not _STOP.is_set() and not _RECOVER.is_set() and not
# _OXYII_PAUSE.is_set()`), so one left set makes every later runner test spin in an outer idle gate and
# reach NONE of the code it names — while still passing, because a test that observes nothing looks
# exactly like a test whose subject behaved. Measured: planting either `_RECOVER` or `_OXYII_PAUSE`
# reproduced a run-level plant recording zero observations, byte-identical to a full-suite failure.
#
# TWO MECHANISMS, DELIBERATELY, because they answer different questions:
#   · the RESET (clear before) stops one test's leak reaching the next — it makes the suite correct;
#   · the TRIPWIRE (assert after, naming the test) says WHO leaked — it keeps the suite honest.
# A reset alone would silence this class forever without ever naming a new instance of it, which is
# how the repo accumulates findings it cannot see recur.
#
# THE SET IS DISCOVERED, NOT LISTED. `_capture_events()` introspects the module, so a fourth event
# added later is covered the day it appears. Hard-coding today's three would encode the count as the
# invariant — and the count is exactly what a new leak changes. (Enumerating is also how `_STOP` was
# found at all: grepping the failure only showed the two events that happened to be in one message.)
import asyncio as _asyncio
import threading as _threading


def _capture_events():
    """Every module-global Event on `capture`, as (name, event). Discovered, never listed."""
    import capture as _capture

    return sorted(
        (n, getattr(_capture, n))
        for n in dir(_capture)
        if isinstance(getattr(_capture, n, None), (_threading.Event, _asyncio.Event))
    )


@_pytest.fixture(autouse=True)
def _capture_events_are_not_leaked(request):
    """Reset before, tripwire after. The tripwire runs BEFORE the trailing clear so it can still see
    what the test left; the clear then runs regardless, so one leak cannot cascade.

    ⚠️ THE RESET REPLACES, IT DOES NOT CLEAR, AND THE FLAG WAS NEVER THE WHOLE STATE. An
    `asyncio.Event` also carries a LOOP BINDING: `wait()` binds it to the running loop the first time it
    is reached with the flag unset, and `asyncio.run` then closes that loop. `clear()` resets the flag
    and leaves the binding, so a test that awaited an unset event poisoned the next one to do the same
    in a fresh loop — `RuntimeError: ... is bound to a different event loop`, raised from inside
    `capture.main()`. That surfaced as a `_STOP` LEAK, because the RuntimeError skips the test's own
    trailing clear and this tripwire then fires second, naming the flag instead of the binding
    (2026-09-27, worker gw18; residue
    `2026-09-27-a-module-global-asyncio-event-keeps-its-loop-binding-between-tests`).

    ⚠️ THE REMEDY WAS NOT NEW — IT WAS FILE-LOCAL, AND THAT WAS THE DEFECT. `test_capture_runners.py`
    has carried an autouse `_clean_stop` since the runner work which recreates these events fresh and
    whose comment names this mechanism outright. But `_main_with_cfg`, the helper that actually runs
    `capture.main()`, is IMPORTED by other files and they inherited none of it — `test_starts_sidecar.py`
    imports it and is exactly where this fired. A protection living beside one caller of a shared helper
    does not protect the helper, so the recreation belongs here, in the suite-wide fixture that already
    owns these objects. `_clean_stop` keeps its own broader reset (a Lock and a dozen other globals);
    its three event lines are now redundant rather than wrong.

    A FRESH OBJECT rather than `ev._loop = None`: an unbound event is the state we want and constructing
    one cannot itself bind anything, where reaching into the mixin's private attribute both depends on
    it and would silently stop working if it were renamed. Safe because every reader goes through
    `capture.<name>` at use time — no test binds these objects by name and nothing captures one at
    import, both checked. `type(ev)()` keeps the set DISCOVERED: a `threading.Event` added later is
    reconstructed as one."""
    import capture as _capture

    for _name, ev in _capture_events():
        setattr(_capture, _name, type(ev)())
    yield
    leaked = [n for n, ev in _capture_events() if ev.is_set()]
    for _name, ev in _capture_events():
        ev.clear()
    if leaked and not request.node.get_closest_marker("sets_capture_events"):
        raise AssertionError(
            f"{request.node.nodeid} left {', '.join(leaked)} SET. These are module globals that gate "
            f"the runner loops, so leaving one set makes later runner tests reach none of the code "
            f"they name while still passing. Set them via `monkeypatch`, or clear them in the test. "
            f"A test that sets one AS PART OF ITS SCENARIO declares that with "
            f"`@pytest.mark.sets_capture_events` — the fixture is a reset, not a ban, and the marker "
            f"is what keeps this tripwire silent on correct code and loud on a real leak."
        )


# ── leaked runner STATE dicts (residue `2026-09-09-alert-poller-test-order-dependent`) ───────────────
# The sibling fixture above covers the module-global Events. These three are the other half: plain
# `dict`/`set` globals that the runners accumulate into and that NOTHING restored, so a test's verdict
# depended on which tests ran before it.
#
# THE MEASURED INSTANCE. `test_alert_poller_fires_on_a_sustained_offline_then_recovers` failed with
# `sent == []` inside the diff-scoped mutation gate's clean run and passed in the full suite. The
# mechanism is `_LAST_PULL_OK`: `alert_poller` suppresses the offline alert when a pull completed
# recently (`alerts.powered_off_after_pull` — the ring powers off ~122 s after a doff, which is not an
# outage), and with no alert latched the RECOVERY cannot fire either, so both notices vanish and the
# list is empty. Planting `_LAST_PULL_OK["H10"]` reproduces `sent == []` exactly; planting
# `_IDLE_TIMER_NAMED` does not. Measured over the whole suite, `_LAST_PULL_OK` does accumulate an
# `"H10"` key, so the hazard is reachable and not theoretical.
#
# ⚠️ THE COST IS A GATE THAT REPORTS ON NOTHING. mutmut sees the clean run fail, generates the glob's
# mutants and tests NONE of them, and `mutate_diff.py` then refuses — so the gate reported REFUSED
# about a change it never examined, on a test unrelated to that change (CLAUDE.md §4b's shape).
#
# ⚠️ LISTED, NOT DISCOVERED — the opposite of the Events fixture above, deliberately. An `Event` is
# unambiguously state, so introspection is safe there. A module-global `dict` may be a CONSTANT lookup
# table, and clearing those would break the code under test rather than isolate it. So this set is
# enumerated, and the cost is that a fourth state dict added later is not covered until someone adds it.
#
# ⚠️ RESET ONLY, NO TRIPWIRE — also the opposite of the Events fixture, and for a measured reason. The
# Events tripwire is loud because zero correct tests leave an event set. Here a full-suite sweep counted
# leaks left at teardown by legitimate tests: `_LAST_DATA` 4137, `_IDLE_TIMER_NAMED` 261, `_LAST_PULL_OK` 6.
# A tripwire would convict all of them. (That sweep measured PRESENCE at teardown, not authorship — it
# names the test that ran, not necessarily the one that wrote the key.)
#
# `ADAPTER` IS RESET HERE TOO (board #27865). It is a scalar, so it goes back to its module default `None`
# rather than being cleared. `main()` and a failover write it, and two test files cleared it BEFORE each of
# their own tests only, so their last test handed a pinned radio to whatever file the worker ran next. The
# measured case: `rssi_poller` passes `refresh=True` to `resolve_hci` only with a pin set.
_RUNNER_STATE_GLOBALS = ("_LAST_DATA", "_LAST_PULL_OK", "_IDLE_TIMER_NAMED", "_SILENT_BEHIND_LIVE")


@_pytest.fixture(autouse=True)
def _runner_state_is_not_leaked():
    """Clear the runner's accumulating state globals before AND after each test.

    Before, so a predecessor cannot change this test's verdict; after, so a failure here cannot
    cascade into the next test and be read as a second defect."""
    import capture as _capture

    for _name in _RUNNER_STATE_GLOBALS:
        getattr(_capture, _name).clear()
    _capture.ADAPTER = None
    yield
    for _name in _RUNNER_STATE_GLOBALS:
        getattr(_capture, _name).clear()
    _capture.ADAPTER = None


@_pytest.fixture(autouse=True)
def _no_daemon_lock_outlives_its_test():
    """`capture.main()` keeps its lock until the process ends, and a test run is one process. So each test
    that ran `main()` left one open file and one entry for the tests after it."""
    import daemonlock as _dl

    yield
    while _dl._held:
        os.close(_dl._held.popitem()[1])


@_pytest.fixture(autouse=True)
def _the_cpap_card_is_free():
    """The claim on the card is module state of `cpap_harvest`. A test that calls `_cpap_loop` directly, and
    lets an error escape it, skips the release in `cpap_poller`. The next test would then see a held card."""
    import cpap_harvest as _ch

    _ch._card["holder"] = None
    yield
    _ch._card["holder"] = None


@_pytest.fixture(autouse=True)
def _sample_writer_count_is_not_leaked(request):
    """`writers._open_sample_writers` is a PROCESS-GLOBAL counter (residue
    2026-09-20-open-writer-counter-leaks-across-tests). A test that opens a StreamWriter and never closes
    it leaves it > 0 for every later test in the process — and with it > 0, `capture._now()` takes its
    ABSORB branch on a clock divergence instead of re-anchoring, so a fake-monotonic anchor leaked by an
    earlier test becomes a permanent hours-off `_now()`. That was the second half of the #2715
    mutation-lane failure; the first half (the anchor) is reset by the fixture above this one's sibling.

    Same shape as `_capture_events_are_not_leaked`: reset before, tripwire after, marker to declare a
    deliberate leftover. The reset is what fixes the contamination; the tripwire is what stops the
    next leak from being invisible until a mutation run orders the tests differently."""
    import writers as _w

    _w._open_sample_writers = 0
    yield
    left = _w._open_sample_writers
    _w._open_sample_writers = 0
    if left and not request.node.get_closest_marker("leaves_writers_open"):
        raise AssertionError(
            f"{request.node.nodeid} left writers._open_sample_writers = {left}. It opened a sample writer "
            f"and never closed it, which would make every later test's capture._now() absorb clock steps "
            f"instead of re-anchoring. Close what you open (or use the writer as a context manager); a "
            f"test whose SCENARIO ends with a file open declares that with "
            f"`@pytest.mark.leaves_writers_open`."
        )


@_pytest.fixture(autouse=True)
def _bonding_select_is_the_configured_address(request):
    """`bonding.bluez_address` (2026-09-12) resolves the configured adapter to the address BlueZ lists,
    through `link_rssi.dbus_hci` (a `/sys/class/bluetooth` glob + busctl) and `resolve_hci` (`hcitool dev`).
    Every watchdog / bond / forget test would otherwise spawn those probes on the test host and get an
    answer that depends on ITS radios. Pinned to identity here — the configured address is what
    `select` gets — and the resolver itself is tested, unpinned, in test_bonding.py; test_link_rssi.py
    exercises the sources directly. Guarded like `_fresh_power_engines`: never the importer.

    Saved/restored by hand, NOT via `monkeypatch`: a conftest autouse fixture that REQUESTS
    `monkeypatch` instantiates it ahead of every module-level autouse fixture, so `monkeypatch` is
    torn down LAST — after a module's own reset fixture, which then meets whatever a test patched
    in. Measured: `test_link_distress_wire._reset` called `.clear()` on the `None` its test had
    planted into `_RADIO_EVENTS`."""
    if request.module.__name__ in ("test_bonding", "test_link_rssi"):
        yield
        return
    mod = sys.modules.get("bonding")
    if mod is None:
        yield
        return

    async def identity(adapter_mac):
        return adapter_mac

    async def listed(_adapter_mac):
        # The SAME pin, for the reader that answers whether BlueZ lists the address (`bluez_lists`,
        # 2026-12-02). Identity above means `select` gets the configured address, so the matching
        # answer here is "yes, it aims" — otherwise every watchdog test would ask the HOST's D-Bus
        # which radios it has and read the answer as code behaviour. The watchdog's L2 refusal is
        # tested by patching this name in the test body, which wins over the fixture.
        return True

    async def has_it(_hci):
        # `radio_unlisted` (2026-12-24) asks the same D-Bus view by `hciN`: the pinned radio is listed.
        return False

    async def has_each(hcis):
        return {h: False for h in hcis if h}

    saved, saved_lists, saved_unlisted = mod.bluez_address, mod.bluez_lists, mod.radio_unlisted
    saved_many, mod.radios_unlisted = mod.radios_unlisted, has_each
    mod.bluez_address, mod.bluez_lists, mod.radio_unlisted = identity, listed, has_it
    try:
        yield
    finally:
        mod.bluez_address, mod.bluez_lists, mod.radio_unlisted = saved, saved_lists, saved_unlisted
        mod.radios_unlisted = saved_many


@_pytest.fixture(autouse=True)
def _pymalloc_stats_read_is_pinned(request):
    """`pymalloc_stats.read` calls into CPython and libc through ctypes on every status tick. Left
    alone, every status-loop test makes that native call, so a mutant that breaks a ctypes binding
    crashes the test process in whichever of those tests runs first, and mutmut reads the crash as
    UNDECIDED (#3733). Pinned to an unmeasured answer here, like `_bonding_select_is_the_configured_address`
    above; `test_pymalloc_stats.py` checks the bindings before it makes the real call. Guarded: never
    the importer, and saved/restored by hand for the reason given above."""
    if request.module.__name__ == "test_pymalloc_stats":
        yield
        return
    mod = sys.modules.get("pymalloc_stats")
    if mod is None:
        yield
        return

    def unmeasured():
        return {"arenas": None, "held": None, "live": None, "reason": "pymalloc stats: pinned by the test suite"}

    saved = mod.read
    mod.read = unmeasured
    try:
        yield
    finally:
        mod.read = saved


@_pytest.fixture(autouse=True)
def _no_fsync_barrier_spans_tests():
    """Drain the off-loop fsync worker between tests. Same discipline as the capture-event reset
    above, for the same reason: a PROCESS-GLOBAL side effect that outlives the test that caused it.

    🔴 THE FAILURE THIS CLOSES, measured on `main` 2026-09-10. `writers` runs one daemon thread for
    the whole process (the barrier was moved off the event loop in #2382). A barrier queued by one
    test can therefore fire DURING AN UNRELATED LATER TEST — and
    `test_chaos_ordering.py::test_both_writers_fsync_the_file_BEFORE_the_directory` installs a spy on
    the global `os.fsync`, so the stray barrier was recorded as an extra `'file'` call and the
    ordering assertion read `['dir', 'file']` instead of ending on `'dir'`.

    ⚠️ NOTHING WAS WRONG WITH THE ORDERING IT WAS CHECKING. `cpap_spool` is synchronous throughout —
    `write_part` calls `os.fsync` directly and `promote` fsyncs only the directory — so the
    transactional guarantee held the whole time. The failure was a true report about a false subject,
    which is why it reproduced in CI and not locally: it depends on which tests share a worker
    process and in what order, and xdist distributes them differently every run.

    A drain, not a ban: tests that exercise the real worker are correct to queue barriers, and this
    only guarantees none is still in flight when the next test starts."""
    yield
    import writers

    writers._drain_fsync(timeout=5.0)


@_pytest.fixture(autouse=True)
def _capture_clock_anchor_is_not_leaked():
    """Restore `capture._now()`'s anchor after every test. Same family as the two resets above: a
    PROCESS-GLOBAL side effect written by the CODE, not by the test, so `monkeypatch` never sees it.

    🔴 THE FAILURE THIS CLOSES, measured in the mutation lane of #2715 (2026-09-20). `_now()` predicts
    wall time from an anchor — `_anchor_wall + (monotonic − _anchor_mono)` — and `_reanchor()` writes
    those globals from inside the code. `test_capture_clock*.py` monkeypatch `capture._time` to a fake
    monotonic counter and drive `_now()`; the patch on `_time` is restored, the anchor the code wrote
    under it is not. Every later `_now()` in that process then predicts from a real wall anchor with a
    FAKE monotonic origin — measured four hours off (a file stamped 18:23 UTC in a run at 14:3x UTC).
    Downstream, `test_THE_RING_RESUMES_ITS_FILE_SET…` failed with the resume having HAPPENED (by
    filename collision on the stale stamp) and the "resuming file-set" line never emitted, because
    `resumable_set` judges its window against the leaked `now`. Under xdist the clock tests mostly
    sit on another worker; mutmut's clean baseline is one sequential process, so it saw it every time.

    ⚠️ FOUR NAMES, NOT THE POPULATION. These are the globals `_reanchor()` writes; `capture.py` holds
    other module-level state that tests have been seen to leak the same way (`STATUS`, `ADAPTER`,
    `_RADIO_EVENTS` — `test_failover_planted_wedge` 3/19 under one full run, 19/19 alone). That
    population is not enumerated here; this fixture closes the clock leak it was written for.
    Snapshot before, restore after — never `_reanchor()` here, which would itself write globals."""
    import capture

    keep = {k: getattr(capture, k) for k in ("_anchor_wall", "_anchor_mono", "_anchor_utcoff", "_civil_shift")}
    yield
    for k, v in keep.items():
        setattr(capture, k, v)


@_pytest.fixture(autouse=True)
def _capture_status_is_not_leaked():
    """Restore `capture.STATUS` after every test — the first of the leaked globals the note above names.

    `STATUS` starts as {"devices": {}} and several tests `.clear()` it (test_capture_runners,
    test_capture_coverage_100) without restoring it, while others write `STATUS["devices"][name]` and
    assume the key is there. Which test lands after a clear on the same xdist worker varies from run to run,
    so the failure moved: measured 2026-09-26 on one tree, three full runs, three different sets —
    test_link_distress_wire + test_pull_identity_key, then test_link_distress_wire alone, then five
    test_l3_rebind_target tests, every one `KeyError: 'devices'`, every one green alone.
    Snapshot before the test and put it back after; nothing is written BEFORE the test, so no test's
    starting state changes.

    ⚠️ **DEEP, and the depth is the subtle half — corrected 2026-11-02.** This fixture copied ONE
    level and said so: "each top-level dict copied, so a write into `devices` is undone too". That
    parenthetical holds for a write that ADDS or REBINDS a key in `devices`, and it is false for the
    write production actually makes. `capture._set()` does `STATUS["devices"].setdefault(name, {})` and
    then `d.update(kv)` — in place, at depth TWO — so a one-level snapshot hands back a fresh outer
    dict holding the SAME per-device dicts the test mutated. Measured directly against these two steps:
    a depth-1 addition came back, `connected` and `link_epoch` written through `_set()` did not.

    ⚠️ **It held anyway, for a reason that is not this fixture's.** `STATUS` is `{"devices": {}}` at
    import and every depth-1 addition is restored, so no device key survives into a later test's
    snapshot and nothing reaches the depth the copy missed. That is a property of `capture.py`, not of
    the mechanism here: anything that pre-populates a device — a module-scoped fixture, an import-time
    default, a nested key in `STATUS` itself — makes the leak live with no edit to this file. The
    sibling leak above cost four sessions one day; a one-word copy is the cheaper side of that trade.
    `tests/test_status_snapshot_depth.py` binds the depth, because nothing else observes it."""
    import copy

    import capture

    keep = copy.deepcopy(capture.STATUS)
    yield
    capture.STATUS.clear()
    capture.STATUS.update(keep)


# ── the process timezone ─────────────────────────────────────────────────────────────────────────
import time as _time


def _restore_process_timezone(before, names):
    """Put `TZ` back to `before` and make the C library agree with it.

    `TZ` in the environment and the zone the C library is USING are two different things, and only
    `tzset()` moves the second. So `monkeypatch` cannot restore a zone: it puts the variable back and
    leaves the library where the test left it.

    `names` is `time.tzname` as it was before the test. It is the C library's own answer, and it is why
    the environment alone cannot decide whether anything drifted: a test that sets `TZ`, calls `tzset()`
    and lets `monkeypatch` undo the variable leaves the environment EQUAL to the snapshot and the
    library four hours away from it. The teardown order makes that the ordinary case rather than the
    exotic one — an autouse fixture is set up before the `monkeypatch` the test asked for, so it is
    torn down after it."""
    if os.environ.get("TZ") == before and _time.tzname == names:
        return
    if before is None:
        os.environ.pop("TZ", None)
    else:
        os.environ["TZ"] = before
    _time.tzset()


@_pytest.fixture(autouse=True)
def _process_timezone_is_not_leaked():
    """Restore the process zone after every test, by the helper above.

    A teardown that ends `monkeypatch.delenv("TZ", raising=False)` + `time.tzset()` does not put the
    zone back. With `TZ` absent the C library falls back to `/etc/localtime`, so a suite launched
    `TZ=UTC` runs every later file in the box's own zone while `os.environ["TZ"]` still reads `UTC`.
    Measured on main at `85355bd91`: `TZ=UTC pytest tests/test_nightqc.py
    tests/test_solid_night_inputs.py` → `1 failed, 719 passed`, and the failing test passes alone.
    `test_the_CLOCKSYNC_READER_DECLARES_ITS_ENCODING` compares a parent-process `datetime.timestamp()`
    against a subprocess that reads `TZ` from the environment, so the two disagree by the leaked offset.
    Under xdist the two files usually sit on different workers, which is why it moved from run to run.

    The zone is process state, so this belongs beside the other leak guards above rather than in each
    file that touches `TZ`."""
    before, names = os.environ.get("TZ"), _time.tzname
    yield
    _restore_process_timezone(before, names)


@_pytest.fixture(autouse=True)
def _cpap_stop_grace_is_bounded_for_the_suite():
    """Bound `cpap_stream.STOP_GRACE_S`, whose real value is 5 s: a test that stops a pump which cannot
    see `should_stop` waits the whole grace and still PASSES, so the wait is invisible until something
    meters it.

    The mutation gate meters it. Measured 2026-10-19 against
    `cpap_stream.xǁLiveStreamControllerǁ_start__mutmut_143`, which drops `**kw` from the pump call so
    `should_stop` never arrives: `test_controller_start_is_idempotent_while_running` and
    `test_last_sink_paths_never_yields_a_None_for_an_edf_that_has_no_name_yet` each took 5.00 s and
    passed, and mutmut allows each mutant `(the covering tests' BASELINE durations + 1 s) x 3`, here
    `(1.03 + 1) x 3 = 6.09 s`. Those two waits spent the bound before the run reached the test that
    fails on that mutant 0.01 s later, so the gate recorded the mutant UNDECIDED — unmeasured, never
    killed — and `mutate_diff` refused. The grace is production's number; no test needs to spend it.

    0.2 s is a twentyfold margin over the ~0.01 s a cooperative stop costs here, and the three tests
    that are ABOUT the grace set their own value in the body, which wins over this one.

    Saved and restored by hand rather than through `monkeypatch`, and guarded on an already-imported
    module, for the reasons `_bonding_select_is_the_configured_address` above records."""
    mod = sys.modules.get("cpap_stream")
    if mod is None:
        yield
        return
    saved = mod.STOP_GRACE_S
    mod.STOP_GRACE_S = 0.2
    try:
        yield
    finally:
        mod.STOP_GRACE_S = saved


@_pytest.fixture
def no_host_journal(monkeypatch):
    """Every `loss_audit` journal reader a test does not name reads nothing (see `journal_nulls`)."""
    import journal_nulls

    journal_nulls.install(monkeypatch)


@_pytest.fixture(autouse=True)
def _as11_srp_pow_is_modular():
    """Every `pow` in the AS11 SRP handshake takes its modulus. A call without one raises a 2048-bit
    exponent in full and never returns, so a mutant that drops the modulus would TIME OUT, never fail.
    This guard makes such a call fail at once, in whichever test reaches it first. A call that keeps
    its modulus goes to the builtin unchanged. Saved and restored by hand, like the bonding pin above;
    guarded like it too: no import here."""
    mod = sys.modules.get("as11_link")
    if mod is None:
        yield
        return
    import builtins

    def modular_only(base, exp, modulus=None):
        assert modulus is not None, "a pow without a modulus in the AS11 SRP handshake"
        return builtins.pow(base, exp, modulus)

    had, saved = hasattr(mod, "pow"), getattr(mod, "pow", None)
    mod.pow = modular_only
    try:
        yield
    finally:
        if had:
            mod.pow = saved
        else:
            del mod.pow


@_pytest.fixture(autouse=True)
def _no_link_event_from_another_test():
    """`capture._set` queues each connect and disconnect at module level, and the LINK poller writes the queue. An
    edge of one test would become the first row in the file of the next."""
    yield
    capture = sys.modules.get("capture")
    if capture is not None and hasattr(capture, "_LINK_EVENTS"):
        capture._LINK_EVENTS.clear()
        capture._LINK_EVENTS_DROPPED.clear()
        capture._LINK_RADIO.clear()
