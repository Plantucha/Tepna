# tepna-capture — heap_series.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""The heap probe's rows, read back as a SERIES to set beside the memory journal.

Row `2026-09-25-heap-growth-is-json-retention-not-a-buffer-leak`. The stall was blamed on `RssAnon`
climbing 128 → 245 MB at ~21 MB/h, and the probe answers with `traced_bytes`, which is tracemalloc's
own accounting of what it instrumented. Those are TWO POPULATIONS. The writer already puts both in one
row — `heap_report_row` carries `rss_kb` beside `traced_bytes` — and until this module nothing read
`heap-probe.json` at all, so the two reached no common axis and neither figure was evidence about the
other.

THE AXIS IS `tMs` ON THE CAPTURE CLOCK, floating wall-clock ms, and `axis` names it. On most nights it
is the clock of the journal too, and a reader can draw the probe's sparse points against the journal's
dense ones. In a session that crosses a change of the zone the two differ, because `capture._now()`
absorbs the change and the journal does not. The probe stamps each row with a naive local ISO, so
`offsetMin` is `None` by Clock Contract §2 rule 3, and `journal_line` owns the encoding for both series.

§∅ — THE ABSENCES THIS MODULE REFUSES TO ROUND OFF:
  · an absent or unreadable probe file gives `points: None` and a named `reason`, never `[]`: an empty
    list says the probe ran and recorded nothing, which is the opposite finding;
  · the probe is opt-in on the box and last ran 2026-09-25, so `file.ageHours` travels with every read
    and a stale file can never be drawn as tonight;
  · a rate needs an interval that streamed, and the flag of the SECOND row is the one that says so.
    The probe watches capture while it waits and takes the snapshot afterwards, so each row's
    `covered_capture` describes the interval that ENDS at that row. The flag of the first row is about
    the interval before the pair. An interval with the flag false produces an empty diff for the same
    reason a leak-free interval does, so such a pair is `NOT_APPLICABLE` with its figures `None` —
    never a flat 21 MB/h presented as a measurement;
  · the flag of the second row covers only the part after the row written directly before it. Two
    points that are not neighbours in the file, because a row between them carried no readable stamp
    or because the stamps do not follow the order of writing, have a part nobody vouched for. Such a
    pair is `NOT_APPLICABLE` with its own reason;
  · a run that stopped itself before its first row still ran. Its `stopped.at` gives the age then, and
    `file.ageFrom` says which stamp the age came from;
  · a figure the row carried as `null` stays `None` through the rate, and the pair names it in
    `absent`, because a growth of `None` and a growth of 0 are different answers."""

from __future__ import annotations

import datetime as _dt
import json
import os
import pathlib

import journal_line

#: The probe's own filename. `capture.HEAP_PROBE_NAME` is the writer's copy and a test pins the two
#: together, because a reader looking at the wrong name reports an absent file rather than a defect.
PROBE_NAME = "heap-probe.json"

#: The `/proc/self/status` keys the writer samples, in its order. Pinned to `capture._RSS_KEYS` by the
#: same test, for the same reason.
RSS_KEYS = ("VmRSS", "RssAnon", "RssFile", "VmSwap")

#: The shape of each published figure, said with the series so a reader never infers it (`mem_series`
#: publishes the same decision). `traced_peak_bytes` is a running maximum since tracemalloc started, so
#: it is neither a level that can fall nor a per-process total.
SHAPES = {
    "traced_bytes": "level",
    "traced_peak_bytes": "high-water-per-run",
    "gc_tracked_objects": "level",
    "rss_kb": "level",
}

SCHEMA = "tepna.heap-series/1"

#: The probe stamps with `capture._now()`, the capture axis. That clock absorbs a change of the zone,
#: so it can stand off the civil journal stamps in such a night, and no row says by how much.
AXIS = {"name": "capture", "key": "tMs", "offsetMin": None}
_HOUR_MS = 3600000.0


def probe_path(root: str) -> str:
    """Where the probe writes under a capture root — the one place this path is spelled for a reader."""
    return os.path.join(root, "captures", PROBE_NAME)


def _int(v) -> int | None:
    """A figure the row carried as an integer, else `None`. `True` is not a byte count."""
    return v if isinstance(v, int) and not isinstance(v, bool) else None


def probe_point(row) -> dict | None:
    """PURE: one probe row → one point on `tMs`, or `None` when the row carries no readable stamp.

    A row whose stamp this cannot read is dropped and COUNTED by `series`, never placed at the time of
    the read: a point at the wrong instant is worse than a point that is missing, because it reads as
    evidence about an interval nobody measured."""
    if not isinstance(row, dict):
        return None
    # No `""` default: an absent key already reaches `stamp_iso` as the unreadable `"None"`, and the
    # two spellings of the same drop are one mutant nothing can tell apart.
    head = journal_line.stamp_iso(str(row.get("at")))
    if head is None:
        return None
    rss = row.get("rss_kb")
    covered = row.get("covered_capture")
    return {
        "tMs": head["tMs"],
        "offsetMin": head["offsetMin"],
        "traced_bytes": _int(row.get("traced_bytes")),
        "traced_peak_bytes": _int(row.get("traced_peak_bytes")),
        "gc_tracked_objects": _int(row.get("gc_tracked_objects")),
        "rss_kb": {k: _int(rss.get(k)) for k in RSS_KEYS} if isinstance(rss, dict) else None,
        # The row's own licence to be read as a measurement. Absent rather than false when the row
        # never said: an older row that predates the field did not declare an uncovered interval.
        "covered_capture": covered if isinstance(covered, bool) else None,
        "status": row.get("status") if isinstance(row.get("status"), str) else None,
        "reason": row.get("reason") if isinstance(row.get("reason"), str) else None,
    }


def _per_hour(a: int | None, b: int | None, span_ms: int) -> float | None:
    """The rate between two figures, or `None` when either end was never measured (§∅)."""
    if a is None or b is None:
        return None
    return round((b - a) * _HOUR_MS / span_ms, 3)


def _rss_anon(p: dict) -> int | None:
    return p["rss_kb"]["RssAnon"] if p["rss_kb"] else None


def rates(points: list[dict]) -> list[dict]:
    """Adjacent pairs → the two growth rates over ONE interval, which is what the row asked for.

    `points` are the points `series` builds: each carries `row`, its place in the file. A pair with
    a positive span reads it, to know that no other row was written between its two ends.

    Both figures are read over the SAME span, so `traced_bytes_per_hour` and `rss_anon_kb_per_hour` are
    finally comparable: tracemalloc's 9.2 MiB/h and the journal's 21 MB/h were never measured over one
    interval, so neither was evidence about the other."""
    out: list[dict] = []
    for a, b in zip(points, points[1:]):
        span = b["tMs"] - a["tMs"]
        pair: dict = {"fromTMs": a["tMs"], "toTMs": b["tMs"], "spanMs": span}
        if span <= 0:
            pair |= {"traced_bytes_per_hour": None, "rss_anon_kb_per_hour": None, "status": "NOT_APPLICABLE"}
            pair["reason"] = (
                "two rows at the same stamp or out of order — a rate over a zero or negative span is not a rate"
            )
        elif b["row"] - a["row"] != 1:
            pair |= {"traced_bytes_per_hour": None, "rss_anon_kb_per_hour": None, "status": "NOT_APPLICABLE"}
            pair["reason"] = (
                "the two rows are not neighbours in the file — a row between them carried no readable "
                "stamp, or the stamps do not follow the order of writing — and the flag of the later row "
                "covers only the part after the row written directly before it"
            )
        elif b["covered_capture"] is not True:
            # The flag of `b` alone: the writer waits, watching capture, and THEN takes the snapshot, so
            # a row's flag describes the interval that ends at it. The flag of `a` is about the interval
            # before this pair.
            pair |= {"traced_bytes_per_hour": None, "rss_anon_kb_per_hour": None, "status": "NOT_APPLICABLE"}
            pair["reason"] = (
                "an interval that did not stream, or did not say — an empty diff here is the absence of "
                "capture, not the absence of growth"
            )
        else:
            pair |= {
                "traced_bytes_per_hour": _per_hour(a["traced_bytes"], b["traced_bytes"], span),
                "rss_anon_kb_per_hour": _per_hour(_rss_anon(a), _rss_anon(b), span),
                "status": "OK",
                "reason": None,
            }
        pair["absent"] = [k for k in ("traced_bytes_per_hour", "rss_anon_kb_per_hour") if pair[k] is None]
        out.append(pair)
    return out


def series(doc) -> dict:
    """The probe document → points in time order, plus the rates over its own intervals."""
    rows = doc.get("rows") if isinstance(doc, dict) else None
    if not isinstance(rows, list):
        return {
            "schema": SCHEMA,
            "shapes": SHAPES,
            "axis": AXIS,
            "points": None,
            "rates": None,
            "rowsUnreadable": None,
            "stopped": None,
            "snapshotsPlanned": None,
            "reason": "the probe file carries no `rows` list, so nothing was read — which is not an empty series",
        }
    # `row` is the place in the file. A row this could not stamp leaves a hole in the sequence, and
    # `rates` reads the hole: a pair across it has a part that no flag covers.
    points = [p | {"row": i} for i, p in enumerate(probe_point(r) for r in rows) if p is not None]
    points.sort(key=lambda p: p["tMs"])
    return {
        "schema": SCHEMA,
        "shapes": SHAPES,
        "axis": AXIS,
        "points": points,
        "rates": rates(points),
        "rowsUnreadable": len(rows) - len(points),
        # The probe's own reason to end early. None says only that it did not stop ITSELF: compare `rows`
        # with `snapshotsPlanned` to tell a full run from one that is open or that a daemon stop cut
        # short. Both are None in a file older than the fields.
        "stopped": doc.get("stopped"),
        "snapshotsPlanned": doc.get("snapshots_planned"),
        "reason": None,
    }


def _read(path: str) -> bytes:
    """BYTES, not text, so the encoding is not a parameter here.

    `json.loads` decodes UTF-8 per RFC 8259 whatever the box locale says. `open(path,
    encoding="utf-8")` was the obvious spelling and `mmeta.read_exit_codes` records why it is the wrong
    one: `encoding=None` reads the HOST LOCALE's encoding, which on this box is UTF-8, so no in-process
    test can tell the two apart — while under C/POSIX it is ASCII, and the first non-ASCII byte then
    raises where a UTF-8 read succeeds. Reading bytes deletes the parameter and the locale together."""
    return pathlib.Path(path).read_bytes()


def _no_series(file: dict) -> dict:
    """A read that produced no series — the file block says which absence it was (§∅)."""
    return {
        "schema": SCHEMA,
        "shapes": SHAPES,
        "axis": AXIS,
        "points": None,
        "rates": None,
        "rowsUnreadable": None,
        "stopped": None,
        "snapshotsPlanned": None,
        "reason": file["reason"],
        "file": file | {"lastRunTMs": None, "ageHours": None, "ageFrom": None},
    }


def _stopped_ms(stopped) -> int | None:
    """The stamp of the probe's own stop record, or `None` when it carries none this can read."""
    if not isinstance(stopped, dict):
        return None
    head = journal_line.stamp_iso(str(stopped.get("at")))
    return None if head is None else head["tMs"]


def read_heap_series(path: str, now: _dt.datetime | None = None, read=None) -> dict:
    """The probe file as a series, with the file's own state and age beside it.

    Never `None` and never raises: a reader has to be able to tell an absent probe from a probe that
    ran and found nothing, and both from a file that could not be parsed. `file.state` is `read`,
    `absent` or `unreadable`, and only `read` carries points."""
    # Resolved at call time rather than bound as a default, for `mem_series`' reason: a default binds at
    # import, so a test cannot swap it without patching `__defaults__`, which mutmut's trampoline never
    # reads.
    if read is None:
        read = _read
    file: dict = {"state": "read", "path": path, "reason": None}
    try:
        raw = read(path)
    except FileNotFoundError:
        return _no_series(
            file
            | {
                "state": "absent",
                "reason": "no probe file at this path — the probe is opt-in on the box and may never have run",
            }
        )
    except OSError as e:
        return _no_series(
            file | {"state": "unreadable", "reason": f"the probe file could not be read ({type(e).__name__})"}
        )
    try:
        doc = json.loads(raw)
    except ValueError as e:
        return _no_series(file | {"state": "unreadable", "reason": f"the probe file is not JSON ({type(e).__name__})"})
    out = series(doc)
    # A run that halted before its first row has no point, and it still ran: its stop record is then
    # the newest stamp in the file. `ageFrom` names the source, because a stop is not a snapshot.
    source: str | None
    if out["points"]:
        last, source = out["points"][-1]["tMs"], "rows"
    else:
        last = _stopped_ms(out["stopped"])
        source = None if last is None else "stopped"
    # The age is half the reason this read exists: the probe last ran 2026-09-25, and a series drawn
    # with no age beside it reads as tonight's heap.
    ref_ms = journal_line.floating_ms(now or _dt.datetime.now())
    age = None if last is None else round((ref_ms - last) / _HOUR_MS, 2)
    return {**out, "file": file | {"lastRunTMs": last, "ageHours": age, "ageFrom": source}}
