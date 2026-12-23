# tepna-capture — capture_axis.py
# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
#
# Two clocks in one night: the stamps of the capture files, and the stamps of the journal.
#
# `capture._now()` does not follow a clock change while a recording is open. It ABSORBS the change, so the
# rows stay in order: civil time is the stamp plus `capture_absorbed_sec`. The journal follows civil time.
# So after a clock change in a session, a journal line and the gap it explains are one hour apart, and the
# first file after a restart is one hour away from the last file before it.
#
# The host-clock log states the size of the shift, and the first capture stamp that it applies to. This
# module reads that log and puts each journal line, and each file boundary, on the capture axis. A night
# with no absorbed shift gives no span, and then nothing here changes a value.
#
# WHAT IT DOES NOT SOLVE. After a fall-back and a restart, a new file can start on a civil stamp that is
# earlier than the start of an old file. Only a boundary between two files is corrected, not their order.
# For the same reason, a journal line of the old process and one of the new process can get the same stamp.
# A clock log that cannot be read can end its span early, and the boundary after it can then be one shift
# away from the true value.
"""Put civil stamps on the axis of the capture files, for a night that absorbed a clock change."""

import datetime as _dt
import re
from typing import NamedTuple

#: The host-clock log gets one row in each poll (`time.provenance_poll_sec`, 120 s by default). The shift
#: can stay in force for one poll after the last row that states it.
POLL_S = 120.0

#: A smaller shift is a corrected clock step, and then the zone offset of the journal does not change.
ZONE_STEP_S = 900.0

#: The daemon starts again. The new process stamps civil time, so the shift ends at this line.
START_NEEDLE = "Starting tepna-capture"

_LINE = re.compile(r"(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)([+-]\d\d:?\d\d)")
_ACCESS = re.compile(r"\[(\d\d)/([A-Z][a-z]{2})/(\d{4}):(\d\d):(\d\d):(\d\d) ")
#: By name, because `%b` follows the locale of the process and the access log does not.
_MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")


class Span(NamedTuple):
    """One absorbed shift. `since` and `last` are capture stamps; civil time is a stamp plus `shift`.

    Spans with one `run` are on one capture axis: the shift changed its size and did not return to zero."""

    since: _dt.datetime
    last: _dt.datetime
    shift: _dt.timedelta
    run: int = 0

    @property
    def until(self) -> _dt.datetime:
        return self.last + _dt.timedelta(seconds=POLL_S)


def _stamp(text: str) -> _dt.datetime | None:
    try:
        at = _dt.datetime.fromisoformat(text)
    except ValueError:
        return None
    return at if at.tzinfo is None else None


def _shift(text: str) -> _dt.timedelta | None:
    """The absorbed shift, or None for a cell that states none. Zero is the steady state, not a shift."""
    try:
        s = float(text)
    except ValueError:
        return None
    return _dt.timedelta(seconds=s) if s and abs(s) < 86400 else None


def _is_zero(text: str) -> bool:
    """True for a cell that states the steady state. An empty or unreadable cell states nothing."""
    try:
        return float(text) == 0
    except ValueError:
        return False


def spans(texts) -> list[Span]:
    """The absorbed shifts that the host-clock logs state, in time order. PURE.

    A row with no first affected stamp is from a daemon that did not write one. It gives no span, because
    nothing then says where the shift starts.

    A row that states zero ends a run. A new process starts at zero, and so does an axis that went back to
    civil time. A log of the next date that starts with a shift continues the run of the log before it.
    So does a log whose first row is absent or not readable: it proves no new process, and `next_first`
    then leaves a stamp in its spans as it is.

    Limit: two opposite steps in one open recording can add up to exactly zero. That row also ends the run,
    although the axis did not move. No such log is known.

    Limit: the run numbers follow the order of `texts`, and the caller sorts by file name. A name holds the
    capture stamp, so a restart in the repeated hour can put the new log before the old one."""
    found: dict[tuple[_dt.datetime, _dt.timedelta], _dt.datetime] = {}
    run_of: dict[tuple[_dt.datetime, _dt.timedelta], int] = {}
    run = 0
    for text in texts:
        head: list[str] = []
        for line in text.split("\n"):
            parts = line.split(";")
            if parts[0] == "Phone timestamp":
                head = parts
                continue
            row = dict(zip(head, parts))
            at = _stamp(row.get("Phone timestamp", ""))
            since = _stamp(row.get("capture_absorbed_since", ""))
            shift = _shift(row.get("capture_absorbed_sec", ""))
            if _is_zero(row.get("capture_absorbed_sec", "")) and run in run_of.values():
                run += 1  # the zeros before the first span of a run add nothing
            if at is None or since is None or shift is None:
                continue
            key = (since, shift)
            found[key] = max(at, found.get(key, at))
            run_of.setdefault(key, run)
    return sorted(Span(key[0], last, key[1], run_of[key]) for key, last in found.items())


def journal_text(text: str, absorbed: list[Span]) -> str:
    """`journalctl -o short-iso` output with each line of an absorbed span on the capture axis. PURE.

    After a fall-back, 01:30 occurs two times. The zone offset on the line tells which one it is: a line
    with the first offset of the journal is before the change."""
    lines = text.split("\n")
    marks = [_LINE.match(ln) for ln in lines]
    offsets = [m.group(2) for m in marks if m]
    changed = len(set(offsets)) > 1
    left = list(absorbed)
    out = []
    for ln, m in zip(lines, marks):
        if m is None:
            out.append(ln)
            continue
        civil = _dt.datetime.fromisoformat(m.group(1))
        for sp in left:
            at = civil - sp.shift
            before = changed and m.group(2) == offsets[0] and abs(sp.shift.total_seconds()) >= ZONE_STEP_S
            if before or not sp.since.replace(microsecond=0) <= at <= sp.until:
                continue
            if START_NEEDLE in ln and at > sp.last:
                left.remove(sp)  # this line is the last one on the old axis
            ln = at.isoformat(timespec="seconds") + _on_axis(ln[len(m.group(1)) :], sp.shift)
            break
        out.append(ln)
    return "\n".join(out)


def _on_axis(rest: str, shift: _dt.timedelta) -> str:
    """The rest of a line, with the request start of an access-log line moved by the same shift."""

    def moved(m: re.Match) -> str:
        day, month, year, hh, mm, ss = m.groups()
        if month not in _MONTHS:
            return m.group(0)
        at = _dt.datetime(int(year), _MONTHS.index(month) + 1, int(day), int(hh), int(mm), int(ss)) - shift
        return f"[{at.day:02d}/{_MONTHS[at.month - 1]}/{at.year}:{at:%H:%M:%S} "

    return _ACCESS.sub(moved, rest)


def journal_runner(absorbed: list[Span], run):
    """`run` for a journal reader: the same call, and its output on the capture axis."""

    def on_axis(*args, **kw):
        r = run(*args, **kw)
        r.stdout = journal_text(r.stdout or "", absorbed)
        return r

    return on_axis


def next_first(last: _dt.datetime | None, first: _dt.datetime | None, absorbed: list[Span]):
    """The first stamp of the next file, on the axis of the file before it. PURE.

    `last` is in an absorbed span. A second clock step in one process ends one span and starts the next,
    and the axis does not move. So a `first` in a span of the same run stays as it is, and the end of the
    span of `last` says nothing alone.

    A `first` before `last` is on a different axis, because the rows of one device do not go back. So is a
    `first` that no span of the same run holds. Its own shift takes it to civil time, and that shift is zero
    outside each span. Then the shift of `last` takes it to the axis of the file before it.

    Where two spans hold a stamp, the later one applies. After a fall-back and a restart, the old run and
    the new one can both hold `first`. The two readings are possible there, and `first` stays as it is.
    They can also both hold `last`. A `first` that goes back shows that `last` is in the older run. With a
    `first` that does not go back, the stamps cannot tell, and the later span applies."""
    if last is None or first is None:
        return first
    held = [sp for sp in absorbed if sp.since <= last <= sp.until]
    if not held:
        return first
    back = first < last
    if back:  # a new process wrote `first`, so `last` is in the older run
        held = [sp for sp in held if sp.run == min(h.run for h in held)]
    there = [sp for sp in absorbed if sp.since <= first <= sp.until]
    if not back and any(sp.run == held[-1].run for sp in there):
        return first
    own = [sp.shift for sp in there if sp.run != held[-1].run]
    return first - held[-1].shift + (own[-1] if own else _dt.timedelta(0))
