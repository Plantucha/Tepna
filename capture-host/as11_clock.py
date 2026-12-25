# tepna-capture — as11_clock.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# AS11 clock discipline — the device RTC watched against the box's disciplined clock.
#
# The AS11 RTC cannot be set over BLE (SetDateTime is service-access, no BLE VCID) and reads ~21 min
# fast. This module does NOT set it — it MEASURES it, the host-axis way: pair each GetDateTime read
# (device clock) with the host wall clock, and from a session of anchors answer the two questions the
# owner asked:
#
#   1. the TOTAL offset — how far the device clock is from the host (the ~21 min), and
#   2. the RATE — is a ResMed "minute" actually a minute, or does the RTC crystal tick fast/slow? That
#      is the SLOPE of offset(t): flat ⇒ a pure fixed offset (a real minute); sloped ⇒ an off-rate
#      crystal, quantified in ppm.
#
# This is the same discipline `clock_offset` / `hostAxis` apply to the wearables, pointed at the AS11.
# The Clock Contract is UNTOUCHED: the device stamp is parsed by explicit regex (never new Date), the
# comparison is device-vs-host at the ingest boundary, and nothing here rewrites a capture's tMs.
#
# HONESTY: one read has an uncertainty, so a rate below the uncertainty-over-span floor is
# indistinguishable from zero — `analyze` reports that floor and only calls the minute "real" when the
# measured ppm sits under it. It refuses (ok:false, reason) rather than quoting a rate it cannot support.

from __future__ import annotations

from typing import NamedTuple, TypedDict

import calendar
import datetime as _dt
import math
import os
import re
import statistics

import logging

import torn_tail

_log = logging.getLogger("tepna-capture")

__all__ = [
    "parse_device_epoch_s",
    "analyze",
    "ClockSidecar",
    "DEVICE_QUANTUM_S",
    "MIN_RATE_ANCHORS",
    "newest_text",
    "offset_for_envelope",
    "split_steps",
    "STEP_S",
    "ENVELOPE_REFERENCE",
    "ENVELOPE_METHOD",
]

# The AS11 GetDateTime reads to the millisecond (board #19387, U25-1). The earlier line here said "the
# whole second (measured)", and the box file refuted it: each of the 189,383 rows of `AS11CLOCK.csv`
# from 2026-08-25 to 2026-12-22 carries a millisecond fraction, uniform across its ten deciles. The
# parser dropped that fraction, so each anchor read 0 to 1 s wrong and the median offset read about
# half a second wrong. A caller that measured the host time of each read gives `analyze` that time
# as its `device_quantum_s`; this number is the floor of it.
DEVICE_QUANTUM_S = 0.001

# A rate needs at least three anchors, echoing the hostAxis contract: two points fit any line and cannot
# be checked; three is the least that can show the RTC is not simply drifting under one bad read.
MIN_RATE_ANCHORS = 3

# Explicit ISO-8601 head. The fractional seconds are part of the device clock and are kept. A trailing
# zone is tolerated in the match and ignored: the machine carries no real zone, so the components are
# taken verbatim as floating wall-clock (Clock §1).
_ISO_RE = re.compile(r"^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?")


def parse_device_epoch_s(raw) -> float | None:
    """A device GetDateTime string → floating epoch SECONDS, or None.

    The date goes through `datetime.date`, which refuses a day its month does not have.
    `calendar.timegm` accepts one and rolls it onto a wrong instant: it answers 2026-03-03 for
    `2026-02-31`, and 2026-03-01 for a leap day 2026 has no room for. A `1 <= day <= 31` test never
    consults the month, so every short month admitted a confident wrong epoch. The Clock Contract
    asks every parser for a real calendar day, and `clock.js` `_ckMk` applies the same rule in JS.
    """
    if not isinstance(raw, str):
        return None
    m = _ISO_RE.match(raw)
    if m is None:
        return None
    year, month, day, hour, minute, second = (int(x) for x in m.groups()[:6])
    try:
        _dt.date(year, month, day)
    except ValueError:
        return None
    if hour == 24 and minute == 0 and second == 0 and not int(m.group(7) or 0):
        # THE ONE LEGAL OVERFLOW (Clock Contract §2.7): ISO-8601 end of day, `24:00:00`, is the next
        # day's 00:00:00. A bare hour ceiling read it as no clock at all. `clock.js` `_ckMk` applies the
        # same rule, and only with zero minutes, seconds and fraction.
        return float(calendar.timegm((year, month, day, 0, 0, 0)) + 86400)
    if not (0 <= hour <= 23 and 0 <= minute <= 59 and 0 <= second <= 59):
        return None
    # `calendar.timegm` reads `tuple[:6]` and nothing else, so a tm_wday, tm_yday or tm_isdst member
    # here would be an input no code can read. Three mutants proved it: each one changed a trailing
    # member and no test could see it (`mutate_diff`, 2026-11-28). The call now passes what it reads.
    return float(calendar.timegm((year, month, day, hour, minute, second))) + _fraction_s(m.group(7))


def _fraction_s(digits) -> float:
    """The digits after the decimal point of the seconds, as seconds. No digits is 0.0."""
    return float("0." + digits) if digits else 0.0


class As11ClockResult(TypedDict, total=False):
    """What `analyze` returns.

    A TypedDict rather than a plain dict because this is a heterogeneous RECORD, not a mapping:
    mypy infers a plain dict-literal's value type from its initial entries (here
    `float | int | None`), after which every later `out["reason"] = "..."` is a type error — six of
    them from this one function. The keys are known and fixed, so declaring them is both the
    accurate description and the fix.

    `total=False` is deliberate and load-bearing: the early `too-few` return on line ~81 yields only
    {ok, reason, n}, so requiring every key would reject a real return path.
    """

    ok: bool
    n: int
    span_s: float
    offset_s: float
    offset_min: float
    slope_ppm: float | None
    ppm_floor: float | None
    minute_is_real: bool | None
    reason: str | None
    verdict: str | None


def analyze(
    anchors, *, device_quantum_s: float = DEVICE_QUANTUM_S, min_rate_anchors: int = MIN_RATE_ANCHORS
) -> As11ClockResult:
    """Reduce a session of `(host_epoch_s, device_epoch_s)` anchors to the offset and the rate.

    Returns, on success:
      { ok:True, n, span_s, offset_s, offset_min,
        slope_ppm, ppm_floor, minute_is_real, verdict, reason }
    `offset_s = median(host − device)` is the total offset (device runs `offset_s` behind the host, so
    ~ −1260 s / −21 min if the device is ahead). `slope_ppm` is the least-squares rate of offset(t);
    `ppm_floor = quantum/span` is the smallest rate the reads can resolve, and
    `minute_is_real` is |slope_ppm| ≤ ppm_floor — the device second advances at the host rate within
    resolution. `slope_ppm`/`minute_is_real` are None (with a reason) when there are too few anchors or
    no time span to measure a rate; the offset is still returned whenever ≥2 anchors exist.

    A refusal (fewer than two finite anchors) returns { ok:False, reason:"too-few", n } and NO estimate.
    """
    pts = [(float(h), float(d)) for h, d in anchors if math.isfinite(h) and math.isfinite(d)]
    pts.sort()
    n = len(pts)
    if n < 2:
        return {"ok": False, "reason": "too-few", "n": n}

    offsets = [h - d for h, d in pts]
    offset_s = statistics.median(offsets)
    t0 = pts[0][0]
    span_s = pts[-1][0] - t0
    out: As11ClockResult = {
        "ok": True,
        "n": n,
        "span_s": round(span_s, 3),
        "offset_s": round(offset_s, 3),
        "offset_min": round(offset_s / 60.0, 4),
        "slope_ppm": None,
        "ppm_floor": None,
        "minute_is_real": None,
        "reason": None,
        "verdict": None,
    }
    if span_s <= 0:
        out["reason"] = "no-span"
        out["verdict"] = f"offset {offset_s / 60.0:+.2f} min; rate not measurable (all reads at one host instant)"
        return out
    if n < min_rate_anchors:
        out["reason"] = "too-few-for-rate"
        out["verdict"] = f"offset {offset_s / 60.0:+.2f} min; need ≥{min_rate_anchors} anchors for a rate"
        return out

    ts = [h - t0 for h, _ in pts]
    tbar = sum(ts) / n
    obar = sum(offsets) / n
    sxx = sum((t - tbar) ** 2 for t in ts)
    sxy = sum((ts[i] - tbar) * (offsets[i] - obar) for i in range(n))
    slope = sxy / sxx  # seconds of offset per second of host time
    ppm = slope * 1e6
    ppm_floor = device_quantum_s / span_s * 1e6
    minute_is_real = abs(ppm) <= ppm_floor
    out["slope_ppm"] = round(ppm, 2)
    out["ppm_floor"] = round(ppm_floor, 2)
    out["minute_is_real"] = minute_is_real
    if minute_is_real:
        out["verdict"] = (
            f"offset {offset_s / 60.0:+.2f} min, FIXED — a device minute is a real minute "
            f"(|{ppm:.1f}| ppm ≤ {ppm_floor:.1f} ppm resolution floor over {span_s / 3600.0:.1f} h)"
        )
    else:
        out["verdict"] = (
            f"offset {offset_s / 60.0:+.2f} min, DRIFTING at {ppm:+.1f} ppm — the RTC crystal ticks "
            f"off-rate (floor {ppm_floor:.1f} ppm over {span_s / 3600.0:.1f} h)"
        )
    return out


class ClockSidecar:
    """The AS11 clock sidecar — one row per GetDateTime read, beside the capture (the RingClock idiom).
    A SIDECAR, never a column in the EDF; TELEMETRY, never a ganglior metric; blanks, never fabricated
    zeros. Analysis (offset + rate) is `analyze`; this owns the file + the row schema only."""

    HEADER = "host_wall;host_epoch_s;device_iso;device_epoch_s;offset_s\n"

    def __init__(self, path: str):
        self.path = path
        # APPEND, never "w". Mode "w" TRUNCATES on open, and the daemon restarts often (11 times on
        # 2026-08-25) — which destroyed 7.5 h of collected rows that day: the file went 57,445 bytes
        # -> 0 at the exact second of `Started tepna-capture`. A restart must COST NOTHING.
        # Line-buffered (buffering=1) for the same reason: at 64 KB with ~90-byte rows, an unclean
        # stop discarded everything since the last flush, and a working sidecar then reads as a
        # 0-byte file — indistinguishable from a dead detector, which is how this went unnoticed.
        fresh = not torn_tail.cut_torn_tail(path)  # a torn last row must not fuse with the next one
        self._fh = open(path, "a", buffering=1, newline="\n")
        if fresh:
            self._fh.write(self.HEADER)
        self.rows = 0

    def write(self, host_wall, host_epoch_s, device_iso, device_epoch_s, offset_s) -> None:
        def _f(v):
            return "" if v is None else str(v)

        self._fh.write(f"{_f(host_wall)};{_f(host_epoch_s)};{_f(device_iso)};{_f(device_epoch_s)};{_f(offset_s)}\n")
        self.rows += 1

    def close(self) -> None:
        try:
            self._fh.flush()
            self._fh.close()
        except (OSError, ValueError):
            # SAME DEFECT #2016 FIXED IN writers.py, in a writer that lives outside it. A swallowed
            # flush means the tail of this file never reached the disk while the caller believes it
            # did. Too small for the full _FlushHealth machinery (one close, no periodic flush), but
            # not too small to say so.
            _log.warning("as11 clock log did not close cleanly — its tail may be unwritten", exc_info=True)


# ── the envelope join ──────────────────────────────────────────────────────────────────────────
# The measurement above has existed since the RTC probe landed, and the acquisition envelope has
# carried a `clock_offset` field the whole time — but the live stream never passed one, so every
# envelope said UNKNOWN while `AS11CLOCK.csv` sat beside the capture holding the answer. A
# reconciliation joining a device-stamped EDF to a host-stamped night therefore read the AS11's ~21
# minutes as a real gap rather than as a known, measured clock difference.
#
# 🔴 THE TWO SIGN CONVENTIONS ARE OPPOSITE, AND THIS IS THE ONLY PLACE THEY MEET.
#   · `analyze` returns `offset_s = median(host − device)`  → NEGATIVE when the device runs ahead.
#   · `acq_evidence.ClockOffset.offset_sec` is documented POSITIVE when the device reads LATER.
# The AS11 reads ~21 min FAST, so `analyze` gives ~ −1260 s and the envelope must carry ~ +1260 s.
# Getting this backwards does not merely mislabel: a consumer applying declare-never-correct would
# shift in the wrong direction and turn a 21-minute discrepancy into a 42-minute one, which still
# looks like a plausible clock story. Negated HERE, once, with a test that pins the real magnitude
# AND its sign — a magnitude-only assertion passes under both conventions.
ENVELOPE_REFERENCE = "host-wall"
ENVELOPE_METHOD = "GetDateTime"

# 🔴 THE VALUE AND ITS STAMP MUST DESCRIBE THE SAME ANCHORS.
# `AS11CLOCK.csv` is APPEND-ONLY and never rotated — `ClockSidecar.__init__` explains why a daemon
# restart must cost nothing — so it accumulates for as long as the box runs. MEASURED 2026-10-29 on
# the box: 93,990 anchors spanning 1562.9 h (2026-08-25 → 2026-10-30). And the RTC walks: −4.71 ppm
# over the first 160 h (this brief's own Measured section), −19.8 s end to end across that file.
#
# A median over the whole file therefore answers "what was the offset on average since August",
# while `measured_at_ms` stamps it with the NEWEST anchor. So the stamp read fresh and the value
# spanned 62 days: whole-file median 1283.9 s against that night's own 1295.8 s, i.e. the published
# offset was 11.8 s out and growing ~0.17 s a day.
#
# 11.8 s is not cosmetic. `cpap_edf.device_start_from_host` places an SA2 on the device axis with
# this very number, and a scoreable apnea lasts 10 s — so the error already exceeded one event
# length, and a desaturation would land beside the wrong event while both files looked well-formed.
#
# The window is ONE CAPTURE SESSION, because that is what a consumer asks about. Per-night drift is
# ~0.14 s over 8 h, so 12 h bounds the spread INSIDE the window to ~0.2 s and still leaves every
# real session whole. It is anchored on the NEWEST ANCHOR, never on `now`, so this stays PURE: a
# sidecar from a week ago yields that week's offset with a stamp that says so, and staleness stays
# the consumer's to judge. A window holding fewer than two anchors returns None exactly as a short
# file does — "not measured", never a zero (§∅).
ENVELOPE_WINDOW_S = 12 * 3600.0


def anchor_rows(text) -> list[tuple[float, float]]:
    """`AS11CLOCK.csv` text → its `(host_epoch_s, device_epoch_s)` anchors, in file order. PURE.

    Skips the header row, a torn line, a failed device read (a blank device field) and every
    non-finite value. `offset_for_envelope` and `cpap_clock_companion` read the file through this one
    parser, so the two cannot disagree about which rows are anchors.

    THE DEVICE TIME COMES FROM `device_iso` (board #20067). A row from before 2026-12-22 holds
    `device_epoch_s` with no fraction of a second, and the text of the same row holds the fraction. A
    read of the old column kept an error of about 0.5 s for each old night, and a window with old
    rows and new rows showed a false rate of up to 17 ppm. The number column answers only for a row
    whose text does not parse. No byte of the file changes."""
    rows = []
    for line in str(text or "").splitlines():
        parts = line.split(";")
        if len(parts) < 4:
            continue
        try:
            host_s, from_text = float(parts[1]), parse_device_epoch_s(parts[2])
            dev_s = float(parts[3]) if from_text is None else from_text
        except ValueError:
            continue  # the header row, a torn line, or a failed device read (blank)
        if math.isfinite(host_s) and math.isfinite(dev_s):
            rows.append((host_s, dev_s))
    return rows


# How much of the end of the file the first read takes. 12 h of rows at one row in 30 s are about 110 kB.
NEWEST_BYTES = 256 * 1024
# The rows before the window that `split_steps` needs: the row before a step, and the bad rows beside it.
ROWS_BEFORE_WINDOW = 10


def newest_text(path, *, window_s=ENVELOPE_WINDOW_S, first_read=NEWEST_BYTES) -> str:
    """The end of `AS11CLOCK.csv` that `offset_for_envelope` needs, and not the months before it.

    The caller runs on the event loop of the daemon, and a parse of the whole file held that loop for about
    0.3 s at 190,000 rows. The file grows each day. The read grows by four until at least
    `ROWS_BEFORE_WINDOW` rows lie before the window of the last row, or until it holds the whole file. A host
    clock that was set back thus gives the whole file too."""
    with open(path, "rb") as fh:
        at = max(0, fh.seek(0, os.SEEK_END) - first_read)
        fh.seek(at)
        raw = fh.read()
    if not at:
        return raw.decode("utf-8", "replace")
    text = raw.partition(b"\n")[2].decode("utf-8", "replace")  # the first line can be a cut one
    hosts = [h for h, _ in anchor_rows(text)]
    if sum(h < hosts[-1] - window_s for h in hosts) < ROWS_BEFORE_WINDOW:
        return newest_text(path, window_s=window_s, first_read=first_read * 4)
    return text


# A change of the offset above this, between two rows in sequence, is a step when the next row holds it. The
# limit is a ruling and has no study (Tern, board #24268). It lies above the drift of 100 ppm over
# `ENVELOPE_WINDOW_S`, which is 4.3 s.
STEP_S = 10.0


class Split(NamedTuple):
    """The anchors of `split_steps`, with each step and each bad row named."""

    kept: list[tuple[float, float]]  # the rows of the two clocks, in file order
    steps: list[int]  # the index in `kept` of the first row after each step
    strays: list[tuple[float, float]]  # for each bad row, the row of `kept` before it
    pending: bool  # the last row jumped and no row after it says if that is a step


def split_steps(rows) -> Split:
    """Find where the two clocks moved apart, in rows that are in file order. PURE.

    One row that jumps and comes back is a bad row: it is left out and counted. A jump that the next row
    holds is a step. The rows hold only the difference of the clocks, so they never say WHICH clock moved."""
    kept: list[tuple[float, float]] = []
    steps, strays, pending = [], [], False
    for i, (host_s, dev_s) in enumerate(rows):
        off = dev_s - host_s
        if kept and abs(off - (kept[-1][1] - kept[-1][0])) > STEP_S:
            if i + 1 == len(rows):
                pending = True
                break
            if abs(rows[i + 1][1] - rows[i + 1][0] - off) > STEP_S:
                strays.append(kept[-1])
                continue
            steps.append(len(kept))
        kept.append((host_s, dev_s))
    return Split(kept, steps, strays, pending)


def offset_for_envelope(text, *, analyze_fn=None, window_s=ENVELOPE_WINDOW_S):
    """`{offset_sec, measured_at_ms, reference, method, anchors, span_s, window_s, step, bad_rows,
    later_rows}` or None. PURE.

    None means "not measured" and the caller must render that as `ClockOffset.unknown()` — never as a
    zero, which asserts a measured agreement that never happened (`ClockOffset`'s own docstring makes
    that distinction load-bearing, and `measured` gates on `offset_sec is not None` precisely because
    0.0 is a legitimate measured result).

    `measured_at_ms` is the LAST anchor's host time as Clock-Contract floating tMs, because staleness
    is the consumer's to judge and the newest anchor is what it must judge against.

    The median is taken over the anchors within `window_s` of that newest anchor, NOT over the whole
    file — see `ENVELOPE_WINDOW_S` for the measurement that forced it. `anchors`, `span_s` and
    `window_s` publish the population the value rests on.

    THE NEWEST ANCHOR IS THE LAST ROW OF THE FILE, not the row with the latest host time. After a step of
    the host clock back, the rows from before it have a later time than now. Taken as the newest, one of them
    held the window in the future and gave the old offset. `later_rows` counts the rows that are left out.

    THE CALLER ASKS FOR THE OFFSET OF NOW, so only the rows after the last step answer. `step` names that
    step when it lies in the window: how far the two clocks moved apart, and the host time of the first row
    after it. It does not say which clock moved. `bad_rows` counts the single rows in the window that jumped
    and came back (`split_steps`). When the last row of the file jumped, no row says yet what the offset of
    now is, so the answer is None."""
    split = split_steps(rows := anchor_rows(text))
    if split.pending or not rows:
        return None
    last_host_s = rows[-1][0]
    # SCOPED to the session window — see the note above. The whole file answers a different question.
    first_host_s = last_host_s - float(window_s)
    start = split.steps[-1] if split.steps else 0
    scoped = [r for r in split.kept[start:] if first_host_s <= r[0] <= last_host_s]
    if len(scoped) < 2:
        return None  # the newest anchor stands alone in its window: nothing to take a median over
    res = (analyze_fn or analyze)(scoped)
    if not res.get("ok") or res.get("offset_s") is None:
        return None
    return {
        # NEGATED — see the sign note above. analyze: host−device; the envelope: device−host.
        "offset_sec": -float(res["offset_s"]),
        "measured_at_ms": _host_epoch_to_floating_ms(last_host_s),
        "reference": ENVELOPE_REFERENCE,
        "method": ENVELOPE_METHOD,
        # THE POPULATION THIS VALUE RESTS ON, beside the value. A caller that cannot see how many
        # anchors over how long a span produced an offset cannot tell a session from a single poll.
        "anchors": len(scoped),
        "span_s": last_host_s - min(h for h, _ in scoped),
        "window_s": float(window_s),
        "step": _step(split.kept[start - 1], split.kept[start])
        if start and first_host_s <= split.kept[start][0] <= last_host_s
        else None,
        "bad_rows": sum(first_host_s <= h <= last_host_s for h, _ in split.strays),
        "later_rows": sum(h > last_host_s for h, _ in rows),
    }


def _step(before: tuple[float, float], after: tuple[float, float]) -> dict:
    """The change of device − host from one row to the next, and the host time of the second one."""
    moved = (after[1] - after[0]) - (before[1] - before[0])
    return {"moved_sec": round(moved, 3), "seen_at_ms": _host_epoch_to_floating_ms(after[0])}


def _host_epoch_to_floating_ms(epoch_s: float) -> float:
    """A real host epoch → Clock-Contract FLOATING wall-clock ms (§1: local civil time encoded as UTC).

    The envelope's other time fields are floating, so a real-UTC value here would be an hour out in
    summer and read as a plausible clock story rather than as a unit error."""
    t = _dt.datetime.fromtimestamp(epoch_s)
    return float(
        _dt.datetime(
            t.year, t.month, t.day, t.hour, t.minute, t.second, t.microsecond, tzinfo=_dt.timezone.utc
        ).timestamp()
        * 1000.0
    )
