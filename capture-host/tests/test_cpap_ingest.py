# tepna-capture — tests/test_cpap_ingest.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# P3 of CPAP-ACQUISITION-HARDENING-AUDIT — the bounded ingest queue + gap-accounting counters + frame
# classifier. Pure logic, 100% branch.
import pytest
from cpap_ingest import SINK_SLOW_MS, BoundedIngestQueue, FrameKind, GapCounters, classify_frame


def _sd(stream_id, data):
    return {"method": "StreamData", "params": {"streamId": stream_id, "data": data}}


# ── frame classification (audit G4 — the foreign-streamId frame is COUNTED, not silently dropped) ──


def test_a_matching_streamdata_with_data_is_ok():
    assert classify_frame(_sd(7, [{"PatientFlow": [1, 2, 3]}]), 7) is FrameKind.OK


def test_a_foreign_streamid_is_foreign_not_ok():
    assert classify_frame(_sd(9, [{"PatientFlow": [1]}]), 7) is FrameKind.FOREIGN


def test_a_HeartBeat_is_a_NOTIFICATION_not_a_loss_and_a_methodless_frame_stays_malformed():
    """Until 2026-09-19 the first line read `is FrameKind.MALFORMED`, and on every one of the 15 live
    sessions the box had logged, `malformed` was frames_ok/150.0 — one HeartBeat per 30 s at 5 frames/s —
    summed into `total_lost` as 689–1023 "lost" frames on nights that lost none. A notification the loop
    does not decode is counted as what it is; a frame with no method at all is still MALFORMED."""
    assert classify_frame({"method": "HeartBeat", "params": {}}, 7) is FrameKind.NOTIFICATION
    assert classify_frame({"method": "SomethingNew"}, 7) is FrameKind.NOTIFICATION
    assert classify_frame({"id": 16, "result": {}}, 7) is FrameKind.MALFORMED
    assert classify_frame({"method": 5, "params": {}}, 7) is FrameKind.MALFORMED
    c = GapCounters()
    c.note_frame(FrameKind.NOTIFICATION, wire_bytes=48, json_bytes=31)
    c.note_frame(FrameKind.MALFORMED, wire_bytes=16, json_bytes=2)
    assert (c.notifications, c.malformed, c.total_lost) == (1, 1, 1)
    assert (c.bytes_wire, c.bytes_json) == (64, 33), "bytes count for every kind — a HeartBeat costs airtime too"


def test_a_streamdata_with_empty_data_is_malformed():
    assert classify_frame(_sd(7, []), 7) is FrameKind.MALFORMED


def test_a_streamdata_with_non_list_data_is_malformed():
    assert classify_frame(_sd(7, {"not": "a list"}), 7) is FrameKind.MALFORMED


def test_a_non_dict_message_is_malformed_not_an_exception():
    assert classify_frame(None, 7) is FrameKind.MALFORMED
    assert classify_frame("garbage", 7) is FrameKind.MALFORMED


def test_a_streamdata_with_non_dict_params_is_malformed():
    assert classify_frame({"method": "StreamData", "params": None}, 7) is FrameKind.MALFORMED


def test_a_streamdata_missing_params_is_malformed():
    assert classify_frame({"method": "StreamData"}, 7) is FrameKind.MALFORMED


def test_a_streamdata_with_no_stream_id_is_malformed_never_foreign():
    """No identifier proves nothing about whose frame it is. FOREIGN leaves the loss total as "never
    ours", so a frame with no streamId must count as MALFORMED, a loss the total reports."""
    assert classify_frame({"method": "StreamData", "params": {"data": [{"PatientFlow": [1]}]}}, 7) is (
        FrameKind.MALFORMED
    )
    assert classify_frame(_sd(None, [{"PatientFlow": [1]}]), 7) is FrameKind.MALFORMED


# ── the gap counters ──────────────────────────────────────────────────────────────────────────────


def test_note_frame_folds_each_kind_into_the_right_counter():
    c = GapCounters()
    c.note_frame(FrameKind.OK, n_samples=40)
    c.note_frame(FrameKind.OK, n_samples=40)
    c.note_frame(FrameKind.FOREIGN)
    c.note_frame(FrameKind.MALFORMED)
    assert c.frames_ok == 2 and c.samples_ok == 80
    assert c.foreign_stream == 1 and c.malformed == 1


def test_total_lost_sums_only_terms_that_can_move_and_names_the_rest():
    """Foreign frames were never ours, so they are NOT loss. Overflow and malformed are.

    ⚠️ `post_drop_tail` was in this sum and HAS NO DETECTOR, so `total_lost` was identically `malformed`
    while documented as the honest "how much did we miss" number. Summing an unmeasured term does not
    make a total more complete — it makes it a lie with more addends. The uncovered categories are named
    in `lost_coverage` instead, so a reader can tell an honest partial from a complete one.
    """
    c = GapCounters(overflow=3, malformed=2, foreign_stream=10, sink_errors=5)
    assert c.total_lost == 5  # 3 + 2; foreign AND sink_errors excluded (different axes)
    assert c.lost_coverage == ["stalls", "post_drop_tail"]

    # Supplying a measurement moves it out of the uncovered list — this is what "done" will look like.
    c2 = GapCounters(overflow=3, malformed=2, post_drop_tail=1, stalls=0)
    assert c2.lost_coverage == [] and c2.total_lost == 5, (
        "total_lost still sums only the live terms; wiring a detector is what changes coverage"
    )


def test_summary_is_a_flat_stable_dict():
    c = GapCounters(
        frames_ok=5,
        samples_ok=200,
        foreign_stream=1,
        malformed=2,
        events=4,
        notifications=6,
        bytes_wire=7000,
        bytes_json=6500,
        overflow=1,
        stalls=1,
        post_drop_tail=1,
        sink_errors=3,
    )
    s = c.summary()
    assert s == {
        "frames_ok": 5,
        "samples_ok": 200,
        "foreign_stream": 1,
        "malformed": 2,
        "events": 4,
        "notifications": 6,
        "bytes_wire": 7000,
        "bytes_json": 6500,
        "overflow": 1,
        "stalls": 1,
        "post_drop_tail": 1,
        "sink_errors": 3,
        "total_lost": 3,
        "sink_max_ms": None,
        "sink_slow": None,
        "lost_coverage_missing": [],
    }
    # key order is stable so two nights diff cleanly
    assert list(s.keys()) == [
        "frames_ok",
        "samples_ok",
        "foreign_stream",
        "malformed",
        "events",
        "notifications",
        "bytes_wire",
        "bytes_json",
        "overflow",
        "stalls",
        "post_drop_tail",
        "sink_errors",
        "sink_max_ms",
        "sink_slow",
        "total_lost",
        "lost_coverage_missing",
    ]


def test_the_DEFAULT_record_publishes_its_unmeasured_categories_as_None():
    """The shape a real night produces today: nothing writes `overflow`, `stalls` or `post_drop_tail`,
    so all three are None rather than 0, and the summary says which categories the total does not cover.

    A zero here would read as "counted, and none happened" — the same sentence `_counter` in
    `acq_evidence_cpap` uses — when nothing looked."""
    s = GapCounters().summary()
    assert s["overflow"] is None and s["stalls"] is None and s["post_drop_tail"] is None
    assert s["lost_coverage_missing"] == ["overflow", "stalls", "post_drop_tail"]
    assert s["total_lost"] == 0, "no loss measured is still a real 0 for the categories that ARE counted"


# ── the bounded queue (spec §17 — backpressure, overflow recorded not silent) ──────────────────────


def test_offer_accepts_until_capacity_then_drops_and_counts_overflow():
    q = BoundedIngestQueue(capacity=2)
    assert q.offer("a") is True
    assert q.offer("b") is True
    assert q.offer("c") is False  # full → dropped
    assert q.counters.overflow == 1  # the loss is RECORDED, not silent
    assert q.depth == 2


def test_max_depth_is_a_high_water_mark():
    q = BoundedIngestQueue(capacity=3)
    q.offer("a")
    q.offer("b")
    assert q.max_depth == 2
    q.drain()
    q.offer("c")  # depth 1 now, but max_depth stays 2
    assert q.max_depth == 2


def test_drain_returns_fifo_and_empties():
    q = BoundedIngestQueue(capacity=4)
    q.offer(1)
    q.offer(2)
    q.offer(3)
    assert q.drain() == [1, 2, 3]
    assert q.depth == 0
    assert q.drain() == []  # draining an empty queue is fine


def test_draining_makes_room_again():
    q = BoundedIngestQueue(capacity=2)
    q.offer("a")
    q.offer("b")
    assert q.offer("c") is False
    q.drain()
    assert q.offer("c") is True  # room after drain
    assert q.counters.overflow == 1  # the earlier drop is still recorded


def test_capacity_below_one_is_refused():
    with pytest.raises(ValueError, match="capacity must be >= 1"):
        BoundedIngestQueue(capacity=0)


def test_queue_and_counters_share_the_overflow_record():
    """The queue's overflow lands in the SAME GapCounters the frame classifier writes, so a night's
    single ingest record carries both the classification and the backpressure loss."""
    c = GapCounters()
    q = BoundedIngestQueue(capacity=1, counters=c)
    q.offer("x")
    q.offer("y")  # dropped
    c.note_frame(FrameKind.OK, n_samples=40)
    assert c.overflow == 1 and c.frames_ok == 1 and c.total_lost == 1


# ── sink timing: what makes a loop stall attributable ────────────────────────────────────────────────


def test_an_UNTIMED_sink_reports_None_not_a_measured_zero():
    """⚠️ The `or 0` defect this module already carries a fix for, in its newest field. A stream with no
    `extra_sinks` times nothing, and `sink_max_ms: 0.0` would say "timed, and it was fast" — a
    measurement nobody made. None says no write was timed."""
    c = GapCounters()
    assert c.sink_max_ms is None and c.sink_slow is None
    assert c.summary()["sink_max_ms"] is None and c.summary()["sink_slow"] is None


def test_a_FAST_sink_reports_a_real_zero_count_not_None():
    """The mirror control. Once a write IS timed, `sink_slow` is a measured 0 — "counted, and none were
    slow" — which is a different statement from None and must not collapse into it."""
    c = GapCounters()
    c.note_sink_write(0.4)
    assert c.sink_max_ms == 0.4
    assert c.sink_slow == 0, "a timed-and-fast sink is a measured zero, not an absence"


def test_the_max_tracks_the_slowest_write_and_does_not_regress():
    c = GapCounters()
    for ms in (5.0, 120.0, 12.0):
        c.note_sink_write(ms)
    assert c.sink_max_ms == 120.0, "a later fast write must not lower the high-water mark"


def test_sink_slow_counts_the_writes_that_could_HAVE_STALLED_the_loop():
    """`SINK_SLOW_MS` is anchored to `capture.py`'s `_LOOP_LAG_WARN_MS`, not chosen: it is the size at
    which a held loop is logged as a stall. A max alone tells you the worst write on the worst night;
    the count is what distinguishes a mechanism from an outlier — the gate asks whether a sink EVER
    holds the loop for ~1.5 s, which is the measured stall median."""
    c = GapCounters()
    c.note_sink_write(SINK_SLOW_MS - 0.001)  # just under — not slow
    c.note_sink_write(SINK_SLOW_MS)  # exactly at the bound — slow
    c.note_sink_write(1502.0)  # the measured stall median
    assert c.sink_slow == 2, "the bound is inclusive: a write AT the threshold could produce a stall"
    assert c.sink_max_ms == 1502.0


def test_a_MEASURED_stall_leaves_the_unmeasured_list_while_post_drop_tail_stays():
    """`stalls` gained a detector (`cpap_continuity.ContinuityTracker.stalls`, written on by
    `cpap_stream.stream_to_bus`); `overflow` and `post_drop_tail` did not. So the list names two of
    three — and a measured 0 counts as measured, because 0 here is "compared, and nothing was lost".

    ⚠️ THESE TWO ASSERTIONS READ `["post_drop_tail"]` UNTIL 2026-11-09, which is the defect in
    one line. `overflow` carried an `int = 0` default, so it never entered the list and never looked
    unmeasured (residue 2026-11-08-cpap-transport-overflow-has-no-live-writer)."""
    c = GapCounters(stalls=0)
    assert c.lost_coverage == ["overflow", "post_drop_tail"]
    assert c.summary()["lost_coverage_missing"] == ["overflow", "post_drop_tail"]
    assert c.total_lost == 0, "a stall is an event on the device clock, never an addend in a frame total"
    assert GapCounters(stalls=4).total_lost == 0, "still not in the total — the consumer sums it"


# ── the post-drop tail: the last category with no writer ─────────────────────────────────────────────
def test_an_UNFOLDED_post_drop_tail_is_None_and_one_FALSE_fold_makes_it_a_measured_zero():
    """§∅ at the counter, and the whole reason `note_link_down_frame` takes every frame rather than
    only the ones after a drop. None is "no probe looked"; 0 is "a probe looked at a frame and the
    link was up". An increment-only writer cannot distinguish them, which is the shape this repo
    keeps finding."""
    c = GapCounters()
    assert c.post_drop_tail is None
    c.note_link_down_frame(False)
    assert c.post_drop_tail == 0
    assert "post_drop_tail" not in c.lost_coverage


def test_only_the_frames_READ_AFTER_THE_DROP_are_counted():
    """Four frames, the link gone before the last two. The count is the tail, never the stream."""
    c = GapCounters()
    for down in (False, False, True, True):
        c.note_link_down_frame(down)
    assert c.post_drop_tail == 2
    assert c.total_lost == 0, "a tail frame arrived — counting it as loss would misname data we hold"


def test_the_probe_is_read_for_TRUTH_so_an_instant_counts_as_well_as_a_flag():
    """The transport hands back whatever it has. `capture._cpap_ble_connect` returns a bool today, and
    a probe that returns the drop INSTANT instead must not read as "the link is up" because a float is
    not True. Truthiness is the contract; the one trap is an instant of 0.0, which no monotonic clock
    this box reads ever returns."""
    c = GapCounters()
    c.note_link_down_frame(None)
    c.note_link_down_frame(1792443224.25)
    assert c.post_drop_tail == 1


def test_the_TWO_WIRED_categories_empty_their_own_slots_and_overflow_is_what_remains():
    """`lost_coverage` empty means every category was LOOKED FOR, which is what `acq_evidence_cpap`
    requires before it will stamp COMPLETE. It is not the same claim as "nothing was lost" —
    `total_lost` answers that, and these two stay outside it.

    ⚠️ THIS ASSERTED AN EMPTY LIST HERE, under a name that called its two categories BOTH of
    them. There are three. `stalls` and `post_drop_tail` have writers on the production pump and
    `overflow` has none, so the list keeps one name. An empty list now needs a queue, and
    `test_constructing_the_queue_turns_overflow_from_unmeasured_into_a_counted_zero` pins that."""
    c = GapCounters(stalls=0)
    c.note_link_down_frame(False)
    assert c.lost_coverage == ["overflow"]
    assert c.summary()["lost_coverage_missing"] == ["overflow"]
    assert c.summary()["post_drop_tail"] == 0


# ── `overflow` IS UNMEASURED ON THE PRODUCTION PUMP, AND SAYS SO ─────────────────────────────────
# Residue 2026-11-08-cpap-transport-overflow-has-no-live-writer. `overflow` kept an `int = 0` default
# while its only writer, `BoundedIngestQueue`, is created by no non-test module. So every live night
# published 0 for a category nothing had looked at, and `acq_evidence_cpap` summed that 0 into
# `transport_gaps` under a comment claiming a live writer. Its neighbours `stalls` and `post_drop_tail`
# were fixed for the same defect in W2(a); this field was left behind.
#
# 🔴 THE CASE AGAINST A STRUCTURAL ZERO, because it is the tempting answer. The live pump awaits the
# sink inline, so it holds no queue and cannot drop a frame that way. That argument is about the CODE.
# A 0 in this record is the sentence `_counter` states — "counted, and none happened" — and no counter
# existed to say it. A reader cannot tell the two apart from the number, which is §∅ exactly.


def test_NO_PRODUCTION_MODULE_CREATES_THE_BOUNDED_QUEUE_which_is_why_overflow_is_None():
    """🔴 THE PREMISE OF THIS SECTION, PINNED AS A TEST RATHER THAN LEFT AS A COMMENT.

    The row that found this defect had to run the census by hand, and the brief that deferred the
    wiring recorded the same fact in prose two months earlier. Prose does not red when it goes stale,
    so the next session repeats the census. This does not.

    When it fails, the queue has been wired and `overflow` has a real writer: give the field its `0`
    default back, drop it from `lost_coverage`, and re-read this section."""
    import pathlib

    root = pathlib.Path(__file__).resolve().parent.parent
    files = sorted(root.glob("*.py")) + sorted(root.glob("deploy/**/*.py"))
    assert files, "the census scanned nothing, so it proved nothing"
    hits = {p.name: ("BoundedIngestQueue(" in p.read_text(encoding="utf-8")) for p in files}
    assert not any(hits.values()), f"a module now creates the bounded queue: {[n for n, h in hits.items() if h]}"


def test_an_unmeasured_overflow_is_NOT_summed_into_total_lost():
    """The addend half. `total_lost` is documented as summing only terms that can move, and `overflow`
    could not move. A total that silently adds an absent category is the "lie with more addends" the
    property's own docstring refuses."""
    c = GapCounters(malformed=4)
    assert c.overflow is None, "the live pump's own shape: nothing wired a queue"
    assert c.total_lost == 4, "malformed alone; an absent category contributes nothing, not zero"
    assert "overflow" in c.lost_coverage, "and the reader is told which category the total misses"


def test_constructing_the_queue_turns_overflow_from_unmeasured_into_a_counted_zero():
    """The mirror error, guarded. A field that stayed None on a WIRED pump would be the same §∅ failure
    pointing the other way, and `offer` would raise on the first drop instead of counting it.

    Constructing the queue is the moment a counter begins to exist, so that is where `0` is earned."""
    c = GapCounters()
    assert c.overflow is None and "overflow" in c.lost_coverage
    q = BoundedIngestQueue(capacity=2, counters=c)
    assert c.overflow == 0, "a queue exists, so a drop is now countable: 0 means counted and none happened"
    assert "overflow" not in c.lost_coverage, "and the category leaves the uncovered list"
    assert q.offer("a") is True and q.offer("b") is True
    assert q.offer("c") is False
    assert c.overflow == 1 and c.total_lost == 1
    # A SECOND drop must ADD. One drop alone cannot tell `+= 1` from `= 1`, and the mutation gate
    # named that survivor on the first push of this unit.
    assert q.offer("d") is False
    assert c.overflow == 2 and c.total_lost == 2, "and the count now reaches the total it belongs in"


def test_a_drop_whose_counter_was_blanked_after_construction_REFUSES():
    """The control for `offer`'s refusal. Nothing in the tree blanks the field after a queue starts
    the counter, so this plants the state by hand. It earns the refusal its place: without it the
    only honest alternatives are an `or 0`, which re-fabricates the zero ∅ forbids, or a silent
    `TypeError` from the increment."""
    c = GapCounters()
    q = BoundedIngestQueue(capacity=1, counters=c)
    assert c.overflow == 0
    q.offer("x")
    c.overflow = None
    with pytest.raises(AssertionError, match="before the queue started it"):
        q.offer("y")


def test_a_queue_handed_counters_that_already_counted_does_not_reset_them():
    """The bound on the line above: it must START a counter, never ZERO one. A second queue over the
    same record — or a queue built after a drop was already folded in — would otherwise erase the
    loss it exists to record."""
    c = GapCounters()
    first = BoundedIngestQueue(capacity=1, counters=c)
    first.offer("x")
    assert first.offer("y") is False and c.overflow == 1
    BoundedIngestQueue(capacity=1, counters=c)
    assert c.overflow == 1, "the recorded drop survived a second queue over the same counters"
