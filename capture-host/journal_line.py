# tepna-capture — journal_line.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""The grammar of one `journalctl -o short-iso` line: its stamp, its zone and the PID that wrote it.

Row `2026-10-20-ble-backoff-rate-is-drawn-as-a-level-not-a-curve`. `mem_series` was the first module to
read the daemon's own journal back as a series, and `ble_series` is the second. Two copies of the stamp
regex are two places the line grammar drifts apart in silence, so the grammar has one owner from here.

Clock Contract §1 and §2: `_floating` reads the stamp's components AS WRITTEN and encodes them as if
UTC, so the series is viewer-timezone-independent; `offsetMin` carries the zone the stamp declared, and
is `None` for a stamp that declared none. Never `datetime.fromisoformat` on the zone — the components
are the truth and the zone is metadata beside them."""

from __future__ import annotations

import datetime as _dt
import re

#: The `-o short-iso` prefix: `<stamp><zone?> <host> <unit>[<pid>]: `.
STAMP = re.compile(r"^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:[.,]\d+)?)([+-]\d{2}:?\d{2}|Z)? \S+ \S+?\[(\d+)\]: ")


#: A BARE ISO stamp with no journal prefix: what `heap_report_row` writes into each heap-probe row
#: (`_now().isoformat(timespec="seconds")`, naive local civil time, so it declares no zone).
ISO = re.compile(r"^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:[.,]\d+)?)([+-]\d{2}:?\d{2}|Z)?$")


def floating_ms(when: _dt.datetime) -> int:
    """A civil datetime → floating wall-clock ms: its components as written, encoded as if UTC (§1).

    Public because `heap_series` needs the SAME encoding for the clock it compares a probe row against,
    and an age computed with a second encoder is an age across two axes."""
    return int((when.replace(tzinfo=None) - _dt.datetime(1970, 1, 1)).total_seconds() * 1000)


def _floating(stamp: str, zone: str | None) -> tuple[int, int | None]:
    """`(tMs, offsetMin)`: the stamp's components verbatim as if UTC, and the zone it declared."""
    t_ms = floating_ms(_dt.datetime.fromisoformat(stamp.replace(",", ".")))
    if zone is None:
        return t_ms, None
    if zone == "Z":
        return t_ms, 0
    sign = -1 if zone[0] == "-" else 1
    hh, mm = zone[1:3], zone[-2:]
    return t_ms, sign * (int(hh) * 60 + int(mm))


def stamp_of(line: str) -> dict | None:
    """One journal line → `{pid, tMs, offsetMin}`, or `None` when the line carries no journal prefix.

    The PID is the identity every series here segments on: a restart is a new process, and a value
    carried across one is a fall or a reset that never happened.

    A prefix whose stamp is not a calendar day (`2026-02-30T00:00:00`) is `None` as well, the same
    refusal `stamp_iso` gives (Clock Contract §2 rule 7). One such line skips that line; it does not
    abort the caller's read of the whole series."""
    m = STAMP.match(line)
    if m is None:
        return None
    try:
        t_ms, off = _floating(m.group(1), m.group(2))
    except ValueError:
        return None
    return {"pid": int(m.group(3)), "tMs": t_ms, "offsetMin": off}


def stamp_iso(text: str) -> dict | None:
    """One BARE ISO stamp → `{tMs, offsetMin}`, or `None` when it is not one.

    The second grammar this module owns, for the same reason it owns the first: `heap_series` reads the
    heap probe's stamps and `mem_series` reads the journal's, and two copies of the encoding are two
    places the axis drifts apart in silence.

    Clock Contract §2: components verbatim, a declared zone in `offsetMin` and `None` without one
    (rule 3), a shape this grammar does not recognise is `None` rather than the time of the read
    (rule 6), and components are range-validated (rule 7) — `2026-02-30T00:00:00` matches the shape
    and is not a calendar day."""
    m = ISO.match(text.strip())
    if m is None:
        return None
    try:
        t_ms, off = _floating(m.group(1), m.group(2))
    except ValueError:
        return None
    return {"tMs": t_ms, "offsetMin": off}


def place(segments: list[dict]) -> dict | None:
    """Give each point its `axisMs`, put each segment in the order of time, and name the axis.

    `tMs` is the civil time as written, so the hour that a zone repeats has each `tMs` two times. An
    order on it mixes the two passes, and a picture on it draws them on top of each other. When every
    point declared its zone, `axisMs` is the clock of the FIRST point's zone, carried on without a
    step: equal to `tMs` until the offset changes. One point without a zone has no known distance to
    the others, so the whole response then stays on `tMs` and the axis says `civil`.

    One axis for ALL segments, because the page draws them in one picture. `None` when no segment holds
    a point: nothing was placed. The sort is stable, so two lines of one second keep the order that the
    journal gave them."""
    offsets = [p["offsetMin"] for seg in segments for p in seg["points"]]
    if not offsets:
        return None
    ref = None if None in offsets else offsets[0]
    for seg in segments:
        for p in seg["points"]:
            p["axisMs"] = p["tMs"] if ref is None else p["tMs"] - (p["offsetMin"] - ref) * 60000
        seg["points"].sort(key=lambda p: p["axisMs"])
    return {"name": "civil" if ref is None else "instant", "key": "axisMs", "offsetMin": ref}
