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
# 🔴 THE ZONE. The AS11 stamps its SD files in civil time at a FIXED UTC−4, with no daylight change.
# Measured over 39 nights, 2026-10-20 → 2026-11-27: 37 of 39 BRP headers sit within −25…+9 s of the
# device clock read at UTC−4, 0 of 39 at UTC−5 or UTC (board #9613). The box moved to UTC−5 on
# 2026-11-01 and the SD stamps did not move. So the file carries `deviceZoneMin` beside the offset:
#   host UTC ms = SD civil ms (read as if UTC) − deviceZoneMin·60 000 − offsetSec·1000
# and `hostZoneMin` takes that to the box's own civil time.
#
# ABSENCE (§∅). A night with fewer than two anchors in its window gets `offsetSec: null` and a reason,
# never a zero: a zero says the clocks agreed. No host clock rows in the anchor span gives
# `hostSync: null` and a reason, and a consumer must then treat the value as host-relative (#9603
# rung 2), not as real time.
from __future__ import annotations

import datetime as _dt
import glob
import json
import os
import re
import time as _time

import as11_clock

SCHEMA = "tepna.cpap-clock/1"
FILENAME = "Tepna_CPAPCLOCK.json"
SIGN = "offsetSec = deviceEpochS - hostEpochS; hostEpochS = deviceEpochS - offsetSec"
# Measured, not assumed: board #9613 (37/39 nights at UTC−4, both sides of the 2026-11-01 change).
DEVICE_ZONE_MIN = -240
# The anchor window: the night's EDF starts, padded on each side. The detector takes anchors only
# while the stream is idle, so a night's own anchors sit BEFORE and AFTER its therapy. The RTC walks
# ~4 ppm (#9613: +1292 → +1306 s over 38 days), so 6 h of pad adds under 0.1 s of spread, and the
# envelope's own window is 12 h for the same reason (`as11_clock.ENVELOPE_WINDOW_S`).
PAD_S = 6 * 3600.0

_EDF = re.compile(r"^(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})_[A-Za-z0-9]+\.edf$")
_STAMP = re.compile(r"^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?$")
_NIGHT = re.compile(r"^(\d{4})(\d{2})(\d{2})$")


def edf_device_starts(names) -> list[float]:
    """The device-epoch second of each EDF's filename stamp, sorted. PURE.

    The card names each file by its start in device civil time (`20261128_010506_BRP.edf`). Adding
    the fixed zone puts it on the same axis as `AS11CLOCK.csv`'s `device_epoch_s`. A name with no
    stamp, or a stamp with an impossible component (a 31 November), is skipped, never guessed."""
    out = []
    for name in names:
        m = _EDF.match(name)
        if m is None:
            continue
        y, mo, d, h, mi, s = (int(g) for g in m.groups())
        try:
            civil = _dt.datetime(y, mo, d, h, mi, s, tzinfo=_dt.timezone.utc)
        except ValueError:  # an impossible component (31 November): not a stamp, so not a start
            continue
        out.append(civil.timestamp() - DEVICE_ZONE_MIN * 60.0)
    return sorted(out)


def _floating_ms(stamp: str) -> float | None:
    """A zone-less ISO stamp (`2026-11-27T00:01:43.978`) → Clock-Contract floating ms, or None."""
    m = _STAMP.match(stamp.strip())
    if m is None:
        return None
    y, mo, d, h, mi, s, frac = m.groups()
    try:
        t = _dt.datetime(
            int(y), int(mo), int(d), int(h), int(mi), int(s), int((frac or "0").ljust(6, "0")), tzinfo=_dt.timezone.utc
        )
    except ValueError:  # an impossible component: the row has no stamp, and the caller skips it
        return None
    return t.timestamp() * 1000.0


def _num(text: str) -> float | None:
    try:
        return float(text)
    except ValueError:  # a blank or torn field: not measured, so None, never a zero (§∅)
        return None


_SYNC_COLS = ("Phone timestamp", "absolute_ok", "stratum", "reference", "root_dispersion_ms")


def host_sync(clock_logs, lo_ms: float, hi_ms: float) -> dict | None:
    """The host clock's state over `[lo_ms, hi_ms]` (floating ms), from the box's `*_CLOCK.csv` texts.

    PURE. None when no row falls in the span: nothing recorded the host clock during the reads.
    `held` is true only when EVERY row in the span reads `absolute_ok` = 1. The log has no host-offset
    column, so `rootDispersionMsMax` (chrony's error bound) stands in for the host offset estimate."""
    rows = ok = 0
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
        for line in lines[k + 1 :]:
            parts = line.split(";")
            if len(parts) != len(head):
                continue  # a torn line
            t = _floating_ms(parts[col["Phone timestamp"]])
            if t is None or not lo_ms <= t <= hi_ms:
                continue
            rows += 1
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
    }


def night_companion(night: str, edf_names, anchors, clock_logs, *, pad_s: float = PAD_S, analyze_fn=None):
    """The companion document for one night, or None when there is nothing to write yet. PURE
    except for the box's local zone (`hostZoneMin`, `measuredAtMs`).

    None when the folder holds no stamped EDF (no night to place), or when no anchor exists past the
    window's end: the night's after-therapy anchors are not in yet, so the window is still open."""
    starts = edf_device_starts(edf_names)
    if not starts:
        return None
    lo, hi = starts[0] - pad_s, starts[-1] + pad_s
    if not anchors or max(d for _, d in anchors) < hi:
        return None
    scoped = [(h, d) for h, d in anchors if lo <= d <= hi]
    doc = {
        "schema": SCHEMA,
        "night": night,
        "sign": SIGN,
        "deviceZoneMin": DEVICE_ZONE_MIN,
        "windowDeviceEpochS": [lo, hi],
        "edfFiles": len(starts),
        "anchors": len(scoped),
        "offsetSec": None,
        "spanS": None,
        "measuredAtMs": None,
        "hostZoneMin": None,
        "hostSync": None,
        "hostSyncReason": None,
        "reason": "no-anchors-in-window",
    }
    if len(scoped) < 2:
        return doc
    res = (analyze_fn or as11_clock.analyze)(scoped)
    if not res.get("ok") or res.get("offset_s") is None:
        doc["reason"] = "analyze-refused"
        return doc
    first_h = min(h for h, _ in scoped)
    last_h = max(h for h, _ in scoped)
    sync = host_sync(
        clock_logs, as11_clock._host_epoch_to_floating_ms(first_h), as11_clock._host_epoch_to_floating_ms(last_h)
    )
    doc.update(
        {
            # NEGATED, as in `offset_for_envelope`: analyze gives host − device, the file device − host.
            "offsetSec": -float(res["offset_s"]),
            "spanS": last_h - first_h,
            "measuredAtMs": as11_clock._host_epoch_to_floating_ms(last_h),
            "hostZoneMin": _time.localtime(last_h).tm_gmtoff // 60,
            "hostSync": sync,
            "hostSyncReason": None if sync else "no-host-clock-rows",
            "reason": None,
        }
    )
    return doc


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


def _companion_current(night_dir: str, names) -> bool:
    """Does the night folder hold a companion that counts every stamped EDF in it? CC2 (Tern batch 33).

    A harvest that copied part of a night wrote a companion with a short window, and no later run
    revised it. A folder that now holds more stamped EDFs than the companion's `edfFiles` needs a new
    one. A companion this code cannot read, or one with no integer count, is left alone: it is no
    evidence of a short window."""
    path = os.path.join(night_dir, FILENAME)
    if FILENAME not in names:
        return False
    try:
        with open(path, encoding="utf-8") as fh:
            count = json.load(fh).get("edfFiles")
    except (OSError, ValueError, AttributeError):
        return True
    if not isinstance(count, int) or isinstance(count, bool):
        return True
    return len(edf_device_starts(names)) <= count


def write_companions(dest_root: str, clock_csv_path: str, captures_dir: str) -> int:
    """Write the companion into each card night folder that needs one. Returns the count written.

    All I/O. A night needs one when it holds none, or when it now holds more stamped EDFs than its
    companion counts (CC2): a part-copied night closed its window too early. Any other night that holds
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
        if not _companion_current(nd, names):
            todo.append((n, names))
    if not todo:
        return 0
    try:
        with open(clock_csv_path, encoding="utf-8", errors="replace") as fh:
            anchors = as11_clock.anchor_rows(fh.read())
    except OSError:
        return 0  # the detector never ran: no companion, and a consumer falls back (#9603 rung 3)
    wrote = 0
    for n, names in todo:
        nd = os.path.join(datalog, n)
        doc = night_companion(n, names, anchors, _clock_logs(captures_dir, n))
        if doc is None:
            continue
        tmp = os.path.join(nd, FILENAME + ".tmp")
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(doc, fh, indent=1, sort_keys=True)
            fh.write("\n")
        os.replace(tmp, os.path.join(nd, FILENAME))
        wrote += 1
    return wrote
