# tepna-capture — probe_night.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""probe_night — a night the box spent PROBING is DECLARED, never inferred.

SOLID-NIGHT-COWEAR-AND-PROBE-2026-10-13-BRIEF §2. Two declarations, either one enough, and the verdict
names which one spoke:

  · the JOURNAL — the heap probe TRACED inside the band of the night (`capture.py heap_probe`). A trace
    starts at the line `heap probe: tracing` and ends at `heap probe: finished` or `heap probe: STOPPED`.
    The line `heap probe: ARMED` alone declares nothing: the daemon writes it at its start, hours before
    the trace or without one. The heap probe injects event-loop stalls of 1-12 s on purpose
    (measured 2026-09-25: 25 stalls, 58 of the 64 H10 host gaps over 1 s inside the traced window,
    `capture.py:12033`), so a night it traced cannot be judged solid or not solid. The judge keeps no
    journal of its own, so `loss_audit` — which already reads the journal once for the night — writes
    the records beside the night and this module reads them (the same route as `clock_events`).
  · the MONITOR TOGGLE — `PROBE-NIGHT.json` in the night folder, written through the capture-host API
    by a button on `monitor.html`.

🔴 NOTHING HERE INFERS A PROBE FROM THE DATA (owner, 2026-10-12: stop inferring a cause from a shape).
A night with probe-shaped gaps and no declaration fails exactly as it does today.

⚠️ TURNING THE TOGGLE OFF REWRITES THE MARKER, IT NEVER DELETES IT. A declaration and its withdrawal are
both operator statements about the night, and §∅ keeps correction beside the captured bytes, dated and
attributed — a deleted marker would leave the night reading as though nobody had ever said anything.
"""

from __future__ import annotations

import datetime as _dt
import json
import os
import pathlib
import re
from typing import Any, Iterable

import nightqc as _nqc

MARKER_NAME = "PROBE-NIGHT.json"
#: The journal line `heap_probe` writes once the request is consumed and the probe will trace.
ARMED_NEEDLE = "heap probe: ARMED"
#: Every line of the heap probe carries this text. `loss_audit.read_probe_armed` selects on it.
PROBE_NEEDLE = "heap probe: "
#: The line that starts a trace. The bracket keeps out `heap probe: capture is live — tracing starts in`.
TRACE_NEEDLE = "heap probe: tracing ("
#: The lines that end a trace, each with the word a span carries for it.
END_NEEDLES = {"heap probe: finished": "finished", "heap probe: STOPPED": "stopped"}
#: `heap_probe` writes exactly one of these at each daemon start. A daemon that stops during a trace writes
#: no end line, so the next of these is the end that the journal can show.
#: A line that only a running trace writes. With no `tracing` line before it, the trace is older than the window.
SNAPSHOT_NEEDLE = "heap probe: snapshot "
START_NEEDLES = ("heap probe: OFF", "heap probe: not requested", ARMED_NEEDLE)
DAEMON_START = "daemon start"
TRACE, SNAPSHOT = "trace", "snapshot"
#: The kind of each line that `trace_spans` reads.
EDGES = {
    **END_NEEDLES,
    **dict.fromkeys(START_NEEDLES, DAEMON_START),
    TRACE_NEEDLE: TRACE,
    SNAPSHOT_NEEDLE: SNAPSHOT,
}
#: As the first edge of a window, each of these belongs to a trace that started before it.
LATE_EDGES = frozenset((*END_NEEDLES.values(), SNAPSHOT))
BY_MONITOR = "monitor"
SOURCE_JOURNAL = "journal"
SOURCE_MARKER = "monitor"
#: How many superseded toggle statements the marker keeps. An evening of on/off presses is a handful.
HISTORY_KEEP = 32
#: Every reason of a declaration starts with this, and `solid_night.declaration_moved` reads it back.
REASON_PREFIX = "probe night: "
UNNAMED = f"{REASON_PREFIX}declared, and the declaration carries no time"
#: How much of a marker that does not parse goes into the history. A marker is a few hundred characters.
UNREAD_KEEP = 4096


def now_iso() -> str:
    """The stamp a declaration carries — LOCAL civil time to the second, the clock every night folder,
    journal line and audit row on this box is written in (Clock Contract §1: a floating wall-clock
    stamp, never an instant with a zone bolted on)."""
    return _dt.datetime.now().isoformat(timespec="seconds")


def read_marker(night_dir: str) -> dict | None:
    """The night's toggle marker, or `None` when there is none to read.

    `None` covers absent, unreadable and not-an-object alike — all three mean the operator has said
    nothing about this night, which is a different fact from `on: false` (said, then withdrawn)."""
    # ⚠️ READ THE BYTES, AND READ THEM THROUGH A CALL WITH NO ARGUMENT TO DROP. `open(...,
    # encoding="utf-8")` gave the diff-scoped gate two survivors no assertion can reach: `encoding=None`
    # and a dropped kwarg both fall back to the locale encoding, which IS utf-8 on this box and in CI.
    # `open(path, "rb")` then left a third — a dropped MODE reads the same file in text mode, and
    # `json.loads` takes a str as happily as it takes bytes. `Path.read_bytes()` takes no argument at
    # all, so the mutant has nothing to remove, and `json.loads` over bytes is utf-8 by RFC 8259.
    try:
        obj = json.loads(pathlib.Path(night_dir, MARKER_NAME).read_bytes())
    except (OSError, ValueError):
        return None
    return obj if isinstance(obj, dict) else None


def write_marker(night_dir: str, *, on: bool, at: str, by: str = BY_MONITOR) -> dict:
    """Write the night's probe flag and return it. The previous statement moves into `history`.

    `os.replace` on a temporary file, so a reader never sees half a marker — and the history is why the
    replace is not lossy: every statement this file has carried is still in it.

    A marker that is present and does not read must not lose its history here. When the file does not OPEN,
    the `OSError` goes to the caller and nothing is written. When its text is not a marker, that text goes
    into the history with `on: None`: what it said is unknown (§∅), and a person can still read it."""
    path = os.path.join(night_dir, MARKER_NAME)
    hist: list[dict] = []
    prev: Any = None
    try:
        raw = pathlib.Path(path).read_bytes()
    except FileNotFoundError:
        raw = None
    if raw is not None:
        try:
            prev = json.loads(raw)
        except ValueError:
            pass  # not JSON: `prev` stays None, and the lines below keep its text in the history
        if not isinstance(prev, dict):
            prev = None
            hist.append({"on": None, "at": None, "by": None, "unread": raw.decode("utf-8", "replace")[:UNREAD_KEEP]})
    if prev is not None:
        kept = prev.get("history")
        hist = [h for h in kept if isinstance(h, dict)] if isinstance(kept, list) else []
        hist.append({"on": prev.get("on") is True, "at": prev.get("at"), "by": prev.get("by")})
    obj = {"on": bool(on), "at": at, "by": str(by), "history": hist[-HISTORY_KEEP:]}
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(obj, fh, indent=2)
        fh.write("\n")
    os.replace(tmp, path)
    return obj


def armed_records(audit: dict | None) -> list[dict] | None:
    """The night's `heap probe: ARMED` records from the loss audit, or `None` when nobody read them.

    🔴 `None` AND `[]` SAY DIFFERENT THINGS and the difference decides a night: `[]` is "the journal was
    read and no probe armed", which lets the ordinary judge run; `None` is "nothing read the journal",
    which licenses no claim either way (§∅). An audit written before this record existed also reads
    `None` — it did not look."""
    if not isinstance(audit, dict):
        return None
    recs = audit.get("probe_armed")
    if not isinstance(recs, list):
        return None
    return [r for r in recs if isinstance(r, dict)]


def _edge(line: str) -> str | None:
    """What this line shows of a trace: its start, a snapshot, or what ended it. `None` for any other line."""
    return next((kind for needle, kind in EDGES.items() if needle in line), None)


def trace_spans(lines: Iterable[tuple[_dt.datetime, str]]) -> list[dict]:
    """`[{from, to, end}]`: the traces that the probe's journal lines show. PURE.

    `from` is `None` when a snapshot or an end comes before every other edge in the window: the trace
    started before the window. `to` and `end` are `None` when no line ends the trace: the end is unknown
    (§∅), and the journal does not show that the trace ended.

    `finished` follows `STOPPED` in the same trace, so an end line ends a trace only when one is open."""
    edges = [(at.isoformat(timespec="seconds"), kind) for at, line in lines if (kind := _edge(line)) is not None]
    # An end or a snapshot as the first edge shows a trace that started before the window.
    late = bool(edges) and edges[0][1] in LATE_EDGES
    spans: list[dict] = [{"from": None, "to": None, "end": None}] if late else []
    for stamp, kind in edges:
        if kind == TRACE:
            spans.append({"from": stamp, "to": None, "end": None})
        elif kind != SNAPSHOT and spans and spans[-1]["end"] is None:
            spans[-1].update(to=stamp, end=kind)
    return spans


def span_records(audit: dict | None) -> list[dict] | None:
    """The night's trace spans from the loss audit, or `None` when the audit holds none to read.

    `None` covers an unread journal and an audit from before this record. `[]` is "read, and no trace"."""
    recs = audit.get("probe_spans") if isinstance(audit, dict) else None
    return [r for r in recs if isinstance(r, dict)] if isinstance(recs, list) else None


def night_band(night_dir: str) -> tuple | None:
    """The `[begin, end)` band of the night that this folder names, in floating seconds, or `None`."""
    name = os.path.basename(night_dir.rstrip("/"))
    if not re.fullmatch("[0-9]{4}-[0-9]{2}-[0-9]{2}", name):
        return None
    evening = _nqc.floating_stamp_s(name.replace("-", "") + "230000")
    return None if evening is None else _nqc.night_band(evening)


def _floating(stamp: Any) -> float | None:
    """An ISO stamp of a span as floating seconds, or `None` for a stamp that is absent or does not parse."""
    try:
        return _nqc.floating_stamp_s(_dt.datetime.fromisoformat(stamp).strftime("%Y%m%d%H%M%S"))
    except (TypeError, ValueError):
        return None


def meets(span: dict, band: tuple) -> bool:
    """Did this trace run at any time inside the band? An unknown edge does not limit the trace."""
    since, until = _floating(span.get("from")), _floating(span.get("to"))
    return (since is None or since < band[1]) and (until is None or until > band[0])


def journal_declaration(night_dir: str, audit: dict | None) -> dict | bool | None:
    """The journal's half: a declaration, `False` (read, and no trace in the band), or `None` (not read).

    An audit from before `probe_spans` holds the ARMED lines only. It keeps its old reading until the next
    audit of the night, because it cannot show whether a trace ran in the band."""
    spans = span_records(audit)
    if spans is None:
        recs = armed_records(audit)
        if not recs:
            return None if recs is None else False
        at = str(recs[0].get("at") or "") or None
        reason = f"{REASON_PREFIX}declared by journal heap-probe ARMED at {at}" if at else UNNAMED
        return {"on": True, "source": SOURCE_JOURNAL, "at": at, "reason": reason}
    band = night_band(night_dir)
    if band is None:
        return None  # no date, so no band to compare with
    hit = next((s for s in spans if meets(s, band)), None)
    if hit is None:
        return False
    since, until = hit.get("from"), hit.get("to")
    reason = (
        f"{REASON_PREFIX}declared by journal heap-probe trace from {since or 'an unknown start'}"
        f" to {until or 'an unknown end'}"
    )
    return {"on": True, "source": SOURCE_JOURNAL, "at": since, "reason": reason}


def declaration(night_dir: str, audit: dict | None = None) -> dict | None:
    """`{on, source, at, reason}` when this night is a DECLARED probe night, else `None`.

    The journal is read first because it is a fact about the run rather than a statement about the
    night: a toggle turned off cannot un-arm a probe that traced. A toggle turned off with no journal
    declaration leaves the ordinary judge in force, which is exactly what `None` says here."""
    journal = journal_declaration(night_dir, audit)
    if isinstance(journal, dict):
        return journal
    marker = read_marker(night_dir)
    if marker is not None and marker.get("on") is True:
        at = str(marker.get("at") or "") or None
        return {
            "on": True,
            "source": SOURCE_MARKER,
            "at": at,
            "reason": f"{REASON_PREFIX}declared by monitor toggle at {at}" if at else UNNAMED,
        }
    return None


def state(night_dir: str, audit: dict | None = None) -> dict:
    """Every field the monitor chip paints, for one night.

    `marker_on` is `None` until a toggle has been pressed for this night, and `journal_armed` is `None`
    until an audit has read the journal — neither absence is a `false`. `journal_armed` is `True` when the
    journal declares the night, so a probe that armed and did not trace in the band reads `False`."""
    marker = read_marker(night_dir)
    journal = journal_declaration(night_dir, audit)
    decl = declaration(night_dir, audit)
    at = (
        decl["at"] if decl is not None else (str(marker.get("at")) if marker is not None and marker.get("at") else None)
    )
    return {
        "night": os.path.basename(night_dir.rstrip("/")) or None,
        "on": decl is not None,
        "source": decl["source"] if decl is not None else None,
        "at": at,
        "reason": decl["reason"] if decl is not None else None,
        "marker_on": marker.get("on") is True if marker is not None else None,
        "journal_armed": None if journal is None else bool(journal),
    }
