# tepna-capture — cpap_clock_companion.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# The CPAP clock companion: one small JSON file per night, beside the card's EDFs, that carries the
# AS11's measured device-minus-host offset for that night (board #9602, #9603, #9613).
#
# WHY A FILE BESIDE THE EDFs. The box measures the AS11 clock (`AS11CLOCK.csv`, `as11_clock`), but
# only box code reads it. CPAPDex and the Integrator see the EDFs and nothing else, so they read the
# AS11's ~21 fast minutes as real time, or estimate them by cross-correlation. A file in the night
# folder travels with the EDFs to every node that loads the folder.
#
# 🔴 THE SIGN. `offsetSec` is DEVICE − HOST, POSITIVE when the AS11 reads LATER than the host. This is
# the `acq_evidence.ClockOffset` convention, and `as11_clock.analyze` returns the opposite one. The
# AS11 reads ~1300 s fast, so a correct companion carries about +1300. A consumer that applies the
# sign backwards turns a 21-minute error into a 42-minute one. `sign` in the file states the rule.
#
# 🔴 THE ZONE. The AS11 stamps its SD files in civil time at a zone of its own, with no daylight change.
# Measured over 39 nights, 2026-10-20 → 2026-11-27: 37 of 39 BRP headers sit within −25…+9 s of the
# device clock read at UTC−4, 0 of 39 at UTC−5 or UTC (board #9613). The box moved to UTC−5 on
# 2026-11-01 and the SD stamps did not move. So the file carries `deviceZoneMin` beside the offset:
#   host UTC ms = SD civil ms (read as if UTC) − deviceZoneMin·60 000 − offsetSec·1000
# and `hostZoneMin` takes that to the box's own civil time.
#
# 🔴 THE ZONE IS MEASURED PER NIGHT (TZ-2, brief VIGIL-ZONE-TRAVELS). A clock reset abroad moves the
# SD zone, and a constant would not notice. The card names each file by its start in device civil
# time. The session journal (`SESSIONDETECT.csv`) holds the host instant at which the box first saw
# Therapy, and the nearest clock anchor turns that instant into the device's own clock reading. The
# zone is the file stamp minus that reading, and a real zone sits on the quarter-hour grid. A night
# whose difference is off the grid, or that has no witnessed session start, gets `deviceZoneMin: null`
# and a named `deviceZoneReason`, never the constant. `DEVICE_ZONE_MIN` is the expected value: the
# file states it as `deviceZoneExpectedMin`, and `deviceZoneAsExpected` is the tripwire.
#
# 🔴 THE BOX ZONE IS READ AT BOTH ENDS OF THE THERAPY (C-1, Tern #10978, Kestrel #10979). The box
# zone came from the newest anchor, which can sit up to `PAD_S` past the last EDF. A night that ended
# before a DST change then carried the zone from after it, and every event moved 60 min. Now the file
# carries `hostZoneStartMin` at the host instant of the first EDF start and `hostZoneEndMin` at the
# host instant of the last EDF end (start + the header's own span). Different values set
# `crossesZoneChange`: a zone change inside the therapy is a clock seam, and a seam refuses (owner
# ruling 2026-09-17). So `hostZoneMin` is the one zone of a night that crosses nothing, and `null`
# with `hostZoneReason` `clock-seam` for a night that crosses one. An EDF whose header gives no span
# leaves the end unread: `hostZoneReason` `edf-span-unread`, never the start zone borrowed for it.
#
# 🔴 THE NIGHT STATES THE HOST ZONE, AND THIS READER NEVER BORROWS ITS OWN (TZ-4; owner, 2026-12-04;
# brief VIGIL-ZONE-TRAVELS; row 2026-12-04-the-stated-capture-zone-reaches-no-deployed-unit). The box
# records in the local zone of wherever it stands, so the zone is a fact about the NIGHT, never about
# the machine that reads the night. `write_companions` resolves it from the night's own `STARTS.csv`
# through `nightqc.night_zone`, and `night_companion` takes it as `host_zone`. A night that states no
# zone publishes `hostZoneMin`, both its ends and `measuredAtMs` as null under `hostZoneReason`
# `host-zone-unstated`, and leaves `hostSync` unread under the same word: a sync read folds civil
# stamps, so an unstated zone would fold them in the reader's own. `hostZoneStated` carries the arm
# that answered, and `hostZoneSource` carries the word `night_zone` gave. A reader in `UTC` and the
# box itself now read one night the same way.
#
# 🔴 A NIGHT WITH NO ZONE NAME CAN STILL STATE ITS OFFSET (board #21330, #21331, #21394). The zone name
# starts in December 2026, so each earlier night read `host-zone-unstated`. Its files hold the offset in two
# ways, and `OffsetArms` reads them in this order: the `utc_offset_sec` column of `STARTS.csv`
# (`offset-recorded`), then the vote of the file times (`offset-voted`). An offset is true at one instant,
# so each arm needs a witness before the therapy and a witness after it, and everything between them must
# agree. `hostZoneSource` names the arm, and `hostZoneStated` stays false: no zone name was stated.
# `TEPNA_CAPTURE_TZ` does not answer here, because it is one zone by hand for each old night.
#
# 🔴 THE HOST CLOCK ROWS ARE FILTERED ON REAL HOST SECONDS (C-2, C-3). A floating span fails twice on
# a fall-back night: the span's ends can invert, and a row stamped in the session's pre-change frame
# (`capture_absorbed_sec`) sits an hour away from the zone the span follows. Each row now becomes a
# real instant: its stamp plus `capture_absorbed_sec` gives civil time, and `localstamp.
# LocalStampResolver` resolves that civil time, the repeated hour by continuity.
#
# 🔴 A STEP REFUSES THE NIGHT (Tern, board #24268). One offset describes the night only when the two clocks
# kept it. A change of more than `as11_clock.STEP_S` that the next row holds is a step. With a step in the
# window, `offsetSec` is null under `clock-seam`: a median of the rows on both sides is the offset of no
# moment. The rows do not say which clock moved. One row that jumps and comes back is a bad row, and
# `anchorsLeftOut` counts it.
#
# ABSENCE (§∅). A night with fewer than two anchors in its window gets `offsetSec: null` and a reason,
# never a zero: a zero says the clocks agreed. No host clock rows in the anchor span gives
# `hostSync: null` and a reason, and a consumer must then treat the value as host-relative (#9603
# rung 2), not as real time.
from __future__ import annotations

import argparse
import bisect
import collections
import datetime as _dt
import functools
import glob
import json
import logging
import os
import pathlib
import re
import sys
from zoneinfo import ZoneInfo

import as11_clock
import cpap_edf
import cpap_live
import localstamp
import nightqc

_log = logging.getLogger("tepna.cpap")

SCHEMA = "tepna.cpap-clock/1"
FILENAME = "Tepna_CPAPCLOCK.json"
SIGN = "offsetSec = deviceEpochS - hostEpochS; hostEpochS = deviceEpochS - offsetSec"
# Measured, not assumed: board #9613 (37/39 nights at UTC−4, both sides of the 2026-11-01 change).
# Since TZ-2 this is the EXPECTED zone and a tripwire. The answer is each night's own measurement.
DEVICE_ZONE_MIN = -240
# U26-2 (Dipper #19455): the BUILD of the document, written into it. Raise it by one whenever the fields
# or a rule behind them change, and each harvest then rewrites every companion of a lower generation.
# The schema string did not move with the layout, so 326 of 343 companions on the box stayed in the first
# one, with a constant zone that nobody measured. A companion with no `generation` is older than 1.
# 2: the anchor window reaches past the end of the therapy (`_window_end`).
# 3: a night with no zone name states its offset from its own files (`OffsetArms`).
# 4: the control of the vote counts an offset that no zone has, and a new write keeps an old seam.
# 5: a step of the clocks in the window refuses the offset, and a single bad row is left out.
GENERATION = 5
# A civil zone is a multiple of 15 min (UTC+5:45 and UTC+12:45 are real), from UTC−12 to UTC+14.
ZONE_GRID_MIN = 15
ZONE_LO_MIN = -12 * 60
ZONE_HI_MIN = 14 * 60
# The file stamp against the witnessed session start. Measured on 85 nights, 2026-08-26 → 2026-11-27:
# 170 file stamps read −33…+9 s from the grid. The detector polls every ~30 s, so the box sees
# Therapy up to one poll late.
ZONE_TOL_S = 60.0
# How far a night's zone may sit from the last measured one. A clock change moves it by an hour at most.
ZONE_STEP_MIN = 60
# A session start is WITNESSED only when the box saw the machine out of Therapy this recently before
# it saw Therapy. Measured over 86 starts: 85 gaps are at most 48 s, and one is 1409 s (the poll was
# away, so that start has no witness). A journal that opens in Therapy has no witness at all.
ONSET_WITNESS_S = 120.0
# An anchor this near in host time gives the device reading at the start. The RTC walks ~4 ppm.
ANCHOR_REACH_S = as11_clock.ENVELOPE_WINDOW_S
# The anchor window: the night's EDF starts, padded on each side (`_window_end` for the late side). The detector takes anchors only
# while the stream is idle, so a night's own anchors sit BEFORE and AFTER its therapy. The RTC walks
# ~4 ppm (#9613: +1292 → +1306 s over 38 days), so 6 h of pad adds under 0.1 s of spread, and the
# envelope's own window is 12 h for the same reason (`as11_clock.ENVELOPE_WINDOW_S`).
PAD_S = 6 * 3600.0
# The pad after the END of the therapy. The detector polls every ~30 s, so the first hour of idle time
# holds the night's after-therapy anchors. It stays short on purpose: a consumer gives a session to the
# night whose window covers its start, and a 6 h pad here would reach a nap of the next afternoon.
END_PAD_S = 3600.0

# ── The offset arms (#21394) ──
# A witness sits at most this far from the therapy. The daemon runs for many days, so an older start row
# can be from before a zone change.
WITNESS_REACH_S = 48 * 3600.0
# The witness AFTER the therapy starts this long after its end. A start row in the second pass of the
# repeated hour records the summer offset (`writers._utc_offset_sec` reads a stamp with no fold), so its
# instant is one hour wrong.
WITNESS_AFTER_S = 2 * 3600.0
# A file is closed a few seconds after its last row, so a true vote lies just above a quarter hour. A copy
# that sets a new file time gives any remainder.
VOTE_REMAINDER_S = 60.0
# An absorbed shift from this size on is a change of zone and not a step of the clock: a half of the
# smallest zone step, so a change and a small step together still count.
SHIFT_MIN_S = ZONE_GRID_MIN * 30.0
# The words of `hostZoneSource` that say the zone is a fact of the night. `configured` is not one.
ZONE_WORDS = ("stated", "carried", "offset-recorded", "offset-voted")
# The words of a night that names no zone. Only such a night gets an arm.
NO_NAME_WORDS = ("absent", "no-sidecar")
# The reasons that say a witness is absent. `clock-seam` is not one: there the witnesses disagree.
NO_WITNESS_WORDS = ("host-zone-unstated", "zone-one-end")
# Two device offsets this near are one measurement (`_keep_zone`).
KEEP_TOL_S = 1.0
# What depends on the host zone, and so what a new document takes from the old one when the folder is gone.
_ZONE_FIELDS = (
    "measuredAtMs",
    "hostZoneMin",
    "hostZoneStartMin",
    "hostZoneEndMin",
    "crossesZoneChange",
    "hostZoneReason",
    "hostZoneStated",
    "hostZoneSource",
    "hostSync",
    "hostSyncReason",
)

_EDF = re.compile(r"^(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})_[A-Za-z0-9]+\.edf$")
_STAMP = re.compile(r"^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?$")
_NIGHT = re.compile(r"^(\d{4})(\d{2})(\d{2})$")


def edf_device_starts(names, zone_min: float = DEVICE_ZONE_MIN) -> list[float]:
    """The device-epoch second of each EDF's filename stamp, sorted. PURE.

    The card names each file by its start in device civil time (`20261128_010506_BRP.edf`). Taking
    the zone off puts it on the same axis as `AS11CLOCK.csv`'s `device_epoch_s`. A name with no
    stamp, or a stamp with an impossible component (a 31 November), is skipped, never guessed.
    `zone_min=0` gives the civil stamp itself, read as if UTC."""
    return sorted(s for s in (_edf_start(name, zone_min) for name in names) if s is not None)


def _edf_start(name: str, zone_min: float) -> float | None:
    """One EDF name → its device-epoch start second, or None for a name with no real stamp."""
    m = _EDF.match(name)
    if m is None:
        return None
    y, mo, d, h, mi, s = (int(g) for g in m.groups())
    try:
        civil = _dt.datetime(y, mo, d, h, mi, s, tzinfo=_dt.timezone.utc)
    except ValueError:  # an impossible component (31 November): not a stamp, so not a start
        return None
    return civil.timestamp() - zone_min * 60.0


def edf_device_end(names, zone_min: float, spans) -> float | None:
    """The device-epoch second at which the night's last EDF ends: the latest start + span. PURE.

    `spans` maps an EDF name to its header span in seconds (`edf_span_s`). None when any stamped EDF
    has no span: the end of an unread file is unknown, and the latest start is no stand-in for it."""
    ends = []
    for name in names:
        start = _edf_start(name, zone_min)
        if start is None:
            continue
        span = (spans or {}).get(name)
        if not isinstance(span, (int, float)) or isinstance(span, bool) or span < 0:
            return None
        ends.append(start + span)
    return max(ends) if ends else None


def _window_end(names, zone_min: float, spans, pad_s: float) -> float:
    """Where the anchor window closes, in device-epoch seconds. PURE. `names` holds a stamped EDF.

    `pad_s` after the last START, or `END_PAD_S` after the last END where that is later. With the start
    alone, one 8 h recording closed its window 2 h before its own end: every after-therapy anchor stayed
    out, and a night whose only anchors came after the therapy read `no-anchors-in-window`. When a span
    is unread the end is unknown, so the start stands. A night with two or more anchors in that window names the unread span in
    `hostZoneReason`. With fewer anchors its `reason` is `no-anchors-in-window`, and the span has no word."""
    last = edf_device_starts(names, zone_min)[-1] + pad_s
    end = edf_device_end(names, zone_min, spans)
    return last if end is None else max(last, end + END_PAD_S)


# The longest span that one session file of one night can have.
MAX_SPAN_S = 24 * 3600.0


def edf_span_s(path: str) -> float | None:
    """`records × record duration` from the EDF header (`cpap_edf.read_span_file`), or None.

    WXT-13 (Shrike 855 S2): the count must be backed by the body, so a file cut after its header is an
    unread span, never the span its header claims."""
    try:
        with open(path, "rb") as fh:
            n, dur = cpap_edf.read_span_file(fh)
        span = n * float(dur)
    except (OSError, ValueError):  # no file, a short or torn header: the span is unread, never a zero
        return None
    # A span above one day, or one that is not a number, is a broken header and not a long session. Read as
    # a length it moved the end of the window past every anchor, so the night waited for ever.
    return span if 0 <= span <= MAX_SPAN_S else None


def witnessed_onsets_s(journal_text, *, witness_s: float = ONSET_WITNESS_S) -> list[float]:
    """The host epoch second of each session start the box WITNESSED, ascending. PURE.

    A start is a Therapy row whose previous observed row is not Therapy and is at most `witness_s`
    older. A journal that opens in Therapy, and a Therapy row after a long silence, name no start:
    the session began at an instant nobody saw. `cpap_live.journal_rows` drops the polls that never
    reached the machine, so an outage inside one session mints no second start."""
    out = []
    prev_ms = prev_fg = None
    for ms, fg in cpap_live.journal_rows(journal_text):
        if fg == "Therapy" and prev_fg is not None and prev_fg != "Therapy" and ms - prev_ms <= witness_s * 1000.0:
            out.append(ms / 1000.0)
        prev_ms, prev_fg = ms, fg
    return out


def onset_device_readings(anchors, onsets_s, *, reach_s: float = ANCHOR_REACH_S) -> list[float]:
    """What the device clock read at each witnessed start, on the `device_epoch_s` axis. PURE.

    The anchor nearest in HOST time gives device − host, and no zone enters. A start with no anchor
    within `reach_s` is left out: its reading was not measured, and a borrowed offset from another
    week would be a guess."""
    by_host = sorted(anchors)
    if not by_host:
        return []  # no anchor at all: no start has a reading
    hosts = [h for h, _ in by_host]
    out = []
    for onset in onsets_s:
        i = bisect.bisect_left(hosts, onset)
        near = [by_host[j] for j in (i - 1, i) if 0 <= j < len(by_host)]  # never empty: one anchor exists
        host, dev = min(near, key=lambda a: abs(a[0] - onset))
        if abs(host - onset) <= reach_s:
            out.append(onset + (dev - host))
    return out


def device_zone(edf_names, onset_readings, *, tol_s: float = ZONE_TOL_S, prior_min: int | None = None) -> dict:
    """`{zoneMin, reason, stamps, residualS}` — the SD zone this night's own files measure. PURE.

    Each distinct file stamp, read as if UTC, minus each device reading is a candidate zone. A
    candidate counts when it sits inside UTC−12…UTC+14 and within `tol_s` of the quarter-hour grid.
    The zone is the grid value that the most stamps support. `stamps` is that support, and
    `residualS` is the largest distance from the grid among the supporting pairs.

    `prior_min` is the last zone measured before this night. A start of ANOTHER session, up to 18 h away,
    lands near the grid 13 % of the time, and it then named a zone of its own (board #19180). So only a
    zone within `ZONE_STEP_MIN` of the prior counts. One case is exempt, or a device whose clock was set
    anew would refuse on every later night: with no candidate near the prior, a zone still counts when
    TWO sessions give it. Their starts lie more than two tolerances apart, so no single stamp can pair
    with both on one grid. With no prior every candidate counts.

    `zoneMin` is None with a reason, never the expected constant (§∅):
      · `no-witnessed-session-start` — no device reading lands inside the zone range of any stamp;
      · `device-zone-off-grid`      — readings land in range, and none is near a whole quarter hour;
      · `device-zone-off-prior`     — one session alone gives a zone, and it is far from the last measured one;
      · `device-zone-ambiguous`     — two grid values hold the same top support."""
    civils = sorted(set(edf_device_starts(edf_names, 0)))
    pairs = [(civil, civil - reading) for civil in civils for reading in onset_readings]
    in_range = [(civil, d) for civil, d in pairs if ZONE_LO_MIN * 60.0 <= d <= ZONE_HI_MIN * 60.0]
    support: dict[int, set[float]] = {}
    resids: dict[int, list[float]] = {}
    starts: dict[int, list[float]] = {}
    for civil, diff_s in in_range:
        grid = int(round(diff_s / (ZONE_GRID_MIN * 60.0))) * ZONE_GRID_MIN
        resid = round(abs(diff_s - grid * 60.0), 3)  # to the millisecond: the stamps are whole seconds
        if resid > tol_s:
            continue
        support.setdefault(grid, set()).add(civil)
        resids.setdefault(grid, []).append(resid)
        starts.setdefault(grid, []).append(civil - diff_s)
    out = {"zoneMin": None, "reason": "no-witnessed-session-start", "stamps": 0, "residualS": None}
    if not support:
        if in_range:
            out["reason"] = "device-zone-off-grid"
        return out
    if prior_min is not None:
        near = {g: v for g, v in support.items() if abs(g - prior_min) <= ZONE_STEP_MIN}
        support = near or {g: v for g, v in support.items() if max(starts[g]) - min(starts[g]) > 2 * tol_s}
        if not support:
            out["reason"] = "device-zone-off-prior"
            return out
    top = max(len(v) for v in support.values())
    winners = sorted(g for g, v in support.items() if len(v) == top)
    if len(winners) > 1:
        out["reason"] = "device-zone-ambiguous"
        return out
    return {"zoneMin": winners[0], "reason": None, "stamps": top, "residualS": max(resids[winners[0]])}


def _stamp(stamp: str) -> _dt.datetime | None:
    """A zone-less ISO stamp (`2026-11-27T00:01:43.978`) → a naive civil datetime, or None."""
    m = _STAMP.match(stamp.strip())
    if m is None:
        return None
    y, mo, d, h, mi, s, frac = m.groups()
    try:
        return _dt.datetime(int(y), int(mo), int(d), int(h), int(mi), int(s), int((frac or "0").ljust(6, "0")))
    except ValueError:  # an impossible component: the row has no stamp, and the caller skips it
        return None


def _num(text: str) -> float | None:
    try:
        return float(text)
    except ValueError:  # a blank or torn field: not measured, so None, never a zero (§∅)
        return None


_SYNC_COLS = ("Phone timestamp", "absolute_ok", "stratum", "reference", "root_dispersion_ms")


def host_sync(clock_logs, lo_s: float, hi_s: float, *, zone=None) -> dict | None:
    """The host clock's state over `[lo_s, hi_s]` (REAL host epoch seconds), from the `*_CLOCK.csv` texts.

    PURE apart from the zone read. None when no row falls in the span: nothing recorded the host clock
    during the reads. Each row's civil time is its stamp plus `capture_absorbed_sec` (the sign rule of
    `capture.absorbed_shift_sec`), and one `LocalStampResolver` per log turns it into a real instant.
    `zone` names the zone that wrote the stamps; None asks `localstamp.capture_zone()`. A row with no
    `capture_absorbed_sec` cell is read as written and counted in `absorbedUnknownRows`.
    `held` is true only when EVERY row in the span reads `absolute_ok` = 1. The log has no host-offset
    column, so `rootDispersionMsMax` (chrony's error bound) stands in for the host offset estimate."""
    rows = ok = unknown = 0
    strata: list[float] = []
    refs: set[str] = set()
    disp: list[float] = []
    for text in clock_logs:
        lines = str(text or "").splitlines()
        # CC1 (Tern batch 33). The header follows any leading `#` lines: HostClockLogWriter writes
        # `# elevation_m=…` first on a box with geo on (writers.py). Read from line 0, every such log
        # was skipped, and the companion said no-host-clock-rows. nightqc reads waveform files the same way.
        k = next((i for i, ln in enumerate(lines) if not ln.startswith("#")), len(lines))
        head = lines[k].split(";") if k < len(lines) else []
        if not all(c in head for c in _SYNC_COLS):
            continue  # not a host clock log, or an empty file
        col = {c: head.index(c) for c in _SYNC_COLS}
        k_abs = head.index("capture_absorbed_sec") if "capture_absorbed_sec" in head else None
        resolver = localstamp.LocalStampResolver(zone)
        for line in lines[k + 1 :]:
            parts = line.split(";")
            if len(parts) != len(head):
                continue  # a torn line
            civil = _stamp(parts[col["Phone timestamp"]])
            if civil is None:
                continue
            absorbed = None if k_abs is None else _num(parts[k_abs])
            if absorbed is not None:
                civil += _dt.timedelta(seconds=absorbed)
            t = resolver.resolve_ms(civil) / 1000.0
            if not lo_s <= t <= hi_s:
                continue
            rows += 1
            unknown += absorbed is None
            ok += parts[col["absolute_ok"]] == "1"
            st = _num(parts[col["stratum"]])
            if st is not None:
                strata.append(st)
            if parts[col["reference"]]:
                refs.add(parts[col["reference"]])
            dv = _num(parts[col["root_dispersion_ms"]])
            if dv is not None:
                disp.append(dv)
    if rows == 0:
        return None
    return {
        "rows": rows,
        "absoluteOkRows": ok,
        "held": ok == rows,
        "references": sorted(refs),
        "stratumMax": max(strata) if strata else None,
        "rootDispersionMsMax": max(disp) if disp else None,
        "absorbedUnknownRows": unknown,
    }


def _civil_in(epoch_s: float, zone) -> float:
    """`epoch_s` read in `zone`, as Clock-Contract FLOATING seconds (§1: civil time encoded as UTC)."""
    t = _dt.datetime.fromtimestamp(epoch_s, tz=zone)
    return _dt.datetime(
        t.year, t.month, t.day, t.hour, t.minute, t.second, t.microsecond, tzinfo=_dt.timezone.utc
    ).timestamp()


def _zone_min_at(epoch_s: float, zone=None) -> int | None:
    """The STATED zone's offset at a real host instant, in minutes east of UTC, or None (§∅). PURE.

    `zone` is the night's own zone, from `nightqc.night_zone`. With no zone stated the answer is an
    absence: a reader that answered from its own `localtime` would publish the offset of the machine
    it runs on as a fact about this night (TZ-4)."""
    if zone is None:
        return None
    return int(round((_civil_in(epoch_s, zone) - epoch_s) / 60.0))


def _floating_ms_in(epoch_s: float, zone=None) -> float | None:
    """A real host epoch → floating wall-clock ms in the STATED zone, or None (§∅). PURE.

    The zone-stating twin of `as11_clock._host_epoch_to_floating_ms`, which reads the zone of the
    process it runs in. A companion is written beside the night and read off the box, so the night's
    own zone decides this stamp."""
    if zone is None:
        return None
    return _civil_in(epoch_s, zone) * 1000.0


def east_min(east_s: float) -> int | None:
    """Seconds EAST of UTC → `hostZoneMin`, or None for a number that no civil zone has. PURE.

    🔴 THE SIGN. `STARTS.csv` records seconds east, so its number comes in as it is. The vote of
    `nightqc.recover_writer_offset` gives the opposite sign, and its caller negates it."""
    minutes = east_s / 60.0
    return int(minutes) if ZONE_LO_MIN <= minutes <= ZONE_HI_MIN and minutes % ZONE_GRID_MIN == 0 else None


def start_offsets(text: str) -> list[tuple[float, int]]:
    """`(UTC second, minutes east)` of each start row that recorded an offset, from a `STARTS.csv`. PURE.

    The instant is the row's own civil stamp minus its own offset, so rows of two offsets sort on one
    clock. A blank or torn cell recorded nothing, and it is never a zero (§∅). Columns are read by name:
    a file from before the column has no such header."""
    lines = text.splitlines()
    head = lines[0].split(";") if lines else []
    if "Phone timestamp" not in head or "utc_offset_sec" not in head:
        return []
    k_t, k_o = head.index("Phone timestamp"), head.index("utc_offset_sec")
    out = []
    for line in lines[1:]:
        cells = line.split(";")
        if len(cells) <= max(k_t, k_o):
            continue  # a torn row
        civil, east_s = _stamp(cells[k_t]), _num(cells[k_o])
        minutes = None if east_s is None else east_min(east_s)
        if civil is not None and minutes is not None:
            out.append((localstamp.floating_ms(civil) / 1000.0 - minutes * 60.0, minutes))
    return out


def file_first_row_floating_s(path: str) -> float | None:
    """The file's FIRST host stamp as floating seconds, or None when its first 8 kB hold none.

    The twin of `nightqc.file_last_row_floating_s`. A file keeps the offset that it opened with, so the
    first row says from when that offset is."""
    with open(path, "rb") as fh:
        lines = fh.read(1 << 13).decode("utf-8", "replace").splitlines()
    rows = [ln.split(";") for ln in lines if ln and not ln.startswith("#")]
    head = [c.strip().lower() for c in rows[0]] if rows else []
    if "phone timestamp" not in head:
        return None
    k = head.index("phone timestamp")
    stamps = (_stamp(cells[k]) for cells in rows[1:] if len(cells) > k)
    return next((localstamp.floating_ms(t) / 1000.0 for t in stamps if t is not None), None)


# What `file_times` reads of one file: the first row or None, the last row, the file time and the lag.
FileTimes = tuple[float | None, float, float, float]


def file_times(captures_dir: str, day: str, name: str) -> FileTimes | None:
    """`(first row or None, last row, file time, lag)` in seconds for a file whose time can speak, or None.

    The two rows are floating stamps. The file time minus the last row is `−offset + lag`, and a real
    offset is a whole number of quarter hours. So the remainder IS the lag, and only a lag of 0 to
    `VOTE_REMAINDER_S` speaks."""
    parsed = nightqc.parse_capture_name(name)
    if not parsed or nightqc.is_sidecar(parsed[0]):
        return None
    path = os.path.join(captures_dir, day, name)
    last = nightqc.file_last_row_floating_s(path)
    if last is None:
        return None  # no host stamp to hold the file time against
    mtime = os.stat(path).st_mtime
    lag = round(mtime - last, 3) % (ZONE_GRID_MIN * 60.0)  # to the millisecond: the stamps are no finer
    return None if lag > VOTE_REMAINDER_S else (file_first_row_floating_s(path), last, mtime, lag)


def file_voter(day: str, name: str, times: FileTimes) -> tuple[float, dict] | None:
    """`(UTC second of the last row, file record)` for the `file_times` of a file, or None when no zone
    has its offset.

    The last row is the file time minus the lag, with no zone. `east` is the vote of this
    one file, and `opened` is the UTC second of its first row, or None."""
    first, last, mtime, lag = times
    east = east_min(round(last + lag - mtime))  # `lag` took the part under a second
    if east is None:
        return None  # copied a day or more later: no civil zone gives this difference
    opened = None if first is None else first - east * 60.0
    return mtime - lag, {"file": os.path.join(day, name), "rows": 1, "mtime": mtime, "east": east, "opened": opened}


def _majority(easts: list[int]) -> int | None:
    """The offset of more than half of these files, or None under the floor of the vote. PURE.

    The floors are those of `nightqc.recover_writer_offset`. That function drops an offset that no zone
    has before it counts, so it cannot say that a date shows one."""
    east = max(easts, key=easts.count)
    n = easts.count(east)
    floor = nightqc._OFFSET_MIN_VOTERS_UNANIMOUS if n == len(easts) else nightqc._OFFSET_MIN_VOTERS
    return east if len(easts) >= floor and 2 * n > len(easts) else None


class OffsetArms:
    """The host zone of a night that names none, from the offsets that its own files carry. #21394.

    One instance serves one run over one captures folder. It reads that folder only when a night asks,
    and once: each start row for the first arm, and each file time for the second."""

    def __init__(self, captures_dir: str) -> None:
        self.captures_dir = captures_dir

    @functools.cached_property
    def days(self) -> list[str]:
        try:
            return sorted(d for d in os.listdir(self.captures_dir) if nightqc._DATE_FOLDER.fullmatch(d))
        except OSError:  # no captures folder: no witness, so each night refuses under its own word
            return []

    @functools.cached_property
    def rows(self) -> list[tuple[float, int, str]]:
        """`(UTC second, minutes east, date folder)` of each start row with an offset, ascending."""
        out = []
        for day in self.days:
            try:
                text = pathlib.Path(self.captures_dir, day, nightqc.writers.STARTS_NAME).read_text("utf-8", "replace")
            except OSError:  # a date with no daemon start has no such file
                continue
            out += [(t, m, day) for t, m in start_offsets(text)]
        return sorted(out)

    @functools.cached_property
    def times(self) -> list[tuple[str, str, FileTimes]]:
        """`(date folder, name, file_times)` of each file whose time can speak. The one read of the files."""
        out = []
        for day in self.days:
            try:
                names = os.listdir(os.path.join(self.captures_dir, day))
            except OSError:  # an unlistable folder has no voter
                continue
            out += [(day, n, t) for n in names if (t := file_times(self.captures_dir, day, n)) is not None]
        return out

    @functools.cached_property
    def voters(self) -> list[tuple[float, dict]]:
        """Each file whose time can vote, in the order of its last row."""
        return sorted((v for v in (file_voter(*t) for t in self.times) if v is not None), key=lambda v: v[0])

    def _tally(self, files: list[dict]) -> int | None:
        """The offset that these files vote for, in minutes east, or None under the floor of the vote."""
        got = nightqc.recover_writer_offset(self.captures_dir, files)["offset_sec"]
        return None if got is None else east_min(-got)

    def _recorded(self, first: float, last: float) -> int | None:
        """The offset that the start rows prove for a file from its first to its last row, or None.

        The rows of the file name no zone, so each recorded offset gives them another instant. With one
        offset the start rows speak for it or against it: the last one before the file, each one in it, and
        the first one after it. The proof is that all of them have this offset, and that no other offset has
        one that speaks for it. Near a change two offsets can hold, and a file that ran across the change
        keeps the offset that it opened with. Such a file is no control (Kestrel, #22150)."""
        utc = [t for t, _m, _d in self.rows]
        held = []
        for m in sorted({m for _t, m, _d in self.rows}):
            i, k = bisect.bisect_right(utc, first - m * 60.0), bisect.bisect_right(utc, last - m * 60.0)
            seen = {row[1] for row in self.rows[max(i - 1, 0) : k + 1]}
            if m in seen:
                held.append((m, seen == {m} and 0 < i and k < len(utc)))
        return held[0][0] if len(held) == 1 and held[0][1] else None

    @functools.cached_property
    def control(self) -> tuple[int, int]:
        """`(dates that agree, dates that differ)`: the vote against the recorded offset of this archive.

        One copy job can move every file time by the same amount, and then each date votes the same wrong
        zone. Only a date with a recorded offset shows it. A file counts here when the start rows prove its
        offset (`_recorded`), so a file near a zone change is no control. A date whose files agree on an
        offset that no zone has is a date that differs."""
        dates: dict[tuple[str, int], list[int]] = collections.defaultdict(list)
        for day, _name, (first, last, mtime, lag) in self.times:
            # The instant comes from the rows of the file and a recorded offset. The file time cannot give
            # it, because a copy that moved that time puts the file beside the wrong start rows.
            m = None if first is None else self._recorded(first, last)
            if m is not None:
                # The plain difference, also when no zone has such an offset: a copy moved that file time.
                dates[day, m].append(round((last + lag - mtime) / 60.0))
        held = [got == m for got, m in ((_majority(fs), m) for (_d, m), fs in dates.items()) if got is not None]
        agree, differ = held.count(True), held.count(False)
        if differ or not agree:
            _log.warning(
                "cpap clock companion: the vote of the file times is off: %d date(s) agree with the recorded "
                "offset, %d differ",
                agree,
                differ,
            )
        return agree, differ

    def _cast(self, lo_s: float, hi_s: float) -> list[tuple[float, dict]]:
        """The voters whose last row lies in `[lo_s, hi_s]`. Empty while the control is not held."""
        agree, differ = self.control
        if differ or not agree:
            return []
        return [(t, f) for t, f in self.voters if lo_s <= t <= hi_s]

    @functools.cached_property
    def shifts(self) -> list[float]:
        """The floating second of each clock-log row that says the stamps sit in an OLD zone.

        `capture._now` keeps the old offset after a zone change until no sample file is open. Files that
        overlap can carry it for hours, and then each of them votes the old zone. The log has no such
        column before 2026-10-26, and a blank cell states nothing."""
        out = []
        for day in self.days:
            for path in sorted(glob.glob(os.path.join(self.captures_dir, day, "Tepna_*_CLOCK.csv"))):
                try:
                    lines = pathlib.Path(path).read_text("utf-8", "replace").splitlines()
                except OSError:  # an unreadable log states no shift, as one from before the column
                    continue
                rows = [ln.split(";") for ln in lines if not ln.startswith("#")]
                head = rows[0] if rows else []
                if "Phone timestamp" not in head or "capture_absorbed_sec" not in head:
                    continue
                k_t, k_a = head.index("Phone timestamp"), head.index("capture_absorbed_sec")
                for cells in rows[1:]:
                    if len(cells) != len(head):
                        continue  # a torn row
                    stamp, shift = _stamp(cells[k_t]), _num(cells[k_a])
                    if stamp is not None and shift is not None and abs(shift) >= SHIFT_MIN_S:
                        out.append(localstamp.floating_ms(stamp) / 1000.0)
        return out

    def answer(self, day: str, start_s: float, end_s: float) -> tuple[int | None, str | None, str] | None:
        """`(minutes east, reason, word)` for a therapy `[start_s, end_s]` in UTC seconds, or None.

        None says that neither end has a witness, so the night keeps `host-zone-unstated`. The minutes are
        a number only when the two ends agree, and with them each start row and each vote between them, and
        each row of the night's own folder. A value that differs is `clock-seam`, and so is a clock log
        that says the stamps sat in an old zone. One witness alone proves one instant, so it is
        `zone-one-end`. Two recorded offsets refuse here, before the vote."""
        after_s = end_s + WITNESS_AFTER_S
        before = [r for r in self.rows if start_s - WITNESS_REACH_S <= r[0] <= start_s]
        after = [r for r in self.rows if after_s <= r[0] <= end_s + WITNESS_REACH_S]
        lo = before[-1][0] if before else start_s
        hi = after[0][0] if after else after_s
        seen = {m for t, m, d in self.rows if lo <= t <= hi or d == day}
        if len(seen) > 1:
            return None, "clock-seam", "offset-recorded"
        first = before[-1][1] if before else None
        last = after[0][1] if after else None
        word = "offset-recorded"
        if first is None or last is None:
            lo = lo if before else start_s - WITNESS_REACH_S
            hi = hi if after else end_s + WITNESS_REACH_S
            cast = self._cast(lo, hi)
            votes = (
                self._tally([f for t, f in cast if t <= start_s]) if first is None else None,
                # A file keeps the offset that it opened with, so one that was open in the therapy says
                # nothing about its end (Avocet, #21834).
                self._tally([f for t, f in cast if t >= after_s and f["opened"] is not None and f["opened"] >= end_s])
                if last is None
                else None,
            )
            word = word if votes == (None, None) else "offset-voted"
            first = votes[0] if first is None else first
            last = votes[1] if last is None else last
            if first is None and last is None:
                return None
            # ONE file that differs is evidence, because each voter has passed the remainder test. The
            # majority would hide the minority of a zone change.
            if len(seen | {f["east"] for _t, f in cast}) > 1:
                return None, "clock-seam", "offset-voted"
            if first is None or last is None:
                return None, "zone-one-end", word
        if any(lo <= t - first * 60.0 <= hi for t in self.shifts):
            return None, "clock-seam", word
        return last, None, word  # the two ends agree here


def night_companion(
    night: str,
    edf_names,
    anchors,
    clock_logs,
    *,
    onset_readings=(),
    pad_s: float = PAD_S,
    analyze_fn=None,
    edf_spans=None,
    host_zone=None,
    host_zone_reason=None,
    prior_zone_min=None,
    offset_arm=None,
    split=None,
):
    """The companion document for one night, or None when there is nothing to write yet. PURE.

    `host_zone` is the zone the NIGHT states, and `host_zone_reason` the word that resolved it
    (`nightqc.night_zone`). Both arrive from the caller, which reads the night's own `STARTS.csv`.
    With no stated zone every zone-bearing field is null under `host-zone-unstated` (TZ-4), because a
    reader's own zone is a fact about the reader.

    `edf_spans` maps each EDF name to its header span in seconds (`edf_span_s`). Without a span for
    every stamped EDF the end of the therapy is unread, so `hostZoneMin` is null (`edf-span-unread`).

    `onset_readings` is `onset_device_readings(...)`: the night's zone is measured from it, and a
    night it cannot measure gets `deviceZoneMin: null`, no window and no offset. A consumer cannot
    place a night with no zone, so it falls back as it does for a night with no companion.

    `prior_zone_min` is the last device zone measured before this night (`device_zone`).

    `offset_arm` answers for a night that names no zone (`OffsetArms.answer` for that night). It gets the
    host instants of the therapy, because an offset is true at one instant. An offset that it proves is a
    fixed zone for this document. `hostZoneStated` stays false, and `hostZoneSource` names the arm.

    `anchors` is in file order. `split` is `as11_clock.split_steps(anchors)`, for a caller with many nights.

    None when the folder holds no stamped EDF (no night to place), or when no anchor exists past the
    window's end: the night's after-therapy anchors are not in yet, so the window is still open. A
    night with no measured zone has no window of its own, so it waits for an anchor past the latest
    end that any zone gives."""
    stamped = len(edf_device_starts(edf_names))  # a count: no zone changes how many names state a start
    if not stamped:
        return None
    zone = device_zone(edf_names, onset_readings, prior_min=prior_zone_min)
    zone_min = zone["zoneMin"]
    doc = {
        "schema": SCHEMA,
        "night": night,
        "generation": GENERATION,
        "sign": SIGN,
        "deviceZoneMin": zone_min,
        "deviceZoneReason": zone["reason"],
        "deviceZoneExpectedMin": DEVICE_ZONE_MIN,
        "deviceZoneAsExpected": None if zone_min is None else zone_min == DEVICE_ZONE_MIN,
        "deviceZoneStamps": zone["stamps"],
        "deviceZoneResidualS": zone["residualS"],
        "windowDeviceEpochS": None,
        "edfFiles": stamped,
        "anchors": None,
        "anchorsLeftOut": None,
        "offsetSec": None,
        "spanS": None,
        "measuredAtMs": None,
        "hostZoneMin": None,
        "hostZoneStartMin": None,
        "hostZoneEndMin": None,
        "crossesZoneChange": None,
        "hostZoneReason": None,
        # The zone arm, beside every doc this builder returns: a night that states none says so even
        # when it stops short of a measurement, and never reads as a night nobody asked about.
        "hostZoneStated": host_zone is not None,
        "hostZoneSource": host_zone_reason,
        "hostSync": None,
        "hostSyncReason": None,
        "reason": zone["reason"],
    }
    split = split or as11_clock.split_steps(anchors)
    newest = max((d for _, d in split.kept), default=None)
    if zone_min is None:
        if newest is None or newest < _window_end(edf_names, 0, edf_spans, pad_s) - ZONE_LO_MIN * 60.0:
            return None
        return doc
    starts = edf_device_starts(edf_names, zone_min)
    lo, hi = starts[0] - pad_s, _window_end(edf_names, zone_min, edf_spans, pad_s)
    if newest is None or newest < hi:
        return None
    inside = [i for i, (_, d) in enumerate(split.kept) if lo <= d <= hi]
    scoped = [split.kept[i] for i in inside]
    left_out = sum(lo <= d <= hi for _, d in split.strays)
    doc.update({"windowDeviceEpochS": [lo, hi], "anchors": len(scoped), "anchorsLeftOut": left_out})
    end = edf_device_end(edf_names, zone_min, edf_spans)
    if _seam(split, inside, starts[0], hi if end is None else end):
        doc["reason"] = "clock-seam"
        return doc
    doc["reason"] = "no-anchors-in-window"
    if len(scoped) < 2:
        return doc
    res = (analyze_fn or as11_clock.analyze)(scoped)
    if not res.get("ok") or res.get("offset_s") is None:
        doc["reason"] = "analyze-refused"
        return doc
    first_h = min(h for h, _ in scoped)
    last_h = max(h for h, _ in scoped)
    # NEGATED, as in `offset_for_envelope`: analyze gives host − device, the file device − host.
    off = -float(res["offset_s"])
    # C-1: the box zone at the host instants of the first EDF start and the last EDF end.
    unstated = "host-zone-unstated"
    if host_zone is None and offset_arm is not None and end is not None:
        arm = offset_arm(starts[0] - off, end - off)
        if arm is not None:
            minutes, why, doc["hostZoneSource"] = arm
            unstated = why or unstated
            host_zone = None if minutes is None else _dt.timezone(_dt.timedelta(minutes=minutes))
    # TZ-4: a sync read resolves civil stamps, so an unstated zone leaves it unread. A reader that
    # called it with no zone would fold the box's stamps in its own.
    sync = None if host_zone is None else host_sync(clock_logs, first_h, last_h, zone=host_zone)
    z0 = _zone_min_at(starts[0] - off, host_zone)
    z1 = None if end is None else _zone_min_at(end - off, host_zone)
    # With no zone both ends are null, and only an arm that saw two offsets says that a change happened.
    crosses = (unstated == "clock-seam" or None) if z1 is None else z0 != z1
    doc.update(
        {
            "offsetSec": off,
            "spanS": last_h - first_h,
            "measuredAtMs": _floating_ms_in(last_h, host_zone),
            "hostZoneMin": z0 if crosses is False else None,
            "hostZoneStartMin": z0,
            "hostZoneEndMin": z1,
            "crossesZoneChange": crosses,
            # An unstated zone comes FIRST: it is why both ends read null, so no later word owns it.
            "hostZoneReason": (
                unstated
                if host_zone is None
                else "edf-span-unread"
                if z1 is None
                else "clock-seam"
                if crosses
                else None
            ),
            "hostSync": sync,
            "hostSyncReason": (unstated if host_zone is None else None if sync else "no-host-clock-rows"),
            "reason": None,
        }
    )
    return doc


def _seam(split: as11_clock.Split, inside: list[int], start_s: float, end_s: float) -> bool:
    """Did the two clocks move apart inside this night? PURE. `inside` holds the rows of the window.

    A step lies between two rows. It is inside when the window has a row on each side of it. It also counts
    when no row of the therapy `[start_s, end_s]` says on which side of the step the therapy lies: the row
    before the step comes before the end, and the row after it comes after the start."""
    return any(
        (bool(inside) and inside[0] < s <= inside[-1]) or (split.kept[s - 1][1] < end_s and split.kept[s][1] > start_s)
        for s in split.steps
    )


def host_zone_of(captures_dir: str, night: str) -> tuple[ZoneInfo | None, str]:
    """`(zone, reason)` for one night, from its own capture folder's `STARTS.csv`. PURE but for the read.

    The capture folder rolls on the recording's LOCAL start date (`writers.night_dir`), which is the
    night key's own date. A name that is not a night names no folder, so the answer is an absence
    (§∅) under `no-night-folder`, never the zone of a neighbouring night.

    `TEPNA_CAPTURE_TZ` is not asked: for an old night it is one zone by hand, and the night's own offsets
    answer instead (`OffsetArms`)."""
    m = _NIGHT.match(night)
    if m is None:
        return None, "no-night-folder"
    return nightqc.night_zone(os.path.join(captures_dir, "-".join(m.groups())), configured=False)


def _clock_logs(captures_dir: str, night: str) -> list[str]:
    """The box's host clock logs for the days around `night` (the day before → two days after)."""
    m = _NIGHT.match(night)
    if m is None:
        return []
    y, mo, d = (int(g) for g in m.groups())
    try:
        day = _dt.date(y, mo, d)
    except ValueError:  # a folder named for a day the month does not have: no days to read
        return []
    texts = []
    for k in range(-1, 3):
        folder = (day + _dt.timedelta(days=k)).isoformat()
        for path in sorted(glob.glob(os.path.join(captures_dir, folder, "Tepna_*_CLOCK.csv"))):
            try:
                with open(path, encoding="utf-8", errors="replace") as fh:
                    texts.append(fh.read())
            except OSError:  # an unreadable log adds no rows; `host_sync` then reports fewer, or None
                continue
    return texts


def _companion_current(night_dir: str, names, captures_dir: str) -> bool:
    """Does the night folder hold a companion that a new run would only repeat? CC2 (Tern batch 33).

    A harvest that copied part of a night wrote a companion with a short window, and no later run
    revised it. A folder that now holds more stamped EDFs than the companion's `edfFiles` needs a new
    one. A companion this code cannot read, or one with no integer count, is left alone: it is no
    evidence of a short window.

    A companion of an older build is not current either (U26-2): `generation` is absent or lower than
    `GENERATION`. A higher one was written by a newer build and is left alone.

    A companion that found no start record (`no-sidecar`) is old as soon as the night names a zone. It
    was written before `night_zone` could read the daemon that was already running.

    A companion that found a witness at one end only (`zone-one-end`) is old while the capture folders of
    its night and of the days after it still change (`_witness_later`)."""
    path = os.path.join(night_dir, FILENAME)
    if FILENAME not in names:
        return False
    try:
        with open(path, encoding="utf-8") as fh:
            doc = json.load(fh)
        count, source = doc.get("edfFiles"), doc.get("hostZoneSource")
        generation, reason = doc.get("generation"), doc.get("hostZoneReason")
        written = os.stat(path).st_mtime
    except (OSError, ValueError, AttributeError):
        return True
    if not isinstance(count, int) or isinstance(count, bool):
        return True
    if not isinstance(generation, int) or generation < GENERATION:
        return False
    if source == "no-sidecar" and host_zone_of(captures_dir, os.path.basename(night_dir))[0] is not None:
        return False
    if reason == "zone-one-end" and _witness_later(captures_dir, os.path.basename(night_dir), written):
        return False
    return len(edf_device_starts(names)) <= count


def _witness_later(captures_dir: str, night: str, written: float) -> bool:
    """Did a file in the capture folders of `night` and of the days in reach change after `written`?

    The witness after the therapy is a start row or a file, and it comes up to `WITNESS_REACH_S` later. The
    therapy can end on the day after the night, so the reach is that day and the two after it. A folder
    older than that takes no more files, so an old night is not written again at each harvest."""
    m = _NIGHT.match(night)
    if m is None:
        return False
    day = _dt.date(*(int(g) for g in m.groups()))
    for k in range(4):
        folder = os.path.join(captures_dir, (day + _dt.timedelta(days=k)).isoformat())
        try:
            if any(f.stat().st_mtime > written for f in os.scandir(folder)):
                return True
        except OSError:  # a day with no folder holds no witness
            continue
    return False


def _keep_zone(night_dir: str, doc: dict, words=ZONE_WORDS) -> None:
    """Take the zone of the old companion into `doc`, for a night whose capture folder is gone. #21394.

    A new generation writes each companion again, and the box removes a capture folder after some weeks.
    The new document then has no `STARTS.csv` and no clock log to read. The old zone holds when it was a
    fact of the night (one of `words`) and both documents measured one device offset. An old `clock-seam`
    holds in the same way: the night stays refused, and it keeps the true reason."""
    try:
        old = json.loads(pathlib.Path(night_dir, FILENAME).read_bytes())
        same = abs(old["offsetSec"] - doc["offsetSec"]) <= KEEP_TOL_S
        zone, word = old["hostZoneMin"], old["hostZoneSource"]
        seam = old.get("hostZoneReason") == "clock-seam"
    except (OSError, ValueError, KeyError, TypeError):  # no old companion, or one that measured nothing
        return
    if same and word in words and (seam or isinstance(zone, int) and not isinstance(zone, bool)):
        doc.update({k: old.get(k) for k in _ZONE_FIELDS})


def _prior_zone(datalog: str, nights, night: str) -> int | None:
    """The device zone of the newest night BEFORE `night` whose companion measured one, or None."""
    for n in reversed([n for n in nights if n < night]):
        try:
            zone = json.loads(pathlib.Path(datalog, n, FILENAME).read_bytes()).get("deviceZoneMin")
        except (OSError, ValueError, AttributeError):  # no companion, or not one: it states no zone
            continue
        if isinstance(zone, int) and not isinstance(zone, bool):
            return zone
    return None


def _doc_bytes(doc: dict) -> bytes:
    return (json.dumps(doc, indent=1, sort_keys=True) + "\n").encode()


def _same_doc(night_dir: str, doc: dict) -> bool:
    """Does the night folder hold these bytes already? A file that does not open holds nothing."""
    try:
        return pathlib.Path(night_dir, FILENAME).read_bytes() == _doc_bytes(doc)
    except OSError:
        return False


def _write_doc(night_dir: str, doc: dict) -> None:
    """Put `doc` in the night folder in one step, so a reader never sees a part of it."""
    tmp = os.path.join(night_dir, FILENAME + ".tmp")
    with open(tmp, "wb") as fh:
        fh.write(_doc_bytes(doc))
    os.replace(tmp, os.path.join(night_dir, FILENAME))


def _doc_written(night_dir: str, doc: dict) -> bool:
    """Write `doc`, or name the night that takes no file. → False when nothing was written.

    A file that holds the same bytes stays as it is. Its write time says when the night last changed, and
    the Nights list keeps a night open after a write (`nights_rows.closed`).

    One night folder with no write permission must not stop the nights after it. The next harvest tries
    this night again, because its companion is still absent or old."""
    if _same_doc(night_dir, doc):
        return False
    try:
        _write_doc(night_dir, doc)
    except OSError as exc:
        _log.warning("cpap clock companion: night %s takes no file: %s", os.path.basename(night_dir), exc)
        return False
    return True


def _documents(
    datalog: str, todo, clock_csv_path: str, captures_dir: str, journal_path: str, written: str, arms: OffsetArms
):
    """Yield `(night, document or None)` for each `(night, names)` of `todo`, in order. All I/O, no write.

    `written` is the folder that takes the documents. The zone of the night before comes from there, so a
    caller writes one document before it asks for the next."""
    try:
        with open(clock_csv_path, encoding="utf-8", errors="replace") as fh:
            anchors = as11_clock.anchor_rows(fh.read())
        with open(journal_path, encoding="utf-8", errors="replace") as fh:
            split = as11_clock.split_steps(anchors)
            readings = onset_device_readings(split.kept, witnessed_onsets_s(fh.read()))
    except OSError:
        return  # no detector or no journal: no zone has a measurement, and a consumer falls back (#9603 rung 3)
    for n, names in todo:
        nd = os.path.join(datalog, n)
        spans = {name: edf_span_s(os.path.join(nd, name)) for name in names if _EDF.match(name)}
        hz, hz_why = host_zone_of(captures_dir, n)
        day = "-".join((n[:4], n[4:6], n[6:]))
        doc = night_companion(
            n,
            names,
            anchors,
            _clock_logs(captures_dir, n),
            onset_readings=readings,
            edf_spans=spans,
            host_zone=hz,
            host_zone_reason=hz_why,
            prior_zone_min=_prior_zone(written, sorted(os.listdir(written)), n),
            # A night that named two zones, or one that does not load, has answered: no arm overrules it.
            offset_arm=functools.partial(arms.answer, day) if hz_why in NO_NAME_WORDS else None,
            split=split,
        )
        if doc is not None and not os.path.isdir(os.path.join(captures_dir, day)):
            _keep_zone(nd, doc)
        elif doc is not None and hz_why in NO_NAME_WORDS and doc["hostZoneReason"] in NO_WITNESS_WORDS:
            # The night's own folder is there, and the folder of a witness can be gone. An old vote does not
            # hold here, because the files of this folder can vote again.
            _keep_zone(nd, doc, ("stated", "carried", "offset-recorded"))
        yield n, doc


def write_companions(dest_root: str, clock_csv_path: str, captures_dir: str, journal_path: str) -> int:
    """Write the companion into each card night folder that needs one. Returns the count written.

    All I/O. A night needs one when it holds none, or when it now holds more stamped EDFs than its
    companion counts (CC2): a part-copied night closed its window too early. It also needs one when its
    companion found no start record and the night now names a zone, when it found a witness at one end only
    and the capture folders changed since, or when an older build wrote its
    companion (U26-2). Any other night that holds
    a companion is left alone, because a rerun would produce the same bytes. A night with one witness is computed
    again, and its file is written only when the bytes differ. A night whose window is
    still open is skipped and written by a later harvest; a stale companion stays until then."""
    datalog = os.path.join(dest_root, "DATALOG")
    todo = [
        (n, names)
        for n, names in _nights(datalog)
        if not _companion_current(os.path.join(datalog, n), names, captures_dir)
    ]
    wrote = 0
    arms = OffsetArms(captures_dir)
    for n, doc in _documents(datalog, todo, clock_csv_path, captures_dir, journal_path, datalog, arms) if todo else ():
        if doc is not None and _doc_written(os.path.join(datalog, n), doc):
            wrote += 1
    return wrote


def _nights(datalog: str) -> list[tuple[str, list[str]]]:
    """`(night, file names)` of each night folder of a card mirror, ascending."""
    try:
        nights = sorted(os.listdir(datalog))
    except OSError:  # no card mirror yet: nothing to annotate, and the harvest reports its own state
        return []
    out = []
    for n in nights:
        try:
            out.append((n, os.listdir(os.path.join(datalog, n))))
        except OSError:  # a stray file, or an unlistable night: it gets no companion (#9603 rung 3)
            continue
    return out


def main(argv: list[str] | None = None) -> int:
    """Write the companion of each night of an ARCHIVE into a NEW folder. The rig runs this (#21331 §4).

    The box holds the last weeks only, so it cannot state the zone of an older night. The archive has the
    files, and this command writes nothing to it: `--out` must not exist, and it must lie outside each
    input. Each night folder of `--out` holds links to the card's own files beside the new companion, so a
    reader takes `--out` in place of the card folder. The report counts nights and names none."""
    ap = argparse.ArgumentParser(prog="cpap_clock_companion", description=main.__doc__)
    ap.add_argument("--cpap", required=True, help="the DATALOG folder: one YYYYMMDD folder per night")
    ap.add_argument("--clock", required=True, help="AS11CLOCK.csv")
    ap.add_argument("--journal", required=True, help="SESSIONDETECT.csv")
    ap.add_argument("--captures", required=True, help="the captures folder: one YYYY-MM-DD folder per date")
    ap.add_argument("--out", required=True, help="a folder that does not exist yet")
    args = ap.parse_args(argv)
    cpap, captures, out = (os.path.realpath(p) for p in (args.cpap, args.captures, args.out))
    refused = [f"{p} is not a folder" for p in (cpap, captures) if not os.path.isdir(p)]
    refused += [f"{p} is not a file" for p in (args.clock, args.journal) if not os.path.isfile(p)]
    refused += [f"--out lies inside {p}" for p in (cpap, captures) if os.path.commonpath((p, out)) == p]
    if os.path.lexists(args.out):
        refused.append(f"--out {args.out} exists")
    if refused:
        print("cpap_clock_companion: refused, nothing written: " + "; ".join(refused), file=sys.stderr)
        return 2
    os.makedirs(out)
    files = {n: names for n, names in _nights(cpap) if _NIGHT.match(n)}
    tally: collections.Counter[str] = collections.Counter()
    arms = OffsetArms(captures)
    for n, doc in _documents(cpap, files.items(), args.clock, captures, args.journal, out, arms):
        if doc is None:
            tally["no document"] += 1
            continue
        os.makedirs(os.path.join(out, n))
        for name in files[n]:
            if name != FILENAME:
                os.symlink(os.path.join(cpap, n, name), os.path.join(out, n, name))
        _write_doc(os.path.join(out, n), doc)
        zoned = doc["hostZoneMin"] is not None
        tally[f"zone {doc['hostZoneSource']}" if zoned else f"refused {doc['reason'] or doc['hostZoneReason']}"] += 1
    agree, differ = arms.control  # with a vote that is off, a refused night says nothing about its files
    print(json.dumps({"nights": len(files), "control": [agree, differ], **dict(sorted(tally.items()))}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
