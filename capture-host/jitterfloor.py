#!/usr/bin/env python3
# tepna-capture — jitterfloor.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""Delivery-jitter floor from the PMDARRIVAL sidecar — no privileges, no new capture surface.

ZEPHYR-INSTRUMENT-2026-08-23 §Task 2, layer 2. The btmon probe (tools/ble-jitter-probe.py)
measures the HCI layer and needs CAP_NET_ADMIN; this module measures the PRODUCTION layer — the
same userspace stamps `hostAxis` is fed — from data capture already writes every night. Nothing to
install, nothing to sudo: pure post-processing of `*_PMDARRIVAL.csv`.

Each sidecar row is one PMD frame: host arrival stamp + the frame's device-clock span
(`first_sensor_ns`). Two estimators, strongest first:

- vs-device: jitter = half-IQR of (host inter-arrival − device inter-frame). The device clock supplies
  the schedule, so no base-interval estimation at all — but it is only honest when the device axis
  is REAL. A drawn axis (sample_index × assumed rate — the O2Ring shape) has near-constant deltas
  and would launder host jitter into "agreement", so `_device_axis_is_drawn` refuses it. That test
  reads the share of POSITIVE deltas that sit exactly on an integer-nanosecond lattice, against
  `DRAWN_CONCENTRATION` (0.99). It is NOT the test `clock.js` runs: that one keys on a MODAL delta
  share against `CK_AXIS_DRAWN_SHARE` (0.67), and the modal test missed the ring here, which is why
  the lattice test replaced it. Both verdicts agree on every stream measured so far.
- folded: base interval from candidate testing (median/m, RELATIVE residual score — an absolute
  argmin always hands the win to the smallest base), then jitter = half-IQR of the residual after
  removing k× multiples (missed frames). Works on host stamps alone.

The night's FLOOR is the smallest well-sampled stream jitter — a lower bound on what any
arrival-time analysis of that night can resolve. Everything below it is stack, not signal.
"""

from __future__ import annotations

import json
import re
import statistics
import sys
from datetime import datetime

from localstamp import LocalStampResolver
from nightqc import ZONE_REFUSALS, night_zone, recorded_writer_offset
from pathlib import Path
from zoneinfo import ZoneInfo

MIN_FRAMES = 100  # a floor claimed from fewer frames is an anecdote, not a floor
DRAWN_CONCENTRATION = 0.99  # lattice share at or above this ⇒ the device axis is drawn, not a clock
_STAMP = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}$")


def _parse_stamp(s: str) -> datetime | None:
    """Explicit-format parse (Clock Contract: regex the format, never a locale guess). A row that
    does not match the writer's exact format is dropped, never guessed at. Returns the NAIVE local
    `datetime`; turning it into an instant is `LocalStampResolver`'s job, because for one hour a year
    that step is ambiguous and needs the series to decide (residue
    2026-09-13-dst-fallback-splits-the-host-axis — "only deltas are consumed downstream" is true for a
    constant offset and false at the fall-back seam, which is a step INSIDE the series)."""
    if not _STAMP.match(s):
        return None
    try:
        return datetime.strptime(s, "%Y-%m-%dT%H:%M:%S.%f")
    except ValueError:
        return None  # the right shape with no such date or time (month 13): a bad row, so it is dropped too


def parse_pmdarrival(
    path: Path, *, offset_sec: float | None = None, zone: ZoneInfo | None = None
) -> dict[str, list[tuple[float, int]]]:
    """CSV → {"device|meas": [(host_ms, first_sensor_ns), ...]} keeping only well-formed rows.

    `zone` names the zone that WROTE these stamps, and `night_floor` reads it from the night
    itself. `None` still means ASK, which is what a caller with no night folder can offer."""
    streams: dict[str, list[tuple[float, int]]] = {}
    # One resolver PER STREAM: the fall-back hour is decided by host−device continuity, and another
    # stream's offset must not decide this one's fold.
    folds: dict[str, LocalStampResolver] = {}
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        parts = line.split(";")
        # ⚠️ `>= 6`, NOT `!= 6` — E11 (2026-10-04) appended `first_sample_idx` for the O2Ring, which has
        # no clock. Under the exact test this reader would have skipped EVERY ROW of a seven-column file
        # and read a new night as empty, silently: the floor is a minimum over parsed rows, so "no rows"
        # does not red anything here, it just produces nothing. A width equality is a positional
        # contract nobody declared — the columns this function reads are 0..3, and those are stable.
        if len(parts) < 6 or parts[0] == "Phone timestamp":
            continue
        dt = _parse_stamp(parts[0])
        if dt is None:
            continue
        try:
            first_ns = int(parts[3])
        except ValueError:
            continue  # the floor is a MINIMUM over parsed rows, so a dropped row can only make
            # the estimate more conservative, never smaller than the truth
        key = parts[1] + "|" + parts[2]
        host = folds.setdefault(key, LocalStampResolver(zone, offset_sec=offset_sec)).resolve_ms(
            dt, dev_ms=first_ns / 1e6
        )
        streams.setdefault(key, []).append((host, first_ns))
    return streams


def _jitter_scale(xs: list[float]) -> float:
    """Half-IQR, not MAD: alternating +/-J residuals (delivery jitter's common shape) are BIMODAL,
    and the median then lands ON one cluster — MAD read 1.2 ms against a true 5.5 ms plant
    (measured 2026-08-23). Half-IQR is J exactly for alternating +/-J and ~MAD on Gaussians."""
    q = statistics.quantiles(xs, n=4)
    return (q[2] - q[0]) / 2.0


def _device_axis_is_drawn(dev_deltas_ns: list[int]) -> bool:
    """A drawn axis lies on an EXACT INTEGER LATTICE: every advance is a whole multiple of one grid
    step, because it was built as `sample_index × an assumed rate` and never measured anything.

    🔴 THIS USED TO TEST MODAL CONCENTRATION AND IT MISSED THE O2RING — the device whose axis is the
    canonical drawn one. Measured on vigil 2026-09-13 over 09-11/09-12: the ring's device deltas are
    exactly 1000/2000/3000/4000 ms, unmistakably drawn, but DROPPED FRAMES put ~2 % of the mass on the
    multiples, so the modal share was 0.9787 / 0.9725 — under the 0.99 bar. The guard passed, vs-device
    ran against a fabricated clock, and the ring reported 499.5 ms on one adapter and 11.5 ms on
    another from host inter-arrivals that are statistically identical (median 1001 ms both, 84.7 % vs
    82.9 % within ±50 ms of 1000). 499.5 is just half the base interval: the residual is `host − 0` on
    the 49.9 % of device deltas that do not advance at all.

    ⚠️ AND THE OBVIOUS FIX IS WRONG — do not "simplify" this back to it. Keying on the share of deltas
    that are integer MULTIPLES of the modal delta convicts the honest clocks: measured the same day,
    Polar H10 `acc` scores 0.9930 and `ecg` 0.9990 on that test, because a REAL clock delivering at a
    fixed frame interval with occasional misses also produces 2×/3× of its modal. Being a multiple does
    not separate the populations; being EXACT does. In the raw nanosecond field the two populations sit
    six orders of magnitude apart, with no threshold to tune:

        O2Ring OXYLIVE   1.000000   (grid exactly 1_000_000_000 ns)
        H10 acc / ecg    0.000003 … 0.000018
        Verity acc / ppg 0.000015 … 0.000068

    Integer ns on purpose: `%` on floats would reintroduce the fuzz this test exists to avoid.

    LIMIT: the grid must be a whole number of ns. A drawn axis at 52 Hz or 130 Hz has rounded steps, so it
    reads as a REAL clock here. No writer of this suite makes such an axis; one that does needs a new test.

    ∅ NO POSITIVE DELTA AT ALL ⇒ DRAWN. An axis that never advances (Verity `ppi`: 100 % zero deltas in
    both arms) is not a clock either, and vs-device against it would difference host stamps against a
    constant. The old code reached the same verdict by accident — modal 0.0 at 100 % concentration — so
    this branch preserves a behaviour that was previously a coincidence."""
    positive = [d for d in dev_deltas_ns if d > 0]
    if not positive:
        return True
    grid = min(positive)
    return sum(1 for d in positive if d % grid == 0) / len(positive) >= DRAWN_CONCENTRATION


# A residual is at most c/2 by construction of round(), so half of that is the natural line between
# "these deltas cluster on the lattice" and "they do not". It is a property of the arithmetic, not a
# tuned constant: nothing here was fitted to a corpus.
FOLD_FIT_TOL = 0.25


def _lattice_fit(deltas: list[float], c: float) -> float:
    """Share of deltas within FOLD_FIT_TOL*c of a multiple of c — a COUNT, never a central statistic.
    The deltas of a stream with dropped frames are bimodal by construction, and a median residual over
    a bimodal population describes whichever cluster it lands in while saying nothing about the other.

    ⛔ ZERO MULTIPLES OF A CANDIDATE IS NO FIT. A delta that rounds to `k == 0` says that no frame
    interval elapsed, and the gap was observed, so the two statements contradict each other. The
    tolerance is `FOLD_FIT_TOL * c`, so it grows with the candidate: against c = 4000 a 100 ms gap
    rounds to zero multiples and lands 100 ms off the lattice, well inside a 1000 ms tolerance. Every
    candidate COARSER than the short cluster therefore scored a perfect 1.0, and ties go to the
    largest, so a 40× overestimate of the base read as a perfect fit. Measured 2026-12-04 on a
    101-gap twin of 50×100 ms and 51×4000 ms: `_lattice_fit(gaps, 4000)` reads 1.000 before this
    rule and 0.505 after it, and `_lattice_fit(gaps, 100)` reads 1.000 under both.

    WXT-13 (Shrike 858 S1): THE POPULATION IS EVERY DELTA, AND A ZERO-MULTIPLE DELTA IS A MISS. The share
    is `hits / len(deltas)`: each delta is scored, and a delta shorter than half of `c` scores as a gap
    the lattice cannot carry. That is the rule above, not an unscored gap. The `multiples_only` call
    passes `c = min(deltas)`, so every delta rounds to `k >= 1` there and the rule never fires for it."""
    hits = 0
    for d in deltas:
        k = round(d / c)
        # The lattice of c cannot carry a gap shorter than c itself: a MISS, counted in the denominator.
        # `continue`, never `break`: the short cluster arrives first in a sorted stream, so a break
        # would score the long one alone.
        if k < 1:
            continue
        if abs(d - k * c) < c * FOLD_FIT_TOL:
            hits += 1
    return hits / len(deltas)


def _low_anchor(positives: list[float]) -> float:
    """The lower-quartile gap — the candidate ladder's second anchor, beside the median.

    An order statistic over a POPULATION, so one early arrival cannot move it, and it sits in the short
    cluster whenever that cluster holds a quarter of the gaps. A finer index widens that reach and a
    coarser one narrows it; the quarter is the stated claim, and the test asserts this value directly
    rather than inferring it from a base."""
    return sorted(positives)[len(positives) // 4]


def _candidates(med: float, low: float) -> list[float]:
    """Every candidate base, COARSEST FIRST: each anchor over the m = 1…4 ladder, deduplicated.

    Descending because ties go to the largest candidate, and ascending order would hand every tie to
    the finest — the submultiple of the real schedule that `_folded_base` exists to refuse."""
    return sorted({a / m for a in (med, low) for m in (1, 2, 3, 4)}, reverse=True)


def _folded_base(host_deltas: list[float]) -> float | None:
    """Base interval by candidate testing, scored by HOW MANY deltas fit the lattice — not by a
    residual average, and not normalised by the candidate.

    🔴 BOTH EARLIER SCORES FAILED, IN MIRROR-IMAGE WAYS, and the module docstring only recorded the
    first. An absolute argmin hands the win to the SMALLEST candidate (every divisor of the true base
    leaves the same residual). Dividing that residual by `c` to fix it hands the win to the LARGEST
    candidate for exactly the same reason — measured 2026-09-13 on the 1-in-3-dropped fixture, every
    candidate scored an identical 1.0 ms absolute residual, so the `/c` normalisation ranked them
    1:2:3:4 and picked m=1 (base 999 ms, jitter 248 ms) over the true m=2 (base 499.5, jitter ~3).

    ⚠️ AND THE 1.0 ms THAT DROVE IT WAS ITSELF AN ARTEFACT — the deeper defect. The deltas are bimodal
    (half ~500 ms, half ~1000 ms). Against c=999 the big half leaves ~1 ms and the small half leaves
    ~496 ms, and with one more big delta than small, the MEDIAN residual lands in the small cluster and
    reports 1.0 — a number that describes half the data while the other half misses the lattice
    entirely. A central statistic cannot score a fit that is bimodal by construction, whichever way it
    is normalised.

    So the score counts instead: the share of deltas landing within `FOLD_FIT_TOL * c` of a multiple.
    Ties go to the LARGEST candidate: the loop reads the candidates in DESCENDING order and only a
    STRICTLY better fit displaces the incumbent — a divisor of the true base fits equally well and
    must not win, or the fold reports a base that is a submultiple of the real schedule."""
    # ⛔ A ZERO GAP IS A REAL OBSERVATION AND NO LATTICE BASE. The host stamp carries milliseconds,
    # so two frames can share one, and that gap is 0.0 ms. A bare `min` handed `_lattice_fit` a zero
    # divisor: `night_floor` RAISED on 16 of the 98 archive nights in the 2026-08-25 → 2026-11-30
    # window (measured 2026-12-02 over the archive; reported by Magpie, board #11454).
    #
    # 🔴 AND THE RAISE HID TWO MORE CONSEQUENCES, so a guard that merely caught it would have been
    # wrong. First, `multiples_only` asks whether every gap is a whole multiple of the smallest, which
    # says nothing at zero, and the subdivision test `c < smallest * 0.9` reads `c < 0` and never
    # breaks. One zero would therefore also retire the guard that stops the fold from subdividing
    # genuine irregularity. Second, the median below SEEDS every candidate, and a zero drags it down:
    # measured 2026-12-03 over the same 98 nights, the base moves on 12 of the 32 affected streams
    # once the zeros go, and `jitter_ms` on 14 of them. One stream of 850 gaps holds 13 zeros, and
    # its median crosses a bimodal cliff from 90 ms to 4168 ms when they leave.
    #
    # So the whole estimate reads the MEASURED gaps: the seed, the bound and both fit calls.
    positives = [d for d in host_deltas if d > 0]
    if not positives:
        # Every frame shares one host millisecond. The host clock shows no gap at all here, so it
        # names no schedule and this stream claims no floor (§∅ — absence, never a 0 ms floor).
        return None
    med = statistics.median(positives)
    # ⛔ WHEN MAY A CANDIDATE GO FINER THAN THE SMALLEST OBSERVED DELTA? Only when the deltas are whole
    # multiples of it — i.e. when the short gaps are single frames and the long ones are drops. Then a
    # finer grid is finding a schedule the stream never got to show. When they are NOT (30×100 with
    # 10×150: 1.5 is no one's missed frame), a finer grid is subdividing genuine irregularity until it
    # disappears, and a jitter floor that does that reports ~0 for a stream that is visibly uneven.
    #
    # Both halves are needed and neither is sufficient: this test admits c=500 AND c=1000 for a
    # dropped-frame stream, and it is the fit count below that prefers 500. Measured 2026-09-13 —
    # the discriminator is Wren's, the exception that killed a bare floor is the shipped 400/800
    # fixture, whose true base 200 lies BELOW every gap it ever emits.
    smallest = min(positives)
    multiples_only = _lattice_fit(positives, smallest) >= DRAWN_CONCENTRATION
    # 🔴 ONE CENTRAL STATISTIC CANNOT ANCHOR THE LADDER, because the ladder only DIVIDES. The base
    # is the single-frame interval, so it sits in the SHORT cluster, and the median lands in whichever
    # cluster holds the most members. Once the drops are the majority the true base sits near `med/40`,
    # off a ladder that stops at `med/4`, and no candidate near it is ever scored. Measured 2026-12-04
    # on a true twin — one carrier, one seed, and ONE delta of membership the only difference:
    #
    #     50×100 ms + 51×4000 ms   base 4000.0 ms   (the median sits in the LONG cluster)
    #     51×100 ms + 50×4000 ms   base  100.0 ms   (the median sits in the SHORT cluster)
    #
    # So a LOW ORDER STATISTIC anchors a ladder of its own and the fit count still decides between the
    # two. Neither half of this guard holds alone, measured on the same twin: with the median as the
    # only anchor the 40× swing survives the zero-multiple rule, and with that rule absent c = 4000
    # scores 1.0 and takes the tie.
    #
    # ⛔ NOT `min(positives)`. The minimum is ONE gap, and the zero-multiple rule gives any candidate
    # that divides it a strictly better count than every coarser one. Measured 2026-12-04 on
    # `[50.0] + [1000.0] * 40`: the minimum anchor reports a 50 ms base, where c = 1000 leaves that one
    # gap unexplained and scores 0.976. A single early arrival would then set the schedule and fold
    # every real 1000 ms gap to a zero residual — the subdivision this module already refuses, arriving
    # from the other side. The lower-quartile gap is an order statistic over a POPULATION, so one gap
    # cannot move it, and it sits in the short cluster whenever that cluster holds a quarter of the gaps.
    # The median anchor stays load-bearing beside it, and keeps the coarse end of the ladder.
    best_base, best_fit = max(med, 8.0), -1.0
    for c in _candidates(med, _low_anchor(positives)):
        if c < 8.0 or (not multiples_only and c < smallest * 0.9):
            break
        fit = _lattice_fit(positives, c)
        if fit > best_fit:
            best_base, best_fit = c, fit
    return max(best_base, 8.0)


def stream_jitter(rows: list[tuple[float, int]]) -> dict | None:
    """One stream's jitter, ms — vs-device where the axis is real, folded otherwise."""
    if len(rows) < MIN_FRAMES:
        return None
    rows = sorted(rows)
    host_deltas = [b[0] - a[0] for a, b in zip(rows, rows[1:])]
    # The guard reads the RAW ns integers (exact lattice test); the ms floats below are for the
    # vs-device residual only. Converting first and testing after is what let float fuzz in.
    dev_deltas_ns = [b[1] - a[1] for a, b in zip(rows, rows[1:])]
    dev_deltas = [d / 1e6 for d in dev_deltas_ns]
    drawn = _device_axis_is_drawn(dev_deltas_ns)
    # ⛔ A NON-POSITIVE HOST GAP IS AN UNMEASURED INTERVAL, NEVER A 0 ms DELIVERY. The host stamp
    # carries milliseconds, so two frames can share one: the first arrived late and the second
    # arrived with it. The folded residual `d - round(d / base) * base` is exactly 0 for such a gap,
    # which reads as one perfectly scheduled delivery and lowers the half-IQR. The same gap also
    # drags the median that seeds the candidate base. Measured 2026-12-03 over 98 archive nights:
    # 32 drawn-axis streams carry one, `jitter_ms` moves on 14 of them and the base on 12.
    # So the fit, the base and the residual read the MEASURED gaps, and the record counts the rest.
    measured = [d for d in host_deltas if d > 0]
    coalesced = len(host_deltas) - len(measured)
    # U27-3 (Dipper #19466): THE FLOOR COUNTS WHAT THE ESTIMATE READS. The guard above counts frames, and
    # 120 frames in 2 batches hold ONE measured gap: its half-IQR is 0 ms, and `night_floor` takes the
    # smallest jitter, so that stream set the night's floor. N frames give N - 1 gaps. A stream whose
    # host stamps separate no pair at all is refused here too, on both paths: absence, never a 0 ms floor.
    if len(measured) < MIN_FRAMES - 1:
        return None
    if drawn:
        folded = _folded_base(host_deltas)
        assert folded is not None  # it is None only with no positive gap, and the guard above refused that
        base = folded
        resid = [d - round(d / base) * base for d in measured]
        method = "folded"
    else:
        # ⛔ A ZERO GAP MISREADS ON THIS PATH TOO, AND ITS PARTNER STAYS. A batched delivery stamps
        # two frames with one host millisecond. So the pair before the batch carries the whole wait,
        # and the batched pair carries 0. The long pair is MEASURED and belongs in the spread. The
        # zero pair says only that the host could not separate the two frames, and `h - d` scores it
        # as a whole period early. Measured 2026-12-03 over 98 archive nights: 85 of 575 real-clock
        # streams carry one, and `jitter_ms` moves on 60. It moves in BOTH directions, 15.1 -> 17.4 ms
        # on one headband stream and 13.3 -> 11.5 ms on another, so no direction is the invariant.
        # The BASE keeps every device delta: the device clock measured each gap, and only the host
        # half of the pair went unmeasured.
        resid = [h - d for h, d in zip(host_deltas, dev_deltas) if h > 0]
        base = statistics.median(dev_deltas)
        method = "vs-device"
    return {
        "n_frames": len(rows),
        "n_measured": len(measured),
        # The count is a fact about the host stamps on BOTH paths, so it travels on both. A reader
        # that sees a large share knows the jitter describes the gaps the host could separate.
        "n_coalesced": coalesced,
        "coalesced_share": round(coalesced / len(host_deltas), 4),
        "method": method,
        "base_ms": round(base, 2),
        "jitter_ms": round(_jitter_scale(resid), 3),
        "device_axis_drawn": drawn,
    }


def night_floor(night_dir: Path) -> dict:
    """All PMDARRIVAL sidecars in a night directory → per-stream jitter + the night's floor.

    The night's recorded UTC offset is read ONCE and handed to every stream. Without it the fall-back
    hour is resolved against the READER's process zone, so the same archive night answered differently
    on the capture box and on a rig in another zone (residue
    2026-12-02-localstamp-reads-the-fold-through-the-readers-zone). The jitter estimators consume
    DELTAS, and the seam is a step inside the series rather than an offset, so it reaches them.

    THE NIGHT ALSO STATES ITS ZONE, and this reader takes it rather than its own. A zone the night
    REFUSES (`zone-changed`, `zone-unloadable`) leaves the fall-back hour undecidable, so the floor
    refuses with that reason instead of resolving the seam against the reader's own zone. A night
    that states nothing reports `absent`, and the floor still answers: the reason travels beside it,
    so a consumer reads which road the number came from."""
    per_stream: dict[str, dict] = {}
    _zone, _zone_reason = night_zone(str(night_dir))
    if _zone_reason in ZONE_REFUSALS:
        # NO NUMBER OVER AN UNDECIDABLE FRAME (§∅). The jitter estimators read deltas, and an
        # unresolved fall-back seam is a one-hour STEP inside the series rather than an offset, so it
        # reaches every one of them. Refusing here names the night's own reason; resolving against
        # the reader's zone would answer differently on the box and on a rig in another zone.
        return {"streams": {}, "floor": None, "zone_reason": _zone_reason}
    _rec = recorded_writer_offset(str(night_dir))
    _off = None if _rec is None else _rec["offset_sec"]
    for csv in sorted(night_dir.glob("*_PMDARRIVAL.csv")):
        for key, rows in parse_pmdarrival(csv, offset_sec=_off, zone=_zone).items():
            r = stream_jitter(rows)
            if r is not None:
                # a device+meas may span several session files; keep the record with the most MEASURED
                # gaps. A long file of batches holds many frames and few gaps (Heron #20078).
                prev = per_stream.get(key)
                if prev is None or r["n_measured"] > prev["n_measured"]:
                    per_stream[key] = r
    floor = None
    for key, r in per_stream.items():
        if floor is None or r["jitter_ms"] < floor["jitter_ms"]:
            floor = {"stream": key, **r}
    return {"streams": per_stream, "floor": floor, "zone_reason": _zone_reason}


def main(argv: list[str]) -> int:
    if not argv or argv[0] in ("-h", "--help"):
        print(__doc__)
        print("usage: jitterfloor.py <night-dir> [--json]")
        return 0
    night = Path(argv[0])
    result = night_floor(night)
    if "--json" in argv:
        print(json.dumps(result, indent=1, sort_keys=True))
        return 0
    if result["floor"] is None:
        # Three causes that hold no short stream: say which one, so that nobody looks for missing frames.
        if not night.is_dir():
            print("no folder %s — nothing was read" % night)
            return 1
        if result["zone_reason"] in ZONE_REFUSALS:
            print(
                "the night refuses its time zone (%s) — no stream was read, no floor claimable" % result["zone_reason"]
            )
            return 1
        if not any(night.glob("*_PMDARRIVAL.csv")):
            print("no *_PMDARRIVAL.csv file in %s — no floor claimable for this night" % night)
            return 1
        print(
            "no stream yielded a jitter record — each has under %d frames or under %d measured "
            "(positive) host gaps; no floor claimable for this night" % (MIN_FRAMES, MIN_FRAMES - 1)
        )
        return 1
    f = result["floor"]
    for key, r in sorted(result["streams"].items()):
        print(
            "%-38s %6d frames  base %8.2f ms  jitter %7.3f ms  (%s)"
            % (key, r["n_frames"], r["base_ms"], r["jitter_ms"], r["method"])
        )
    print()
    print(
        "DELIVERY-JITTER FLOOR: %.3f ms  (%s, %s, %d frames)"
        % (f["jitter_ms"], f["stream"], f["method"], f["n_frames"])
    )
    return 0


if __name__ == "__main__":  # pragma: no cover
    sys.exit(main(sys.argv[1:]))
