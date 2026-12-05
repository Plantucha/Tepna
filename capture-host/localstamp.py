# tepna-capture — localstamp.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""A NAIVE LOCAL civil stamp → epoch ms, with the DST fall-back hour resolved by CONTINUITY.

`Phone timestamp` is written as naive local civil time (`writers._phone_ts` — "Do not pass a UTC
instant"; the write site passes `_now()`), while the device columns count nanoseconds from
2000-01-01 UTC. Converting local → epoch is therefore correct and required. What was unguarded
(residue 2026-09-13-dst-fallback-splits-the-host-axis): for exactly one hour a year the conversion is
AMBIGUOUS — on the fall-back night the wall clock passes 01:00–02:00 twice — and Python resolves a naive
stamp with `fold=0`, so the second pass reads as the first and the host axis steps BACKWARDS by an hour
INSIDE the series while the device counter marches on. "Only deltas are consumed downstream" is true
for a constant offset and false at the seam, because the seam is not an offset, it is a step.

The box runs `America/New_York`; the next fall-back is 2026-11-01, and this code has never been
through one. Owner ruling 2026-09-21 (relayed): remedy (a) — resolve the ambiguous hour locally, in
the readers, by picking the fold that keeps the series continuous. No format change.

THREE RULES, in order of authority, each used only when the one above cannot decide:
  1. host − device continuity — when the row carries a UTC-anchored device stamp and a previous
     row established the offset, the fold whose `host − device` stays nearest the previous offset
     wins. The device counter does not know about DST, so it is the tiebreaker.
  2. host monotonicity — with no device stamp, the fold that does not step BACKWARDS from the
     previous host stamp. A series continuous through the seam has exactly one such fold.
  3. `fold=0` — a file whose FIRST row is inside the repeated hour, with nothing to compare against.
     That is the same answer as before this module existed, and `ambiguous_unresolved` counts it so a
     night that started in the seam is visible rather than silently guessed at.

Outside the repeated hour both folds give the same instant and every rule is a no-op — measured by
the tests on a non-DST zone, where the resolver must be exactly `datetime.timestamp()`.

THE WRITER DIRECTION — `CivilFrame`, residue 2026-11-04-one-sessions-sidecar-and-sample-stream-end-an-hour-apart.
Resolving the fold gives a reader the right INSTANT, and that is not enough when a session's two files
label the same instant differently. `capture._now()` ABSORBS a DST relabel to protect an open
recording, so sample stamps keep counting in the session's ORIGINAL offset (`capture.py` §A1 rule 1).
A writer that renders each row with `datetime.fromtimestamp` instead FOLLOWS the zone, so its file
rewinds 3600 s mid-night and its post-seam tail sits an hour away from the sample stream it belongs
to. Measured over one archived session: the two files end at 06:44 and 05:44, and 62684 of 105694
sidecar rows carry a moved skew. `CivilFrame` gives such a writer the same discipline without a
format change or a cross-process read: ONE offset, anchored at the run's first row, for every row the
run writes.
"""

from __future__ import annotations

import os
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo


_CAPTURE_TZ_ENV = "TEPNA_CAPTURE_TZ"


def capture_zone() -> ZoneInfo | None:
    """The zone that WROTE the stamps, named by `TEPNA_CAPTURE_TZ`, or `None` when nothing names it.

    `None` is the honest answer for a reader that cannot show which zone wrote the stamps. Every
    caller below then falls back to the PROCESS zone, which is the behaviour this module had before
    this function existed, so an unset variable changes nothing.

    An unknown name RAISES rather than falling back. A reader configured with a zone it cannot load
    is the exact state this function exists to make loud: it believes it states the capture zone and
    it reads the process zone (residue 2026-12-02-localstamp-reads-the-fold-through-the-readers-zone).
    A blank or whitespace value is "unset", because a unit file that leaves the variable empty has
    named no zone."""
    name = os.environ.get(_CAPTURE_TZ_ENV, "").strip()
    if not name:
        return None
    return ZoneInfo(name)


def fold_candidates_ms(dt: datetime, *, zone: ZoneInfo | None = None) -> tuple[float, float]:
    """`(fold=0, fold=1)` epoch milliseconds for a naive local `dt`. Equal except inside a repeated
    hour, where they differ by exactly the offset change (3 600 000 ms for a one-hour fall-back).

    An AWARE `dt` is refused. Its instant does not depend on `fold`, so the two candidates come back
    equal and the stamp reads as "unambiguous" with no count — an answer about a question that was
    never asked of it. A caller that holds a real zone already holds the instant (`dt.timestamp()`),
    as `nightqc._host_ms_at` does. `ValueError`, because every reader treats that as "this row is
    unusable".

    `zone` names the zone the stamp was WRITTEN in, and it makes the answer independent of the zone
    the READER runs in. Pass `capture_zone()` from a production reader. Leave it `None` only when
    nothing names the capture zone, and read `LocalStampResolver.telemetry()["zone_stated"]` to find
    out which of the two happened."""
    if dt.tzinfo is not None:
        raise ValueError(f"fold_candidates_ms needs a NAIVE local datetime; this one carries tzinfo={dt.tzinfo!r}")
    if zone is None:
        # `.timestamp()` on a naive datetime reads the PROCESS zone. A reader outside the capture
        # zone therefore gets two EQUAL candidates for a stamp that really is ambiguous, and the
        # caller's `a == b` test then reports "unambiguous" about a question it could not ask.
        # Measured on `2026-11-01T01:30`: 3 600 000 ms apart in `America/New_York`, and 0 ms apart
        # in both `UTC` and `Europe/Prague`.
        return (dt.replace(fold=0).timestamp() * 1000.0, dt.replace(fold=1).timestamp() * 1000.0)
    # With the writer's zone attached the answer is the SAME in every process zone — the same
    # measurement read 3 600 000 ms apart under all three. This is the path a production reader
    # should take, and `capture_zone()` is where it gets the zone.
    return (
        dt.replace(tzinfo=zone, fold=0).timestamp() * 1000.0,
        dt.replace(tzinfo=zone, fold=1).timestamp() * 1000.0,
    )


def floating_ms(dt: datetime) -> float:
    """A naive local civil `datetime` as FLOATING wall-clock ms — the components as written, read as
    if they were UTC (Clock Contract 1). This is the canonical unit, and it is NOT an instant: two
    boxes in different zones give the same number for the same wall-clock minute.

    An AWARE `dt` is refused for `fold_candidates_ms`'s reason. Its instant does not follow from the
    components alone, so reading them as written would MOVE it, and the caller holds the instant
    already. `tzinfo=timezone.utc` never consults `fold`, which is what makes this answer the same in
    every reader's process zone."""
    if dt.tzinfo is not None:
        raise ValueError(f"floating_ms needs a NAIVE local datetime; this one carries tzinfo={dt.tzinfo!r}")
    return dt.replace(tzinfo=timezone.utc).timestamp() * 1000.0


class LocalStampResolver:
    """Per-series state: the previous host stamp and, when a device stamp rides along, the previous
    `host − device` offset. Keep ONE per stream — mixing streams would let one stream's offset decide
    another's fold.

    TWO KINDS OF SEAM LABEL, counted apart. A fall-back label (01:xx twice) had two candidate
    instants. A spring-forward label (02:xx on the night the clock jumps ahead) had NONE — that civil
    time never happened. Both take the same three rules, because both arrive with two candidates in
    hand, and a reader of one count must not read the other's stamps in it."""

    __slots__ = (
        "zone",
        "offset_sec",
        "recorded",
        "prev_host_ms",
        "prev_offset_ms",
        "unzoned",
        "ambiguous",
        "ambiguous_unresolved",
        "gap_labels",
        "gap_labels_unresolved",
    )

    def __init__(self, zone: ZoneInfo | None = None, *, offset_sec: float | None = None) -> None:
        # `None` means ASK, never "use the reader's zone": every construction site in the repo
        # writes `LocalStampResolver()`, so the deployment names the zone once and no call site
        # has to thread it. A caller that holds the zone itself passes it and skips the read.
        self.zone = capture_zone() if zone is None else zone
        # THE WRITER'S OWN ANSWER OUTRANKS BOTH THE ZONE AND THE THREE RULES. `offset_sec` RAISES a
        # floating civil stamp into UTC -- `recover_writer_offset`'s convention AND its name, so no
        # call site flips a sign on the way in.
        #
        # Why one number converts a whole night: `capture._now()` ABSORBS a DST relabel to protect an
        # open recording (the module docstring above), so every row one run writes sits in the offset
        # that run opened in, and `writers.append_start` records that offset in `STARTS.csv` at the
        # open. So the conversion is arithmetic, with no fold to decide and no zone to read, and it
        # answers the same in every reader's process zone.
        #
        # A night whose runs recorded DIFFERENT offsets spans a transition and has no single answer.
        # `nightqc.recorded_writer_offset` returns `None` for it, which arrives here as `None` and
        # falls through to the rules below. CLAUDE.md §∅: a DISCONTINUITY refuses rather than
        # publishing one side of itself as the whole.
        self.offset_sec = offset_sec
        self.recorded = 0  # stamps the WRITER's offset converted, so no rule of this module decided them
        self.unzoned = 0  # stamps resolved with no stated zone, so the counts below read the reader's
        self.prev_host_ms: float | None = None
        self.prev_offset_ms: float | None = None
        self.ambiguous = 0  # stamps that had two candidate instants
        self.ambiguous_unresolved = 0  # ...of which nothing could decide, so fold=0 was taken
        self.gap_labels = 0  # stamps that named NO instant (a spring-forward label)
        self.gap_labels_unresolved = 0  # ...of which nothing could decide, so fold=0 was taken

    def resolve_ms(self, dt: datetime, dev_ms: float | None = None) -> float:
        if self.offset_sec is not None:
            # NO CANDIDATES AND NO FOLD COUNTS. Nothing was ambiguous to this resolver: the writer
            # stated which offset it rendered in, so `ambiguous` and `gap_labels` stay 0 here and
            # mean it. `recorded` is the counter that says so, and `offset_stated` in the telemetry
            # tells a reader which of the two populations it is holding.
            #
            # NO SERIES STATE IS KEPT HERE. `prev_host_ms` and `prev_offset_ms` exist for rules 1 and
            # 2, and the offset is per-resolver, so nothing in this instance will ever read them. A
            # statement no caller can observe is a mutation survivor by construction, and the gate
            # reports it for good rather than once.
            self.recorded += 1
            return floating_ms(dt) + self.offset_sec * 1000.0
        if self.zone is None:
            # Counted BEFORE the work, so the count holds every stamp this resolver answered rather
            # than only the ones that reached a branch. A reader of `ambiguous` needs it: with no
            # stated zone a 0 means "this reader saw no seam", never "the series crossed none".
            self.unzoned += 1
        a, b = fold_candidates_ms(dt, zone=self.zone)
        if a == b:
            host = a
        else:
            # WHICH SEAM THIS LABEL SITS IN, read from the two candidates and never from the zone
            # database. `fold=0` means the offset BEFORE the transition and `fold=1` the one after.
            # On a fall-back night the first pass is the EARLIER instant, so a < b. A spring-forward
            # label names no instant, and its before-offset reading is the LATER one, so a > b.
            # The counts stay apart because `ambiguous` says a stamp had two candidate instants, and
            # this one had none. The chosen instant is the same either way: the three rules below
            # read the candidates, not the kind of seam.
            gap = a > b
            if gap:
                self.gap_labels += 1
            else:
                self.ambiguous += 1
            prev_offset = self.prev_offset_ms
            if dev_ms is not None and prev_offset is not None:
                host = min((a, b), key=lambda h: abs((h - dev_ms) - prev_offset))
                # The device counter decided it, which is the strongest evidence this resolver holds.
                # ⚠️ The comment sits ABOVE the statement on purpose: an equivalence key is the mutant's
                # changed lines, whitespace-normalised, so an inline comment rides in the key and a
                # reworded comment orphans the entry (`mutation_diff.diff_key`).
                undecided = False
            elif self.prev_host_ms is not None:
                # THE RULE RESTS ON THE SERIES' CADENCE, so it holds only while the step it implies is
                # SHORTER than the fold itself. Straddling the previous stamp decides outright: fold 0
                # would move the series backwards, so fold 1 is forced. With both candidates ahead,
                # fold 0 is the smaller step and the cadence argues for it — UNTIL the gap to that
                # nearer candidate already reaches the fold offset. Then fold 1 implies no stranger a
                # step than fold 0 does, nothing here decides, and fold 0 is a guess wearing a
                # decision's clothes. Count it and leave the value alone: a caller that cannot afford
                # the hour reads the counter and refuses (`nightqc.rtc_drift_summary`), exactly as
                # `nightqc.file_host_span_sec` refuses a whole file over the same hour.
                nearer = min(a, b)
                undecided = nearer - self.prev_host_ms >= abs(b - a)
                host = a if a >= self.prev_host_ms else b
            else:
                # Nothing precedes the first ambiguous stamp of a series, so the rule has no cadence
                # to read and fold 0 is a documented guess.
                undecided = True
                host = a
            # ONE COUNTING SITE, on purpose. The two branches above each used to carry their own
            # `+= 1`, and the copy in the `else` could never run twice: it is reachable only while
            # `prev_host_ms is None`, which every call ends by filling, so `= 1` and `+= 1` agreed
            # there for every sequence a caller can produce (6174 sequences compared, 0 differing,
            # 2026-12-02). A line no input can separate from its mutant is a line the gate reports
            # for good. Counting once, where the accumulation is real, removes the class instead of
            # excusing it — and the text of the two statements was identical, so one equivalence
            # entry would have spoken for the live sibling in the same function as well.
            if undecided:
                # ROUTED BY THE KIND OF SEAM, at the one counting site above. A gap label that
                # nothing could decide stays OUTSIDE `ambiguous_unresolved`, because that counter is
                # a subset of `ambiguous` by its own comment. The guess is the same either way:
                # `host` is fold 0 in every arm that leaves `undecided` true.
                if gap:
                    self.gap_labels_unresolved += 1
                else:
                    self.ambiguous_unresolved += 1
        self.prev_host_ms = host
        if dev_ms is not None:
            self.prev_offset_ms = host - dev_ms
        return host

    def telemetry(self) -> dict[str, float]:
        """What a reader of this series needs in order to judge the fold counts.

        `zone_stated` is the field that changes how the rest reads. At 0 the counts came from the
        PROCESS zone, so an `ambiguous` of 0 says this reader saw no seam and says nothing about the
        series. At 1 the counts are a property of the stamps.

        `offset_stated` outranks it. At 1 the writer's own offset converted every stamp `recorded`
        counts, so `ambiguous`, `gap_labels` and both `_unresolved` counters are 0 because no stamp
        reached a rule -- never because the series crossed no seam. A reader that wants "how many
        stamps did this module GUESS at" adds the two `_unresolved` counters and reads them against
        `recorded`, which is the count nobody guessed.

        Floats throughout, so one reader handles this dict and `CivilFrame.telemetry` alike. It also
        keeps every counter OBSERVABLE: an attribute nothing reads is dead weight, and the
        diff-scoped mutation gate reports it as a survivor rather than guessing."""
        return {
            "zone_stated": float(self.zone is not None),
            "offset_stated": float(self.offset_sec is not None),
            "recorded": float(self.recorded),
            "unzoned": float(self.unzoned),
            "ambiguous": float(self.ambiguous),
            "ambiguous_unresolved": float(self.ambiguous_unresolved),
            "gap_labels": float(self.gap_labels),
            "gap_labels_unresolved": float(self.gap_labels_unresolved),
        }


def _utcoffset_at(epoch_s: float, zone: ZoneInfo | None = None) -> timedelta:
    """The local zone's UTC offset at an instant, as local civil MINUS UTC civil.

    Read from the instant, never from `now()`: a run that starts before a transition and a row that
    arrives after it must get DIFFERENT answers, which is the comparison `CivilFrame` turns on. The
    subtraction avoids `utcoffset()`, whose `None` return is unreachable on an aware value and would
    leave a branch no test can take under a 100 % floor. An INSTANT is never ambiguous — the repeated
    hour is a property of the civil label, so `fromtimestamp` resolves the second pass to the second
    offset by construction."""
    # `zone` names the zone the file is WRITTEN in. Without it `fromtimestamp` reads the PROCESS
    # zone, so a reader elsewhere computes a frame the capture box never used — the writer-side half
    # of residue 2026-12-02-localstamp-reads-the-fold-through-the-readers-zone.
    # ONE call covers both readings: `tz=None` IS the no-argument form, so a stated zone answers
    # and an absent one falls through to the process zone. A ternary here states no second path.
    local = datetime.fromtimestamp(epoch_s, tz=zone)
    return local.replace(tzinfo=None) - datetime.fromtimestamp(epoch_s, tz=timezone.utc).replace(tzinfo=None)


class CivilFrame:
    """Epoch seconds → NAIVE LOCAL civil time in ONE anchored UTC offset.

    The inverse of `LocalStampResolver`, and the reason both live here: one module owns the DST
    discipline in both directions. Anchor the frame on the first row of a run and render every later
    row through it. Inside the frame a fall-back night is CONTINUOUS — the stamps run on past
    `02:00:00` in the pre-seam offset rather than repeating `01:00:00` — which is the same thing
    `capture._now()` does for the sample streams, so the two files stay joinable by civil stamp.

    🔴 NOT A CLAMP, AND NOT A CORRECTION OF THE ARCHIVE. A file already written is immutable; this
    changes what the NEXT run writes. `shifted_rows` counts the rows rendered while the live zone
    disagreed with the frame, so a night that went through a transition says so in the telemetry
    instead of being silently reframed."""

    __slots__ = ("anchor_epoch_s", "zone", "offset", "shifted_rows")

    def __init__(self, anchor_epoch_s: float, zone: ZoneInfo | None = None) -> None:
        self.anchor_epoch_s = anchor_epoch_s
        self.zone = capture_zone() if zone is None else zone  # `None` means ASK, as above
        self.offset = _utcoffset_at(anchor_epoch_s, self.zone)
        self.shifted_rows = 0

    def peek(self, epoch_s: float) -> datetime:
        """The naive civil stamp for `epoch_s`, WITHOUT counting a disagreement.

        For a render that DECIDES something rather than one that is written. `radioclock.run` renders
        a row in the open file's frame to find out whether the civil date rolled; a row that then goes
        to a NEW file, in a frame of its own, never read an hour from the wall clock, so counting it
        would overstate `shifted_rows` by one at every roll that follows a transition. `civil` is this
        plus the count, so there is one renderer and not two."""
        return (datetime.fromtimestamp(epoch_s, tz=timezone.utc) + self.offset).replace(tzinfo=None)

    def civil(self, epoch_s: float) -> datetime:
        """The naive civil stamp for `epoch_s` in the anchored offset, counted as a written row."""
        if _utcoffset_at(epoch_s, self.zone) != self.offset:
            self.shifted_rows += 1
        return self.peek(epoch_s)

    def telemetry(self) -> dict[str, float]:
        """What the run reports about its own frame. `offset_s` names the frame the file is IN, which
        a reader of the telemetry needs in order to convert the stamps back to instants.

        `anchor_epoch_s` rides along because the offset alone does not say WHICH instant chose it. A
        reader comparing two runs of one night needs the anchor to tell a frame set before the seam
        from one set after it. It also keeps the attribute OBSERVABLE: an attribute nothing reads is
        dead weight, and the diff-scoped mutation gate reports it as a survivor rather than guessing.

        `zone_stated` says whether `offset_s` is a property of the FILE or of the process that read
        it. At 0 a reader in another zone would have computed a different `offset_s` for the same
        anchor, so the two are not comparable across readers."""
        return {
            "anchor_epoch_s": self.anchor_epoch_s,
            "zone_stated": float(self.zone is not None),
            "offset_s": self.offset.total_seconds(),
            "shifted_rows": float(self.shifted_rows),
        }
