# tepna-capture — cpap_stream_watch.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# THERAPY RAN AND NOTHING RECORDED IT — the notice that was missing on 2026-08-26.
#
# WHAT HAPPENED. The CPAP live stream was OPERATOR-INITIATED: `POST /api/cpap/stream` from the monitor
# was the only thing that opened it (`cpap.ble_stream.auto_start` came later, default OFF). So on 08-26 the machine ran a
# full therapy session and `edf_dir` stayed empty, because nobody clicked. On 08-27 it was started at
# 23:35:47 and STOPPED at 23:35:48 — a double-click or a toggle race — leaving a 7 KB, one-record
# file for a six-hour session. Neither night produced a warning, a log line, or a QC row.
#
# 🔴 THE HARM WAS THE SILENCE, NOT THE MISSED CLICK. A missed click is a small thing that happens; a
# capture box that records nothing and says nothing is the failure class this repo keeps finding — the
# archive-pull that had never once succeeded, the Verity that held a link for 4 h 25 m and wrote zero
# bytes, the harvest that reported success about a walk it never made. Each was invisible for the same
# reason: absence produces no event. This module makes THIS absence produce one.
#
# ⚠️ AND IT REFUSES RATHER THAN GUESSES, because a watchdog that fabricates is worse than none. It
# needs a MEASURED therapy duration to compare against. If the shadow detector is off, or its journal
# is absent or unreadable, there is no therapy figure — and "no therapy observed" is NOT "no therapy
# happened". In that state it returns UNKNOWN and says why, never a silent OK and never a finding.
# Same rule as `cpap_live`: a missing observation stays visible as missing.

from __future__ import annotations

from cpap_live import finite_number, poll_reached

__all__ = [
    "OK",
    "NEVER_STARTED",
    "AUTOSTART_FAILED",
    "DIED_EARLY",
    "UNKNOWN",
    "MIN_THERAPY_MIN",
    "MIN_OBSERVED_FRAC",
    "unreachable_reason",
    "MIN_COVER",
    "MAX_GAP_S",
    "assess",
    "therapy_minutes",
    "therapy_lower_limit",
    "stream_minutes",
    "headers_not_read",
]

OK = "ok"
NEVER_STARTED = "never-started"  # therapy ran, the stream was never opened at all
AUTOSTART_FAILED = "auto-start-failed"  # automation TRIED and could not — not a missed click
DIED_EARLY = "died-early"  # the stream opened and covered far less than the session
UNKNOWN = "unknown"  # no measured therapy or stream duration — REFUSES to judge

# A session shorter than this is not evidence of a missed capture: a machine switched on to check a
# setting, or a mask fitted and removed, legitimately produces minutes of Therapy and no stream. The
# observed real sessions on this box are 233-521 min, so 30 leaves a wide margin below anything real
# while still catching a whole night.
MIN_THERAPY_MIN = 30.0

# Coverage below this is the finding. Not 100%: the stream is started BY HAND after the machine, so a
# few minutes of therapy always precede it, and that is normal rather than a fault. Half a session is
# far outside that — the 08-27 case was 0.3% (one minute of 380).
MIN_COVER = 0.5


def _span(window_note):
    """` across <window>` for the detail line, or nothing when the caller did not say.

    ⚠️ THE WINDOW IS THE CALLER'S FACT, NOT THIS FUNCTION'S. `assess` receives two minute counts and
    nothing about the span they were summed over, so a hardcoded "the night" here would be this
    module asserting something it cannot see — and would go on asserting it if a future caller passed
    a different window. The caller that computed the bounds supplies the words; absent them the
    sentence is unchanged and claims nothing, which is why the parameter is optional and last.

    Measured 2026-09-28, which is why this exists: the line read "the live stream covered 775 of 776
    therapy min (99.8 %)" beside a 6.75 h EDF. 776 min is 12.9 h — roughly two nights — and the
    NUMBER WAS RIGHT FOR ITS WINDOW, which was the night +/- 1 day at that time. The label hid that, and
    the window hid more: a stream of the night before covered a night with none. `capture.py` now cuts
    both halves at the noons of the night.
    """
    return f" across {window_note}" if window_note else ""


def _why_failed(unreachable) -> str:
    """What the failed polls say, for the detail line, or "" when the journal holds none. PURE.

    F2's journal half: SAY WHY, when the journal knows. The state stays UNKNOWN and no number changes — see
    `unreachable_reason` for why unanimous not-found cannot be promoted to 0 without evidence the radio
    worked — but "the machine was never found" and "the radio was contended" stop being the same sentence,
    because they need opposite responses."""
    if not isinstance(unreachable, dict) or not unreachable.get("n"):
        return ""
    if unreachable.get("unanimous_absent"):
        return (
            f" — every one of {unreachable['n']} failed poll(s) reported the machine NOT "
            f"FOUND ({unreachable['dominant']}). Consistent with the machine being off, "
            f"and equally consistent with a radio that could not hear it all night; "
            f"nothing in this journal separates those"
        )
    return (
        f" — {unreachable['n']} failed poll(s), mostly {unreachable['dominant']}. At "
        f"least one blames the RADIO rather than the machine, so this is a capture "
        f"fault, not evidence about therapy"
    )


def _refused(observed: float, s: float, cover, therapy_limit: bool, unread: int, unreachable) -> dict:
    """UNKNOWN for a night whose numbers are lower limits. The numbers stay beside the state. PURE."""
    parts = []
    if therapy_limit:
        parts.append(
            f"the detector saw {observed:.0f} min of therapy and most of its polls failed, so that is a lower limit"
        )
    if unread:
        parts.append(
            f"{unread} EDF file(s) could not be read or placed, so {s:.0f} min of live stream is a lower limit"
        )
    return {
        "state": UNKNOWN,
        "therapy_min": round(observed + s, 1),
        "therapy_observed_min": round(observed, 1),
        "stream_min": round(s, 1),
        "cover": None if cover is None else round(cover, 3),
        "unreachable": unreachable,
        "detail": "; ".join(parts)
        + " — this night cannot be judged"
        + (_why_failed(unreachable) if therapy_limit else ""),
    }


def assess(
    therapy_min,
    stream_min,
    *,
    min_therapy_min: float = MIN_THERAPY_MIN,
    min_cover: float = MIN_COVER,
    attempts=None,
    last_error=None,
    unreachable=None,
    window_note=None,
    therapy_lower_limit: bool = False,
    stream_unread: int = 0,
) -> dict:
    """`{state, detail, therapy_min, stream_min, cover}` — did the live stream record the session? PURE.

    `therapy_min` is None when the detector could not measure it. That is UNKNOWN, not zero: treating
    an unmeasured session as "no therapy" would silence the watchdog exactly when the detector is the
    thing that broke, and treating it as zero therapy would report OK for a night nobody watched.

    `attempts`/`last_error` come from auto-start's SESSION-KEYED record and separate a failed
    automation from a missed click. They are keyword-only and default to None so every existing caller
    keeps its exact behaviour — a box without auto-start armed has no record and still reports
    NEVER_STARTED, which is the truth there.

    `therapy_lower_limit` and `stream_unread` say that a number is a LOWER LIMIT (`therapy_lower_limit`,
    `headers_not_read`). More therapy only lowers the cover, so on a therapy limit each finding stays true and
    each OK is refused. More stream only raises it, so on a stream limit a covered night stays OK and
    DIED_EARLY is refused. "Too short" is a claim about the whole session: either limit refuses it."""
    if therapy_min is None:
        return {
            "state": UNKNOWN,
            "therapy_min": None,
            "stream_min": stream_min,
            "cover": None,
            "unreachable": unreachable,
            "detail": "no therapy duration measured (detector off, its journal absent, or its polls "
            "carried no state) — "
            "this is not evidence that no therapy ran" + _why_failed(unreachable),
        }
    if stream_min is None:
        # The stream side was not measured (every EDF header unreadable). Reading it as 0 would
        # report NEVER_STARTED for a night whose EDFs exist — a finding drawn from no measurement.
        return {
            "state": UNKNOWN,
            "therapy_min": therapy_min,
            "stream_min": None,
            "cover": None,
            "detail": "no stream duration measured (the night's EDF headers could not be read) — "
            "this is not evidence that the live stream never opened",
        }
    try:
        observed = float(therapy_min)
        s = float(stream_min or 0.0)
        # 🔴 STREAMED TIME IS THERAPY TIME, AND OMITTING IT MADE THIS CHECK MEASURE ITS OWN OBSERVER.
        # The shadow detector holds the one AS11 link only while the stream does NOT — `is_capturing()`
        # makes it stand down and resume — so `therapy_minutes` sees exactly the therapy that was NOT
        # streamed. Treating that sliver as the whole session meant STARTING a capture destroyed the
        # measurement the capture is judged against.
        #
        # Measured 2026-08-30: therapy detected 22:49:53-22:51:37, the operator started the stream at
        # ~104 s, and the night's verdict came out "therapy ran 2 min, below the 30 min floor — too
        # short to call a missed capture" for an EIGHT-HOUR session that produced a real EDF. The QC
        # therefore declined to judge precisely the nights where capture worked, and returned OK while
        # doing it — a self-masking blind spot over the whole feature.
        #
        # The two windows are DISJOINT BY CONSTRUCTION, which is what makes the sum honest rather than
        # a fudge: the detector observes only while the stream is idle. So total = observed + streamed,
        # and `cover` becomes a real fraction in [0, 1] instead of an unbounded ratio (last night it
        # would have read 480/1.7 = 282).
        #
        # It stays correct at both ends. Stream never started: s = 0, total = observed, NEVER_STARTED
        # as before. Stream died early: the detector RESUMES and observes the remainder, so total
        # grows while s does not, and cover falls — which is exactly DIED_EARLY.
        t = observed + s
    except (TypeError, ValueError):
        return {
            "state": UNKNOWN,
            "therapy_min": None,
            "stream_min": None,
            "cover": None,
            "detail": f"unusable durations: therapy={therapy_min!r} stream={stream_min!r}",
        }
    if t < float(min_therapy_min):
        if therapy_lower_limit or stream_unread:
            return _refused(observed, s, None, therapy_lower_limit, stream_unread, unreachable)
        return {
            "state": OK,
            "therapy_min": round(t, 1),
            "therapy_observed_min": round(observed, 1),
            "stream_min": round(s, 1),
            "cover": None,
            "detail": f"therapy ran {t:.0f} min, below the {float(min_therapy_min):.0f} min floor "
            f"— too short to call a missed capture",
        }
    cover = 0.0 if t <= 0 else s / t
    ran = f"at least {t:.0f}" if therapy_lower_limit else f"{t:.0f}"  # the finding holds, the length does not
    if s <= 0:
        # 🔴 A FAILED AUTOMATION MUST NEVER WEAR THE MANUAL-GAP LABEL. On disk, "nobody clicked" and
        # "auto-start tried five times and could not connect" are byte-identical: both are an empty
        # `edf_dir` beside a full therapy session. They demand OPPOSITE responses — one is a habit to
        # fix, the other is a bug to fix — so the distinction cannot be left to the reader's guess.
        # It is only available because auto-start persists an attempt record; absent that record the
        # honest answer is still NEVER_STARTED, which is what an unarmed box correctly reports.
        try:
            n = int(attempts or 0)
        except (TypeError, ValueError):
            n = 0
        if n > 0:
            return {
                "state": AUTOSTART_FAILED,
                "therapy_min": round(t, 1),
                "therapy_observed_min": round(observed, 1),
                "stream_min": 0.0,
                "cover": 0.0,
                "attempts": n,
                "detail": f"therapy ran {ran} min and auto-start failed {n} time(s) — the "
                f"automation tried and could not open the stream"
                + (f" (last error: {last_error})" if last_error else ""),
            }
        return {
            "state": NEVER_STARTED,
            "therapy_min": round(t, 1),
            "therapy_observed_min": round(observed, 1),
            "stream_min": 0.0,
            "cover": 0.0,
            "detail": f"therapy ran {ran} min and the live stream was never opened — nobody "
            f"started it by hand (POST /api/cpap/stream), and auto-start left no attempt for this session",
        }
    if cover < float(min_cover):
        if stream_unread:
            return _refused(observed, s, cover, therapy_lower_limit, stream_unread, unreachable)
        return {
            "state": DIED_EARLY,
            "therapy_min": round(t, 1),
            "therapy_observed_min": round(observed, 1),
            "stream_min": round(s, 1),
            "cover": round(cover, 3),
            "detail": f"the live stream covered {s:.0f} of {ran} therapy min{_span(window_note)} ({100 * cover:.1f} %) "
            f"— it opened and stopped early",
        }
    if therapy_lower_limit:
        return _refused(observed, s, cover, therapy_lower_limit, stream_unread, unreachable)
    return {
        "state": OK,
        "therapy_min": round(t, 1),
        "therapy_observed_min": round(observed, 1),
        "stream_min": round(s, 1),
        "cover": round(cover, 3),
        "detail": f"the live stream covered {s:.0f} of {t:.0f} therapy min{_span(window_note)} ({100 * cover:.1f} %)",
    }


# A detector poll is nominally every 30 s, but the link drops: 41 `BleakDeviceNotFoundError` in one
# night on this box. So consecutive rows can be minutes apart, and crediting the whole gap as therapy
# would turn an outage into recorded treatment. Gaps longer than this are counted as the poll interval
# instead — the observation is worth one poll, not the silence around it.
# ── WHY the journal could not be read — F2's journal half ─────────────────────────────────────────
# `UnreachableRow` has recorded the exception class in `trigger` (parts[5]) since 2026-08-30 so a
# persistent fault is identifiable by a human reading the CSV. Nothing consumed it, so a night the
# machine was OFF and a night the RADIO could not answer produced byte-identical UNKNOWNs — and they
# need opposite responses (wait vs reset bluez).
#
# 🔴 THIS DELIBERATELY DOES NOT PROMOTE A MACHINE-OFF NIGHT TO 0.0 MINUTES, AND THAT RESTRAINT IS THE
# DESIGN, NOT A SHORTCUT. The tempting win is real — a machine that was genuinely off HAS an answer,
# zero, and reporting None there turns a measurement into an unknown. But the classes alone cannot
# license it:
#
#     machine OFF, radio healthy                 -> every poll not-found
#     machine ON, bluez wedged against THIS device -> every poll not-found
#
# ⚠️ THE SECOND ROW IS NOT "A JAMMED RADIO", AND THE DIFFERENCE MATTERS. On 2026-08-29 the radio was
# demonstrably HEALTHY throughout — one adapter enumerated 107 other devices and the two wearables
# streamed all night — while bluez stayed blind to the CPAP alone. So a radio-health signal cannot
# separate these two rows either: a per-device wedge IS a healthy radio. That kills the obvious
# discriminator ("did the adapter hear anything?") before it is reached for, which is why the
# restraint below is not merely cautious.
#
# Unanimous not-found is IDENTICAL under both, so a night-long wedge would ship a fabricated 0 —
# strictly worse than the honest None it replaces. Separating them needs positive evidence the radio
# WORKED that night (did the adapter reach any other device?), and `therapy_minutes` is pure over one
# journal: it can see no other device, no adapter state, nothing outside the CPAP's own rows. The
# corroboration is not merely absent, it is structurally unavailable at this layer.
#
# Proven, not argued: the 2026-08-29 blackout produced unanimous not-found across BOTH adapters for a
# night the machine was demonstrably running — ten EDF files were harvested from it the next day.
# `absence_verdict`'s clean sweep does not catch that either, which is why reusing it wholesale would
# have inherited the same blind spot one level up.
#
# So this LABELS the unknown instead of resolving it: "not found on every poll" and "the radio was
# contended" become different sentences a human can act on, while the number stays None. To promote
# one to 0 later, give this layer a radio-health signal — the wedge rung's `radio_healthy` is the
# shape — and gate the promotion on it.
_ABSENT_CLASSES = ("bleakdevicenotfounderror",)


def unreachable_reason(text: str, *, since_ms: float | None = None, until_ms: float | None = None) -> "dict | None":
    """`{n, classes, dominant, unanimous_absent}` over the journal's unreachable rows, or None. PURE.

    `since_ms`/`until_ms` bound the rows as in `therapy_minutes`, half-open. A caller that explains ONE night
    passes the window of that night: the journal is never rotated, so the failed polls of an earlier night
    would otherwise outvote the reason of this one.

    `unanimous_absent` means every unreachable row blamed a device-not-found class — NECESSARY for a
    machine-off reading and, on its own, NOT SUFFICIENT (see above). It is published so a caller that
    *does* hold radio-health evidence can combine the two; it is never treated as a verdict here."""
    classes: "dict[str, int]" = {}
    n = 0
    for line in str(text or "").splitlines():
        parts = line.split(";")
        if len(parts) < 9:
            continue
        try:
            ms = finite_number(parts[0])
        except ValueError:
            continue  # header or torn line
        if (since_ms is not None and ms < since_ms) or (until_ms is not None and ms >= until_ms):
            continue
        if poll_reached(parts[7]) is not False:
            continue  # only a poll that states it failed says why it failed
        n += 1
        cls = parts[5].strip() or "unknown"
        classes[cls] = classes.get(cls, 0) + 1
    if not n:
        return None
    dominant = max(classes.items(), key=lambda kv: (kv[1], kv[0]))[0]
    return {
        "n": n,
        "classes": classes,
        "dominant": dominant,
        "unanimous_absent": bool(classes) and all(c.lower() in _ABSENT_CLASSES for c in classes),
    }


MAX_GAP_S = 120.0

# The share of polls that must have REACHED the machine before this journal is allowed to answer.
# Below it the honest verdict is UNKNOWN. 2026-08-30 ran ELEVEN HOURS with every poll failing, and a
# handful of surviving observations would otherwise have reported a short, calm, entirely fictional
# night. Deliberately lenient at two thirds: ordinary dropout is normal here (41
# BleakDeviceNotFoundError in one night), so an outage has to DOMINATE before we refuse to answer.
MIN_OBSERVED_FRAC = 0.667


def therapy_minutes(
    text: str, *, max_gap_s: float = MAX_GAP_S, since_ms: float | None = None, until_ms: float | None = None
):
    """Minutes of observed Therapy in a SESSIONDETECT journal, or None if it cannot be measured. PURE.

    🔴 SCOPE THE WINDOW, OR THIS COUNTS THE WHOLE JOURNAL. `SESSIONDETECT.csv` is ONE append-only
    file for the box — not per night, never rotated — so an unscoped call sums every night it holds.
    Measured on vigil 2026-09-01: 7818 rows spanning 6.45 days summed to 951 min of therapy, which
    was then compared against ONE night's 321 stream min and reported as "died-early, 25.2 %". The
    ratio could only shrink as the journal grew, so the alarm was guaranteed and permanent.

    `since_ms`/`until_ms` bound the rows considered (epoch ms, half-open `[since, until)`). Both
    default to None = the whole journal, which keeps every existing caller working — but a caller
    comparing against a night-scoped measurement MUST pass a window, or it is dividing one night by
    a week. Added LAST and optional per the back-compat rule.

    Sums the interval each Therapy observation COVERS, not the span from first to last: a session that
    ends and restarts must not have the idle middle counted as treatment.

    ⚠️ Returns None — never 0.0 — for an empty or unparseable journal, and `assess` turns that into
    UNKNOWN rather than a finding. Zero would say "no therapy ran", which is a claim about the machine;
    None says "this journal cannot tell us", which is a claim about the evidence. Conflating them makes
    a broken detector look like a quiet night."""
    minutes, dominated = _therapy_sum(text, max_gap_s, since_ms, until_ms)
    return None if dominated else minutes


def therapy_lower_limit(text: str, *, since_ms: float | None = None, until_ms: float | None = None):
    """The same minutes when failed polls dominate the window, or None with fewer than two observations. PURE.

    🔴 THE MACHINE IS OFF MOST OF THE DAY, so on a noon-to-noon window a dominated journal is an ordinary day
    and not a broken detector. A failed poll can hide therapy and cannot invent it: the observed minutes stay
    a lower limit, and they still prove a capture that never started. `therapy_minutes` alone refused that
    night whole (Heron, #23822 W1). The caller must tell `assess` that the number is a limit."""
    return _therapy_sum(text, MAX_GAP_S, since_ms, until_ms)[0]


def _therapy_sum(
    text: str, max_gap_s: float, since_ms: float | None, until_ms: float | None
) -> "tuple[float | None, bool]":
    """`(observed minutes, failed polls dominate)` — the one sum behind both readings above. PURE."""
    rows = []
    unreachable = 0
    for line in str(text or "").splitlines():
        parts = line.split(";")
        if len(parts) < 9:
            continue
        try:
            ms = finite_number(parts[0])
        except ValueError:
            continue  # the header row, or a torn line
        # Bound BEFORE the unreachable tally as well as the sum: an outage three nights ago is not
        # evidence about tonight's coverage, and counting it could refuse a night that was observed.
        if since_ms is not None and ms < float(since_ms):
            continue
        if until_ms is not None and ms >= float(until_ms):
            continue
        # 🔴 AN UNREACHABLE POLL IS NOT AN OBSERVATION OF STANDBY. The shadow runner now writes a row
        # when it could not reach the machine (reachable=False, blank fg_state) — which is what makes
        # an outage visible at all. Counting those as "not in therapy" would be strictly WORSE than
        # the silence they replaced: the night would read as measured, and measured as fine.
        # A reached poll with a BLANK state observed no more than a poll that failed, so it counts in the
        # same tally: read as "not Therapy", it took minutes off the night and still read as measured.
        # So does a row whose `reachable` cell states neither answer.
        if poll_reached(parts[7]) is not True or not parts[8].strip():
            unreachable += 1
            continue
        rows.append((ms, parts[8].strip()))
    if len(rows) < 2:
        return None, False
    # ⚠️ COVERAGE, NOT MERE PRESENCE. A mostly-unreachable journal can still hold a couple of real
    # observations, and summing therapy across them reports a confident few minutes for a night nobody
    # watched — the exact poisoning the unreachable row was added to EXPOSE rather than create. The flag
    # travels with the sum, so no reader takes the few minutes for the night.
    lower_limit = unreachable > len(rows) * (1.0 - MIN_OBSERVED_FRAC) / MIN_OBSERVED_FRAC
    rows.sort()
    total = 0.0
    for (t0, fg), (t1, _) in zip(rows, rows[1:]):
        if fg != "Therapy":
            continue
        gap = (t1 - t0) / 1000.0  # never below 0: the rows are sorted, and a repeated stamp adds 0
        if gap <= float(max_gap_s):
            total += gap  # a normal ~30 s poll interval — the observation covers it
        else:
            # 🔴 A LONG GAP IS A DETECTOR OUTAGE, NOT A LONG TREATMENT. The link drops often on this
            # box — 41 BleakDeviceNotFoundError in one night — so consecutive rows can be an hour
            # apart. Crediting that hour would report a well-covered night at exactly the moment the
            # detector had stopped looking, which is the silence this module exists to break, one
            # level up. Credit one nominal poll and no more.
            total += 30.0
    # The LAST Therapy row contributes nothing, so this under-reads by up to one poll (~30 s). That is
    # the safe direction: under-reporting therapy can only make the watchdog quieter, never noisier.
    return total / 60.0, lower_limit


def stream_minutes(headers, *, since_ms: float | None = None, until_ms: float | None = None):
    """Minutes of live stream from EDF headers — `[(n_records, seconds_per_record), ...]`. PURE.

    WITH A WINDOW, each header also carries its start (`(n_records, seconds_per_record, start_ms)`), and
    only the part of the recording inside `[since_ms, until_ms)` counts. A stream of the night before
    must not cover a night with no stream. A header with no start cannot be placed, so it counts as
    unreadable and never as minutes of this night.

    Returns 0.0 for an empty list, and that IS a measurement: `edf_dir` was read and held no EDF for
    this night. Distinct from `therapy_minutes`' None, which means the journal could not be read at
    all. (Brief runner's distinction, and it is the right one: absence from a source that WAS read is
    evidence; absence of a reading is not.)

    Returns None when the readable headers give no minutes and at least one header could not be read or
    placed: that file can be the stream of this night, so 0.0 would read as "no stream this night" on
    no evidence. A readable file of the night BEFORE adds 0 here and must not hide it."""
    readable, unplaced = _header_spans(headers, since_ms, until_ms)
    total = sum(readable)
    if unplaced and not total:
        return None
    return total / 60.0


def headers_not_read(headers, *, since_ms: float | None = None, until_ms: float | None = None) -> int:
    """How many headers `stream_minutes` could not read or place. PURE.

    With one or more, its minutes are a LOWER LIMIT: that file can hold the rest of the stream, so a short
    sum is no proof that the stream died."""
    return _header_spans(headers, since_ms, until_ms)[1]


def _header_spans(headers, since_ms: float | None, until_ms: float | None) -> "tuple[list[float], int]":
    """`(seconds of each readable header inside the window, count of the others)`. PURE."""
    readable: list[float] = []
    unplaced = 0
    for h in headers or []:
        try:
            n, dur = float(h[0]), float(h[1])
            span_s = n * dur if n > 0 and dur > 0 else 0.0
            if since_ms is not None or until_ms is not None:
                span_s = _inside_s(float(h[2]), span_s, since_ms, until_ms)
            readable.append(span_s)
        except (TypeError, ValueError, IndexError):
            unplaced += 1  # an unreadable EDF header contributes no minutes; #2004's `unreachable`
            # classification is what distinguishes "no data" from "machine was off"
    return readable, unplaced


def _inside_s(start_ms: float, span_s: float, since_ms: float | None, until_ms: float | None) -> float:
    """The seconds of `[start, start + span)` that lie inside `[since, until)`. PURE. Never below 0."""
    a, b = start_ms, start_ms + span_s * 1000.0
    if since_ms is not None:
        a = max(a, since_ms)
    if until_ms is not None:
        b = min(b, until_ms)
    return max(0.0, b - a) / 1000.0
