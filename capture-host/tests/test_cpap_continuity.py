# tepna-capture — tests/test_cpap_continuity.py
# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
"""INV8 `continuity_status` — the four states, what earns each, and what may never be defaulted.

The tests are organised around the ONE question a downstream consumer asks after a recovery — "can I trust
that no samples were lost?" — and the four honest answers. The assertions that matter most are the
negative ones: that a drop is never followed by `continuous`, that a measured gap is never reported as
unverified, and that an unparseable device clock leaves the tracker saying it did not check rather than
inventing a verdict. Stamps are the AS11's real wire shape (`2026-08-23T01:30:28.730Z`).
"""

import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import cpap_continuity as cc  # noqa: E402

C = cc.Continuity
T0 = "2026-08-23T01:30:28.730Z"


def _ms(s):
    return cc.parse_device_stamp_ms(s)


def _stamp(base_ms, plus_ms):
    """A device stamp `plus_ms` after `base_ms`, in the device's own shape."""
    from datetime import datetime, timezone

    dt = datetime.fromtimestamp((base_ms + plus_ms) / 1000.0, tz=timezone.utc)
    return dt.strftime("%Y-%m-%dT%H:%M:%S.") + f"{dt.microsecond // 1000:03d}Z"


# ── the parser: explicit format, Clock Contract §2 ──────────────────────────────────────────────
def test_parses_the_device_wire_shape_exactly():
    assert _ms(T0) == pytest.approx(1787448628730.0)
    assert _ms("2026-08-23T05:59:59.000Z") == pytest.approx(1787464799000.0)
    assert _ms("2026-08-23T05:59:59Z") == pytest.approx(1787464799000.0), "fractional part is optional"


@pytest.mark.parametrize(
    "bad",
    [
        None,
        12345,
        "",
        "2026-08-23 01:30:28",  # not the wire shape
        "2026-08-23T01:30:28.730+00:00",  # a zone other than the literal Z
        "2026-13-45T25:99:99.000Z",  # digits that are not a calendar (§2.7)
        "2026-02-30T00:00:00.000Z",
    ],
)
def test_anything_else_is_ABSENT_not_guessed(bad):
    assert _ms(bad) is None


# ── the four states ─────────────────────────────────────────────────────────────────────────────
def test_a_first_session_is_continuous_and_stays_so_while_frames_flow():
    t = cc.ContinuityTracker()
    t.note_start()
    assert t.status is C.CONTINUOUS and t.gap_ms is None
    t.note_frame(T0, 10, 40.0)
    t.note_frame(_stamp(_ms(T0), 400), 10, 40.0)
    assert t.status is C.CONTINUOUS
    assert t.snapshot() == {"continuity_status": "continuous", "continuity_gap_ms": None}


def test_a_DROP_arms_a_resume_and_the_next_session_starts_UNVERIFIED_never_continuous():
    """∅ the load-bearing negative: `continuous` is earned, not defaulted. The session after a drop
    must begin in `resumed-unverified` before a single frame has been compared."""
    t = cc.ContinuityTracker()
    t.note_start()
    t.note_frame(T0, 10, 40.0)
    t.note_end(clean=False)  # the link raised
    t.note_start()
    assert t.status is C.RESUMED_UNVERIFIED and t.gap_ms is None


def test_a_deliberate_STOP_is_not_a_recovery():
    """A stop (button, therapy-end auto-stop) ends the acquisition on purpose. The session that follows
    is a fresh acquisition and starts `continuous` — a stop must not manufacture a resume."""
    t = cc.ContinuityTracker()
    t.note_start()
    t.note_frame(T0, 10, 40.0)
    t.note_end(clean=True)
    t.note_start()
    assert t.status is C.CONTINUOUS


def test_VERIFIED_CONTINUOUS_when_the_device_clock_picks_up_where_it_was_owed():
    """Last frame at T0 carried 10 samples at 40 ms → the next sample was owed at T0+400. A first
    post-drop frame at exactly T0+400 means the device buffered through the drop: nothing lost."""
    t = cc.ContinuityTracker()
    t.note_start()
    t.note_frame(T0, 10, 40.0)
    t.note_end(clean=False)
    t.note_start()
    t.note_frame(_stamp(_ms(T0), 400), 10, 40.0)
    assert t.status is C.VERIFIED_CONTINUOUS and t.gap_ms == 0


def test_VERIFIED_CONTINUOUS_tolerates_one_interval_of_frame_batching_but_not_more():
    """Resuming mid-frame is lossless and lands within one interval of the owed sample. One interval
    plus one ms is a lost sample. The boundary is inclusive on the continuous side."""
    base = _ms(T0)
    for offset, expect in ((400 + 40, C.VERIFIED_CONTINUOUS), (400 + 41, C.VERIFIED_GAP)):
        t = cc.ContinuityTracker()
        t.note_start()
        t.note_frame(T0, 10, 40.0)
        t.note_end(clean=False)
        t.note_start()
        t.note_frame(_stamp(base, offset), 10, 40.0)
        assert t.status is expect, offset


def test_VERIFIED_GAP_reports_the_measured_loss_and_never_hides_it_as_unverified():
    """🔴 THE FOURTH STATE. The device says the first post-drop sample is 5.4 s after the one it owed.
    That is knowledge. Reporting `resumed-unverified` would assert ignorance where there is knowledge —
    the mirror of fabricating a value — so the gap gets its own word and its own number."""
    t = cc.ContinuityTracker()
    t.note_start()
    t.note_frame(T0, 10, 40.0)
    t.note_end(clean=False)
    t.note_start()
    t.note_frame(_stamp(_ms(T0), 400 + 5400), 10, 40.0)
    assert t.status is C.VERIFIED_GAP
    assert t.gap_ms == 5400
    assert t.snapshot() == {"continuity_status": "verified-gap", "continuity_gap_ms": 5400}


def test_verification_happens_ONCE_on_the_first_frame_then_the_verdict_holds():
    """Later frames advance the owed clock but must not re-verify: a mid-session frame is not a resume."""
    t = cc.ContinuityTracker()
    t.note_start()
    t.note_frame(T0, 10, 40.0)
    t.note_end(clean=False)
    t.note_start()
    t.note_frame(_stamp(_ms(T0), 400 + 5400), 10, 40.0)  # verdict: gap 5400
    t.note_frame(_stamp(_ms(T0), 400 + 5400 + 400), 10, 40.0)  # ordinary next frame
    assert t.status is C.VERIFIED_GAP and t.gap_ms == 5400


# ── the honest-null paths: cannot verify ⇒ says so ──────────────────────────────────────────────
def test_stays_UNVERIFIED_when_the_predecessor_left_no_usable_clock():
    """A drop before any frame, or a predecessor whose frames had no parseable stamp: there is nothing
    to compare against, so the first post-drop frame cannot verify anything. Not continuous. Not a gap."""
    t = cc.ContinuityTracker()
    t.note_start()  # no frames at all
    t.note_end(clean=False)
    t.note_start()
    t.note_frame(T0, 10, 40.0)
    assert t.status is C.RESUMED_UNVERIFIED and t.gap_ms is None

    t2 = cc.ContinuityTracker()
    t2.note_start()
    t2.note_frame("garbage", 10, 40.0)  # predecessor's stamp unparseable
    t2.note_end(clean=False)
    t2.note_start()
    t2.note_frame(T0, 10, 40.0)
    assert t2.status is C.RESUMED_UNVERIFIED


def _resumed():
    """A tracker whose predecessor owed T0+400, after a drop and a new session."""
    t = cc.ContinuityTracker()
    t.note_start()
    t.note_frame(T0, 10, 40.0)
    t.note_end(clean=False)
    t.note_start()
    return t


def test_an_unstamped_first_frame_after_a_drop_leaves_the_answer_to_the_NEXT_stamp():
    """The unstamped frame moves the owed time by its own 10 x 40 ms, so the next stamp can verify."""
    for offset, status, gap in ((800, C.VERIFIED_CONTINUOUS, 0), (5800, C.VERIFIED_GAP, 5000)):
        t = _resumed()
        t.note_frame(None, 10, 40.0)
        assert t.status is C.RESUMED_UNVERIFIED and t.gap_ms is None
        t.note_frame(_stamp(_ms(T0), offset), 10, 40.0)
        assert (t.status, t.gap_ms) == (status, gap), offset
        assert t.stalls is None, "the verifying frame is the resume, not a mid-session comparison"


def test_an_unstamped_frame_inside_a_session_is_not_a_stall():
    t = cc.ContinuityTracker()
    t.note_start()
    t.note_frame(T0, 10, 40.0)
    t.note_frame("not-a-stamp", 10, 40.0)
    t.note_frame(_stamp(_ms(T0), 800), 10, 40.0)
    assert t.stalls == 0
    t.note_frame(None, 10, 40.0)
    t.note_frame(_stamp(_ms(T0), 1641), 10, 40.0)
    assert t.stalls == 1, "one interval and one ms past the owed sample"


BAD_SPANS = (("ten", 40.0), (10, 0), (10, -40.0), (10, None))


def test_a_frame_with_no_usable_span_after_a_drop_leaves_the_resume_unverified():
    """The stream lost nothing. The span of one frame is unknown, so the next stamp measures no gap."""
    for n, iv in BAD_SPANS:
        t = _resumed()
        t.note_frame(None, n, iv)
        t.note_frame(_stamp(_ms(T0), 1400), 10, 40.0)
        assert (t.status, t.gap_ms, t.stalls) == (C.RESUMED_UNVERIFIED, None, None), (n, iv)


def test_a_frame_with_no_usable_span_inside_a_session_is_not_a_stall():
    for stamp in (None, _stamp(_ms(T0), 400)):
        for n, iv in BAD_SPANS:
            t = cc.ContinuityTracker()
            t.note_start()
            t.note_frame(T0, 10, 40.0)
            t.note_frame(stamp, n, iv)
            before = t.stalls
            t.note_frame(_stamp(_ms(T0), 1400), 10, 40.0)
            assert t.stalls == before, "nothing is owed after an unknown span"
            t.note_frame(_stamp(_ms(T0), 1800), 10, 40.0)
            assert t.stalls == 0, "the next usable frame starts the comparison again"


def test_a_step_BACK_after_a_drop_is_a_seam_and_never_verified_continuous():
    """Inside the tolerance an early stamp is batching. Past it the device clock moved, so the stamps
    measure no gap. The boundary is inclusive on the continuous side, as it is for a late stamp."""
    for offset, status, gap in (
        (400 - 40, C.VERIFIED_CONTINUOUS, 0),
        (400 - 41, C.RESUMED_UNVERIFIED, None),
        (400 - 3_600_000, C.RESUMED_UNVERIFIED, None),
    ):
        t = _resumed()
        t.note_frame(_stamp(_ms(T0), offset), 10, 40.0)
        assert (t.status, t.gap_ms) == (status, gap), offset
        t.note_frame(_stamp(_ms(T0), offset + 400), 10, 40.0)
        assert (t.status, t.gap_ms) == (status, gap), "the resume moment has passed"
        assert t.stalls == 0, "contiguous on the new clock"


def test_a_step_BACK_inside_a_session_is_a_break_and_not_a_contiguous_zero():
    for offset, breaks in ((400 - 40, 0), (400 - 41, 1), (400 - 3_600_000, 1)):
        t = cc.ContinuityTracker()
        t.note_start()
        t.note_frame(T0, 10, 40.0)
        t.note_frame(_stamp(_ms(T0), offset), 10, 40.0)
        assert t.stalls == breaks, offset
        assert t.status is C.CONTINUOUS


def test_resume_hint_makes_a_fresh_tracker_start_UNVERIFIED_after_a_daemon_restart():
    """∅ A daemon that restarts mid-therapy has a brand-new tracker with no memory of the drop. The
    controller passes `resume_hint=True` when the autostart record says a therapy was in progress, and
    the honest state is `resumed-unverified` — a fresh tracker defaulting to `continuous` would claim a
    stream ran unbroken across a process it did not survive."""
    t = cc.ContinuityTracker()
    t.note_start(resume_hint=True)
    assert t.status is C.RESUMED_UNVERIFIED
    # and with no predecessor clock the first frame cannot verify: it stays unverified
    t.note_frame(T0, 10, 40.0)
    assert t.status is C.RESUMED_UNVERIFIED
    # the hint is a one-shot: the next clean stop + start is a fresh acquisition again
    t.note_end(clean=True)
    t.note_start()
    assert t.status is C.CONTINUOUS


def test_resume_hint_does_not_erase_a_real_predecessor_clock():
    """If the tracker DOES remember a drop (armed), a hint must not wipe the clock it could verify with."""
    t = cc.ContinuityTracker()
    t.note_start()
    t.note_frame(T0, 10, 40.0)
    t.note_end(clean=False)
    t.note_start(resume_hint=True)
    t.note_frame(_stamp(_ms(T0), 400), 10, 40.0)
    assert t.status is C.VERIFIED_CONTINUOUS


def test_resume_hint_reads_only_a_numeric_open_session_from_the_autostart_record():
    """The daemon's own cross-restart record: `session_ms` numeric ⇒ a therapy was open ⇒ resume.
    Everything else — null, absent, a bool, garbage, no record — is 'no claim', never a hint."""
    assert cc.resume_hint_from_autostart({"session_ms": 1789719792589.3}) is True
    assert cc.resume_hint_from_autostart({"session_ms": 1789719792589}) is True
    for rec in ({"session_ms": None}, {}, {"session_ms": "x"}, {"session_ms": True}, None, [], "str"):
        assert cc.resume_hint_from_autostart(rec) is False, rec


# ── mid-session stalls (spec §30 STREAM_STALL) ──────────────────────────────────────────────────
# The owed sample was already computed per frame; only the comparison was missing. These pin the
# comparison, its §∅ null, and the line between it and the resume verdict.


def test_a_MID_SESSION_break_on_the_device_clock_is_counted_as_a_stall():
    """The link stayed up and no drop armed anything: the device's own clock says the samples between
    these two frames never arrived. That is the §30 condition, and nothing counted it."""
    t = cc.ContinuityTracker()
    t.note_start()
    t.note_frame(T0, 10, 40.0)  # owes T0+400
    t.note_frame(_stamp(_ms(T0), 400 + 2000), 10, 40.0)  # 2 s late
    assert t.stalls == 1
    t.note_frame(_stamp(_ms(T0), 400 + 2000 + 400), 10, 40.0)  # contiguous again
    assert t.stalls == 1, "a contiguous frame does not add one"
    t.note_frame(_stamp(_ms(T0), 400 + 2000 + 400 + 400 + 5000), 10, 40.0)
    assert t.stalls == 2, "a second break counts again"


def test_a_contiguous_session_reports_ZERO_and_a_session_that_compared_NOTHING_reports_NULL():
    """§∅ at the counter: 0 means "compared, and the clock was contiguous"; None means no comparison
    was possible. One frame affords no comparison, so the honest value is None."""
    one = cc.ContinuityTracker()
    one.note_start()
    one.note_frame(T0, 10, 40.0)
    assert one.stalls is None, "a single frame compares nothing — not a measured zero"
    two = cc.ContinuityTracker()
    two.note_start()
    two.note_frame(T0, 10, 40.0)
    two.note_frame(_stamp(_ms(T0), 400), 10, 40.0)
    assert two.stalls == 0, "compared, and nothing was lost"


def test_the_stall_tolerance_is_the_SAME_one_the_resume_verification_uses():
    """Exactly one interval late is device batching, not a stall — the boundary `TOLERANCE_INTERVALS`
    exists to draw. A frame past it counts. `>=` here would call ordinary batching a loss."""
    at = cc.ContinuityTracker()
    at.note_start()
    at.note_frame(T0, 10, 40.0)
    at.note_frame(_stamp(_ms(T0), 400 + 40), 10, 40.0)  # exactly one interval
    assert at.stalls == 0, "one interval of batching is still continuous"
    over = cc.ContinuityTracker()
    over.note_start()
    over.note_frame(T0, 10, 40.0)
    over.note_frame(_stamp(_ms(T0), 400 + 41), 10, 40.0)  # one millisecond past it
    assert over.stalls == 1


def test_a_stall_NEVER_moves_the_resume_verdict():
    """`status`/`gap_ms` are the cross-session verdict and a consumer reads `verified-gap` as "this
    session follows a drop". A mid-session stall is a different finding and keeps its own field."""
    t = cc.ContinuityTracker()
    t.note_start()
    t.note_frame(T0, 10, 40.0)
    t.note_frame(_stamp(_ms(T0), 400 + 9000), 10, 40.0)
    assert t.stalls == 1
    assert t.status is C.CONTINUOUS and t.gap_ms is None
    assert t.snapshot() == {"continuity_status": "continuous", "continuity_gap_ms": None}


def test_the_post_drop_verification_is_not_ALSO_counted_as_a_stall():
    """One tracker, two categories. The first frame after a drop is verified and reported as
    `verified-gap`; counting it as a mid-session stall too would double-count one loss."""
    t = cc.ContinuityTracker()
    t.note_start()
    t.note_frame(T0, 10, 40.0)
    t.note_end(clean=False)
    t.note_start()
    t.note_frame(_stamp(_ms(T0), 400 + 5400), 10, 40.0)
    assert t.status is C.VERIFIED_GAP and t.gap_ms == 5400
    assert t.stalls is None, "the drop is the gap verdict's to report, and it compared nothing since"


def test_the_stall_count_is_per_SESSION_and_note_start_clears_it():
    """One tracker lives across every session on the controller; `GapCounters` is built per pump. A
    count carried over would attribute one session's stalls to the next."""
    t = cc.ContinuityTracker()
    t.note_start()
    t.note_frame(T0, 10, 40.0)
    t.note_frame(_stamp(_ms(T0), 400 + 3000), 10, 40.0)
    assert t.stalls == 1
    t.note_end(clean=True)
    t.note_start()
    assert t.stalls is None, "back to None, not 0 — the new session has compared nothing"


def test_a_frame_with_no_usable_clock_compares_nothing_and_counts_nothing():
    """Every guard on the comparison. An unparseable stamp, a predecessor that left no owed sample,
    and a frame whose interval never arrived each leave the count untouched (§∅)."""
    t = cc.ContinuityTracker()
    t.note_start()
    t.note_frame(T0, 10, 40.0)
    t.note_frame("not-a-stamp", 10, 40.0)
    assert t.stalls is None, "no device clock on this frame — nothing to compare"
    fresh = cc.ContinuityTracker()
    fresh.note_start()
    fresh.note_frame("not-a-stamp", 10, 40.0)  # leaves no owed sample
    fresh.note_frame(_stamp(_ms(T0), 99999), 10, 40.0)
    assert fresh.stalls is None, "no predecessor clock — nothing to compare against"
    noiv = cc.ContinuityTracker()
    noiv.note_start()
    noiv.note_frame(T0, 10, "x")  # unusable interval: the owed clock never moves
    noiv.note_frame(_stamp(_ms(T0), 99999), 10, 40.0)
    assert noiv.stalls is None, "no interval — no tolerance to measure the lateness in"


def test_a_positive_FRACTIONAL_interval_still_advances_the_owed_clock():
    """The guard is `iv <= 0`, and the bound matters: an interval of 0.5 ms is positive, so it is
    usable. `iv <= 1` would discard it and leave the owed sample where the previous frame put it,
    which turns a usable frame into an absent one."""
    t = cc.ContinuityTracker()
    t.note_start()
    t.note_frame(T0, 10, 0.5)  # owes T0+5
    t.note_frame(_stamp(_ms(T0), 5), 10, 0.5)
    assert t.stalls == 0, "the owed sample advanced by 10 x 0.5 ms, and the next frame landed on it"
    assert t._interval_ms == 0.5


def test_a_resume_hint_over_a_LIVE_predecessor_clock_clears_it_and_does_not_raise():
    """The crash path the module docstring names: the daemon went down with a therapy in progress and
    left no `note_end`, so the tracker still holds a predecessor clock while nothing armed it. The hint
    arms it and must CLEAR that clock — `_verify` subtracts from it, so any non-None leftover either
    verifies against a stale predecessor or raises into the pump."""
    t = cc.ContinuityTracker()
    t.note_start()
    t.note_frame(T0, 10, 40.0)  # a live owed sample and a live interval, then no note_end at all
    assert t._expected_next_ms is not None and t._interval_ms == 40.0
    t.note_start(resume_hint=True)
    assert t._expected_next_ms is None, "a hinted resume has no predecessor to compare against"
    t.note_frame(_stamp(_ms(T0), 400), 10, 40.0)
    assert t.status is C.RESUMED_UNVERIFIED and t.gap_ms is None


def test_the_armed_flag_is_CLEARED_TO_A_BOOL_once_a_resume_has_been_verified():
    """`_armed` is declared `bool`, and the frame that performs the verification clears it. A falsy
    stand-in such as `None` reads identically through every truth test, so no consumer-visible value
    moves — measured over 2310 call scripts. The declared type is therefore the contract worth
    pinning. The flag also routes frames: the armed branch and the mid-session stall branch are the
    two arms of one `if`, so a frame after the verification must reach the second."""
    t = cc.ContinuityTracker()
    t.note_start()
    t.note_frame(T0, 10, 40.0)
    t.note_end(clean=False)
    t.note_start()
    assert t._armed is True, "the drop armed it"
    t.note_frame(_stamp(_ms(T0), 400), 10, 40.0)
    assert t._armed is False, "the verifying frame cleared it, to the bool the field declares"
    assert t.status is C.VERIFIED_CONTINUOUS and t.stalls is None, "and it counted no stall"
    t.note_frame(_stamp(_ms(T0), 1000), 10, 40.0)  # owed T0+800, arrived 200 ms late
    assert t.stalls == 1, "the cleared flag routed this frame to the stall comparison"
    assert t.status is C.VERIFIED_CONTINUOUS, "which never touches the resume verdict"
