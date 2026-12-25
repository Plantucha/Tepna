"""The daemon half of auto-start — the session-keyed record, the boot seed, the loop, and the wrapper
that is the only honest source of manual intent."""

from _edf_head import edf_head
import asyncio
import json
import threading
import os

import pytest

import capture
import cpap_live as L
import cpap_stream

# The nights these tests judge are 2026-08-29, and the journal rows must fall INSIDE that night —
# they did not before. A fixed epoch (2026-08-17) only ever worked because `therapy_minutes` summed
# the whole journal regardless of which night it was asked about; scoping it exposed the mismatch.
# Anchored here so the data states the night it belongs to.
import datetime as _d

T0 = _d.datetime.combine(_d.date(2026, 8, 29), _d.time(23, 0)).timestamp() * 1000.0
HDR = "host_ms;prior;state;transition;action;trigger;confidence;reachable;fg_state;x;y;z"


@pytest.fixture(autouse=True)
def _reset():
    capture._STOP.clear()
    capture._CPAP_AUTOSTART.update({"watch": None, "root": None})
    capture._CPAP_THERAPY_END.update({"mono": None, "edge_ms": None, "source": None})
    yield
    capture._STOP.clear()
    capture._CPAP_AUTOSTART.update({"watch": None, "root": None})
    capture._CPAP_THERAPY_END.update({"mono": None, "edge_ms": None, "source": None})


def _journal(root, rows):
    (root / "SESSIONDETECT.csv").write_text("\n".join([HDR] + [f"{ms};i;i;;;i;f;True;{st};0;0;" for ms, st in rows]))


def _in_therapy(root, n=20, t0=T0):
    _journal(root, [(t0 + i * 30_000, "Therapy") for i in range(n)])


# ── the session-keyed record ───────────────────────────────────────────────────────────────────


def test_a_record_for_ANOTHER_session_is_not_matched(tmp_path):
    """🔴 The whole point of keying by therapy-start. Last night's four failed attempts must not be
    counted toward tonight's classification — and a stale record needs no cleanup to be harmless,
    because it is ignored by KEY rather than aged out by timestamp arithmetic."""
    capture._cpap_autostart_save(str(tmp_path), 111.0, manual_stop=True, attempts=4)
    assert capture._cpap_autostart_load(str(tmp_path), 111.0) == (111.0, 4)
    assert capture._cpap_autostart_load(str(tmp_path), 222.0) == (None, 0)


def test_an_absent_record_is_no_decision_and_a_CORRUPT_one_reads_as_STOPPED(tmp_path, caplog):
    """Neither is an error (no raise into the loop). But they are opposite facts: NO record means nothing was
    decided for this session; a record that EXISTS and cannot be read may hold an operator's manual stop,
    and a restart must never overrule that — so it reads as stopped, and the warning names the file
    (ABSENCE-SURVEY c909513fc866: both used to answer `(None, 0)`, re-arming a stopped auto-start)."""
    assert capture._cpap_autostart_load(str(tmp_path), 1.0) == (None, 0)
    p = capture._cpap_autostart_path(str(tmp_path))
    os.makedirs(os.path.dirname(p), exist_ok=True)
    for bad in ("{oops", "[]", "{}", '{"session_ms": "x"}', '{"session_ms": 1, "attempts": "x"}'):
        open(p, "w").write(bad)
        caplog.clear()
        with caplog.at_level("WARNING"):
            assert capture._cpap_autostart_load(str(tmp_path), 1.0) == (1.0, 0), bad
        assert any(p in r.getMessage() and "treated as a manual stop" in r.getMessage() for r in caplog.records), bad


def test_the_record_is_written_atomically(tmp_path):
    capture._cpap_autostart_save(str(tmp_path), 1.0)
    target = capture._cpap_autostart_path(str(tmp_path))
    opened, real = [], open
    import builtins

    builtins.open = lambda p, *a, **k: (opened.append(str(p)), real(p, *a, **k))[1]
    try:
        capture._cpap_autostart_save(str(tmp_path), 2.0, attempts=1, last_error="boom")
    finally:
        builtins.open = real
    assert target not in opened and any(p.endswith(".tmp") for p in opened)
    assert json.loads(open(target).read())["last_error"] == "boom"


def test_an_unwriteable_record_does_not_raise(tmp_path, monkeypatch):
    monkeypatch.setattr(capture.os, "makedirs", lambda *a, **k: (_ for _ in ()).throw(OSError("ro")))
    capture._cpap_autostart_save(str(tmp_path), 1.0)  # must not raise


# ── the boot seed ──────────────────────────────────────────────────────────────────────────────


def test_a_reboot_DURING_therapy_seeds_an_armed_watch(tmp_path):
    _in_therapy(tmp_path)
    w = capture._cpap_autostart_boot(str(tmp_path), T0 + 20 * 30_000)
    assert w.began_at_ms == float(T0) and w.manual_stop_for is None


def test_the_boot_seed_RECOVERS_a_manual_stop_for_the_same_session(tmp_path):
    """🔴 Otherwise the automation overrules the operator by way of a restart: they press stop, the box
    reboots, and it starts again. This is why `manual_stop` is persisted and `fired_for` is not."""
    _in_therapy(tmp_path)
    capture._cpap_autostart_save(str(tmp_path), float(T0), manual_stop=True)
    w = capture._cpap_autostart_boot(str(tmp_path), T0 + 20 * 30_000)
    assert w.manual_stop_for == float(T0)
    assert L.autostart_due(w, T0 + 20 * 30_000)[1].startswith("the operator stopped this session")


def test_fired_for_is_NOT_persisted_so_a_reboot_mid_session_still_starts(tmp_path):
    """A reboot during therapy is precisely when nothing is recording — the daemon holding the stream
    died. Persisting "already started" would suppress the recovery the boot seed exists to perform."""
    _in_therapy(tmp_path)
    capture._cpap_autostart_save(str(tmp_path), float(T0), attempts=0)
    w = capture._cpap_autostart_boot(str(tmp_path), T0 + 20 * 30_000)
    assert w.fired_for is None and w.awaiting_sighting is True
    w = L.observe_start(w, True, T0 + 20 * 30_000)
    assert L.autostart_due(w, T0 + 20 * 30_000)[0] is True


def test_no_journal_seeds_nothing(tmp_path):
    assert capture._cpap_autostart_boot(str(tmp_path), T0).began_at_ms is None


# ── the loop ───────────────────────────────────────────────────────────────────────────────────


def _loop(
    tmp_path,
    therapy_seq,
    op_results,
    *,
    running=False,
    ticks=None,
    running_seq=None,
    paths=None,
    unlinked=None,
    unlink_fn=None,
    notify=None,
    ended_on_flow=None,
):
    """Drive `_cpap_autostart_loop` for len(therapy_seq) cycles with a fake clock and op.

    `running_seq` scripts `is_running()` per tick (holding its last value) so a retention test can
    show a started stream ENDING; `paths`/`unlinked` wire the discard seam. The 30 s tick is the
    TEST clock's step, not the loop's poll_s — passed explicitly so the arithmetic below is
    unchanged from the gate era."""
    calls, t = [], {"ms": T0 + 20 * 30_000}
    seq = list(therapy_seq)
    res = list(op_results)
    rseq = list(running_seq or [])

    async def sleep(_s):
        t["ms"] += 30_000
        if not seq:
            capture._STOP.set()

    async def op(action):
        calls.append(action)
        r = res.pop(0) if res else {"ok": True}
        if isinstance(r, Exception):
            raise r
        return r

    def therapy():
        return seq.pop(0) if seq else None

    def is_running():
        if rseq:
            return rseq.pop(0) if len(rseq) > 1 else rseq[0]
        return running

    def unlink(p):
        (unlinked if unlinked is not None else []).append(p)

    unlink = unlink if unlink_fn is None else unlink_fn

    asyncio.run(
        capture._cpap_autostart_loop(
            root=str(tmp_path),
            op=op,
            is_running=is_running,
            retain_s=120.0,
            hold_s=120.0,
            max_attempts=3,
            get_last_paths=lambda: list(paths or []),
            get_ended_on_flow=ended_on_flow,
            poll_s=30.0,
            sleep=sleep,
            now_ms=lambda: t["ms"],
            get_therapy=therapy,
            unlink=unlink,
            notify=notify,
        )
    )
    return calls


def test_the_boot_seed_runs_off_the_loops_own_thread(tmp_path, monkeypatch):
    """The seed reads the whole session journal, which grows with every poll. On the box it held the loop
    for more than 500 ms at 6 daemon starts on 2026-12-16 and 2026-12-17."""
    seen = []
    real = capture._cpap_autostart_boot
    monkeypatch.setattr(
        capture, "_cpap_autostart_boot", lambda *a: (seen.append((threading.get_ident(), a)), real(*a))[1]
    )
    _in_therapy(tmp_path)
    assert _loop(tmp_path, [True] * 8, [{"ok": True}], running_seq=[False, True]) == ["start"]
    ((ident, (root, _now)),) = seen
    assert root == str(tmp_path)
    assert ident != threading.get_ident(), "the seed ran on the loop's own thread"


def test_the_loop_starts_the_stream_at_the_first_sighting_and_only_once(tmp_path):
    """EAGER: one start, on the first tick that sees therapy — not after a gate."""
    _in_therapy(tmp_path)
    assert _loop(tmp_path, [True] * 8, [{"ok": True}], running_seq=[False, True]) == ["start"]


@pytest.mark.parametrize(
    ("readings", "want"),
    [
        ([None, None, None], []),  # the detector never answered: the journal alone starts nothing
        ([None, None, False, None], []),  # it saw Standby: the old Therapy row described an ended session
        ([None, None, True], ["start"]),  # it saw therapy: a true night starts there
    ],
)
def test_after_a_restart_the_journal_alone_starts_nothing(tmp_path, readings, want):
    """Row 2026-12-25-the-boot-auto-start-reads-an-old-therapy-row-as-running, through the whole loop."""
    _in_therapy(tmp_path)
    assert _loop(tmp_path, readings, [{"ok": True}], running_seq=[False]) == want


def test_a_FALSE_START_is_discarded_journalled_and_costs_an_attempt(tmp_path):
    """The retention half, end to end: our stream starts, ends 60 s later (< retain+hold = 240 s),
    and the loop deletes the fragment's files, saves the spent attempt, and leaves the session
    eligible for a bounded retry."""
    _in_therapy(tmp_path)
    gone = []
    # tick1: start (running False) · tick2: running True · tick3: ended -> judged · tick4+: therapy
    # over, so the (correctly permitted, budget-bounded) retry never re-fires in this fixture
    calls = _loop(
        tmp_path,
        [True, True, True, False, False, False],
        [{"ok": True}],
        running_seq=[False, True, False, False],
        paths=["/x/raw.jsonl", "/x/night.edf"],
        unlinked=gone,
    )
    assert calls == ["start"]
    # Both artifacts, and the acquisition-evidence sidecar that rides beside each. The sidecar is
    # written for a false start too and is not a sink, so nothing else can name it: unnamed, it is an
    # orphan describing an acquisition that was deleted. The real `unlink` raises FileNotFoundError
    # for a sidecar that was never written and the caller swallows it; this fake records the attempt,
    # which is what lets the test see that the attempt is made at all.
    assert gone == ["/x/raw.jsonl", "/x/raw.jsonl.meta.json", "/x/night.edf", "/x/night.edf.meta.json"], (
        "the fragment must leave no orphan"
    )
    rec = json.loads(open(capture._cpap_autostart_path(str(tmp_path))).read())
    assert rec["attempts"] == 1 and rec["last_error"].startswith("false start:")
    assert capture._CPAP_THERAPY_END["mono"] is None, "a false start is not therapy and arms no spool pull"


def test_a_discard_survives_a_missing_file_and_NAMES_a_stubborn_one(tmp_path, caplog):
    """The two failure arms of the unlink: a file never written (or already gone) is silently fine —
    no orphan either way — while a file that CANNOT be removed is a real orphan the operator must
    hear about by name. Neither may kill the loop."""

    def unlink_fn(p):
        if "gone" in p:
            raise FileNotFoundError(p)
        raise OSError("permission denied")

    _in_therapy(tmp_path)
    with caplog.at_level("WARNING"):
        calls = _loop(
            tmp_path,
            [True, True, True, False, False, False],
            [{"ok": True}],
            running_seq=[False, True, False, False],
            paths=["/x/gone.edf", "/x/stuck.edf"],
            unlink_fn=unlink_fn,
        )
    assert calls == ["start"]
    assert "could NOT be removed" in caplog.text and "/x/stuck.edf" in caplog.text
    assert "/x/gone.edf" not in caplog.text.split("could NOT")[1], "the missing file is not an orphan"
    rec = json.loads(open(capture._cpap_autostart_path(str(tmp_path))).read())
    assert rec["attempts"] == 1, "the judgment itself must survive both unlink failures"


def test_a_LONG_session_is_retained_and_spends_nothing(tmp_path):
    """The other direction: a stream that lives past retain+hold ends as a real session — no
    deletion, no attempt."""
    _in_therapy(tmp_path)
    gone = []
    # start at tick1; runs for 8 ticks (8*30 s = 240 s ≥ window) before ending
    calls = _loop(
        tmp_path,
        [True] * 12,
        [{"ok": True}],
        running_seq=[False] + [True] * 8 + [False],
        paths=["/x/raw.jsonl"],
        unlinked=gone,
    )
    assert calls == ["start"] and gone == []
    rec = json.loads(open(capture._cpap_autostart_path(str(tmp_path))).read())
    assert rec["attempts"] == 0
    # THE CONTRACT CHANGED ON PURPOSE (row `2026-12-12-two-therapy-end-detectors-for-one-wu9-edge`).
    # This branch armed the spool trigger until 2026-12-12, and it saw a RETAINED session alone, so a
    # night it judged a false start kept its harvest and lost its pull. `_cpap_loop`'s EndWatch fold
    # is the one publisher now, and this watcher writes no stamp at all.
    assert capture._CPAP_THERAPY_END["mono"] is None, "one detector publishes the edge, and it is not this one"
    assert capture._CPAP_THERAPY_END["source"] is None


def _recorder(sent, result=True):
    async def notify(title, message):
        sent.append((title, message))
        if isinstance(result, Exception):
            raise result
        return result

    return notify


def test_a_RETAINED_session_sends_ONE_night_ended_alert_with_its_span(tmp_path):
    """The CPAP is outside the wearables poller, so its night-ended alert comes from retention.
    The stream starts at 23:10:30 and retention judges it at 23:15:00, 270 s later."""
    _in_therapy(tmp_path)
    sent = []
    _loop(
        tmp_path,
        [True] * 12,
        [{"ok": True}],
        running_seq=[False] + [True] * 8 + [False],
        notify=_recorder(sent),
    )
    assert sent == [
        (
            "Tepna: CPAP night ended",
            "CPAP streamed for 0 h 04 min and stopped at 23:15. The live record on the box runs up to that minute.",
        )
    ]


def test_a_LONG_session_states_hours_and_zero_padded_minutes(tmp_path):
    """150 running ticks of 30 s: start 23:10:30, judged at 00:26:00, so 1 h 15 min."""
    _in_therapy(tmp_path)
    sent = []
    _loop(
        tmp_path,
        [True] * 160,
        [{"ok": True}],
        running_seq=[False] + [True] * 150 + [False],
        notify=_recorder(sent),
    )
    assert len(sent) == 1
    assert sent[0][1].startswith("CPAP streamed for 1 h 15 min and stopped at 00:26."), sent


# ── a link drop is not the end of the night ────────────────────────────────────────────────────

# The stream starts at 23:10:30 and the link drops 270 s later, at 23:15:00.
_DROP = [False] + [True] * 8 + [False]


def test_a_DROPPED_stream_starts_again_and_the_night_gets_ONE_alert_at_its_real_end(tmp_path, caplog):
    """2026-12-13: the link dropped after 1480 s of normal breathing. The loop called it the end of the
    night, sent the alert and never started again, with therapy running for another 5 h 25 min."""
    _in_therapy(tmp_path)
    sent, ends = [], [False, True]
    with caplog.at_level("INFO"):
        calls = _loop(
            tmp_path,
            # 23:10:30 start · 23:15 drop · 23:16 restart · 23:20:30 the flow hold ends the stream ·
            # 23:22:30 the detector reads Standby, which must not send the alert a second time
            [True] * 24 + [False] * 3,
            [{"ok": True}, {"ok": True}],
            running_seq=_DROP + [False, False] + [True] * 8 + [False],
            notify=_recorder(sent),
            ended_on_flow=lambda: ends.pop(0),
        )
    assert calls == ["start", "start"], "one restart, and none after the flow hold ended the stream"
    assert ends == [], "each ended stream was judged once, on its own witness"
    assert [m for _t, m in sent] == [
        "CPAP streamed for 0 h 10 min and stopped at 23:20. The live record on the box runs up to that minute."
    ]
    assert sum("the link DROPPED mid-therapy" in r.getMessage() for r in caplog.records) == 1


def test_a_drop_that_therapy_does_not_outlive_sends_the_alert_with_the_DROP_time(tmp_path):
    """The link can go down with the machine. Then there is no restart, and the night did end."""
    _in_therapy(tmp_path)
    sent = []
    calls = _loop(
        tmp_path,
        [True] * 10 + [False] * 6,
        [{"ok": True}],
        running_seq=_DROP,
        notify=_recorder(sent),
        ended_on_flow=lambda: False,
    )
    assert calls == ["start"]
    assert [m for _t, m in sent] == [
        "CPAP streamed for 0 h 04 min and stopped at 23:15. The live record on the box runs up to that minute."
    ]


def test_a_drop_alone_sends_nothing_and_its_record_names_it(tmp_path):
    _in_therapy(tmp_path)
    sent = []
    _loop(
        tmp_path,
        [True] * 10,
        [{"ok": True}],
        running_seq=_DROP,
        notify=_recorder(sent),
        ended_on_flow=lambda: False,
    )
    assert sent == []
    rec = json.loads(open(capture._cpap_autostart_path(str(tmp_path))).read())
    assert rec == {
        "session_ms": float(T0),
        "manual_stop": False,
        "attempts": 0,
        "last_error": "link dropped mid-therapy",
        "last_attempt_ms": T0 + 30 * 30_000,
    }


def test_a_FALSE_START_sends_no_night_ended_alert(tmp_path):
    _in_therapy(tmp_path)
    sent = []
    _loop(
        tmp_path,
        [True, True, True, False, False, False],
        [{"ok": True}],
        running_seq=[False, True, False, False],
        notify=_recorder(sent),
    )
    assert sent == []


def test_a_FAILING_alert_is_logged_and_the_session_is_still_retained(tmp_path, caplog):
    _in_therapy(tmp_path)
    sent = []
    with caplog.at_level("WARNING"):
        calls = _loop(
            tmp_path,
            [True] * 12,
            [{"ok": True}],
            running_seq=[False] + [True] * 8 + [False],
            notify=_recorder(sent, RuntimeError("ntfy down")),
        )
    assert calls == ["start"] and len(sent) == 1
    assert "night-ended alert failed (RuntimeError: ntfy down)" in caplog.text
    assert capture._CPAP_THERAPY_END["mono"] is None, "the night note runs; the spool stamp is another task's"


def test_the_note_returns_the_delivery_and_False_without_a_notifier():
    sent = []
    assert asyncio.run(capture._cpap_night_ended_note(None, 0.0, 60_000.0)) is False
    assert asyncio.run(capture._cpap_night_ended_note(_recorder(sent, 0), 0.0, 60_000.0)) is False
    assert asyncio.run(capture._cpap_night_ended_note(_recorder(sent, 1), 0.0, 60_000.0)) is True
    assert asyncio.run(capture._cpap_night_ended_note(_recorder(sent, RuntimeError("x")), 0.0, 1.0)) is False
    assert len(sent) == 3, "no notify means no send"


def test_cpap_notify_reads_the_daemon_notifier_at_call_time(monkeypatch):
    sent = []

    class _N:
        async def send(self, title, message):
            sent.append((title, message))
            return 1

    monkeypatch.setattr(capture, "_NOTIFIER", None)
    assert asyncio.run(capture._cpap_notify("t", "m")) is False
    monkeypatch.setattr(capture, "_NOTIFIER", _N())
    assert asyncio.run(capture._cpap_notify("t", "m")) is True
    assert sent == [("t", "m")]


def test_the_loop_does_NOT_start_while_a_stream_is_already_running(tmp_path):
    _in_therapy(tmp_path)
    assert _loop(tmp_path, [True] * 8, [], running=True) == []


def test_a_FAILED_start_retries_within_the_bound_then_stops(tmp_path):
    """Bounded: max_attempts=3 here. An unbounded retry against a refusing device is a radio hammering
    a sleeping room, and the record must show why it stopped."""
    _in_therapy(tmp_path)
    calls = _loop(tmp_path, [True] * 60, [{"ok": False, "error": "no link"}] * 10)
    assert 1 <= len(calls) <= 3, calls
    rec = json.loads(open(capture._cpap_autostart_path(str(tmp_path))).read())
    assert rec["attempts"] == len(calls) and rec["last_error"] == "no link"
    assert rec["session_ms"] == float(T0)


def test_a_THROWING_op_is_recorded_as_a_failure_not_a_crash(tmp_path):
    _in_therapy(tmp_path)
    calls = _loop(tmp_path, [True] * 60, [RuntimeError("bleak exploded")] * 10)
    assert calls
    rec = json.loads(open(capture._cpap_autostart_path(str(tmp_path))).read())
    assert "RuntimeError" in rec["last_error"]


def test_a_stop_signal_mid_loop_exits_without_starting(tmp_path):
    _in_therapy(tmp_path)
    capture._STOP.set()
    assert _loop(tmp_path, [True] * 4, []) == []


# ── manual intent: signalled, never inferred ───────────────────────────────────────────────────


def test_a_HAND_stop_records_manual_intent_for_this_session(tmp_path):
    capture._CPAP_AUTOSTART["watch"] = L.StartWatch(float(T0))
    wrapped = capture._cpap_autostart_wrap_op(_ok_op(), str(tmp_path))
    assert asyncio.run(wrapped("stop")) == {"ok": True}
    assert capture._CPAP_AUTOSTART["watch"].manual_stop_for == float(T0)
    assert json.loads(open(capture._cpap_autostart_path(str(tmp_path))).read())["manual_stop"] is True


def test_a_HAND_stop_is_on_record_WHILE_the_stop_runs(tmp_path):
    """The loop polls while the stop waits for the pump and the link. Without the intent it judged a false
    start and deleted the recording that the person had just ended."""
    capture._CPAP_AUTOSTART["watch"] = L.StartWatch(float(T0))
    during = []

    async def op(_a):
        during.append(capture._CPAP_AUTOSTART["watch"].manual_stop_for)
        return {"ok": True}

    asyncio.run(capture._cpap_autostart_wrap_op(op, str(tmp_path))("start"))
    asyncio.run(capture._cpap_autostart_wrap_op(op, str(tmp_path))("stop"))
    assert during == [None, float(T0)]


def test_ANOTHER_persons_start_is_not_counted_and_its_files_are_not_judged(tmp_path, caplog):
    """The controller answers `already` for a start in progress. The loop read it as its own success, judged
    a false start one poll later, and deleted the files that the controller still named."""
    unlinked = []
    with caplog.at_level("INFO"):
        calls = _loop(
            tmp_path,
            [True, True, True],
            [{"ok": True, "starting": True, "already": True}] * 2,
            running_seq=[False, False, True],
            paths=["/x/earlier_BRP.edf"],
            unlinked=unlinked,
        )
    assert unlinked == []
    assert calls == ["start", "start"], "it asks again until a stream runs"
    w = capture._CPAP_AUTOSTART["watch"]
    assert (w.attempts, w.fired_for) == (0, None)
    assert "stream started" not in caplog.text
    assert "another start has the stream — not counted, not judged" in caplog.text


def test_a_hand_stop_that_FAILS_keeps_the_intent(tmp_path):
    capture._CPAP_AUTOSTART["watch"] = L.StartWatch(float(T0))

    async def op(_a):
        capture._CPAP_AUTOSTART["watch"] = L.StartWatch(float(T0))  # the loop writes its own copy
        raise RuntimeError("the link did not answer")

    with pytest.raises(RuntimeError):
        asyncio.run(capture._cpap_autostart_wrap_op(op, str(tmp_path))("stop"))
    assert capture._CPAP_AUTOSTART["watch"].manual_stop_for == float(T0)
    assert json.loads(open(capture._cpap_autostart_path(str(tmp_path))).read())["manual_stop"] is True


# ── the REAL loop over the REAL controller (board #24360: a click on Start deleted an earlier recording) ──
class _FileSink:
    """A sink that owns one real file, as the EDF writer does."""

    def __init__(self, path):
        self.path = str(path)
        path.write_text("a night")

    def open(self, _channels, _fs):
        pass

    def on_batch(self, _batch):
        pass

    def close(self):
        pass


class _Rig:
    """One controller, one loop, and one clock. `poll()` lets the loop take one poll of 5 s and settle."""

    def __init__(self, tmp_path, *, armed=False):
        self.dir, self.root = tmp_path / "edf", str(tmp_path)
        self.dir.mkdir()
        self.link = asyncio.Event()  # the connect waits on this
        self.link.set()
        self.closed = asyncio.Event()  # the close of the link waits on this
        self.closed.set()
        self.error = None
        self.ms = T0
        self.sent = []
        self._go = asyncio.Queue()
        sinks = {"therapy_end_factory": self._end_sink} if armed else {}
        self.ctl = cpap_stream.LiveStreamController(
            _Bus(),
            self._connect,
            lambda: {"masterPairKey": "aa" * 32, "clientId": "cid"},
            dict,
            pump=self._pump,
            edf_sink_factory=lambda: _FileSink(self.dir / f"n{len(self.files()) + 1}_BRP.edf"),
            **sinks,
        )
        self.op = capture._cpap_autostart_wrap_op(self.ctl.op, self.root)
        self.loop = None

    @staticmethod
    def _end_sink(stop):
        return cpap_stream.TherapyEndSink(stop)

    def files(self):
        return sorted(p.name for p in self.dir.iterdir())

    async def _connect(self):
        await self.link.wait()
        if self.error:
            raise self.error

        async def close():
            await self.closed.wait()

        return None, None, close

    @staticmethod
    async def _pump(*_a, should_stop, **_k):
        await should_stop.wait()

    async def _sleep(self, _s):
        await self._go.get()
        self.ms += 5000

    async def _notify(self, title, _message):
        self.sent.append(title)
        return True

    async def start_loop(self):
        self.loop = asyncio.create_task(
            capture._cpap_autostart_loop(
                root=self.root,
                op=self.ctl.op,
                is_running=self.ctl._running,
                retain_s=120.0,
                hold_s=120.0,
                max_attempts=3,
                get_last_paths=lambda: list(self.ctl.last_sink_paths),
                get_ended_on_flow=lambda: self.ctl.ended_on_flow,
                sleep=self._sleep,
                now_ms=lambda: self.ms,
                get_therapy=lambda: True,
                notify=self._notify,
            )
        )
        await asyncio.sleep(0.05)  # the boot read runs in a thread

    async def poll(self, n=1):
        for _ in range(n):
            self._go.put_nowait(None)
            await asyncio.sleep(0.01)

    async def ends_by_itself(self):
        self.ctl._stop.set()
        await self.ctl._task

    async def done(self):
        if self.loop is not None:
            assert not self.loop.done(), self.loop
            self.loop.cancel()
        await self.ctl.op("stop")


class _Bus:
    def unregister(self, _key):
        pass


@pytest.mark.parametrize("fails", [True, False])
def test_a_CLICK_on_start_keeps_the_recording_of_the_session_before(tmp_path, fails):
    async def go():
        rig = _Rig(tmp_path)
        await rig.op("start")
        await rig.ends_by_itself()
        assert rig.files() == ["n1_BRP.edf"]
        rig.link.clear()
        click = asyncio.create_task(rig.op("start"))
        await asyncio.sleep(0)
        await rig.start_loop()
        await rig.poll(2)  # one poll asks for a start, the next one judges
        assert rig.files() == ["n1_BRP.edf"], "while the click connects"
        rig.error = RuntimeError("Device not found") if fails else None
        rig.link.set()
        assert (await click)["ok"] is not fails
        rig.error = None
        await rig.poll(1)
        assert "n1_BRP.edf" in rig.files(), "after the click"
        await rig.done()

    asyncio.run(go())


def test_a_START_DURING_A_STOP_keeps_the_recording_that_just_ended(tmp_path):
    """The answer `starting` made the loop count a start that never came, and delete the session at its end."""

    async def go():
        rig = _Rig(tmp_path)
        await rig.op("start")
        rig.closed.clear()
        stop = asyncio.create_task(rig.ctl.op("stop"))  # with no record of intent: the loop itself must not delete
        await rig.start_loop()
        await rig.poll(3)
        assert rig.files() == ["n1_BRP.edf"], "while the stop runs"
        rig.closed.set()
        await stop
        await rig.poll(1)
        assert "n1_BRP.edf" in rig.files(), "after the stop"
        await rig.done()

    asyncio.run(go())


def test_a_HAND_stop_of_a_SHORT_stream_keeps_its_recording(tmp_path):
    async def go():
        rig = _Rig(tmp_path)
        await rig.start_loop()
        await rig.poll(2)
        assert rig.ctl._running() and rig.files() == ["n1_BRP.edf"]
        rig.closed.clear()
        stop = asyncio.create_task(rig.op("stop"))
        await asyncio.sleep(0.01)
        await rig.poll(2)
        assert rig.files() == ["n1_BRP.edf"], "while the stop runs"
        rig.closed.set()
        await stop
        await rig.poll(2)
        assert rig.files() == ["n1_BRP.edf"] and not rig.ctl._running(), "after it, with no restart"
        await rig.done()

    asyncio.run(go())


def test_a_HAND_stop_that_WAITS_BEHIND_a_start_of_the_loop_is_not_lost(tmp_path):
    async def go():
        rig = _Rig(tmp_path)
        rig.link.clear()
        await rig.start_loop()
        await rig.poll(1)  # the loop connects
        stop = asyncio.create_task(rig.op("stop"))
        await asyncio.sleep(0.01)
        rig.link.set()
        assert (await stop)["ok"] is True
        await rig.poll(3)
        assert not rig.ctl._running(), "the person said stop, so nothing starts it again"
        await rig.done()

    asyncio.run(go())


def test_a_CLICK_after_a_DROP_does_not_turn_the_drop_into_the_end_of_the_night(tmp_path):
    """The click connects when the loop judges the stream that dropped. `ended_on_flow` must still answer
    for THAT stream: with no answer the loop reads the end of the night and sends the alert."""

    async def go():
        rig = _Rig(tmp_path, armed=True)
        await rig.start_loop()
        await rig.poll(1)
        rig.ms += 3_600_000  # an hour of stream
        await rig.ends_by_itself()  # not by the flow
        rig.link.clear()
        click = asyncio.create_task(rig.op("start"))
        await asyncio.sleep(0)
        await rig.poll(1)
        assert rig.sent == [], "therapy still runs"
        assert rig.files() == ["n1_BRP.edf"]
        rig.link.set()
        await click
        await rig.done()

    asyncio.run(go())


def test_a_hand_START_records_nothing(tmp_path):
    capture._CPAP_AUTOSTART["watch"] = L.StartWatch(float(T0))
    wrapped = capture._cpap_autostart_wrap_op(_ok_op(), str(tmp_path))
    asyncio.run(wrapped("start"))
    assert capture._CPAP_AUTOSTART["watch"].manual_stop_for is None


def test_the_wrapper_is_INERT_when_auto_start_is_off(tmp_path):
    """It ships wrapped unconditionally, so it must be a no-op with no watch — otherwise turning
    auto-start off would still change what the monitor's stop button does."""
    for w in (None, L.StartWatch()):
        capture._CPAP_AUTOSTART["watch"] = w
        assert asyncio.run(capture._cpap_autostart_wrap_op(_ok_op(), str(tmp_path))("stop")) == {"ok": True}
        assert not os.path.exists(capture._cpap_autostart_path(str(tmp_path)))


def test_the_wrapper_passes_the_stream_rate_through(tmp_path):
    seen = []

    async def op(action, **rate):
        seen.append((action, rate))
        return {"ok": True}

    asyncio.run(capture._cpap_autostart_wrap_op(op, str(tmp_path))("start", sample_interval_ms=160))
    assert seen == [("start", {"sample_interval_ms": 160})]


def _ok_op():
    async def op(_a):
        return {"ok": True}

    return op


# ── arming ─────────────────────────────────────────────────────────────────────────────────────


class _Ctl:
    op = staticmethod(_ok_op())

    @staticmethod
    def _running():
        return False


def test_it_is_OFF_by_default_and_says_so(tmp_path, caplog):
    tasks = []
    assert capture._maybe_start_cpap_autostart({}, str(tmp_path), _Ctl(), tasks) is None
    assert tasks == []


def test_arming_creates_the_task_and_honours_the_configured_numbers(tmp_path):
    made = {}

    def fake_task(coro):
        coro.close()
        made["coro"] = True
        return "TASK"

    tasks = []
    cfg = {"cpap": {"ble_stream": {"auto_start": {"enabled": True, "debounce_s": 45, "max_attempts": 2}}}}
    assert capture._maybe_start_cpap_autostart(cfg, str(tmp_path), _Ctl(), tasks, create_task=fake_task) == "TASK"
    assert tasks == ["TASK"] and made["coro"]


def test_arming_wires_the_daemon_notifier_into_the_loop(tmp_path, monkeypatch):
    """Without this wire the loop holds `notify=None` and the CPAP night ends in silence."""
    seen = {}

    def fake_loop(**kw):
        seen.update(kw)

    def fake_keep_running(make_coro, label, *a, **k):
        make_coro()
        return None

    monkeypatch.setattr(capture, "_cpap_autostart_loop", fake_loop)
    monkeypatch.setattr(capture, "keep_running", fake_keep_running)
    cfg = {"cpap": {"ble_stream": {"auto_start": {"enabled": True}}}}
    capture._maybe_start_cpap_autostart(cfg, str(tmp_path), _Ctl(), [], create_task=lambda c: "TASK")
    assert seen["notify"] is capture._cpap_notify
    assert seen["get_ended_on_flow"]() is None, "a controller with no witness claims nothing"


def test_arming_reads_the_flow_witness_of_the_controller_at_call_time(tmp_path, monkeypatch):
    seen = {}
    monkeypatch.setattr(capture, "_cpap_autostart_loop", lambda **kw: seen.update(kw))
    monkeypatch.setattr(capture, "keep_running", lambda make_coro, label, *a, **k: make_coro())
    ctl = _Ctl()
    cfg = {"cpap": {"ble_stream": {"auto_start": {"enabled": True}}}}
    capture._maybe_start_cpap_autostart(cfg, str(tmp_path), ctl, [], create_task=lambda c: "TASK")
    for v in (False, True):
        ctl.ended_on_flow = v
        assert seen["get_ended_on_flow"]() is v


# ── the watchdog tells a failed automation from a missed click ─────────────────────────────────

import cpap_stream_watch as W  # noqa: E402


def _edf(path, n_records, sec, start):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(edf_head(n_records, sec, start=start))


def test_a_FAILED_AUTOMATION_does_not_wear_the_missed_click_label(tmp_path):
    """🔴 On disk the two are byte-identical: an empty edf_dir beside a full therapy session. They
    demand OPPOSITE responses — one is a habit to fix, the other is a bug — so the distinction cannot
    be left to whoever reads the report."""
    _in_therapy(tmp_path, n=720)
    capture._cpap_autostart_save(str(tmp_path), float(T0), attempts=3, last_error="no link")
    got = capture._cpap_stream_watch_row(
        {"cpap": {"ble_stream": {"edf_dir": str(tmp_path / "edf")}}}, str(tmp_path), "2026-08-29"
    )
    assert got["state"] == W.AUTOSTART_FAILED
    assert got["attempts"] == 3 and "no link" in got["detail"]


def test_WITHOUT_a_record_the_same_night_is_still_NEVER_STARTED(tmp_path):
    """An unarmed box has no record, and "nobody clicked" is then the truth rather than a fallback."""
    _in_therapy(tmp_path, n=720)
    got = capture._cpap_stream_watch_row({}, str(tmp_path), "2026-08-29")
    assert got["state"] == W.NEVER_STARTED and "attempts" not in got


def test_a_record_from_a_DIFFERENT_night_cannot_relabel_this_one(tmp_path):
    """The record is keyed by therapy-start. A key outside this journal's own observed span belongs to
    a session these figures do not include — matched by KEY against the journal, not aged out."""
    _in_therapy(tmp_path, n=720)
    capture._cpap_autostart_save(str(tmp_path), float(T0 - 86_400_000), attempts=4, last_error="old")
    got = capture._cpap_stream_watch_row({}, str(tmp_path), "2026-08-29")
    assert got["state"] == W.NEVER_STARTED, "a previous night's failures relabelled tonight"


def test_a_record_does_not_override_a_stream_that_DID_run(tmp_path):
    """Attempts only explain an ABSENT stream. A stream that opened and died early is died-early
    whatever the earlier attempts were — otherwise a retry that eventually succeeded would be
    reported as a failure."""
    _in_therapy(tmp_path, n=720)
    capture._cpap_autostart_save(str(tmp_path), float(T0), attempts=2, last_error="transient")
    _edf(tmp_path / "edf" / "DATALOG" / "20260829" / "a_BRP.edf", 1, 60, "20260829_230500")
    got = capture._cpap_stream_watch_row(
        {"cpap": {"ble_stream": {"edf_dir": str(tmp_path / "edf")}}}, str(tmp_path), "2026-08-29"
    )
    assert got["state"] == W.DIED_EARLY


def test_a_CORRUPT_record_falls_back_to_never_started_rather_than_raising(tmp_path):
    _in_therapy(tmp_path, n=720)
    p = capture._cpap_autostart_path(str(tmp_path))
    os.makedirs(os.path.dirname(p), exist_ok=True)
    for bad in ("{oops", "[1,2]", '{"attempts": "x"}'):
        open(p, "w").write(bad)
        assert capture._cpap_stream_watch_row({}, str(tmp_path), "2026-08-29")["state"] == W.NEVER_STARTED


def test_a_falsy_path_is_skipped_and_cannot_kill_the_loop(tmp_path):
    """The defence that makes the 2026-09-02 crash unrepeatable.

    `unlink(None)` raises TypeError — neither FileNotFoundError nor OSError — so before the fix it
    escaped the discard loop's guard and killed `_cpap_autostart_loop` for the rest of the night, with
    no journal line and no attempt recorded. The producer no longer emits a falsy path; this pins that
    a future sink which does cannot resurrect the outage, and that the REAL fragment beside it is
    still discarded rather than being lost with the crash."""
    _in_therapy(tmp_path)
    gone = []

    def _strict_unlink(p):
        # The real os.unlink's behaviour on the value that caused the outage. A test that quietly
        # accepted None here would pin nothing.
        if not isinstance(p, str):
            raise TypeError(f"unlink() argument must be str, not {type(p).__name__}")
        gone.append(p)

    calls = _loop(
        tmp_path,
        [True, True, True, False, False, False],
        [{"ok": True}],
        running_seq=[False, True, False, False],
        paths=[None, "/x/real.edf"],
        unlink_fn=_strict_unlink,
    )
    assert calls == ["start"], "the loop survived the falsy path and completed its session"
    assert gone == ["/x/real.edf", "/x/real.edf.meta.json"], (
        "the real fragment is still discarded; the falsy one is skipped, never passed to unlink"
    )
    rec = json.loads(open(capture._cpap_autostart_path(str(tmp_path))).read())
    assert rec["attempts"] == 1, "the attempt is still recorded — the loop did not die mid-judgement"
