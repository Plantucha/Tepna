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
# 🔴 THE HOST CLOCK ROWS ARE FILTERED ON REAL HOST SECONDS (C-2, C-3). A floating span fails twice on
# a fall-back night: the span's ends can invert, and a row stamped in the session's pre-change frame
# (`capture_absorbed_sec`) sits an hour away from the zone the span follows. Each row now becomes a
# real instant: its stamp plus `capture_absorbed_sec` gives civil time, and `localstamp.
# LocalStampResolver` resolves that civil time, the repeated hour by continuity.
#
# ABSENCE (§∅). A night with fewer than two anchors in its window gets `offsetSec: null` and a reason,
# never a zero: a zero says the clocks agreed. No host clock rows in the anchor span gives
# `hostSync: null` and a reason, and a consumer must then treat the value as host-relative (#9603
# rung 2), not as real time.
from __future__ import annotations

import bisect
import datetime as _dt
import glob
import json
import logging
import os
import pathlib
import re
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
GENERATION = 2  # 2: the anchor window reaches past the end of the therapy (`_window_end`)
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
    newest = max((d for _, d in anchors), default=None)
    if zone_min is None:
        if newest is None or newest < _window_end(edf_names, 0, edf_spans, pad_s) - ZONE_LO_MIN * 60.0:
            return None
        return doc
    starts = edf_device_starts(edf_names, zone_min)
    lo, hi = starts[0] - pad_s, _window_end(edf_names, zone_min, edf_spans, pad_s)
    if newest is None or newest < hi:
        return None
    scoped = [(h, d) for h, d in anchors if lo <= d <= hi]
    doc.update({"windowDeviceEpochS": [lo, hi], "anchors": len(scoped), "reason": "no-anchors-in-window"})
    if len(scoped) < 2:
        return doc
    res = (analyze_fn or as11_clock.analyze)(scoped)
    if not res.get("ok") or res.get("offset_s") is None:
        doc["reason"] = "analyze-refused"
        return doc
    first_h = min(h for h, _ in scoped)
    last_h = max(h for h, _ in scoped)
    # TZ-4: a sync read resolves civil stamps, so an unstated zone leaves it unread. A reader that
    # called it with no zone would fold the box's stamps in its own.
    sync = None if host_zone is None else host_sync(clock_logs, first_h, last_h, zone=host_zone)
    # NEGATED, as in `offset_for_envelope`: analyze gives host − device, the file device − host.
    off = -float(res["offset_s"])
    # C-1: the box zone at the host instants of the first EDF start and the last EDF end.
    end = edf_device_end(edf_names, zone_min, edf_spans)
    z0 = _zone_min_at(starts[0] - off, host_zone)
    z1 = None if end is None else _zone_min_at(end - off, host_zone)
    crosses = None if z1 is None else z0 != z1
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
                "host-zone-unstated"
                if host_zone is None
                else "edf-span-unread"
                if z1 is None
                else "clock-seam"
                if crosses
                else None
            ),
            "hostSync": sync,
            "hostSyncReason": ("host-zone-unstated" if host_zone is None else None if sync else "no-host-clock-rows"),
            "reason": None,
        }
    )
    return doc


def host_zone_of(captures_dir: str, night: str) -> tuple[ZoneInfo | None, str]:
    """`(zone, reason)` for one night, from its own capture folder's `STARTS.csv`. PURE but for the read.

    The capture folder rolls on the recording's LOCAL start date (`writers.night_dir`), which is the
    night key's own date. A name that is not a night names no folder, so the answer is an absence
    (§∅) under `no-night-folder`, never the zone of a neighbouring night."""
    m = _NIGHT.match(night)
    if m is None:
        return None, "no-night-folder"
    return nightqc.night_zone(os.path.join(captures_dir, "-".join(m.groups())))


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
    was written before `night_zone` could read the daemon that was already running."""
    path = os.path.join(night_dir, FILENAME)
    if FILENAME not in names:
        return False
    try:
        with open(path, encoding="utf-8") as fh:
            doc = json.load(fh)
        count, source = doc.get("edfFiles"), doc.get("hostZoneSource")
        generation = doc.get("generation")
    except (OSError, ValueError, AttributeError):
        return True
    if not isinstance(count, int) or isinstance(count, bool):
        return True
    if not isinstance(generation, int) or generation < GENERATION:
        return False
    if source == "no-sidecar" and host_zone_of(captures_dir, os.path.basename(night_dir))[0] is not None:
        return False
    return len(edf_device_starts(names)) <= count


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


def _write_doc(night_dir: str, doc: dict) -> None:
    """Put `doc` in the night folder in one step, so a reader never sees a part of it."""
    tmp = os.path.join(night_dir, FILENAME + ".tmp")
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(doc, fh, indent=1, sort_keys=True)
        fh.write("\n")
    os.replace(tmp, os.path.join(night_dir, FILENAME))


def _doc_written(night_dir: str, doc: dict) -> bool:
    """Write `doc`, or name the night that takes no file. → False when the write failed.

    One night folder with no write permission must not stop the nights after it. The next harvest tries
    this night again, because its companion is still absent or old."""
    try:
        _write_doc(night_dir, doc)
    except OSError as exc:
        _log.warning("cpap clock companion: night %s takes no file: %s", os.path.basename(night_dir), exc)
        return False
    return True


def write_companions(dest_root: str, clock_csv_path: str, captures_dir: str, journal_path: str) -> int:
    """Write the companion into each card night folder that needs one. Returns the count written.

    All I/O. A night needs one when it holds none, or when it now holds more stamped EDFs than its
    companion counts (CC2): a part-copied night closed its window too early. It also needs one when its
    companion found no start record and the night now names a zone, or when an older build wrote its
    companion (U26-2). Any other night that holds
    a companion is left alone, because a rerun would produce the same bytes. A night whose window is
    still open is skipped and written by a later harvest; a stale companion stays until then."""
    datalog = os.path.join(dest_root, "DATALOG")
    try:
        nights = sorted(os.listdir(datalog))
    except OSError:  # no card mirror yet: nothing to annotate, and the harvest reports its own state
        return 0
    todo: list[tuple[str, list[str]]] = []
    for n in nights:
        nd = os.path.join(datalog, n)
        if not os.path.isdir(nd):
            continue
        try:
            names = os.listdir(nd)
        except OSError:  # an unlistable night gets no file, so a consumer falls back (#9603 rung 3)
            continue
        if not _companion_current(nd, names, captures_dir):
            todo.append((n, names))
    if not todo:
        return 0
    try:
        with open(clock_csv_path, encoding="utf-8", errors="replace") as fh:
            anchors = as11_clock.anchor_rows(fh.read())
    except OSError:
        return 0  # the detector never ran: no companion, and a consumer falls back (#9603 rung 3)
    try:
        with open(journal_path, encoding="utf-8", errors="replace") as fh:
            readings = onset_device_readings(anchors, witnessed_onsets_s(fh.read()))
    except OSError:
        return 0  # no session journal to read: the zone has no measurement, so no companion yet
    wrote = 0
    for n, names in todo:
        nd = os.path.join(datalog, n)
        spans = {name: edf_span_s(os.path.join(nd, name)) for name in names if _EDF.match(name)}
        hz, hz_why = host_zone_of(captures_dir, n)
        doc = night_companion(
            n,
            names,
            anchors,
            _clock_logs(captures_dir, n),
            onset_readings=readings,
            edf_spans=spans,
            host_zone=hz,
            host_zone_reason=hz_why,
            prior_zone_min=_prior_zone(datalog, nights, n),
        )
        if doc is not None and _doc_written(nd, doc):
            wrote += 1
    return wrote
