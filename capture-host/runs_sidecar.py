# tepna-capture — runs_sidecar.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# Does a RUNS sidecar account for its stream? One rule for the night check and for every exporter, so
# "examined, and nothing found" never reads the same as "never examined" (CLAUDE.md §∅).
from __future__ import annotations

import os
import re
from fractions import Fraction

#: `_RunSidecar.close` writes this line once per writer, last. A resumed file holds one per episode.
_CLOSE = re.compile(rb"^# runs=\d+ errors=(\d+) examined=(\d+) channels=(\d+)$")
#: The packet-counter sidecar of a Muse raw file closes on this line (`writers._CounterGapSidecar`).
_COUNTER_CLOSE = re.compile(rb"^# final rule=counter-gap examined=(\d+) rows=\d+ unexamined=(\d+) errors=(\d+)$")


def closes(path: str) -> list[tuple[int, int, int]]:
    """Every close line of a RUNS sidecar as `(errors, examined, channels)`; empty when it has none."""
    with open(path, "rb") as fh:  # bytes: a damaged row must not stop the read, and the line is ASCII
        found = [_CLOSE.match(line) for line in fh]
    return [(int(m[1]), int(m[2]), int(m[3])) for m in found if m]


def fault(path: str, rows: int | None) -> str | None:
    """Why this sidecar does not account for a stream of `rows` data rows, or None when it does.

      · `absent`         — there is no sidecar, so nothing says that the stream was examined;
      · `no-close-line`  — a killed writer leaves the header and loses the spans in its buffer;
      · `errors=E examined=N of M` — each error is a span row that never landed. `examined`, summed
        over the episodes, must equal rows x channels: a file whose first episode was killed and then
        resumed carries a close line, and only the count shows the episode that has none. M reads
        `unknown` when `rows` is None: the rows of the stream could not be counted.

    Each episode states its own channel count, so the rows it accounts for are its own `examined / channels`.
    Where two episodes differ in that count, no one product is the count owed, and the fault is stated in
    rows: `errors=E rows=R of N`. An episode that was fed nothing reports 0 channels and accounts for no row.

    Measured on the mirror, nights 2026-11-20 to 2026-12-22: 354 stream/sidecar pairs of the streams the
    night check reads, 0 without a close line and 0 where the counts differ."""
    if not os.path.exists(path):
        return "absent"
    found = closes(path)
    if not found:
        return "no-close-line"
    errors, examined = sum(c[0] for c in found), sum(c[1] for c in found)
    seen = sum(Fraction(c[1], c[2] or 1) for c in found)
    if not errors and seen == rows:
        return None
    counts = {c[2] for c in found if c[2]} or {1}
    if len(counts) > 1:
        return f"errors={errors} rows={seen} of {'unknown' if rows is None else rows}"
    owed = None if rows is None else rows * max(counts)
    return f"errors={errors} examined={examined} of {'unknown' if owed is None else owed}"


def counter_fault(path: str, rows: int) -> str | None:
    """`fault` for the packet-counter sidecar of a raw file of `rows` packets, in the same words. That form
    counts packets, and the first packet of an episode has no packet before it: it is `unexamined`, and it
    is accounted for. Held on the archived raw files."""
    if not os.path.exists(path):
        return "absent"
    with open(path, "rb") as fh:
        found = [m for line in fh if (m := _COUNTER_CLOSE.match(line))]
    if not found:
        return "no-close-line"
    seen, errors = sum(int(m[1]) + int(m[2]) for m in found), sum(int(m[3]) for m in found)
    return None if not errors and seen == rows else f"errors={errors} examined={seen} of {rows}"
