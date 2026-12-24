# tepna-capture — cpap_spool.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# P4: the TRANSACTIONAL stored-spool synchronization chain (CPAP-ACQ-P4-SPOOL-TRANSACTION brief,
# audit gap G1 — `as11_pull.pull_spool` was a tested protocol function wired into nothing).
#
# The recovery model is HARDWARE-FIXED (audit §7, live AirSense-11): `fromDateTime` is the only
# cursor (spoolId is per-round/ephemeral), a round is the transaction unit, and after any drop the
# device RE-SERVES the same cursor byte-identically — so recovery is discard-partial + re-pull, with
# no offset/resume machinery. ERROR_DATA_UNAVAILABLE is the error terminal (non-recoverable, C5).
#
# THE STORE IS THE CONSUMER CONTRACT (co-signed with the feature arm 2026-08-23, brief §3a):
#   <root>/committed/<compact cursor>-<sha12>.bin   raw round bytes, EXACTLY as the AS11 served them
#                                                   (content-addressed name; immutable post-commit)
#   <root>/incomplete/*.part                        never visible to a consumer by construction
#   <root>/cpap_spool_ledger.jsonl                  append-only; one line per COMMITTED round; the
#                                                   READ INDEX consumers iterate (never listing dirs)
# Consumers are READ-ONLY. Cursors in the ledger are the DEVICE stamp AS-SERVED, verbatim (trailing
# Z included) — the Clock-Contract localisation to box civil time is the CONSUMER's step (the same
# resolution the live EdfSink applies, so live and spool EDFs stamp identically). This module stores
# raw bytes and decodes NOTHING: sample intervals, channels and timestamps inside a round are the
# decode step's business, downstream, where observed-vs-assumed is already policed.
#
# Cursor-commit semantics (the load-bearing rule, brief §3):
#   - a round COMMITS (promote + ledger line) only on a terminal status: NO_MORE_DATA, or a
#     fully-consumed MORE_DATA_PENDING (cursor advances to nextSpoolAddress.fromDateTime);
#   - the line's `committed_cursor` is the fromDateTime to pull NEXT — never the round's own input —
#     so the last ledger line always names exactly where an interrupted sync resumes;
#   - a round that reached no terminal leaves its `.part` and writes NO line; the next run re-pulls
#     the same (uncommitted) cursor and, by the re-serve pin, gets the same bytes (C1).
#
# Idempotency is CONTENT-ADDRESSED, and the promote→ledger ORDER is load-bearing (C3): a crash
# between promote and append leaves a committed file with no line; the re-pull re-serves identical
# bytes, resolves to the SAME name, adopts it (sha-verified — a mismatch REFUSES rather than
# overwrites), and appends the missing line. Duplicate (cursor_in, sha256) lines are deduped, which
# also makes the steady-state NO_MORE re-poll a no-op instead of a slow leak.
#
# ⚠️ A DEDUPED ROUND IS NOT AN ABSENCE OF NEW DATA, and reading it as one stalled a live box for 17
# days (residue 2026-09-17-cpap-spool-cursor-advanced-past-uncommitted). A NO_MORE row commits its
# OWN input as `committed_cursor`, so every later pass re-asks that address; when the spool has since
# grown, the device re-serves those identical bytes AND raises MORE with a new nextSpoolAddress. The
# dedupe test fired first and the MORE signal was dropped, so 22 consecutive pulls reported
# "no-new-data" and committed nothing. The loop now SKIPS an already-committed round and follows the
# device's pointer; the ledger cursor is untouched by a skip, so nothing advances across an
# unretrieved span. `stopped="no-new-data"` therefore means the device offered no way forward — not
# merely that the round was familiar.
#
# MEASURED ON THE BOX LEDGER, 2026-09-01 to 2026-12-22 (board #19366, N4), and it is NOT the account
# above. Of 142 rows, 135 share a type and a start cursor with another row, in 16 groups. Each of the
# 119 older rows of those groups is NO_MORE_DATA. In 107 of the 119 pairs the later body starts with
# the earlier body. So the steady state on that box is a LONGER body at the same cursor, not the same
# bytes with MORE raised. The dedupe key holds the sha256, so each longer body is a new round: each
# pull moves the full span again, and the store holds 2.3 times the bytes of the last rows. No data is
# lost by this. A reader that adds the bytes of each round counts a span more than once
# (`acq_evidence_cpap.assemble_spool` states both figures). The other 12 pairs are not explained.
#
# Between-rounds drop (brief §6, capture still owed): predicted CLEAN — the committed cursor is
# exactly the next round's input and the re-serve pin applies to any fromDateTime. The prediction is
# carried behind ONE injectable seam (`revalidate`): if tomorrow's capture refutes it, the guard
# (re-issue GetDateTime + probe-pull before trusting a cross-reconnect cursor) lands there, a
# localized change, not a rework.

from __future__ import annotations

from typing import Any

import hashlib
import itertools
import json
import os
import re
import time
from datetime import datetime, timezone

import torn_tail
from cpap_acq import FailureClass

COMMITTED_DIR = "committed"
INCOMPLETE_DIR = "incomplete"
LEDGER_NAME = "cpap_spool_ledger.jsonl"

# Statuses a committed ledger line may carry — mirrors as11_pull._ROUND_DONE's two terminals.
STATUS_MORE = "MORE_DATA_PENDING"
STATUS_DONE = "NO_MORE_DATA"


class SpoolConflictError(RuntimeError):
    """The committed store already holds DIFFERENT bytes where this round wants to land.

    Never overwrite: the existing file is evidence (audit §12 — a same-identity/different-bytes
    encounter is a verification conflict to surface, not repair)."""


class SpoolValidationError(RuntimeError):
    """The reassembled round failed length/sha validation — it does not promote (C2)."""


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def compact_cursor(cursor: str) -> str:
    """Filename-safe form of a verbatim device cursor: strip `-`/`:` only.

    `2026-08-14T16:00:00Z` → `20260814T160000Z`. The VERBATIM cursor (Z included) goes in the
    ledger; this compaction exists only so the filename survives every filesystem."""
    return cursor.replace("-", "").replace(":", "")


def round_filename(cursor_in: str, sha: str) -> str:
    """Content-addressed committed name: same cursor + same bytes → same name (C3's no-op re-promote);
    same cursor + different bytes → a DIFFERENT name, so an overwrite is impossible by construction."""
    return f"{compact_cursor(cursor_in)}-{sha[:12]}.bin"


def zoned_cursor(cursor) -> bool:
    """Is `cursor` a device stamp with its trailing Z? PURE. The header promises that every ledger cursor
    keeps it (CLK-cpap_spool-1, Tern batch 27). No code checked the promise, so an unzoned cursor became
    the restart point. The same instant then had two spellings, and the dedupe key is the raw text, so one
    round could commit twice (CLK-cpap_spool-2). The device serves `…:SSZ` and `…:SS.sssZ`, and both pass.

    The test is the shape of the WHOLE stamp (board #22599, S5). The cursor becomes a part of a file name,
    and `../../xZ` ends in Z too: that round went to a file outside the store."""
    return isinstance(cursor, str) and _STAMP.fullmatch(cursor) is not None


#: A device stamp as served. ASCII digits only: `\d` also accepts the digits of each other script.
_STAMP = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?Z")


def ensure_layout(root: str) -> None:
    os.makedirs(os.path.join(root, COMMITTED_DIR), exist_ok=True)
    os.makedirs(os.path.join(root, INCOMPLETE_DIR), exist_ok=True)


def ledger_path(root: str) -> str:
    return os.path.join(root, LEDGER_NAME)


def read_ledger(root: str) -> list[dict]:
    """All valid ledger rows, in order. A torn trailing line (crash mid-append) is skipped — the
    round it described either promoted (adopted on the next run, line re-appended) or never
    committed; either way the tail carries no authority.

    The file is read as BYTES and each line is decoded in the `try` (board #22599, S3 and S7). A text read
    decodes in the `for` statement, so one byte that is no UTF-8 stopped each restart. A line of 200000
    `[` raises a RecursionError, which is no ValueError, and it stopped each restart too."""
    path = ledger_path(root)
    if not os.path.exists(path):
        return []
    rows: list[dict] = []
    with open(path, "rb") as fh:
        for raw in fh:
            raw = raw.strip()
            if not raw:
                continue
            try:
                obj = json.loads(raw)
            except (ValueError, RecursionError):
                continue  # torn tail / garbage line — no authority
            # 🔴 PARSEABLE IS NOT THE SAME AS A ROW, and `committed_rows`'s own docstring already states
            # the contract this gate exists to keep: "A VALID-JSON foreign line (a hand-written marker,
            # another tool's note) parses but carries no authority — it must never crash the restart path
            # or masquerade as a committed round." Without this, both halves of that sentence failed:
            #   * a bare `42` reaches `"committed_cursor" in r` and raises
            #     `TypeError: argument of type 'int' is not iterable` — it CRASHES the restart path;
            #   * a JSON STRING `"committed_cursor round_seq"` is worse, because `in` on a str is a
            #     SUBSTRING test: it is ADMITTED as a committed row, and `rows[-1]["committed_cursor"]`
            #     then fails on string indices. It MASQUERADES.
            # Both measured on main before this gate was written.
            #
            # Skipped SILENTLY, matching the `except ValueError` above rather than the louder rule in
            # `ble_visibility.read_records`: this module has no logger and no print by design, and the
            # ledger's authority question is "which rows committed a round", to which a foreign line is
            # a settled no rather than a gap in a population being counted.
            if not isinstance(obj, dict):
                continue
            rows.append(obj)
    return rows


def committed_rows(rows: list[dict]) -> list[dict]:
    """Only rows that carry the commit contract's keys. A VALID-JSON foreign line (a hand-written
    marker, another tool's note) parses but carries no authority — it must never crash the restart
    path or masquerade as a committed round."""
    # The type test is repeated HERE, not only in `read_ledger`: this is a public function whose own docstring makes
    # the promise, and a caller that builds `rows` from anything but `read_ledger` (a test, a future reader) would
    # otherwise reach `in` on an int (TypeError) or on a str (a SUBSTRING test that ADMITS the row).
    #
    # Two more shapes a row must hold, or the restart path stops on it each time (Tern batch 25):
    #   * P-1 · `committed_cursor` must be a str. A null one became the next pull's cursor, and
    #     `compact_cursor` stopped with an AttributeError. The row stayed in the ledger, so each restart
    #     stopped at the same point. A row without a cursor is no commit; the restart resumes from the row
    #     before it and pulls that round again.
    #   * P-2 · `round`, when present, must be a dict. `_row_key` reads `row.get("round", {}).get(...)`, and
    #     on a list or a str that second `.get` stops with an AttributeError.
    #   * `round_seq` must be an int (board #19366, N3). `sync_spool` adds 1 to the last one, and a str
    #     or a null there stopped each pass with a TypeError. A bool is an int in Python and is no count.
    #   * `round.from` and `round.sha256` must each be a str or absent (board #22599, S4). They are the
    #     dedupe key, and a list or a dict there stopped each pass with `TypeError: unhashable type`.
    return [
        r
        for r in rows
        if isinstance(r, dict)
        and isinstance(r.get("committed_cursor"), str)
        and isinstance(r.get("round_seq"), int)
        and not isinstance(r.get("round_seq"), bool)
        and isinstance(r.get("round", {}), dict)
        and all(isinstance(part, (str, type(None))) for part in _row_key(r))
    ]


def last_committed_cursor(root: str, spool_type: str | None = None) -> str | None:
    """The fromDateTime the NEXT pull starts from — the restart authority (brief §3).

    `spool_type` reads ONE type's cursor (WU2). Absent, it reads the last committed row of any type,
    which is what a one-type box has always meant by "the cursor". A many-type ledger has no single
    cursor, so a caller there names the type it means."""
    rows = committed_rows(read_ledger(root))
    if spool_type is not None:
        # An untyped row counts for every type — see `sync_spool` for why that absence is read this way.
        rows = [r for r in rows if r.get("spool_type") in (None, spool_type)]
    return rows[-1]["committed_cursor"] if rows else None


def _row_key(row: dict) -> tuple:
    return (row.get("round", {}).get("from"), row.get("round", {}).get("sha256"))


def make_row(
    *,
    device: str | None,
    session: str | None,
    spool_type: str,
    cursor_in: str,
    committed_cursor: str,
    round_seq: int,
    data: bytes,
    status: str,
    filename: str,
    wall=None,
    mono=None,
) -> dict:
    """One committed-round ledger line (brief §3 schema + the co-signed contract additions).

    Cursors are VERBATIM device stamps — no localisation here (Clock Contract: the consumer owns
    that step). Clocks are injectable for deterministic tests."""
    wall_iso = wall() if wall is not None else datetime.now(timezone.utc).isoformat()
    mono_s = mono() if mono is not None else time.monotonic()
    return {
        "ts": wall_iso,
        "mono": mono_s,
        "device": device,
        "session": session,
        "spool_type": spool_type,
        "committed_cursor": committed_cursor,
        "round_seq": round_seq,
        "file": filename,
        "round": {"from": cursor_in, "bytes": len(data), "sha256": sha256_bytes(data), "status": status},
    }


def append_ledger(root: str, row: dict) -> None:
    """Append one row, byte-stable (sorted keys — two identical rows serialize identically, the §20
    determinism contract), flushed and fsynced so a committed cursor survives power loss.

    A torn last line gets its newline first (board #22599, S1 and S2). Without it the new row joined the
    torn bytes on one line that no reader parses. A restart then read a later row of the same pass, so
    the committed file of the lost row never got a row, and a consumer reads the ledger only."""
    path = ledger_path(root)
    torn_tail.end_torn_line(path)
    with open(path, "a", encoding="utf-8") as fh:
        fh.write(json.dumps(row, sort_keys=True) + "\n")
        fh.flush()
        os.fsync(fh.fileno())


def write_part(root: str, filename: str, data: bytes) -> str:
    """Stage the reassembled round under incomplete/ — the final name NEVER holds partial content."""
    ensure_layout(root)
    part = os.path.join(root, INCOMPLETE_DIR, filename + ".part")
    with open(part, "wb") as fh:
        fh.write(data)
        fh.flush()
        os.fsync(fh.fileno())
    return part


def promote(root: str, part_path: str, filename: str, *, expected_sha: str, expected_len: int) -> str:
    """Validate then atomically promote a staged round (C2/C3/C4).

    Validation RE-READS the staged bytes (a torn or corrupted `.part` fails here and never
    promotes). If the committed name already exists — the C3 crash window, or the steady-state
    re-poll — the existing bytes are sha-verified and ADOPTED; a mismatch is a SpoolConflictError,
    never an overwrite."""
    final = os.path.join(root, COMMITTED_DIR, filename)
    if os.path.exists(final):
        with open(final, "rb") as fh:
            existing = fh.read()
        if sha256_bytes(existing) != expected_sha:
            raise SpoolConflictError(f"{filename}: committed bytes differ from this round — refusing to overwrite")
        if os.path.exists(part_path):
            os.remove(part_path)
        return final
    with open(part_path, "rb") as fh:
        staged = fh.read()
    if len(staged) != expected_len or sha256_bytes(staged) != expected_sha:
        raise SpoolValidationError(
            f"{filename}: staged round failed validation (len {len(staged)} vs {expected_len}) — not promoting"
        )
    os.replace(part_path, final)
    dir_fd = os.open(os.path.join(root, COMMITTED_DIR), os.O_RDONLY)
    try:
        os.fsync(dir_fd)
    finally:
        os.close(dir_fd)
    return final


async def sync_spool(
    pull_round,
    root: str,
    *,
    device: str | None,
    session: str | None,
    spool_type: str = "Summary",
    epoch_start: str,
    max_rounds: int | None = 64,
    max_bytes: int | None = None,
    revalidate=None,
    on_transition=None,
    wall=None,
    mono=None,
) -> dict:
    """Drive one transactional sync pass: rounds from the last committed cursor to a terminal.

    `pull_round(spool_type, from_dt) -> (bytes, more, next_from)` is INJECTED (production binds
    `as11_pull.pull_spool_round` over an established link; tests bind a script) and is expected to
    raise `As11Error` on the device's ERROR_DATA_UNAVAILABLE terminal and ordinary transport
    exceptions on link loss. This module makes exactly ONE pass — retrying a recoverable stop is
    the recovery driver's decision (P5), not a hidden loop here (spec §31).

    TWO BOUNDS, and at least one of them must exist (WU8). `max_rounds` caps the ROUND COUNT;
    `max_bytes` caps the committed BYTES of this pass. A waveform selector serves far more bytes per
    night than the Summary spool, so a round cap tuned for Summary either truncates the night or has
    to be guessed; the byte budget bounds the pass by the thing that actually grows. `max_rounds=None`
    therefore means "bound this pass by bytes alone", and both absent raises rather than looping
    forever. The budget is read AFTER a round commits, so it never discards retrieved bytes, and the
    committed cursor it leaves behind is where the next pass resumes — a budget stop loses no span.

    `on_transition(step, reason)` is an optional seam the announced daemon wiring binds to the real
    `cpap_acq.AcqLifecycle` (brief §2's state mapping); the module itself stays pure.
    `revalidate(cursor)` is the between-rounds guard seam (brief §6) — absent by default because the
    hardware evidence predicts the committed cursor survives a reconnect; if tomorrow's capture
    refutes that, the guard lands here without touching the loop.
    """
    if max_rounds is None and max_bytes is None:
        # An unbounded round loop against a device that can keep answering MORE_DATA_PENDING is not a
        # pass, it is a night. One of the two bounds must be a number.
        raise ValueError("sync_spool needs max_rounds or max_bytes — a pull with no bound is not a pass")
    if max_bytes is not None and max_bytes <= 0:
        raise ValueError("max_bytes must be a positive byte count")
    if max_rounds is not None and max_rounds <= 0:
        # A pass of no rounds announced SYNCING and then stated `max-rounds` with nothing asked.
        raise ValueError("max_rounds must be a positive round count")
    ensure_layout(root)
    all_rows = committed_rows(read_ledger(root))
    # WU2 · ONE CURSOR PER TYPE. The ledger holds every type's rows, so `all_rows[-1]` is the last row
    # of ANY type. Reading that row as THIS type's restart authority hands type B's address to type A
    # the first night a second type is configured, and the span between them is never pulled again.
    # The dedupe set is filtered for the same reason: two types can serve identical bytes at one
    # address (the name is content-addressed, so they share the file), and type B must still commit
    # its own row, or its cursor never leaves `epoch_start`.
    #
    # A row that names NO type stays authoritative for EVERY type. Absence of a type claim is not a
    # claim of a different type (§∅), and `make_row` has always written the field — so such a row is
    # a hand-written or foreign line, and the guards that read it are load-bearing: an unzoned cursor
    # on one must still STOP the pass (CLK-cpap_spool-2) rather than drop out of the population.
    rows = [r for r in all_rows if r.get("spool_type") in (None, spool_type)]
    seen = {_row_key(r) for r in rows}
    # The sequence stays LEDGER-WIDE: it orders the FILE, not a type. Per-type numbering would give
    # two rows one `round_seq`, and a reader that keys on it would drop one of them.
    # The highest one and not the last one: after a foreign line with a low number, the last one plus 1
    # gave a number that an earlier row already has.
    round_seq = max((r["round_seq"] for r in all_rows), default=-1) + 1
    cursor = rows[-1]["committed_cursor"] if rows else epoch_start
    # Heterogeneous by design — two counters, a cursor, and two nullable outcome slots. Without the
    # annotation mypy joins the literal's value types to `object | None`, so `summary["bytes"] += len(...)`
    # read as `None + int` AND `str + int` on the same line: four errors from one un-annotated literal,
    # none of them a real defect.
    summary: dict[str, Any] = {"rounds_committed": 0, "bytes": 0, "cursor": cursor, "stopped": None, "failure": None}
    if on_transition is not None:
        on_transition("SYNCING", f"spool sync from {cursor}")
    if not zoned_cursor(cursor):
        # C3 (Tern batch 27). The start cursor is the last committed one, or `epoch_start` on an empty
        # ledger. With no trailing Z it is no device stamp, so the pass pulls nothing and names the stop.
        return _unzoned(summary, spool_type, cursor, on_transition)
    # The ROUND source, not a hand-advanced index — such an index times out under the mutation gate
    # instead of failing (§🐍), and `while True` would leave an exit arc no test can reach. `range`
    # exhausts into the `else` below and names `max-rounds`; `count()` never exhausts, which is what
    # "bound this pass by bytes alone" means (WU8). The refusal above is why `count()` is never
    # reached with no budget beside it.
    rounds = itertools.count() if max_rounds is None else range(max_rounds)
    # Each address that this pass asked (board #22599, S6). A skip adds no byte, so the byte budget does
    # not end a pass of skips: two committed rounds that each point at the other gave a pass with no end
    # when `max_rounds` is None.
    asked: set[str] = set()
    for _ in rounds:
        asked.add(cursor)
        if revalidate is not None:
            revalidate(cursor)
        try:
            body, more, next_from = await pull_round(spool_type, cursor)
        except Exception as exc:  # noqa: BLE001 — classified below, never swallowed
            if any(base.__name__ == "As11Error" for base in type(exc).__mro__):
                # By NAME, so that this module needs no import of the protocol module, and over each base
                # class: a subclass read as a transport fault, and a driver tries that one again.
                # The device's error terminal (C5): non-recoverable — the driver must STOP, not loop.
                summary["stopped"] = "data-unavailable"
                summary["failure"] = FailureClass.PROTOCOL_FAILURE.label
                if on_transition is not None:
                    on_transition("ERROR", f"spool {spool_type}: {exc}")
                return summary
            # Link loss / timeout: recoverable — the partial round (if any) is DISCARDED WHOLESALE
            # (a post-drop buffered tail makes a partial fragment set untrustworthy, audit §7.3) and
            # the SAME uncommitted cursor is re-pulled next pass (the re-serve pin).
            summary["stopped"] = "transport"
            summary["failure"] = FailureClass.TRANSPORT_FAILURE.label
            if on_transition is not None:
                on_transition("RECOVERING", f"spool {spool_type}: {exc}")
            return summary
        if not isinstance(body, bytes):
            # An answer with no body. The hash below raised a TypeError out of the pass, with no stop word.
            summary["stopped"] = "no-body"
            summary["failure"] = FailureClass.PROTOCOL_FAILURE.label
            if on_transition is not None:
                on_transition("ERROR", f"spool {spool_type}: the round carries no bytes but {type(body).__name__}")
            return summary
        if not more and not body:
            # The device has nothing after this address. A row for it named a file of 0 bytes as a round.
            # With MORE an empty round still commits, because its next address is the only way on.
            summary["stopped"] = "no-new-data"
            if on_transition is not None:
                on_transition("VERIFIED", f"spool {spool_type}: no new data at {cursor}")
            break
        if more and not (isinstance(next_from, str) and next_from):
            # P-1 (Tern batch 25). MORE_DATA_PENDING with no usable next address. Committing it wrote
            # `committed_cursor: null`, and the restart then stopped on that row each time. Refuse before
            # any part file or ledger line, so the committed cursor stays where it was. A pull that names
            # no address is a device answer we cannot follow, so it is a protocol stop and not a
            # transport stop.
            summary["stopped"] = "no-next-cursor"
            summary["failure"] = FailureClass.PROTOCOL_FAILURE.label
            if on_transition is not None:
                on_transition("ERROR", f"spool {spool_type}: MORE_DATA_PENDING with next address {next_from!r}")
            return summary
        if more and not zoned_cursor(next_from):
            # C3 (Tern batch 27). A next address with no trailing Z would become the committed cursor.
            # Refuse it before any part file or ledger line, as P-1 does for a missing address.
            return _unzoned(summary, spool_type, next_from, on_transition)
        sha = sha256_bytes(body)
        status = STATUS_MORE if more else STATUS_DONE
        filename = round_filename(cursor, sha)
        committed_cursor = next_from if more else cursor
        if (cursor, sha) in seen:
            # This exact round is already committed: never re-promote it, never duplicate its line.
            # But an already-committed round can still carry the device's MORE signal pointing PAST
            # itself, and that is the STEADY STATE, not an edge case: a NO_MORE row's
            # committed_cursor is its OWN input (there was nothing to advance to), so the next pass
            # necessarily re-asks the committed address — and once later data exists the device
            # answers with the same bytes plus a NEW nextSpoolAddress. Reading that as "no new data"
            # parks the sync on that address permanently while the log says the pull completed.
            # Consume the signal instead: skip the committed round and keep going.
            #
            # Only the IN-LOOP cursor moves here. The COMMITTED cursor still advances solely via
            # append_ledger below, so it can never cross a span that was not actually retrieved —
            # a crash mid-skip resumes from the unchanged ledger cursor and simply re-skips.
            # `next_from not in asked` is load-bearing: a device that re-serves a round while pointing
            # at the SAME address, or at an address that this pass asked before, must still terminate,
            # not spin to max_rounds. `more` here means that `next_from` is a zoned stamp (tested above).
            if more and next_from not in asked:
                summary["cursor"] = next_from
                cursor = next_from
                continue
            summary["stopped"] = "no-new-data"
            summary["cursor"] = committed_cursor
            if on_transition is not None:
                if more:
                    # The device says that data is pending and names only an address of this pass. The
                    # pass ends, and the span is not complete, so the word is that of the byte budget.
                    why = f"more data pending, and {next_from} was asked before in this pass"
                    on_transition("SYNCING", f"spool {spool_type}: {why}")
                else:
                    on_transition("VERIFIED", f"spool {spool_type}: no new data at {cursor}")
            break
        part = write_part(root, filename, body)
        promote(root, part, filename, expected_sha=sha, expected_len=len(body))
        row = make_row(
            device=device,
            session=session,
            spool_type=spool_type,
            cursor_in=cursor,
            committed_cursor=committed_cursor,
            round_seq=round_seq,
            data=body,
            status=status,
            filename=filename,
            wall=wall,
            mono=mono,
        )
        append_ledger(root, row)
        seen.add((cursor, sha))
        round_seq += 1
        summary["rounds_committed"] += 1
        summary["bytes"] += len(body)
        summary["cursor"] = committed_cursor
        if not more:
            summary["stopped"] = "no-more-data"
            if on_transition is not None:
                on_transition("VERIFIED", f"spool {spool_type}: sync complete at {committed_cursor}")
            break
        # The budget reads AFTER the commit and AFTER the device's own terminal, so `no-more-data`
        # outranks it: a pass that finished the span reports finishing it, not a bound it also met.
        if max_bytes is not None and summary["bytes"] >= max_bytes:
            summary["stopped"] = "byte-budget"
            if on_transition is not None:
                on_transition("SYNCING", f"spool {spool_type}: byte budget at {committed_cursor}")
            break
        cursor = committed_cursor
    else:
        summary["stopped"] = "max-rounds"
    return summary


def _unzoned(summary: dict, spool_type: str, cursor, on_transition) -> dict:
    """Stop the pass on a cursor that is no device stamp with a trailing Z (C3). A protocol stop."""
    summary["stopped"] = "unzoned-cursor"
    summary["failure"] = FailureClass.PROTOCOL_FAILURE.label
    if on_transition is not None:
        on_transition("ERROR", f"spool {spool_type}: cursor {cursor!r} is no device stamp with a trailing Z")
    return summary
