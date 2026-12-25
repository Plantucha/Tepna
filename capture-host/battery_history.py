# tepna-capture — battery_history.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# THE BATTERY TREND THE MONITOR DRAWS. Every LINK row already carries `battery_pct`; the monitor showed
# only the latest one. On 2026-10-13 → 10-23 the H10 coin cell fell 90 → 50 → 10 % over a week and
# then died, and a chip that shows one number at a time hid the fall. This reads the last few nights'
# LINK files and returns one point per device per hour: the LOWEST reading in that hour, because a coin
# cell's level sags under load and recovers at rest, and the sag is the warning. `last` and `d24` are
# readings, not lows: a low outlives a charge in the same hour, so a full device read as an empty one.
#
# Times are the rows' own floating wall-clock stamps (Clock Contract §1): `tMs` is the stamp's
# components encoded as if UTC. An empty battery cell is no reading, never 0 % (∅ ABSENCE IS NULL).
from __future__ import annotations

import calendar
import os
import re

DAYS = 7
_NIGHT = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_STAMP = re.compile(r"^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?")
_DAY_MS = 86_400_000


def _hour_ms(stamp: str) -> int | None:
    """The floating `tMs` of the hour a LINK stamp falls in, or None for a stamp that does not parse."""
    m = _STAMP.match(stamp)
    if not m:
        return None
    y, mo, d, h, mi = (int(g) for g in m.groups()[:5])
    # A REAL calendar day, because `timegm` rolls an impossible one (02-30 → 03-02) onto a wrong hour.
    # The one legal overflow is ISO 24:00:00 exactly, which `timegm` turns into 00:00 of the next day
    # (§2.7). Seconds or a fraction past it make the stamp a 25th hour, so 24:00:30 is refused.
    if not (1 <= mo <= 12 and 1 <= d <= calendar.monthrange(y, mo)[1] and mi <= 59):
        return None
    end_of_day = h == 24 and mi == 0 and (m.group(6) or "00") == "00" and int(m.group(7) or 0) == 0
    if not (h <= 23 or end_of_day):
        return None
    return calendar.timegm((y, mo, d, h, 0, 0)) * 1000


def _pct(cell: str) -> int | None:
    try:
        v = int(cell)
    except ValueError:
        return None
    return v if 0 <= v <= 100 else None


def read_link(
    path: str, lows: dict[str, dict[int, int]], lasts: dict[str, dict[int, tuple[str, int]]] | None = None
) -> None:
    """Fold one LINK file into `lows[device][hour_tMs] = lowest pct`, and into
    `lasts[device][hour_tMs] = (stamp, pct)` of the newest row when the caller asks for it. Columns are
    found by NAME from the header row, so a column added later cannot shift the reading onto a different
    field."""
    cols: dict[str, int] | None = None
    with open(path, encoding="utf-8", errors="replace") as fh:
        for line in fh:
            if line.startswith("#"):
                continue
            f = line.rstrip("\n").split(";")
            if cols is None:
                cols = {k: i for i, k in enumerate(f)}
                if not {"Phone timestamp", "device", "battery_pct"} <= cols.keys():
                    return  # not a LINK layout this reader knows: read nothing rather than guess
                continue
            if len(f) < len(cols):
                continue  # a torn last row
            # A row with no link is an OLD reading under a new stamp, and this skip is the reason that
            # never reached the history. The daemon kept the last level in STATUS after a link dropped
            # and logged it on every later row until 2026-11-29, when `capture.rssi_poller` started
            # writing the cell blank. KEEP THE SKIP: captured bytes are immutable, so every archived
            # night still carries the repeat. `battery_health` skips it too.
            if "connected" in cols and f[cols["connected"]] != "1":
                continue
            stamp = f[cols["Phone timestamp"]]
            hour = _hour_ms(stamp)
            pct = _pct(f[cols["battery_pct"]])
            dev = f[cols["device"]]
            if hour is None or pct is None or not dev:
                continue
            per = lows.setdefault(dev, {})
            if hour not in per or pct < per[hour]:
                per[hour] = pct
            if lasts is not None:
                # The stamps share one fixed-width form, so their text order is their time order.
                newest = lasts.setdefault(dev, {})
                if hour not in newest or stamp >= newest[hour][0]:
                    newest[hour] = (stamp, pct)


def build(captures: str, days: int = DAYS) -> dict:
    """`{"days", "devices": {name: {"points": [[tMs, pct], ...], "last": pct, "d24": change | None,
    "d24_h": hours | None}}}`.

    `points` covers the `days` before the newest reading of ANY device, oldest first; each is the LOWEST
    level of its hour. `last` is the newest reading. `d24` is `last` minus the newest reading of the last
    hour that is at least 24 h older (None when the history is shorter than that). Both sides are
    readings: a low against a reading would show a change that no two readings hold.
    `d24_h` is the time between those two hours: a device that nobody wore for five days gives a change
    over five days, and a page that calls it a change over 24 h is wrong."""
    try:
        nights = sorted(n for n in os.listdir(captures) if _NIGHT.match(n))[-(days + 1) :]
    except OSError:
        nights = []
    lows: dict[str, dict[int, int]] = {}
    lasts: dict[str, dict[int, tuple[str, int]]] = {}
    for n in nights:
        d = os.path.join(captures, n)
        for fn in sorted(os.listdir(d)):
            if fn.startswith("Tepna_") and fn.endswith("_LINK.csv"):
                read_link(os.path.join(d, fn), lows, lasts)
    newest = max((h for per in lows.values() for h in per), default=None)
    out: dict = {"days": days, "devices": {}}
    if newest is None:
        return out
    floor = newest - days * _DAY_MS
    for dev, per in sorted(lows.items()):
        pts = sorted((h, p) for h, p in per.items() if h >= floor)
        if not pts:
            continue
        last_t = pts[-1][0]
        last_p = lasts[dev][last_t][1]
        before = [(h, lasts[dev][h][1]) for h, _low in pts if h <= last_t - _DAY_MS]
        out["devices"][dev] = {
            "points": [[h, p] for h, p in pts],
            "last": last_p,
            "d24": (last_p - before[-1][1]) if before else None,
            "d24_h": (last_t - before[-1][0]) // 3_600_000 if before else None,
        }
    return out
