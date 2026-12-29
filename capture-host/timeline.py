# tepna-capture — timeline.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# PER-STREAM CAPTURE TIMELINE + PER-DEVICE SIGNAL TRACE, for the monitor's cards.
#
# A green "connected" dot and a rolling 5 s waveform tell you about NOW. They cannot tell you that the
# ring spent 14 minutes off-link at 00:31, or that the H10 sat at -93 dBm for an hour before it dropped.
# That history exists on disk already — this module reads it and buckets it for display.
#
# TWO SOURCES, DELIBERATELY DIFFERENT, because they answer different questions:
#
#   capture files  -> WAS THIS STREAM WRITING? Each session file's start stamp is in its NAME and its
#                     row count gives its duration at the stream's rate, so a file covers
#                     [start, start + rows/fs] with no need to read a single row of content. That is a
#                     per-STREAM fact: the Verity's MAG can stall while its PPG keeps flowing.
#                     The time INSIDE that span is a second question, and `row_holes` answers it from the
#                     stamps of the rows: a file of one hour can hold no row for 40 minutes.
#   LINK sidecar   -> WHAT WAS THE RADIO DOING? connected/rssi sampled ~every 34 s. That is a per-DEVICE
#                     fact — every stream on one sensor shares one link — so the signal trace is drawn
#                     per device and repeated on each of its stream cards.
#
# ── THE STATES, AND WHY GREY IS NOT RED ────────────────────────────────────────────────────────────
# The point of the strip is to distinguish WHY there is no data, because those causes are not equally
# bad and painting them the same colour would be the same dishonesty as fabricating a sample:
#
#   captured  the stream was writing
#   degraded  writing, but below its expected rate — a weak link losing packets, not a clean gap
#   nosignal  this device was disconnected while others kept going — out of range, off, or on charge
#   wedged    the ADAPTER was down, so EVERY device stopped at once. A different fault with a
#             different fix, and the only one that is the box's own doing.
#   gap       the file was open and NO ROW CAME, and neither the link nor the adapter explains it.
#   idle      nothing was recording yet (before the first session) or it had ended. NOT a loss.
#
# `idle` vs `nosignal` is the distinction that matters most: a night that started at 22:30 has four
# hours of "no data" before it that are not gaps, and colouring them as loss would make every night
# look broken.
from __future__ import annotations

import calendar as _cal
import datetime as _dt
import os

import nightqc
import row_holes
import writers

import logging

log = logging.getLogger("tepna-capture")

# One bucket per ~2 minutes over an 8 h night gives ~240 columns — about one per pixel on a phone-width
# strip, so nothing is averaged away that the eye could have seen anyway.
DEFAULT_BUCKETS = 240

# Below this fraction of the expected row count a bucket that DID write is called `degraded` rather than
# `captured`. Deliberately generous: bucket edges clip real sessions, so a stricter bar would paint
# healthy capture amber at every session boundary.
DEGRADED_BELOW = 0.6

# Stamp parsing moved to writers.file_stamp (audit F5) — anchored, year-validated, one implementation.
# The filename's id field and a device's full identity (current id + corrected-away
# predecessors) live in writers, next to the capture_filename they invert.
_file_device_id = writers.file_device_id


# capture_filename writes `{vendor}_{model}_{device_id}_{stamp}_{TAG}.{ext}`. Vendor and model may
# themselves contain underscores ("O2Ring-S", and a model could be renamed to anything), so the id is
# not a fixed field index — but it is ALWAYS the token immediately before the 14-digit stamp.
def _merged(intervals: list[tuple[float, float]]) -> list[tuple[float, float]]:
    """The union of the intervals, sorted and disjoint. Two files of one stream can overlap, and each
    second they share is one second of the night — for the total and for each bucket."""
    out: list[tuple[float, float]] = []
    for s, e in sorted(intervals):
        if out and s <= out[-1][1]:
            out[-1] = (out[-1][0], max(out[-1][1], e))
        else:
            out.append((s, e))
    return out


def _extent_sec(f: dict, fs: float) -> float | None:
    """How long one file runs, or None when nothing states it. THE ONE RULE: a bar and the window that
    holds the bar must read the same extent, or the covered time runs past the window.

    A span of 0.0 is the span of one row. It states no length, so the next basis answers."""
    return f.get("span_sec") or f.get("host_span_sec") or (f["rows"] / fs if fs > 0 else None) or None


def covered_seconds(intervals: list[tuple[float, float]]) -> float:
    """Total wall time the intervals cover, counting OVERLAP ONCE.

    Summing raw lengths let coverage exceed 100 %. Sessions overlap whenever `rows / fs` over-states a
    session's duration, which happens as soon as the configured rate is below the rate the device
    actually ran at — and it also happens whenever two session files for one stream genuinely overlap.
    A '104.8 % captured' badge is not a number anyone can act on.
    """
    return sum(e - s for s, e in _merged(intervals))


def _stamp_ms(name: str) -> float | None:
    """Session start from the filename stamp → FLOATING seconds (§🔒 §1), or None.

    The stamp is `YYYYMMDDHHMMSS` written by writers.capture_filename from a naive local datetime, and it
    is read back as the components AS WRITTEN — `nightqc.floating_stamp_s` is the one conversion, and
    this delegates to it rather than keeping a second copy. It used `.timestamp()`, which resolves those
    components through the READER's zone; the module then differenced the result against file mtimes and
    against `merge_sessions` bounds, so the coverage window moved bodily with the viewer's zone. To reach
    an instant, add the writer's offset (`nightqc.recover_writer_offset`) — `build` does, once."""
    stamp = writers.file_stamp(name)
    if not stamp:
        return None
    # ⚠️ THE CLOCK CONTRACT'S `24:00:00` CLAUSE HAS NO PRODUCER ON THIS PATH — a documented
    # NON-divergence, traced 2026-08-28 rather than assumed. §2.7 requires that end-of-day `24:00:00`
    # be ACCEPTED and normalised to next-day 00:00, and explicitly forbids "a bare `h > 23` guard".
    # `strptime("%H")` IS that bare guard: `20260228240000` raises here. That would be a divergence if
    # anything could emit it — and nothing can. The stamp's SOLE producer is
    # `writers.capture_filename`, which formats `started.strftime("%Y%m%d%H%M%S")` from a `datetime`
    # whose hour is 0–23 by construction; `writers.file_stamp` is anchored to that filename layout and
    # requires a plausible year, so a vendor name cannot reach here either. Both consumers
    # (`timeline._stamp_ms`, `nightqc._session_of`) read only what that writer wrote.
    # If a NON-strftime producer is ever routed into this path, this clause becomes live and the
    # rejection becomes a real bug — that is the condition that retires this comment.
    return nightqc.floating_stamp_s(stamp)


#: The two sources a bar's start can come from, named so a reader sees which one placed it.
START_FIRST_ROW = "first-row"
START_FILENAME_STAMP = "filename-stamp"


def _start_of(f: dict) -> tuple[float | None, str]:
    """`(floating start seconds, source)` for one file — its first landed row when the sidecar states
    it, else the filename stamp, which is the SESSION's start and can sit hours before the stream's."""
    first = f.get("first_row_s")
    if first is not None:
        return first, START_FIRST_ROW
    return _stamp_ms(f["file"]), START_FILENAME_STAMP


def stream_intervals(
    files: list[dict], device_id, tag: str | tuple[str, ...], fs: float, offset_sec: float | None = 0.0
) -> list[tuple[float, float]]:
    """[(start_s, end_s)] this stream was writing, from session files alone.

    `_extent_sec` states the duration and its order — never the file's mtime, which for a killed or
    still-open session is when the last flush landed rather than where the data ends. `_placed` applies
    it and is shared with `unmeasurable_files`.

    Preferring the file's own clock is what makes an OLD night measurable (CAPTURE-HOST-DEEP-AUDIT §A4c):
    `fs` is the rate configured TODAY, and a rate that has been re-negotiated or corrected since the night
    was recorded over-states its duration — measured at 196.7 % coverage on the real 2026-07-16 H10 ACC
    and 134.6 % on the 2026-07-20 Verity ACC. The device wrote its own clock into the file; that number
    cannot go stale.

    `device_id` may be one id or several — a device that had its id corrected still owns the
    files written under the old one (writers.device_ids).

    ⚠️ `tag` MAY BE SEVERAL TAGS, AND THE SET IS `nightqc.stream_file_tags`'s, NEVER A SECOND COPY.
    One configured stream can legitimately be written under more than one file tag — `acc` arrives as
    `_ACC.` from the H10 and `_ACCRAW.` from the ring — and this module used to compare against
    `s.upper()` alone. Measured 2026-09-28: the ring's 10,137,042-byte `_ACCRAW.txt` matched nothing
    and its whole night was painted `idle`, which is the one state that looks like a FINDING rather
    than a miss. nightqc already owned the mapping and its reasoning (a UNION, because no device
    writes both — verified 38 `_ACCRAW.` against 2 `_ACC.` on 2026-09-05, disjoint by device); two
    copies of that rule is how the timeline and the QC would come to disagree about one night."""
    return sorted((t0, t0 + dur) for t0, dur in _placed(files, device_id, tag, fs, offset_sec) if dur)


def unmeasurable_files(files: list[dict], device_id, tag: str | tuple[str, ...], fs: float) -> int:
    """How many of this stream's files carry rows that `stream_intervals` could place no duration on.

    The difference between "captured nothing" and "cannot say" is not visible in the interval list:
    both come back empty. A caller reporting a percentage needs to know which, because zero is a
    measurement and absence is not one (§∅) — and where SOME files measured and others did not, the
    percentage understates by an unknown amount and has to travel with this count beside it.

    ONE RULE, ONE CALL SITE: both this and `stream_intervals` read `_placed`, so "which files count" and
    "what duration can this file state" are decided once. Two copies of a selection rule is what put the
    timeline window and `summarize` on different sessions for 27 of 64 nights.
    """
    return sum(1 for _t0, dur in _placed(files, device_id, tag, fs) if not dur)


def start_sources(files: list[dict], device_id, tag: str | tuple[str, ...], fs: float) -> dict[str, int]:
    """How many of this stream's placed files took their start from each source. A bar placed by the
    filename stamp is placed at the session start, so a reader needs the count to weigh it."""
    out = {START_FIRST_ROW: 0, START_FILENAME_STAMP: 0}
    for _t0, _dur, src in _placed_from(files, device_id, tag, fs):
        out[src] += 1
    return out


def _placed(files: list[dict], device_id, tag: str | tuple[str, ...], fs: float, offset_sec: float | None = 0.0):
    """`(start_s, duration_or_None)` for every file of this stream that carries rows — `_placed_from`
    without the source, for the callers that only place."""
    for t0, dur, _src in _placed_from(files, device_id, tag, fs, offset_sec):
        yield (t0, dur)


def _files_of(files: list[dict], device_id, tag: str | tuple[str, ...]):
    """`(file, floating_start_s, start_source)` for every file of this stream that has rows and a start.
    The one selection rule: the bars, the unmeasured count and the share of the rows all read it."""
    ids = {device_id} if isinstance(device_id, str) else {i for i in (device_id or []) if i}
    ids.discard("")
    # A SET, because one configured stream can be written under more than one file tag. A bare string
    # stays accepted so every existing caller keeps its exact behaviour.
    want = {tag} if isinstance(tag, str) else set(tag)
    for f in files:
        if f["stream"] not in want or not ids or _file_device_id(f["file"]) not in ids:
            continue
        t0, src = _start_of(f)
        if t0 is None or not f["rows"]:
            continue
        yield f, t0, src


def row_share(files: list[dict], device_id, tag: str | tuple[str, ...], hz: float | None) -> dict:
    """How many of the expected rows this stream's files hold: `rows / (hz x span)`.

    A BAR IS A SPAN, AND A SPAN SAYS NOTHING ABOUT THE TIME INSIDE IT. A file of one hour with no row for
    40 minutes gave 100 % of the window and 12 captured buckets of 12 (Tern TL-1, #27548 and #27555). This
    share is the figure that shows such a hole. It does not say where the hole is.

    ONLY A FILE THAT STATES ITS OWN SPAN COUNTS. The extent of any other file is `rows / fs`, and rows over
    that are 100 % by construction. `row_share_files` is the number of files that counted.

    Where no share is possible it is None and `row_share_reason` names the cause (§∅): no file with rows, no
    rate, no file with its own span, or less than `nightqc._MIN_SPAN_SEC` of it."""
    mine = [f for f, _t0, _src in _files_of(files, device_id, tag)]
    timed = [(f["rows"], span) for f in mine if (span := _extent_sec(f, 0))]
    total = sum(span for _rows, span in timed)
    pct = reason = None
    if not mine:
        reason = "no-rows"
    elif not hz:
        reason = "no-rate"
    elif not timed:
        reason = "no-own-span"
    elif total < nightqc._MIN_SPAN_SEC:
        reason = "span-too-short"
    else:
        pct = round(100 * sum(rows for rows, _span in timed) / (hz * total), 1)
    return {"row_share_pct": pct, "row_share_files": len(timed), "row_share_reason": reason}


def _placed_from(files: list[dict], device_id, tag: str | tuple[str, ...], fs: float, offset_sec: float | None = 0.0):
    """`(start_s, duration_or_None, start_source)` for every file of this stream that carries rows.

    The start is the file's first landed row when its sidecar states one, else the filename stamp
    (`_start_of`), and `start_source` names which.

    `offset_sec` raises the floating start stamp into the caller's frame (see `_stamp_ms`); the duration
    needs none, being a difference of two stamps in one frame either way. It sits here rather than in the
    two callers so the start and the duration are decided in the same place — the reason this helper
    exists at all.

    `_extent_sec` holds the duration rule. Its preference order, and the reason for each place:
      1. `span_sec` — the file's OWN device clock, era-correct because the device wrote it.
      2. `host_span_sec` — the file's own FIRST-TO-LAST HOST STAMP, also era-correct.
      3. `rows / fs` — today's configured rate, and last because it is the only one that can be wrong
         about the night in two directions at once.
    `None` where no basis exists at all, which is a refusal and not a zero.

    ⚠️ `host_span_sec` MOVED AHEAD OF `rows / fs` (2026-09-28). Measured: that night's Verity ACC ran
    to 04:20:39 and the bar stopped at ~03:52 — 28 minutes of real recording painted as nothing —
    because `rows / fs` measures RECEIVED SAMPLES, and a link that drops packets writes fewer rows
    than the clock says elapsed. The old order reached for it second and only fell through to the host
    stamps when there was no rate at all, so every dropping stream was shortened by exactly its losses.

    The §A4c argument that put `rows / fs` second is untouched and now argues for this order rather
    than against it: `fs` is the rate configured TODAY, so a re-negotiated or corrected rate OVER-states
    an old night (196.7 % on the 2026-07-16 H10 ACC, 134.6 % on the 2026-07-20 Verity ACC). So
    `rows / fs` over-states when the rate moved and UNDER-states when packets dropped, while both
    numbers above it are written by the night itself and can do neither.

    The ring's raw buffers, which `host_span_sec` was added for, are unaffected by the reorder: they
    have no nominal rate (`_expected_hz` is None by design) and write no device clock, so they reached
    it before and reach it now.

    Still never the file's mtime, for a killed or still-open session that is when the last flush landed
    rather than where the data ends — that refusal is unchanged and is why this list has a `None`.
    """
    for f, t0, src in _files_of(files, device_id, tag):
        # The stamp is floating; `offset_sec` raises it into the frame the caller's window is in. 0.0 (the
        # default) means "already one frame", which is what every synthetic file list in the suite is.
        t0 += 0.0 if offset_sec is None else offset_sec
        yield (t0, _extent_sec(f, fs), src)


def bucket_stream(intervals: list[tuple[float, float]], t0: float, t1: float, n: int) -> list[str]:
    """Bucket the covered intervals into `n` states across [t0, t1].

    A bucket is `captured` when the intervals cover enough of it, `degraded` when they cover some but
    not enough, and `idle` when they cover none. `nosignal`/`wedged` are layered on afterwards by
    apply_link_states — this function only knows whether bytes were written, which is the honest limit
    of what session files can tell us."""
    if n <= 0 or t1 <= t0:
        return []
    width = (t1 - t0) / n
    # Merged first: two files that overlap hold one stretch of the night, not two. Added as they came,
    # a pair that both covered the same 40 % of a bucket read as 80 % and painted it `captured`.
    spans = _merged(intervals)
    out = []
    for i in range(n):
        b0, b1 = t0 + i * width, t0 + (i + 1) * width
        covered = 0.0
        # The early exit needs the intervals in order. `_merged` gives that order, so a caller may pass
        # any order: an unsorted list once reported a covered bucket as `idle`.
        for s, e in spans:
            if e <= b0:
                continue
            if s >= b1:
                break
            covered += min(e, b1) - max(s, b0)
        frac = covered / width if width else 0.0
        out.append("captured" if frac >= DEGRADED_BELOW else ("degraded" if frac > 0.02 else "idle"))
    return out


def bucket_link(
    samples: list[tuple[float, int, float | None]], t0: float, t1: float, n: int
) -> tuple[list[int | None], list[float | None]]:
    """(connected_per_bucket, median_rssi_per_bucket) from LINK samples [(ts, connected, rssi)].

    A bucket with no sample at all reports None for BOTH rather than carrying the previous value
    forward — the sidecar samples every ~34 s, so a gap means the poller itself was not running, and
    interpolating across that would invent link history."""
    if n <= 0 or t1 <= t0:
        return [], []
    width = (t1 - t0) / n
    conn: list[int | None] = [None] * n
    rssi: list[float | None] = [None] * n
    buckets: list[list[tuple[int, float | None]]] = [[] for _ in range(n)]
    for ts, c, r in samples:
        # int() truncates TOWARD ZERO, so a sample up to one bucket before t0 gives i == 0 and
        # slips past the `0 <= i` guard — a stale disconnected reading then paints the first
        # bucket nosignal. Reject out-of-window samples explicitly instead.
        if ts < t0 or ts > t1:
            continue
        # Clamp the right edge rather than excluding it. build() derives t1 from the samples, so the
        # LAST sample always sits exactly on t1 — and that is the most recent reading, the one a live
        # card is showing. `ts >= t1` silently dropped it every time.
        i = min(int((ts - t0) / width), n - 1)
        if 0 <= i < n:  # pragma: no branch — cannot be false once the explicit window check above
            buckets[i].append((c, r))  # exists: n >= 1 and t1 > t0 are guaranteed by the early
            # return, so width > 0; `ts >= t0` gives i >= 0 and the min() clamp gives i <= n-1. Kept
            # as an assertion of that reasoning rather than deleted, since it is the guard the
            # truncate-toward-zero comment above is describing the replacement of.
    for i, b in enumerate(buckets):
        if not b:
            continue
        conn[i] = 1 if any(c for c, _ in b) else 0
        vals = sorted(v for _, v in b if v is not None)
        if vals:
            rssi[i] = vals[len(vals) // 2]
    return conn, rssi


def _minus(span: tuple[float, float], holes: list[tuple[float, float]]) -> list[tuple[float, float]]:
    """What is left of one span without its holes. The holes are in time order, and one that runs past the
    end of the span is cut there."""
    out = []
    at, end = span
    for a, b in holes:
        if at < min(a, end):
            out.append((at, min(a, end)))
        at = max(at, b)
    if at < end:
        out.append((at, end))
    return out


def written_intervals(
    files: list[dict], device_id, tag: str | tuple[str, ...], fs: float, offset_sec: float | None
) -> tuple[list[tuple[float, float]], int, dict[str, int]]:
    """`(intervals, files_read, unread)`: the bars of `stream_intervals` WITHOUT the holes inside each file.

    A hole is measured from the first row of its file and laid from the start of the bar, so the two keep one
    axis also where the bar starts at the filename stamp. The holes of one file are removed from that file
    alone: a second file that covers the same minutes did write them.

    A file whose rows state no holes keeps its whole bar, and `unread` counts it under its reason (§∅)."""
    out: list[tuple[float, float]] = []
    read = 0
    unread: dict[str, int] = {}
    for f, t0, _src in _files_of(files, device_id, tag):
        dur = _extent_sec(f, fs)
        if not dur:
            continue
        holes, why = row_holes.file_holes(f["path"])
        if holes is None:
            unread[str(why)] = unread.get(str(why), 0) + 1
            holes = []
        else:
            read += 1
        t0 += offset_sec or 0.0
        out += _minus((t0, t0 + dur), [(t0 + a, t0 + b) for a, b in holes])
    return sorted(out), read, unread


def name_gaps(written: list[str], spanned: list[str]) -> list[str]:
    """`gap` where no row came although a file spans the bucket. `idle` says that nothing was recording, and
    a hole inside a file is not that."""
    return ["gap" if w == "idle" and s != "idle" else w for w, s in zip(written, spanned, strict=True)]


def apply_link_states(states: list[str], conn: list[int | None], wedged: list[bool]) -> list[str]:
    """Layer the radio's story onto the stream's.

    Only ever REPLACES `idle` and `gap` — a `captured`/`degraded` bucket keeps its state whatever the link
    sampler thought, because bytes on disk outrank a 34 s poll. `idle` is not "no data": `bucket_stream`
    gives it to a bucket covered 2 % or less (at most 2.4 s of a 2-minute bucket). Such a bucket becomes
    `nosignal` when this device was disconnected, or `wedged` when the adapter itself was down, and
    keeps its name when the radio explains nothing."""
    out = list(states)
    for i, s in enumerate(states):
        if s not in ("idle", "gap"):
            continue
        if i < len(wedged) and wedged[i]:
            out[i] = "wedged"
        elif i < len(conn) and conn[i] == 0:
            out[i] = "nosignal"
    return out


def merge_link_samples(link: dict, keys) -> list[tuple]:
    """Every sample belonging to one device, gathered from ALL of its keys and time-ordered.

    This used to be `link.get(addr) or link.get(name)`. The `or` is the bug: the first non-empty
    bucket won and every other key's history was silently dropped. On the real 2026-07-26 night the
    sidecar held 1238 name-keyed rows and 158 address-keyed rows for the same H10 — the address won,
    so the signal trace showed one hour of an eleven-hour night. A short flat trace reads as a quiet
    night, not a missing one, which is why nothing looked wrong."""
    out: list[tuple] = []
    seen = set()
    for k in keys:
        if not k or k in seen:
            continue
        seen.add(k)
        out.extend(link.get(k) or [])
    out.sort(key=lambda s: s[0])  # the time only: an RSSI can be None, and None does not compare
    return out


def read_link_samples(
    night_dir: "str | list[str]",
) -> dict[str, list[tuple[float, int, float | None]]]:
    """`read_link_rows` without its last two fields: {device key: [(ts, connected, rssi)]}."""
    return {k: [row[:3] for row in rows] for k, rows in read_link_rows(night_dir).items()}


def read_link_rows(
    night_dir: "str | list[str]",
) -> dict[str, list[tuple[float, int, float | None, int | None, str]]]:
    # `str | list[str]`: the body already fans a sequence out — see
    # `dirs = [night_dir] if isinstance(night_dir, str) else list(night_dir)` below. Both callers
    # (timeline.build, adapter_ab.night_profile) pass a LIST and always have; the annotation was
    # the only thing claiming otherwise.
    """LINK sidecar → {device key: [(ts, connected, rssi, link_epoch, path)]}, one bucket per PHYSICAL device.

    `link_epoch` is the daemon's own reconnect counter, None where the file has no such column or the cell
    is blank. `path` names the file of the row, because that column arrived mid-corpus.

    Keyed on ADDRESS wherever the file gives one, because a device can be renamed from the monitor and
    one was, mid-night, on 2026-07-25.

    The address column itself arrived mid-corpus, so a single night's sidecar is routinely half
    name-keyed and half address-keyed for the same sensor. Rows written after the column landed carry
    BOTH, and that is enough to place the earlier name-only rows: the mapping is learned from the file
    and the older rows fold onto the address. A name never seen beside an address is LEFT UNDER ITS
    NAME rather than guessed at — inventing that mapping would be fabrication, and an explicit
    `name_aliases` entry can still claim it."""
    rows: list[tuple[str, str | None, float, int, float | None, int | None, str]] = []
    name_to_addr: dict[str, str] = {}
    # One directory or several. A night that crosses midnight has its two halves in two folders, so the
    # name→address mapping learned in the later one has to reach the earlier one's rows.
    dirs = [night_dir] if isinstance(night_dir, str) else list(night_dir)
    paths = []
    for d in dirs:
        try:
            paths += [os.path.join(d, n) for n in sorted(os.listdir(d)) if n.endswith("_LINK.csv")]
        except OSError:
            # A whole night's LINK sidecars dropped. The timeline then shows a GAP where the
            # evidence is merely unreadable — and a gap is how this suite says "not connected".
            log.warning(
                "timeline: %s cannot be listed, so its link history is absent rather than empty", d, exc_info=True
            )
            continue
    for path in paths:
        try:
            with open(path, errors="replace") as fh:
                # Skip any leading '#' provenance comments — the LINK sidecar records which radio
                # captured the night on the line above the columns (writers.LinkLogWriter). Older
                # sidecars have none; both shapes must read.
                line0 = fh.readline()
                while line0.startswith("#"):
                    line0 = fh.readline()
                head = line0.rstrip("\n").split(";")
                idx = {k: i for i, k in enumerate(head)}
                i_ts, i_dev = idx.get("Phone timestamp", 0), idx.get("device", 1)
                i_c, i_r = idx.get("connected", 2), idx.get("rssi_dbm", 3)
                i_a, i_e = idx.get("address"), idx.get("link_epoch")
                i_ev = idx.get("event")
                for line in fh:
                    p = line.rstrip("\n").split(";")
                    if len(p) <= i_c:
                        continue
                    if i_ev is not None and len(p) > i_ev and p[i_ev]:
                        # AN EDGE ROW, NOT A SAMPLE. The wedge rule leaves out a device that never
                        # connected, and one connect of 1 s would bring such a device into it.
                        # `adapter_ab` reads the counter of these samples, or their 0→1 steps in an old file.
                        continue
                    dev = p[i_dev].strip() if len(p) > i_dev else ""
                    addr = (p[i_a].strip() if i_a is not None and len(p) > i_a else "") or None
                    try:
                        # FLOATING, like every other stamp the box writes: `writers._phone_ts` is
                        # documented "local civil time, zone-free", so resolving it through the
                        # READER's zone (`.timestamp()`, as this did) put it an offset away from the
                        # session bounds it is drawn against. `build` raises it once, with the rest.
                        _dtv = _dt.datetime.fromisoformat(p[i_ts])
                        ts = float(_cal.timegm(_dtv.timetuple())) + _dtv.microsecond / 1e6
                    except ValueError:
                        continue  # NO TIMESTAMP, NO SAMPLE. Every consumer places these on a
                        # time axis, so a row that cannot be placed has nowhere to go
                        # — and inventing one (row order, file mtime) would fabricate
                        # exactly the axis this suite refuses to fabricate elsewhere.
                    r = None
                    if len(p) > i_r and p[i_r].strip():
                        try:
                            r = float(p[i_r])
                        except ValueError:
                            r = None  # an unparseable RSSI is UNKNOWN, not 0 dBm — None is
                            # what every consumer here already treats as "no reading"
                    if addr and dev:
                        name_to_addr.setdefault(dev, addr)
                    ep = p[i_e].strip() if i_e is not None and len(p) > i_e else ""
                    # A blank counter is unknown, never 0: read as 0, the next value is a false reconnect.
                    epoch = int(ep) if ep.isdecimal() else None
                    rows.append((dev, addr, ts, 1 if p[i_c] == "1" else 0, r, epoch, path))
        except OSError:
            log.warning(
                "timeline: %s is unreadable, so its samples are missing from the link history", path, exc_info=True
            )
            continue
    out: dict[str, list[tuple[float, int, float | None, int | None, str]]] = {}
    for dev, addr, ts, c, r, epoch, path in rows:
        key = addr or name_to_addr.get(dev) or dev
        if key:
            out.setdefault(key, []).append((ts, c, r, epoch, path))
    for v in out.values():
        v.sort(key=lambda s: s[0])  # as in `merge_link_samples`
    return out


def link_adapter(night_dir) -> dict[str, str]:
    """{sidecar filename: "adapter=… hci=…"} — which radio captured this night, read from the artifact.

    The A/B between two BLE adapters is only worth running if each night can say which one produced
    it. Before 2026-07-26 nothing did, and three adapters were present on the box."""
    out: dict[str, str] = {}
    dirs = [night_dir] if isinstance(night_dir, str) else list(night_dir)
    for d in dirs:
        try:
            names = sorted(n for n in os.listdir(d) if n.endswith("_LINK.csv"))
        except OSError:
            # This function answers WHICH RADIO served a night. Silently skipping a directory
            # makes it answer from a subset, and the caller cannot tell that from "no sidecar
            # recorded an adapter" — which is the answer for an old night.
            log.warning("timeline: %s cannot be listed, so its adapter cannot be attributed", d, exc_info=True)
            continue
        for n in names:
            try:
                with open(os.path.join(d, n), errors="replace") as fh:
                    first = fh.readline()
            except OSError:
                log.warning("timeline: %s is unreadable, so it cannot say which adapter served it", n, exc_info=True)
                continue
            if first.startswith("#"):
                out[n] = first.lstrip("#").strip()
    return out


def wedge_buckets(link: dict[str, list[tuple[float, int, float | None]]], t0: float, t1: float, n: int) -> list[bool]:
    """Buckets where EVERY device with samples was disconnected at once — the adapter's own failure.

    One sensor dropping is range; all of them dropping together is the radio, and that distinction is
    the whole reason the two get different colours. Requires ≥2 devices to have reported: with a single
    device there is no way to tell its own dropout from an adapter fault, and guessing would invent the
    more alarming of the two."""
    if n <= 0:
        return [False] * max(n, 0)
    # A DEVICE THAT NEVER CONNECTS IS NOT EVIDENCE OF ANYTHING. Tested against the real 2026-07-25
    # night, the naive quorum painted the first 20 minutes RED: the COOSPO is an optional backup that
    # was never present, so it contributed a permanent `disconnected` vote, and any bucket where one
    # real sensor was still bonding then read as "every device down = adapter wedge". A device that was
    # never up all night cannot distinguish a radio fault from its own absence, so it is excluded from
    # the quorum entirely.
    connected_ever = {k: v for k, v in link.items() if any(c for _, c, _ in v)}
    if len(connected_ever) < 2:
        # With fewer than two devices that ever worked there is no way to separate one sensor's dropout
        # from an adapter fault — and guessing would pick the more alarming of the two.
        return [False] * n
    per = {k: bucket_link(v, t0, t1, n)[0] for k, v in connected_ever.items()}
    # YOU CANNOT LOSE AN ADAPTER YOU NEVER HAD. Before the first successful connection every device is
    # naturally down — the daemon is still scanning and bonding — and the quorum above reads that as
    # "all devices down = wedge". On the real 2026-07-25 night that painted the first ~20 minutes red,
    # which is startup, not a fault. Wedge detection therefore starts only after the radio has been
    # demonstrably working at least once.
    first_up = next((i for i in range(n) if any(c[i] == 1 for c in per.values())), None)
    if first_up is None:
        return [False] * n
    # ...AND A DROPOUT YOU NEVER CAME BACK FROM IS THE NIGHT ENDING. The mirror of the rule above, and
    # the third false positive found in this function. At the end of a night you take the strap off and
    # dock the armband; both links drop within a bucket or two of each other, which is precisely the
    # adapter's signature — every device down at once. Firing there would paint a red "adapter fault"
    # on the tail of essentially every night. A wedge is a dropout the radio RECOVERED from, so only
    # buckets before the last successful connection can be one. A terminal silence is reported as
    # `nosignal`, which is the honest reading: the devices went away and we cannot say why.
    last_up = next((i for i in range(n - 1, -1, -1) if any(c[i] == 1 for c in per.values())), None)
    out = []
    for i in range(n):
        if i <= first_up or last_up is None or i >= last_up:
            out.append(False)
            continue
        seen = [c[i] for c in per.values() if c[i] is not None]
        out.append(len(seen) >= 2 and not any(seen))
    return out


def _data_files(folder: str) -> list[dict]:
    """The capture files of one folder without the sidecars, each with its `path`: a pooled night holds the
    files of two folders, and a name alone does not say which."""
    return [
        dict(f, path=os.path.join(folder, f["file"]))
        for f in nightqc.scan_night(folder)
        if not nightqc.is_sidecar(f["stream"])
    ]


def build(
    night_dir: str, devices: list[dict], buckets: int = DEFAULT_BUCKETS, writer_offset: dict | None = None
) -> dict:
    """The whole timeline for one night: per-stream state strips + per-device signal traces.

    `writer_offset` is OPTIONAL and carries the night's writer UTC offset when the caller knows it (a
    `nightqc.declared_offset(...)` or a previous `recover_writer_offset(...)`); omitted, it is recovered
    from the files. `nightqc.summarize`'s docstring holds the reasoning — it is the seam a RECORDED offset
    will enter through, not a test hook.

    `coverage_pct` is measured against the stream's OWN expected rate — nightqc._expected_hz, which
    prefers the device's configured rate over a model nominal. Grading against the nominal is what
    reported a complete night as `acc 24%` on 2026-07-25."""
    data = _data_files(night_dir)
    # THE NIGHT CROSSES MIDNIGHT; THE FOLDER DOES NOT. night_dir() rolls by SESSION START date, so a
    # night that began at 22:26 leaves its first hours in yesterday's folder. Reading one directory
    # showed only the post-midnight half — every device's line appeared to start in the middle of the
    # night, and the missing hours rendered `idle`, the colour that means "nothing was recording".
    # Same gate nightqc has always used: pool only when THIS folder's earliest session opened just
    # after midnight, so an ordinary daytime session never drags in a whole prior day.
    # THE WRITER'S UTC OFFSET, recovered over THIS folder's files, for the same reason and with the same
    # refusal as `nightqc.summarize` (see `nightqc.recover_writer_offset`). Every stamp below is floating
    # civil; this is the one number that turns them into instants, and where it cannot be recovered the
    # coverage figures refuse rather than measure against a window built on a guessed zone.
    # PRECEDENCE, and it is the point of the residue row this closes
    # (2026-09-28-writer-records-no-utc-offset): a caller that KNOWS the frame wins, then the offset the
    # WRITER RECORDED at session open, then — only for nights captured before the writer recorded it —
    # the mtime-vs-last-row vote. An explicit `is not None` rather than `or`, because a dict is the
    # success value here and a falsy-dict test would be a trap waiting for an empty one.
    _recorded = nightqc.recorded_writer_offset(night_dir)
    _off = (
        writer_offset
        if writer_offset is not None
        else (_recorded if _recorded is not None else nightqc.recover_writer_offset(night_dir, data))
    )
    _offset = _off["offset_sec"]
    _shift = 0.0 if _offset is None else _offset
    dirs = [night_dir]
    if data:
        midnight = nightqc._midnight_of(night_dir)
        # Both floating, so the zone cancels; None is skipped rather than defaulted (an unstamped file has
        # no floating start to be the earliest of).
        # ⚠️ `<=`, INCLUSIVE, and the bound is still narrower than the rule it guards. This asks whether
        # the previous day might hold the HEAD of this folder's earliest session, measured midnight →
        # session START; `merge_sessions` decides the same question from the running coverage's END, which
        # a previous-day session that crossed midnight pushes past 00:00. A session opening at exactly one
        # gap was therefore refused while `merge_sessions`, given both folders, returns ONE session:
        # measured, a 3669 s session published as a 9 s window. Inclusive closes that boundary. It does NOT
        # close the class on its own — which is why the probe below asks `merge_sessions` as well. Residue
        # row `2026-10-05-midnight-pooling-gate-is-narrower-than-the-session-gap-rule-it-guards`.
        _stamped = [f["session"] for f in data if f["session"] is not None]
        earliest = min(_stamped) if _stamped else None
        _pool = midnight is not None and earliest is not None and 0 <= earliest - midnight <= nightqc._SESSION_GAP_SEC
        prev = nightqc._prev_day_dir(night_dir)
        prev_data = None
        # ...AND THE QUESTION ITSELF, ASKED OF THE AUTHORITY, when the cheap clock test above said no. The
        # clock test measures midnight → session START, so a previous day that ran to 01:30 never pooled
        # with a 02:00 session although `merge_sessions` joins them. Inside `nightqc.prev_probe_window`
        # (the cost guard `summarize` already uses) the previous folder is scanned and `merge_sessions`
        # itself — not a second copy of its rule — says whether any of ITS files share a session with one
        # of this folder's. Additive: the clock test still pools on its own, so nothing that pooled stops.
        # HOISTED ABOVE THE PROBE for the same reason `nightqc.summarize` hoists it: a folder holding no
        # night signal is the SECOND REASON TO ASK, and reading it only inside the answer kept an
        # afternoon folder out. Row `2026-11-15-nightqc-prev-probe-window-reaches-noon-only`.
        _no_night_here = not any(nightqc.in_night_band(x) for x in _stamped)
        if (
            not _pool
            and earliest is not None
            and nightqc.prev_probe_window(earliest, midnight, no_night_here=_no_night_here)
        ):
            if prev and os.path.isdir(prev):
                prev_data = _data_files(prev)
                _prev_ids = {id(f) for f in prev_data}
                _probe_seams = sorted(
                    {t for d in (prev, night_dir) for t in nightqc.daemon_starts(d, offset_sec=_offset)["stamps"]}
                )
                # THE SAME CROSSING, asked the same way as `nightqc.summarize` — the verdict and the
                # picture must not disagree about which night this folder is. A session test compares the
                # neighbour against THIS folder's files, so it answers nothing when this folder holds only
                # a daytime sitting; see that function's note dated 2026-11-15 for the measurement.
                # ⚠️ `_no_night_here` IS WHAT KEEPS THE SEAM RULE INTACT. Without it this pooled across a
                # recorded daemon restart and the test below reded, because `merge_sessions` would then
                # split again and `judged_session` would take the row-heavier neighbour.
                _prev_last = max((f["mtime"] for f in prev_data), default=None)
                _pool = (
                    _no_night_here
                    and _offset is not None
                    and _prev_last is not None
                    and _prev_last > midnight + _offset
                ) or any(
                    any(id(f) in _prev_ids for f in sess[2]) and any(id(f) not in _prev_ids for f in sess[2])
                    for sess in nightqc.merge_sessions(prev_data + data, starts=_probe_seams, offset_sec=_offset)
                )
        if _pool and prev and os.path.isdir(prev):
            if prev_data is None:
                prev_data = _data_files(prev)
            data = prev_data + data
            dirs.insert(0, prev)
    link = read_link_samples(dirs)
    # The sidecar's stamps come back floating; raise them into the same frame as the session bounds.
    link = {k: [(ts + _shift, c, r) for ts, c, r in v] for k, v in link.items()}

    # ── THE COVERAGE WINDOW (CAPTURE-HOST-DEEP-AUDIT §A4) ──────────────────────────────────────────
    # It comes from THE RECORDING, and it used to come from the LINK sidecar. The sidecar rolls per
    # calendar day, so a continuously running box always has one spanning 00:00→23:59 — and seeding
    # `spans` with its first/last sample made that the denominator. A flawless zero-loss 4 h night
    # (02:00→06:00, 1 872 000 rows, no gaps) therefore rendered as 16.7 % captured, against a line
    # whose own comment promises the opposite. The sidecar is still the fallback for a night that
    # recorded NOTHING — a device that connected and never streamed has no other window, and dropping
    # it would take the "connected but silent" view away with it.
    # THE SAME SEAMS `summarize` SEGMENTS ON, from the same folders these files came from. Without them
    # this module would merge two daemon runs into one window while `summarize` kept them apart, and the
    # whole reason `merge_sessions` is shared is that the two must not disagree about what "the session"
    # is. `dirs` is exactly the set contributing to `data`, so the union is the right population.
    _seams = sorted({t for d in dirs for t in nightqc.daemon_starts(d, offset_sec=_offset)["stamps"]})
    sessions = nightqc.merge_sessions(data, starts=_seams, offset_sec=_offset) if data else []
    spans: list[float] = []
    # WHAT THE CARD DRAWS, decided one time: the window below and the card at the end read the same bars.
    # Two copies of this call could drift apart, and the coverage would pass 100 % again.
    bars: dict[tuple[int, str], list[tuple[float, float]]] = {}
    if sessions:
        # ONE RULE, ONE CALL SITE — `nightqc.judged_session` holds the reasoning and the measurement.
        # This used to pick the latest-ENDING session while `summarize` picked the substantive one, and
        # the comment here asserted they agreed. They did not, on 27 of the 64 nights measured, twice
        # selecting a session with zero rows. Two copies of a rule is what produced that, so this is a
        # call rather than a second copy.
        cur = nightqc.judged_session(sessions)
        data = cur[2]
        spans = [cur[0], cur[1]]
        for f in data:
            s, _src = _start_of(f)
            if s is None:
                continue
            s += _shift  # floating stamp → the frame `spans` is accumulated in
            spans.append(s)
            # ...and its END. `spans` collected file START stamps only, so the window stopped where the
            # last session BEGAN and `covered` — which does count durations — ran past it: 156.5 % on a
            # 9 h night with a 50 min outage, 466.7 % on a 1 h + 6 h pair. `span_sec` is the file's own
            # device clock, so it is also era-correct where `rows / fs` against today's configured rate
            # is not (the third mechanism, and the one that reaches 196.7 % on real corpus).
            # `host_span_sec` counts here for the same reason: a file whose extent we know must not
            # leave the window stopping at its START, whichever clock stated the extent.
            _ext = _extent_sec(f, 0)
            if _ext:
                spans.append(s + _ext)
        # ...and the end of each BAR. A file with no clock of its own is drawn from `rows / fs`, and the
        # rate belongs to the configured stream. Left out, such a file ran past the window and its
        # coverage read above 100 %.
        for i, d in enumerate(devices):
            for name in d.get("streams") or []:
                fs = nightqc._expected_hz(d, name) or 0
                bars[i, name] = stream_intervals(
                    data, writers.device_ids(d), nightqc.stream_file_tags(name), fs, offset_sec=_offset
                )
                spans.extend(end for _start, end in bars[i, name])
    else:
        for v in link.values():
            if v:  # pragma: no branch — read_link_samples only creates a key by appending to it, so
                spans.append(v[0][0])
                spans.append(v[-1][0])  # no value here is ever the empty list
    if not spans:
        return {"night": os.path.basename(night_dir.rstrip("/")), "buckets": 0, "devices": []}
    # At least one second wide, so the buckets exist at all: a night of one row is a few milliseconds.
    # A night shorter than 1 s is measured against that second, so a file of 0.5 s covers 50 % of it.
    t0 = min(spans)
    t1 = max(*spans, t0 + 1)
    wedged = wedge_buckets(link, t0, t1, buckets)

    # THE RATE THE FILES CARRY, by the rule of the night's QC: the configured rate is a request, so a share
    # against it calls a refused rate a loss. A pooled night holds the files of two folders.
    carried = {
        (r["device"], r["stream"]): r["measured_hz"]
        for folder in dirs
        for r in nightqc.rate_reality(folder, devices)
        if r["measured_hz"]
    }
    out_devs = []
    for i, d in enumerate(devices):
        did, addr = d.get("device_id"), d.get("address")
        # Address, current name, and any name the device has been called before — a rename does
        # not make the earlier half of the night somebody else's radio.
        samples = merge_link_samples(link, [addr, d.get("name"), *(d.get("name_aliases") or [])])
        conn, rssi = bucket_link(samples, t0, t1, buckets)
        streams = {}
        for s in d.get("streams") or []:
            fs = nightqc._expected_hz(d, s) or 0
            ids = writers.device_ids(d)
            iv = bars.get((i, s), [])  # empty where no session was judged: nothing recorded, no bar
            # THE STRIP READS THE ROWS AND THE PERCENTAGE READS THE SPAN. A hole inside a file is a part of
            # the span, so it stays in `coverage_pct`, whose card says "spans" (Tern TL-1, #27555).
            written, holes_read, holes_unread = written_intervals(data, ids, nightqc.stream_file_tags(s), fs, _offset)
            st = apply_link_states(
                name_gaps(bucket_stream(written, t0, t1, buckets), bucket_stream(iv, t0, t1, buckets)), conn, wedged
            )
            covered = covered_seconds(iv)
            # ∅ — A PERCENTAGE OF NOTHING IS NOT ZERO PERCENT. `_expected_hz` returns None for a stream
            # with no reference rate, documenting that there is "no coverage claim" for it, and the ring's
            # raw buffers also carry no device clock — so for those every duration basis was absent and
            # `covered` came back 0 while the stream was demonstrably delivering. The card then printed
            # `0.0 % captured` beside a LIVE pill (seen by the owner 2026-09-27 05:52 on ACC (O2Ring)),
            # which is a measurement of zero standing in for an absent denominator. Now: a percentage
            # where something could be measured, with the unmeasured file count beside it, and an
            # explicit refusal with a reason where nothing could.
            unmeasured = unmeasurable_files(data, ids, nightqc.stream_file_tags(s), fs)
            event = s in nightqc._EVENT_STREAMS  # one row per beat, so no rate is a rate for it
            measured = None if event else carried.get((nightqc._rate_key(d), s))
            hz = None if event else measured or fs or None
            share = row_share(data, ids, nightqc.stream_file_tags(s), hz)
            if event and share["row_share_reason"] == "no-rate":
                share["row_share_reason"] = "event-stream"
            streams[s] = {
                "states": st,
                "covered_sec": round(covered) if ids else None,
                # Against the SESSION span, not the wall-clock night: a sensor worn from 22:30 is not
                # 60 % complete because midnight-to-midnight exists.
                # ∅ AND AN UNKNOWN FRAME REFUSES TOO. Without a recovered offset the window is built
                # from floating stamps plus the files' own durations, so `t1 − t0` collapses toward
                # `covered` and the ratio tends to 1 by construction — a coverage figure that cannot go
                # down is not a measurement. Refusing names the cause; measuring would hide it.
                # ∅ AND SO DOES A DEVICE WITH NO ID. No filename can name it, so no file can be found for it:
                # nobody looked, and that is not a sensor that recorded nothing.
                "coverage_pct": (
                    round(100 * covered / (t1 - t0), 1)
                    if ids and t1 > t0 and (iv or not unmeasured) and _offset is not None
                    else None
                ),
                # How many files with rows carry no duration this could be measured from. 0 for every
                # stream with a rate or a device clock, so a reader sees the qualifier only when it bites.
                "coverage_unmeasured": unmeasured,
                # THE TIME INSIDE THE BARS WITH NO ROW, and the files that could not say. None where no file
                # was read: the strip then shows spans only.
                "hole_sec": round(covered - covered_seconds(written)) if holes_read else None,
                "holes_unread": holes_unread,
                # THE ROWS INSIDE THE BARS, beside the span of the bars. `coverage_pct` is the part of the
                # session that the files span, and a hole inside a file does not lower it.
                **share,
                "row_rate_hz": hz,
                "row_rate_basis": "measured" if measured else "expected" if hz else None,
                "row_rate_expected_hz": fs or None,
                # WHICH START PLACED EACH BAR. A filename stamp is the session's start, so a stream that
                # opened late is painted early by exactly that gap; the count says how many bars risk it.
                "start_source": start_sources(data, ids, nightqc.stream_file_tags(s), fs),
                "coverage_reason": (
                    "no-device-id"
                    if not ids
                    else "writer-offset-unrecoverable"
                    if _offset is None
                    else None
                    if (iv or not unmeasured)
                    else "no-duration-basis"
                ),
            }
        out_devs.append({"name": d.get("name"), "address": addr, "device_id": did, "rssi": rssi, "streams": streams})
    return {
        "night": os.path.basename(night_dir.rstrip("/")),
        # The inference the axis rests on, published as `summarize` publishes it — `frame` says
        # whether `t0`/`t1` are instants or floating civil values.
        "writer_offset": dict(_off, frame="floating" if _offset is None else "absolute"),
        "t0": t0,
        "t1": t1,
        "buckets": buckets,
        "bucket_sec": round((t1 - t0) / buckets, 1) if buckets else 0,
        "devices": out_devs,
    }
