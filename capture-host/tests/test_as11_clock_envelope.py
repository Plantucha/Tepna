"""The AS11 clock offset reaching the acquisition envelope.

The measurement has existed since the RTC probe; the envelope has carried a `clock_offset` field the
whole time; the live stream never passed one. So every envelope said UNKNOWN while AS11CLOCK.csv sat
beside the capture holding the answer, and a reconciliation joining a device-stamped EDF to a
host-stamped night read the AS11's ~21 fast minutes as a real gap."""

import random
import types

import acq_evidence as ae
import as11_clock as A
import capture
import pytest

HDR = "host_wall;host_epoch_s;device_iso;device_epoch_s;offset_s"
H0 = 1_787_000_000.0
AHEAD_S = 1260.0  # the AS11 reads ~21 min FAST — measured on this box


def _sidecar(n=10, ahead=AHEAD_S, step=30.0):
    return "\n".join([HDR] + [f"w;{H0 + i * step};iso;{H0 + i * step + ahead};{-ahead}" for i in range(n)])


def test_THE_SIGN_IS_FLIPPED_and_a_magnitude_only_test_would_not_notice():
    """🔴 The two conventions are opposite and this is the only place they meet.

      · `analyze` returns median(host - device) → NEGATIVE when the device runs ahead.
      · `ClockOffset.offset_sec` is documented POSITIVE when the device reads LATER.

    A consumer doing declare-never-correct with the sign backwards shifts the WRONG WAY and turns a
    21-minute discrepancy into a 42-minute one — which still looks like a plausible clock story. So
    this asserts the sign explicitly; `abs(...) == 1260` would pass under both conventions and is
    exactly the assertion that would let the defect ship."""
    got = A.offset_for_envelope(_sidecar())
    assert got["offset_sec"] == AHEAD_S, "the device reads LATER, so the envelope must be POSITIVE"
    raw = A.analyze([(H0 + i * 30.0, H0 + i * 30.0 + AHEAD_S) for i in range(10)])
    assert raw["offset_s"] == -AHEAD_S, "analyze's own convention changed; the flip here must follow"


def test_a_device_running_SLOW_is_reported_negative():
    """The mirror. Pinned so the flip is a negation, not a hardcoded direction for this one device."""
    assert A.offset_for_envelope(_sidecar(ahead=-45.0))["offset_sec"] == -45.0


def test_measured_at_is_the_NEWEST_anchor_in_FLOATING_ms():
    """Staleness is the consumer's to judge, and it judges against the newest anchor — the oldest
    would make a fresh measurement look stale by the length of the session. Floating per Clock §1: a
    real-UTC value here would be an hour out in summer and read as a plausible clock story."""
    got = A.offset_for_envelope(_sidecar(n=10))
    import datetime as dt

    last = H0 + 9 * 30.0
    t = dt.datetime.fromtimestamp(last)
    want = (
        dt.datetime(
            t.year, t.month, t.day, t.hour, t.minute, t.second, t.microsecond, tzinfo=dt.timezone.utc
        ).timestamp()
        * 1000.0
    )
    assert got["measured_at_ms"] == want
    assert got["reference"] == "host-wall" and got["method"] == "GetDateTime"


def test_TOO_FEW_ANCHORS_is_None_never_a_zero():
    """`analyze` refuses below two anchors, and this must refuse for the same reason. A zero would
    assert a measured agreement that never happened — and `ClockOffset.measured` gates on
    `offset_sec is not None` precisely because 0.0 is a legitimate MEASURED result."""
    assert A.offset_for_envelope(HDR) is None
    assert A.offset_for_envelope("") is None
    assert A.offset_for_envelope(None) is None
    assert A.offset_for_envelope(_sidecar(n=1)) is None


def test_blank_and_torn_rows_are_skipped_not_counted():
    """A failed device read writes a row with a blank device column — it is not an anchor."""
    text = _sidecar(n=3) + f"\nw;{H0 + 200};;;\nw;bad;iso;also-bad;\ntorn"
    got = A.offset_for_envelope(text)
    assert got["offset_sec"] == AHEAD_S


def test_a_refusing_analyze_yields_None_rather_than_a_partial_record():
    assert A.offset_for_envelope(_sidecar(), analyze_fn=lambda _r: {"ok": False}) is None
    assert A.offset_for_envelope(_sidecar(), analyze_fn=lambda _r: {"ok": True, "offset_s": None}) is None


# ── the daemon side ────────────────────────────────────────────────────────────────────────────


def test_the_provider_builds_a_ClockOffset_the_envelope_can_carry(tmp_path):
    (tmp_path / "AS11CLOCK.csv").write_text(_sidecar())
    got = capture._as11_clock_offset(str(tmp_path))
    assert isinstance(got, ae.ClockOffset)
    assert got.offset_sec == AHEAD_S and got.measured is True
    assert got.reference == "host-wall" and got.method == "GetDateTime"


def test_NO_SIDECAR_is_ClockOffset_unknown_not_a_zero(tmp_path):
    """A detector that never ran has measured nothing. `unknown()` says that; a zero would claim the
    clocks were checked and agreed."""
    got = capture._as11_clock_offset(str(tmp_path))
    assert got.offset_sec is None and got.measured is False
    assert got.reference == ae.UNKNOWN and got.method == ae.UNKNOWN


def test_a_sidecar_too_short_to_measure_is_also_unknown(tmp_path):
    (tmp_path / "AS11CLOCK.csv").write_text(_sidecar(n=1))
    assert capture._as11_clock_offset(str(tmp_path)).measured is False


def test_the_envelope_carries_the_offset_end_to_end(tmp_path):
    """The join this whole unit exists for: the assembled envelope reports the measured offset instead
    of UNKNOWN, so a reconciliation reads a known clock difference rather than a 21-minute gap."""
    import acq_evidence_cpap

    (tmp_path / "AS11CLOCK.csv").write_text(_sidecar())
    env = acq_evidence_cpap.assemble_live(
        {"session_id": "s1", "device_id": "AS11", "closed": True},
        clock_offset=capture._as11_clock_offset(str(tmp_path)),
    )
    assert env.clock_offset.offset_sec == AHEAD_S and env.clock_offset.measured is True


def test_WITHOUT_the_offset_the_same_envelope_still_says_unknown(tmp_path):
    """The control for the test above: it must be the offset that changes the envelope, not the
    assembly. Without it, `assemble_live` fills `ClockOffset.unknown()` exactly as it did before."""
    import acq_evidence_cpap

    env = acq_evidence_cpap.assemble_live({"session_id": "s1", "device_id": "AS11", "closed": True})
    assert env.clock_offset.measured is False


def test_a_NON_FINITE_column_is_not_an_anchor():
    """`inf`/`nan` parse as floats but are not measurements. `analyze` drops them for the same reason;
    letting one through here would put a non-finite into the median and poison the offset silently."""
    text = _sidecar(n=3) + f"\nw;inf;iso;{H0};0\nw;{H0};iso;nan;0\nw;-inf;iso;-inf;0"
    got = A.offset_for_envelope(text)
    assert got["offset_sec"] == AHEAD_S, "a non-finite row reached the estimator"


def test_anchor_rows_drops_a_non_finite_value_in_EITHER_column():
    """Tern HXT-29: `analyze` drops a non-finite anchor too, so the median test above passes without
    the device-column check here. `cpap_clock_companion` reads these rows directly, so pin the list."""
    text = f"{HDR}\nw;100.0;iso;200.0;0\nw;101.0;iso;nan;0\nw;102.0;iso;inf;0\nw;nan;iso;203.0;0\nw;-inf;iso;204.0;0\n"
    text += "w;105.0;iso;205.5;0"
    assert A.anchor_rows(text) == [(100.0, 200.0), (105.0, 205.5)]


# ── the provider, at the seam where the stream emits its envelope ───────────────────────────────


def test_a_THROWING_provider_records_the_offset_as_UNKNOWN_not_as_a_failure():
    """🔴 The envelope is a REPORT ABOUT the acquisition. A clock measurement we could not read must
    degrade to "not measured" — it must never sink the envelope, and least of all the capture, which
    by then is already on disk."""
    import cpap_stream

    seen = {}

    class _Raw:
        path = None

        @staticmethod
        def acq_facts():
            return {"session_id": "s1", "device_id": "AS11", "closed": True}

        @staticmethod
        def close():
            pass

    class _Counters:
        total_lost = sink_errors = foreign_stream = 0

        @staticmethod
        def summary():
            return {"samples_ok": 10}

    def _boom():
        raise RuntimeError("sidecar unreadable")

    def _out(ev):
        seen["ev"] = ev

    cpap_stream._emit_acq_evidence(_out, [_Raw()], _Counters(), 25.0, True, _boom)
    ev = seen.get("ev")
    assert ev is not None, "a throwing provider suppressed the envelope entirely"
    assert ev.clock_offset.measured is False, "a failed read was recorded as a measurement"


def test_the_controller_FORWARDS_a_provider_when_it_has_one():
    """The additive kwarg must actually arrive — a controller that accepts a provider and drops it is
    invisible, and every envelope would silently say UNKNOWN in production."""
    import asyncio

    import cpap_stream as CS

    seen = {}

    async def pump(
        bus,
        write,
        recv_frame,
        pk,
        cid,
        *,
        channels=None,
        should_stop=None,
        extra_sinks=None,
        acq_evidence_out=None,
        clock_offset_provider=None,
    ):
        seen["prov"] = clock_offset_provider

    async def connect():
        async def write(_f):
            pass

        async def recv_frame():
            await asyncio.sleep(3600)

        async def disconnect():
            pass

        return write, recv_frame, disconnect

    def _prov():
        return None

    async def _drive():
        c = CS.LiveStreamController(
            types.SimpleNamespace(unregister=lambda _key: None),  # a stream that ends drops its cards
            connect,
            lambda: {"masterPairKey": "aa" * 32, "clientId": "cid"},
            dict,
            pump=pump,
            acq_evidence_out=lambda _e: None,
            clock_offset_provider=_prov,
        )
        await c.op("start")
        await asyncio.sleep(0.01)

    asyncio.run(_drive())
    assert seen["prov"] is _prov, "the controller dropped the provider it was given"


# ── boundaries and mid-file damage: gaps the diff-scoped mutation gate found ─────────────────────


def test_a_TORN_LINE_MID_FILE_does_not_truncate_the_rest():
    """🔴 `continue` vs `break`. The earlier torn-row test put its bad lines at the END, where the two
    are indistinguishable — the mutation gate caught that. A torn line in the MIDDLE is the case that
    matters: `break` would silently drop every anchor after it and still return a plausible offset
    from the surviving prefix, which is worse than refusing."""
    rows = [f"w;{H0 + i * 30.0};iso;{H0 + i * 30.0 + AHEAD_S};{-AHEAD_S}" for i in range(10)]
    rows.insert(5, "torn")  # too few columns, mid-file
    rows.insert(6, f"w;notanumber;iso;{H0};0")  # unparseable, mid-file
    got = A.offset_for_envelope("\n".join([HDR] + rows))
    # The LAST anchor must still be seen — that is what `break` would have lost.
    assert got["measured_at_ms"] == A._host_epoch_to_floating_ms(H0 + 9 * 30.0)


def test_EXACTLY_TWO_anchors_is_enough_and_one_is_not():
    """The boundary `analyze` sets, pinned on both sides. Requiring three would silently refuse a
    short but perfectly good sidecar, and nothing else in the suite would notice."""
    two = "\n".join(
        [HDR, f"w;{H0};iso;{H0 + AHEAD_S};{-AHEAD_S}", f"w;{H0 + 30.0};iso;{H0 + 30.0 + AHEAD_S};{-AHEAD_S}"]
    )
    assert A.offset_for_envelope(two)["offset_sec"] == AHEAD_S
    one = "\n".join([HDR, f"w;{H0};iso;{H0 + AHEAD_S};{-AHEAD_S}"])
    assert A.offset_for_envelope(one) is None


def test_a_row_with_EXACTLY_FOUR_columns_is_still_an_anchor():
    """The sidecar writes five columns, but only the first four are read. Requiring five would reject
    a row that carries everything this function needs — a guard stricter than the data it guards."""
    four = "\n".join([HDR, f"w;{H0};iso;{H0 + AHEAD_S}", f"w;{H0 + 30.0};iso;{H0 + 30.0 + AHEAD_S}"])
    assert A.offset_for_envelope(four)["offset_sec"] == AHEAD_S
    three = "\n".join([HDR, f"w;{H0};iso", f"w;{H0 + 30.0};iso"])
    assert A.offset_for_envelope(three) is None


def test_SUB_SECOND_host_time_survives_the_floating_conversion():
    """`measured_at_ms` is milliseconds, so dropping the microseconds would quietly round staleness to
    the second. Cheap to keep, and the mutation gate showed nothing was holding it."""
    t = H0 + 0.25
    got = A._host_epoch_to_floating_ms(t)
    assert abs(got - A._host_epoch_to_floating_ms(H0) - 250.0) < 1e-6


def test_the_offset_ACTUALLY_REACHES_the_emitted_envelope():
    """🔴 THE POINT OF THE WHOLE UNIT, and nothing pinned it: the failure-path test alone let
    `clock_offset=clock_offset` be replaced by `clock_offset=None` with every test still green. This
    asserts the SUCCESS path end to end through the emit function."""
    import acq_evidence as ae
    import cpap_stream

    seen = {}

    class _Raw:
        path = None

        @staticmethod
        def acq_facts():
            return {"session_id": "s1", "device_id": "AS11", "closed": True}

        @staticmethod
        def close():
            pass

    class _Counters:
        total_lost = sink_errors = foreign_stream = 0

        @staticmethod
        def summary():
            return {"samples_ok": 10}

    offset = ae.ClockOffset(AHEAD_S, 1.0, "host-wall", "GetDateTime")
    cpap_stream._emit_acq_evidence(
        lambda ev: seen.setdefault("ev", ev), [_Raw()], _Counters(), 25.0, True, lambda: offset
    )
    ev = seen.get("ev")
    assert ev is not None
    assert ev.clock_offset.offset_sec == AHEAD_S, "the measured offset never reached the envelope"
    assert ev.clock_offset.measured is True

    # ...and with NO provider at all it is the honest absence, not a fabricated zero.
    seen.clear()
    cpap_stream._emit_acq_evidence(lambda ev: seen.setdefault("ev", ev), [_Raw()], _Counters(), 25.0, True, None)
    assert seen["ev"].clock_offset.measured is False


# ── the session window: the value and its stamp must describe the same anchors ───────────────────


def _walking_sidecar():
    """The box's own file in miniature: an old block, one after 30 days, then last night's block.

    Shaped from the real measurement (2026-10-29): `AS11CLOCK.csv` held 93,990 anchors over 1562.9 h
    and the RTC had walked −19.8 s end to end, so the whole-file median sat 11.8 s away from the
    newest night's own. The two blocks here carry the same two offsets as the first and last day of
    that file."""
    old = [f"w;{H0 + i * 30.0};iso;{H0 + i * 30.0 + 1276.0};{-1276.0}" for i in range(60)]
    recent_t0 = H0 + 60 * 86400.0
    recent = [f"w;{recent_t0 + i * 30.0};iso;{recent_t0 + i * 30.0 + 1296.0};{-1296.0}" for i in range(60)]
    # Between them the box polled all the time, so no two rows in sequence lie more than `STEP_S` apart.
    mid_t0 = H0 + 30 * 86400.0
    mid = [f"w;{mid_t0 + i * 30.0};iso;{mid_t0 + i * 30.0 + 1286.0};{-1286.0}" for i in range(60)]
    return "\n".join([HDR] + old + mid + recent), recent_t0


def test_the_OFFSET_IS_THE_NEWEST_SESSION_not_the_whole_file():
    """🔴 THE DEFECT THIS WINDOW EXISTS FOR. The sidecar never rotates, so a whole-file median answers
    "what was the offset on average since August" while `measured_at_ms` says "measured minutes ago".
    A consumer judging staleness from the stamp then trusts a number that spans two months.

    `cpap_edf.device_start_from_host` places an SA2 with this value and a scoreable apnea lasts 10 s,
    so an 11.8 s error puts a desaturation beside the wrong event with both files well-formed."""
    text, _ = _walking_sidecar()
    got = A.offset_for_envelope(text)
    assert got["offset_sec"] == 1296.0, "the window must report the newest session, not the history"
    whole = A.offset_for_envelope(text, window_s=1e12)
    assert whole["offset_sec"] == 1286.0, "the unwindowed read medians across the walk"
    assert abs(whole["offset_sec"] - got["offset_sec"]) == 10.0, "and the two differ by half the walk"


def test_the_POPULATION_travels_with_the_VALUE():
    """A caller that cannot see how many anchors over how long a span produced an offset cannot tell
    a whole session from a single poll — and a single poll carries the device's whole-second quantum."""
    text, recent_t0 = _walking_sidecar()
    got = A.offset_for_envelope(text)
    assert got["anchors"] == 60, "only the newest block is in the window"
    assert got["span_s"] == 59 * 30.0
    assert got["window_s"] == A.ENVELOPE_WINDOW_S
    assert got["measured_at_ms"] == A._host_epoch_to_floating_ms(recent_t0 + 59 * 30.0)


def test_a_LONE_ANCHOR_IN_ITS_WINDOW_refuses_even_though_the_file_is_long():
    """The newest anchor sits a week past everything else: there is no second reading of the current
    offset, so there is nothing to take a median over. `None` is the honest answer and the caller
    renders it `ClockOffset.unknown()` — never a zero, and never the stale history (§∅)."""
    rows = [f"w;{H0 + i * 30.0};iso;{H0 + i * 30.0 + AHEAD_S};{-AHEAD_S}" for i in range(50)]
    lone = H0 + 7 * 86400.0
    rows.append(f"w;{lone};iso;{lone + AHEAD_S};{-AHEAD_S}")
    assert A.offset_for_envelope("\n".join([HDR] + rows)) is None


def test_the_WINDOW_BOUNDARY_is_inclusive_on_both_sides_of_one_step():
    """Pinned because `>` would drop an anchor exactly `window_s` old, and an off-by-one at the edge
    is invisible on a dense file and decides the verdict on a sparse one."""
    inside = "\n".join([HDR, f"w;{H0};iso;{H0 + AHEAD_S}", f"w;{H0 + 100.0};iso;{H0 + 100.0 + AHEAD_S}"])
    assert A.offset_for_envelope(inside, window_s=100.0)["anchors"] == 2
    assert A.offset_for_envelope(inside, window_s=99.0) is None


# ── a step, a bad row, and a row from later than now ───────────────────────────────────────────


def _rows(*offsets, t0=H0, step=30.0):
    """One anchor each `step` seconds of host time, with these values of device − host."""
    return [(t0 + i * step, t0 + i * step + off) for i, off in enumerate(offsets)]


def _text(rows):
    return "\n".join([HDR] + [f"w;{h};iso;{d};{h - d}" for h, d in rows])


@pytest.mark.parametrize(
    "offsets, kept, steps, strays, pending",
    [
        ([], [], [], [], False),
        ([0], [0], [], [], False),
        ([0, 0, 0], [0, 0, 0], [], [], False),
        # 10 s is not above the limit, in one direction or the other; a slow walk never is
        ([0, 10, 0, 10, 20, 30], [0, 10, 0, 10, 20, 30], [], [], False),
        # the next row holds it: a step, and the row that holds it can itself lie 10 s away
        ([0, 0, 10.5, 10.5], [0, 0, 10.5, 10.5], [2], [], False),
        ([0, 0, -10.5, -20.5], [0, 0, -10.5, -20.5], [2], [], False),
        # it comes back: a bad row, wherever the next row lies
        ([0, 0, 90, 0, 0], [0, 0, 0, 0], [], [1], False),
        ([0, 90, -90, 0, 0], [0, 0, 0], [], [0, 0], False),
        ([0, 90, 0, 90, 90], [0, 0, 90, 90], [2], [0], False),
        # there and back are two steps when each is held
        ([0, 0, 90, 90, 0, 0], [0, 0, 90, 90, 0, 0], [2, 4], [], False),
        # the last row jumped, and no row after it speaks
        ([0, 0, 90], [0, 0], [], [], True),
    ],
)
def test_a_step_is_held_by_the_next_row_and_a_bad_row_is_not(offsets, kept, steps, strays, pending):
    got = A.split_steps(_rows(*offsets))
    assert [d - h for h, d in got.kept] == kept
    assert (got.steps, got.pending) == (steps, pending)
    assert len(got.strays) == len(strays) and all(s in got.kept for s in got.strays)
    assert [got.kept.index(s) for s in got.strays] == strays


def test_the_limit_of_a_step_lies_above_the_drift_of_the_window():
    assert A.STEP_S == 10.0 and A.STEP_S > 100e-6 * A.ENVELOPE_WINDOW_S


def test_the_offset_of_now_uses_the_rows_after_the_last_step_and_names_it():
    """The median of all rows was the offset from before the step for as long as those rows were more."""
    rows = _rows(*[1260.0] * 9, *[1200.0] * 2, *[1290.0] * 3)
    got = A.offset_for_envelope(_text(rows))
    assert (got["offset_sec"], got["anchors"], got["span_s"]) == (1290.0, 3, 60.0)
    assert got["step"] == {"moved_sec": 90.0, "seen_at_ms": A._host_epoch_to_floating_ms(H0 + 11 * 30.0)}
    assert (got["bad_rows"], got["later_rows"]) == (0, 0)


def test_a_step_outside_the_window_is_not_named():
    rows = _rows(*[1260.0] * 3, *[1290.0] * 5)
    assert A.offset_for_envelope(_text(rows), window_s=120.0)["step"]["moved_sec"] == 30.0
    later = A.offset_for_envelope(_text(rows), window_s=119.0)
    assert (later["offset_sec"], later["anchors"], later["step"]) == (1290.0, 4, None)
    assert A.offset_for_envelope(_sidecar())["step"] is None


def test_a_step_with_ONE_row_after_it_has_no_offset_yet():
    """The last row jumped. It can be a bad row or the first row after a step, and nothing says which."""
    rows = _rows(*[1260.0] * 9, 1290.0, 1290.0)
    assert A.offset_for_envelope(_text(rows[:-1])) is None
    assert A.offset_for_envelope(_text(rows))["offset_sec"] == 1290.0


def test_a_bad_row_is_left_out_and_counted_only_in_the_window():
    rows = _rows(1260.0, 1260.0, 5000.0, 1260.0, 1260.0, -7.0, 1260.0)
    got = A.offset_for_envelope(_text(rows))
    assert (got["offset_sec"], got["anchors"], got["bad_rows"], got["step"]) == (1260.0, 5, 2, None)
    # The row before the bad one places it, because the time of the bad one says nothing.
    assert A.offset_for_envelope(_text(rows), window_s=60.0)["bad_rows"] == 1
    assert A.offset_for_envelope(_text(rows), window_s=59.0) is None


def test_a_host_clock_that_went_back_does_not_hold_the_window_in_the_future():
    """The host clock ran one day ahead, and then it was set right. The rows from before that have a host
    time later than now. The latest of them held the window, so the old offset answered for a day."""
    ahead = _rows(*[1260.0 - 86400.0] * 5, t0=H0 + 86400.0)
    now = _rows(*[1260.0] * 3, t0=H0 + 600.0)
    got = A.offset_for_envelope(_text(ahead + now))
    assert (got["offset_sec"], got["anchors"], got["later_rows"]) == (1260.0, 3, 5)
    assert got["measured_at_ms"] == A._host_epoch_to_floating_ms(H0 + 660.0)
    assert got["step"]["moved_sec"] == 86400.0


def test_a_small_step_back_leaves_out_the_rows_that_are_later_than_the_last_one():
    rows = [(H0, H0), (H0 + 5, H0 + 5), (H0 + 6, H0 + 6), (H0 + 2, H0 + 7), (H0 + 5, H0 + 10)]
    got = A.offset_for_envelope(_text(rows))
    assert (got["offset_sec"], got["anchors"], got["later_rows"], got["step"]) == (2.5, 4, 1, None)


def test_the_provider_says_that_the_clocks_moved_apart_and_not_which_one(tmp_path, caplog):
    (tmp_path / "AS11CLOCK.csv").write_text(_text(_rows(*[1260.0] * 9, *[1200.0] * 2)))
    assert capture._as11_clock_offset(str(tmp_path)).offset_sec == 1200.0
    assert [r.getMessage() for r in caplog.records] == [
        "AS11 clock: the device clock and the host clock moved apart by -60.0 s in this window; the offset "
        "is from the rows after that step"
    ]
    caplog.clear()
    (tmp_path / "AS11CLOCK.csv").write_text(_sidecar())
    assert capture._as11_clock_offset(str(tmp_path)).offset_sec == AHEAD_S and not caplog.records


# ── only the end of the file is read (the caller holds the event loop) ───────────────────────────────
def _file(tmp_path, rows):
    p = tmp_path / "AS11CLOCK.csv"
    p.write_text(_text(rows))
    return p


def test_the_end_of_a_long_file_gives_the_answer_of_the_whole_file(tmp_path):
    """40 made-up files of 3,000 rows, each with steps, bad rows and gaps. A step near the start of the
    window is the case that needs the rows before it."""
    rng = random.Random(7)
    short = 0
    for _ in range(40):
        off, t, rows = 1260.0, H0, []
        for _ in range(3000):
            t += rng.choice([30.0] * 30 + [900.0])
            off += rng.choice([0.0] * 300 + [45.0, -45.0])
            rows.append((t, t + off + rng.choice([0.0] * 60 + [4000.0])))
        p = _file(tmp_path, rows)
        text = A.newest_text(p, window_s=3600.0, first_read=8192)
        short += len(text) < p.stat().st_size / 2
        whole = A.offset_for_envelope(p.read_text(), window_s=3600.0)
        assert A.offset_for_envelope(text, window_s=3600.0) == whole
    assert short == 40, "each read must leave out most of the file, or this test compares a file with itself"


def test_the_read_grows_until_ten_rows_lie_before_the_window(tmp_path):
    p = _file(tmp_path, _rows(*[1260.0] * 400))
    line = len(p.read_text().splitlines(keepends=True)[-2])
    for rows_before, grows in ((10, False), (9, True)):
        # A read that starts in the middle of a line gives the whole lines after it.
        take = (21 + rows_before) * line + line // 2
        got = A.newest_text(p, window_s=600.0, first_read=take).splitlines()
        assert (len(got) > 100) is grows and (len(got) == 21 + rows_before) is not grows
        assert all(x.count(";") == got[-1].count(";") for x in got)
    # 20 rows are too few and 80 are not: the second read holds the same window and stops there.
    assert 70 < len(A.newest_text(p, window_s=600.0, first_read=20 * line).splitlines()) < 90


def test_a_file_shorter_than_the_first_read_is_read_whole(tmp_path):
    p = _file(tmp_path, _rows(*[1260.0] * 5))
    assert A.newest_text(p) == p.read_text()
    assert A.newest_text(p, first_read=p.stat().st_size) == p.read_text()


def test_a_host_clock_that_went_back_gives_the_whole_file(tmp_path):
    p = _file(tmp_path, _rows(*[1260.0] * 300, t0=H0 + 9e6) + _rows(*[1260.0] * 5))
    assert A.newest_text(p, first_read=400) == p.read_text()


def test_the_provider_does_not_parse_the_months_before(tmp_path, monkeypatch):
    p = _file(tmp_path, _rows(*[1260.0] * 60000))
    seen = []
    real = A.anchor_rows
    monkeypatch.setattr(A, "anchor_rows", lambda t: seen.append(len(t)) or real(t))
    assert capture._as11_clock_offset(str(tmp_path)).offset_sec == 1260.0
    assert max(seen) <= A.NEWEST_BYTES < p.stat().st_size / 8


def test_the_step_is_measured_from_the_row_just_before_it_and_to_the_millisecond():
    rows = _rows(*[1260.0] * 8, 1262.0, *[1290.12345] * 3)
    assert A.offset_for_envelope(_text(rows))["step"]["moved_sec"] == 28.123


def test_a_step_and_a_bad_row_at_the_time_of_the_last_row_are_in_the_window():
    """Two rows can carry one host time. The window holds both of its ends."""
    rows = _rows(*[1260.0] * 5)
    host, dev = rows[-1]
    at_the_end = [(host + 30.0, host + 1320.0)] * 2
    got = A.offset_for_envelope(_text(rows + at_the_end), analyze_fn=lambda _r: {"ok": True, "offset_s": -1290.0})
    assert got["step"] == {"moved_sec": 30.0, "seen_at_ms": A._host_epoch_to_floating_ms(host + 30.0)}
    got = A.offset_for_envelope(_text([*rows, (host + 1.0, host + 5000.0), (host, dev)]))
    assert (got["bad_rows"], got["anchors"]) == (1, 6)


def test_a_first_read_of_the_exact_size_keeps_the_first_line(tmp_path):
    p = _file(tmp_path, _rows(*[1260.0] * 40))
    assert A.newest_text(p, window_s=60.0, first_read=p.stat().st_size) == p.read_text()


@pytest.mark.parametrize("first_read", [1 << 20, 1200])
def test_a_byte_that_is_no_text_does_not_stop_the_read(tmp_path, first_read):
    """A power cut can leave such a byte. The read of the whole file and the read of its end both keep it."""
    p = _file(tmp_path, _rows(*[1260.0] * 40))
    p.write_bytes(p.read_bytes() + b"\nw;\xff")
    got = A.newest_text(p, window_s=60.0, first_read=first_read)
    assert got.endswith("\nw;\ufffd") and (len(got) < 1200) is (first_read == 1200)
