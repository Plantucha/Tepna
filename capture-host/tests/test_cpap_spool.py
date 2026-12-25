# tepna-capture — tests/test_cpap_spool.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# P4's planted controls (brief §5, C1–C5) plus the unit surface. Every control is a chaos injection
# with a PRE-STATED pass; the crash-window controls drive the module's own internals to the exact
# boundary and then abandon, exactly as a kill would.

import asyncio
import json
import os

import pytest

import cpap_spool as sp
from cpap_acq import FailureClass


class FakeAs11Error(RuntimeError):
    """Name-matched stand-in for as11_pull.As11Error (the module classifies by type name so it
    needs no import of the protocol module — same decoupling as the injected transport)."""


FakeAs11Error.__name__ = "As11Error"

T0 = "2026-01-01T00:00:00Z"
T1 = "2026-08-14T16:00:00Z"
T2 = "2026-08-20T09:30:00Z"


def scripted(rounds):
    """pull_round fake driven by a list of (bytes|Exception, more, next_from). Counts calls."""
    calls = []

    async def pull(spool_type, from_dt):
        calls.append((spool_type, from_dt))
        body, more, nxt = rounds[len(calls) - 1]
        if isinstance(body, Exception):
            raise body
        return body, more, nxt

    pull.calls = calls
    return pull


def run(coro):
    # NOT `get_event_loop_policy().new_event_loop()`. The policy system is deprecated in 3.14 and
    # removed in 3.16, and the default policy's factory IS `asyncio.new_event_loop` — same loop, no
    # warning. This matches the seven other test files that call `new_event_loop` directly.
    return asyncio.new_event_loop().run_until_complete(coro)


def committed_files(root):
    d = os.path.join(root, sp.COMMITTED_DIR)
    return sorted(os.listdir(d)) if os.path.isdir(d) else []


def sync(root, pull, **kw):
    kw.setdefault("device", "AS11-1")
    kw.setdefault("session", "acq-1")
    kw.setdefault("epoch_start", T0)
    kw.setdefault("wall", lambda: "2026-08-23T22:00:00+00:00")
    kw.setdefault("mono", lambda: 123.0)
    return run(sp.sync_spool(pull, root, **kw))


# ── the happy chain ───────────────────────────────────────────────────────────


def test_two_rounds_commit_and_the_cursor_walks_the_chain(tmp_path):
    root = str(tmp_path)
    pull = scripted([(b"round-one", True, T1), (b"round-two", False, None)])
    s = sync(root, pull)
    assert s["rounds_committed"] == 2 and s["stopped"] == "no-more-data"
    rows = sp.read_ledger(root)
    assert [r["round"]["from"] for r in rows] == [T0, T1]
    # committed_cursor is the fromDateTime to pull NEXT — never the round's own input
    assert rows[0]["committed_cursor"] == T1
    # a NO_MORE round re-arms its OWN cursor for the next sync
    assert rows[1]["committed_cursor"] == T1
    assert pull.calls == [("Summary", T0), ("Summary", T1)]
    assert [r["round_seq"] for r in rows] == [0, 1]  # increments by exactly one within a pass
    assert len(committed_files(root)) == 2


def test_restart_resumes_from_the_last_committed_cursor_not_epoch(tmp_path):
    root = str(tmp_path)
    sync(root, scripted([(b"a", True, T1)]), max_rounds=1)
    pull2 = scripted([(b"b", False, None)])
    s = sync(root, pull2)
    assert pull2.calls[0] == ("Summary", T1)
    assert s["stopped"] == "no-more-data"


def test_cursors_are_verbatim_device_stamps_z_included(tmp_path):
    """C3 (Tern batch 27): the old form of this test passed for any string, because T0 ends with Z.
    The device's millisecond stamp must stay verbatim too."""
    root = str(tmp_path)
    ms = "2026-08-14T16:00:00.000Z"
    sync(root, scripted([(b"x", True, ms), (b"y", False, None)]), max_rounds=2)
    row = sp.read_ledger(root)[0]
    assert row["round"]["from"] == T0 and row["committed_cursor"] == ms
    assert sp.read_ledger(root)[1]["round"]["from"] == ms
    assert row["spool_type"] == "Summary"  # stream identity in every row (contract §3a)
    assert row["file"] in committed_files(root)  # row ⇒ named file exists


def test_max_rounds_bounds_the_pass(tmp_path):
    root = str(tmp_path)
    pull = scripted([(b"a", True, T1), (b"b", True, T2), (b"c", True, "2026-08-21T00:00:00Z")])
    s = sync(root, pull, max_rounds=3)
    assert s["stopped"] == "max-rounds" and s["rounds_committed"] == 3


# ── C1 · kill mid-round: the .part stays, no line, re-pull promotes clean ─────


def test_C1_kill_mid_round_leaves_part_and_repull_promotes_byte_identical(tmp_path):
    root = str(tmp_path)
    body = b"interrupted-round"
    sha = sp.sha256_bytes(body)
    name = sp.round_filename(T0, sha)
    sp.write_part(root, name, body)  # staged…
    # …and the process dies here: no promote, no ledger line.
    assert sp.read_ledger(root) == [] and committed_files(root) == []
    assert os.path.exists(os.path.join(root, sp.INCOMPLETE_DIR, name + ".part"))
    # next run: the device re-serves the SAME cursor byte-identically (the hardware pin)
    s = sync(root, scripted([(body, False, None)]))
    assert s["rounds_committed"] == 1
    assert committed_files(root) == [name]
    assert len(sp.read_ledger(root)) == 1


# ── C2 · a corrupted round never promotes ─────────────────────────────────────


def test_C2_corrupted_part_fails_validation_and_does_not_promote(tmp_path):
    root = str(tmp_path)
    body = b"good-bytes"
    sha = sp.sha256_bytes(body)
    name = sp.round_filename(T0, sha)
    part = sp.write_part(root, name, body)
    with open(part, "r+b") as fh:  # one flipped byte between stage and promote
        fh.seek(0)
        fh.write(b"X")
    with pytest.raises(sp.SpoolValidationError):
        sp.promote(root, part, name, expected_sha=sha, expected_len=len(body))
    assert committed_files(root) == [] and sp.read_ledger(root) == []


def test_C2_length_mismatch_also_refuses(tmp_path):
    root = str(tmp_path)
    body = b"good-bytes"
    sha = sp.sha256_bytes(body)
    name = sp.round_filename(T0, sha)
    part = sp.write_part(root, name, body)
    with pytest.raises(sp.SpoolValidationError):
        sp.promote(root, part, name, expected_sha=sha, expected_len=len(body) + 1)
    assert committed_files(root) == []


# ── C3 · crash between promote and ledger append: idempotent, no duplicate ────


def test_C3_crash_between_promote_and_ledger_is_idempotent_on_repull(tmp_path):
    root = str(tmp_path)
    body = b"round-bytes"
    sha = sp.sha256_bytes(body)
    name = sp.round_filename(T0, sha)
    part = sp.write_part(root, name, body)
    sp.promote(root, part, name, expected_sha=sha, expected_len=len(body))
    # …crash HERE: promoted file exists, ledger never advanced.
    assert committed_files(root) == [name] and sp.read_ledger(root) == []
    s = sync(root, scripted([(body, False, None)]))
    assert s["rounds_committed"] == 1
    assert committed_files(root) == [name]  # same content-addressed name — adopted, no dup
    assert len(sp.read_ledger(root)) == 1  # the missing line, appended exactly once


# ── C4 · committed content is never overwritten ───────────────────────────────


def test_C4_same_name_different_bytes_refuses_never_overwrites(tmp_path):
    root = str(tmp_path)
    body = b"committed"
    sha = sp.sha256_bytes(body)
    name = sp.round_filename(T0, sha)
    part = sp.write_part(root, name, body)
    final = sp.promote(root, part, name, expected_sha=sha, expected_len=len(body))
    part2 = sp.write_part(root, name, b"different")  # an attacker/partial wearing the same name
    with pytest.raises(sp.SpoolConflictError):
        sp.promote(root, part2, name, expected_sha=sp.sha256_bytes(b"different"), expected_len=len(b"different"))
    with open(final, "rb") as fh:
        assert fh.read() == body  # the evidence survived


def test_C4_by_construction_partials_never_reach_committed(tmp_path):
    root = str(tmp_path)
    sp.write_part(root, "x.bin", b"partial")
    assert committed_files(root) == []  # .part lives only under incomplete/


# ── C5 · the device's error terminal stops, it does not loop ──────────────────


def test_C5_data_unavailable_is_nonrecoverable_and_called_exactly_once(tmp_path):
    root = str(tmp_path)
    pull = scripted([(FakeAs11Error("spool Summary: data unavailable"), None, None)])
    states = []
    s = sync(root, pull, on_transition=lambda st, why: states.append(st))
    assert s["stopped"] == "data-unavailable"
    assert s["failure"] == FailureClass.PROTOCOL_FAILURE.label
    assert len(pull.calls) == 1  # no retry loop
    assert states[-1] == "ERROR"
    assert sp.read_ledger(root) == [] and committed_files(root) == []


# ── transport loss is recoverable and preserves the committed prefix ──────────


def test_transport_loss_midsync_keeps_committed_rounds_and_recoverable_class(tmp_path):
    root = str(tmp_path)
    pull = scripted([(b"first", True, T1), (TimeoutError("link lost"), None, None)])
    states = []
    s = sync(root, pull, on_transition=lambda st, why: states.append(st))
    assert s["rounds_committed"] == 1
    assert s["stopped"] == "transport"
    assert s["failure"] == FailureClass.TRANSPORT_FAILURE.label
    assert states[-1] == "RECOVERING"
    assert sp.last_committed_cursor(root) == T1  # next pass resumes exactly here


# ── steady-state re-poll: no growth, clean stop ───────────────────────────────


def test_repolling_a_no_more_cursor_is_a_noop_not_a_leak(tmp_path):
    root = str(tmp_path)
    body = b"tail-round"
    sync(root, scripted([(body, False, None)]))
    s2 = sync(root, scripted([(body, False, None)]))
    assert s2["stopped"] == "no-new-data" and s2["rounds_committed"] == 0
    assert len(committed_files(root)) == 1
    assert len(sp.read_ledger(root)) == 1  # deduped by (cursor, sha)


def test_a_reserved_round_carrying_more_advances_instead_of_stalling(tmp_path):
    """THE FIELD DEFECT: a NO_MORE row commits its OWN input as committed_cursor, so every later
    pass re-asks that address. Once the spool grows the device re-serves those identical bytes AND
    raises MORE with a new nextSpoolAddress. Firing the dedupe test first dropped that pointer and
    parked a live box for 17 days, reporting "no-new-data" on 22 consecutive pulls."""
    root = str(tmp_path)
    tail = b"tail-round"
    sync(root, scripted([(tail, False, None)]))  # pass 1: committed_cursor == T0 (its own input)
    assert sp.last_committed_cursor(root) == T0
    pull = scripted([(tail, True, T2), (b"grown", False, None)])
    s2 = sync(root, pull)
    assert [c[1] for c in pull.calls] == [T0, T2]  # it FOLLOWED the pointer, not stopped at T0
    assert s2["rounds_committed"] == 1 and s2["stopped"] == "no-more-data"
    assert sp.last_committed_cursor(root) == T2
    rows = sp.read_ledger(root)
    assert len(rows) == 2  # the re-served round added no second line
    assert rows[1]["round"]["from"] == T2
    assert len(committed_files(root)) == 2  # nor a second copy of its bytes


def test_a_skip_leaves_the_committed_cursor_untouched_so_a_crash_mid_skip_only_reskips(tmp_path):
    """The safety property that makes advancing on a re-serve sound: only the IN-LOOP cursor moves.
    The committed cursor advances solely via append_ledger, so it never crosses a span that was not
    actually retrieved — a pass that dies after skipping resumes from the unchanged ledger cursor."""
    root = str(tmp_path)
    tail = b"tail-round"
    sync(root, scripted([(tail, False, None)]))
    s2 = sync(root, scripted([(tail, True, T2), (TimeoutError("link lost"), None, None)]))
    assert s2["stopped"] == "transport"
    assert sp.last_committed_cursor(root) == T0  # NOT T2 — nothing was retrieved there
    assert len(sp.read_ledger(root)) == 1 and len(committed_files(root)) == 1


def test_new_data_at_the_same_cursor_commits_as_a_new_round(tmp_path):
    root = str(tmp_path)
    sync(root, scripted([(b"old-tail", False, None)]))
    s2 = sync(root, scripted([(b"old-tail-plus-new", False, None)]))
    assert s2["rounds_committed"] == 1
    assert len(committed_files(root)) == 2  # different sha → different name, both kept
    rows = sp.read_ledger(root)
    assert [r["round_seq"] for r in rows] == [0, 1]  # seq continues across passes


# ── the between-rounds guard seam (brief §6) ─────────────────────────────────


def test_revalidate_hook_sees_every_cursor_the_loop_trusts(tmp_path):
    root = str(tmp_path)
    seen = []
    sync(root, scripted([(b"a", True, T1), (b"b", False, None)]), revalidate=seen.append)
    assert seen == [T0, T1]  # the localized guard point, exercised


# ── ledger mechanics ─────────────────────────────────────────────────────────


def test_ledger_lines_are_byte_stable_for_identical_rows(tmp_path):
    kw = dict(
        device="d",
        session="s",
        spool_type="Summary",
        cursor_in=T0,
        committed_cursor=T1,
        round_seq=0,
        data=b"x",
        status=sp.STATUS_MORE,
        filename="f.bin",
        wall=lambda: "W",
        mono=lambda: 1.0,
    )
    a = json.dumps(sp.make_row(**kw), sort_keys=True)
    b = json.dumps(sp.make_row(**kw), sort_keys=True)
    assert a == b


def test_torn_ledger_tail_is_skipped_not_fatal(tmp_path):
    root = str(tmp_path)
    sync(root, scripted([(b"a", True, T1)]), max_rounds=1)
    with open(sp.ledger_path(root), "a", encoding="utf-8") as fh:
        fh.write('{"torn": ')  # crash mid-append
    assert sp.last_committed_cursor(root) == T1
    with open(sp.ledger_path(root), "a", encoding="utf-8") as fh:
        fh.write("\n\n")  # blank lines tolerated too
    assert sp.last_committed_cursor(root) == T1


def test_empty_store_reports_no_cursor_and_no_rows(tmp_path):
    root = str(tmp_path)
    assert sp.read_ledger(root) == []
    assert sp.last_committed_cursor(root) is None


# ── names and cursors ────────────────────────────────────────────────────────


def test_round_filename_is_content_addressed_and_fs_safe():
    a = sp.round_filename(T1, "a" * 64)
    b = sp.round_filename(T1, "b" * 64)
    assert a != b and a.startswith("20260814T160000Z-")
    assert ":" not in a and "/" not in a


def test_compact_cursor_strips_only_separators():
    assert sp.compact_cursor(T1) == "20260814T160000Z"


def test_default_clocks_produce_wall_iso_and_monotonic(tmp_path):
    row = sp.make_row(
        device="d",
        session="s",
        spool_type="Summary",
        cursor_in=T0,
        committed_cursor=T1,
        round_seq=0,
        data=b"x",
        status=sp.STATUS_DONE,
        filename="f.bin",
    )
    assert "T" in row["ts"] and isinstance(row["mono"], float)


# ── branch closure: every callback and adopt arm, both ways ──────────────────


def test_adopt_with_no_part_file_still_returns_committed(tmp_path):
    root = str(tmp_path)
    body = b"already-there"
    sha = sp.sha256_bytes(body)
    name = sp.round_filename(T0, sha)
    part = sp.write_part(root, name, body)
    final = sp.promote(root, part, name, expected_sha=sha, expected_len=len(body))
    ghost = os.path.join(root, sp.INCOMPLETE_DIR, "ghost.part")  # never created
    assert sp.promote(root, ghost, name, expected_sha=sha, expected_len=len(body)) == final


def test_C5_without_a_lifecycle_callback_still_stops_cleanly(tmp_path):
    root = str(tmp_path)
    pull = scripted([(FakeAs11Error("nope"), None, None)])
    s = sync(root, pull)
    assert s["stopped"] == "data-unavailable" and len(pull.calls) == 1


def test_transport_loss_without_a_callback_still_classifies(tmp_path):
    root = str(tmp_path)
    s = sync(root, scripted([(OSError("gone"), None, None)]))
    assert s["stopped"] == "transport"
    assert s["failure"] == FailureClass.TRANSPORT_FAILURE.label


def test_happy_path_with_lifecycle_reports_syncing_then_verified(tmp_path):
    root = str(tmp_path)
    states = []
    s = sync(root, scripted([(b"only", False, None)]), on_transition=lambda st, why: states.append(st))
    assert s["stopped"] == "no-more-data"
    assert states == ["SYNCING", "VERIFIED"]


def test_a_foreign_valid_json_ledger_row_is_tolerated_not_fatal(tmp_path):
    root = str(tmp_path)
    sync(root, scripted([(b"a", True, T1)]), max_rounds=1)
    with open(sp.ledger_path(root), "a", encoding="utf-8") as fh:
        fh.write('{"note": "hand-written maintenance marker"}\n')
    # the foreign row has no "round" — dedupe must treat it as no-identity, never crash
    s2 = sync(root, scripted([(b"b", False, None)]))
    assert s2["rounds_committed"] == 1
    assert sp.last_committed_cursor(root) == T1


# ── survivor killers: payloads, defaults, and the windows coverage missed ────


def test_garbage_mid_ledger_does_not_stop_reading_later_rows(tmp_path):
    root = str(tmp_path)
    sync(root, scripted([(b"a", True, T1)]), max_rounds=1)
    with open(sp.ledger_path(root), "a", encoding="utf-8") as fh:
        fh.write("not-json-at-all\n")
    sync(root, scripted([(b"b", False, None)]))
    rows = sp.read_ledger(root)
    assert len(rows) == 2  # the row AFTER the garbage was read (continue, not break)
    assert sp.last_committed_cursor(root) == T1


def test_conflict_and_validation_errors_name_the_file_and_lengths(tmp_path):
    root = str(tmp_path)
    body = b"committed"
    sha = sp.sha256_bytes(body)
    name = sp.round_filename(T0, sha)
    part = sp.write_part(root, name, body)
    sp.promote(root, part, name, expected_sha=sha, expected_len=len(body))
    part2 = sp.write_part(root, name, b"different")
    with pytest.raises(sp.SpoolConflictError, match=name):
        sp.promote(root, part2, name, expected_sha=sp.sha256_bytes(b"different"), expected_len=9)
    part3 = sp.write_part(root, "other.bin", b"12345")
    with pytest.raises(sp.SpoolValidationError, match=r"other\.bin.*len 5 vs 6"):
        sp.promote(root, part3, "other.bin", expected_sha=sp.sha256_bytes(b"12345"), expected_len=6)


def test_ledger_rows_carry_the_full_payload_from_a_sync_pass(tmp_path):
    root = str(tmp_path)
    sync(root, scripted([(b"one", True, T1), (b"two", False, None)]))
    rows = sp.read_ledger(root)
    for row in rows:
        assert row["device"] == "AS11-1" and row["session"] == "acq-1"
        assert row["ts"] == "2026-08-23T22:00:00+00:00"  # the injected wall clock, not a real one
        assert row["mono"] == 123.0
    assert rows[0]["round"]["status"] == sp.STATUS_MORE
    assert rows[1]["round"]["status"] == sp.STATUS_DONE


def test_default_wall_clock_is_utc_iso(tmp_path):
    row = sp.make_row(
        device="d",
        session="s",
        spool_type="Summary",
        cursor_in=T0,
        committed_cursor=T1,
        round_seq=0,
        data=b"x",
        status=sp.STATUS_DONE,
        filename="f.bin",
    )
    assert row["ts"].endswith("+00:00")  # timezone-aware UTC, not a naive or local stamp


def test_in_pass_dedupe_stops_a_device_looping_on_one_cursor(tmp_path):
    root = str(tmp_path)
    body = b"same-round"
    pull = scripted([(body, True, T0), (body, True, T0)])  # device re-serves the SAME cursor
    s = sync(root, pull)
    assert s["stopped"] == "no-new-data"
    assert len(sp.read_ledger(root)) == 1  # one line, not a duplicate per lap
    assert len(pull.calls) == 2


def test_three_rounds_sequence_exactly(tmp_path):
    root = str(tmp_path)
    s = sync(root, scripted([(b"a", True, T1), (b"b", True, T2), (b"c", False, None)]))
    assert s["rounds_committed"] == 3
    assert [r["round_seq"] for r in sp.read_ledger(root)] == [0, 1, 2]


def test_default_max_rounds_is_exactly_64(tmp_path):
    root = str(tmp_path)
    cursors = [f"2026-01-01T00:{i:02d}:{j:02d}Z" for i in range(60) for j in range(60)]
    rounds = [(f"r{i}".encode(), True, cursors[i]) for i in range(70)]
    pull = scripted(rounds)
    s = sync(root, pull)  # no max_rounds argument — the default governs
    assert s["stopped"] == "max-rounds"
    assert s["rounds_committed"] == 64 and len(pull.calls) == 64


def test_blank_line_mid_ledger_does_not_stop_reading(tmp_path):
    root = str(tmp_path)
    sync(root, scripted([(b"a", True, T1)]), max_rounds=1)
    with open(sp.ledger_path(root), "a", encoding="utf-8") as fh:
        fh.write("\n")  # a blank line BETWEEN rows, not at the tail
    sync(root, scripted([(b"b", False, None)]))
    assert len(sp.read_ledger(root)) == 2  # the row after the blank was read (continue, not break)


def test_promote_never_touches_the_process_cwd(tmp_path, monkeypatch):
    """The dir-fsync must target ROOT's committed/, never a path relative to whatever cwd the
    process happens to have. Run from a guaranteed-clean cwd so a stray ./committed (e.g. left in
    a shared harness workdir by an earlier fault) cannot shield a wrong-path regression."""
    root = str(tmp_path / "store")
    clean_cwd = tmp_path / "elsewhere"
    clean_cwd.mkdir()
    monkeypatch.chdir(clean_cwd)
    body = b"cwd-proof"
    sha = sp.sha256_bytes(body)
    name = sp.round_filename(T0, sha)
    part = sp.write_part(root, name, body)
    sp.promote(root, part, name, expected_sha=sha, expected_len=len(body))
    assert not (clean_cwd / sp.COMMITTED_DIR).exists()  # nothing leaked into the cwd
    assert os.path.exists(os.path.join(root, sp.COMMITTED_DIR, name))


# ══ A PARSEABLE NON-OBJECT IS NOT A LEDGER ROW (2026-10-06) ════════════════════════════════════════
# `committed_rows`'s docstring already stated the contract: "A VALID-JSON foreign line (a hand-written
# marker, another tool's note) parses but carries no authority — it must never crash the restart path or
# masquerade as a committed round." Both halves failed, measured on main before the gate was written.


def test_a_bare_NUMBER_in_the_ledger_does_not_crash_the_restart_path(tmp_path):
    """The CRASH half. A line of `42` parses, so `except ValueError` never sees it; it reaches
    `"committed_cursor" in r` and raises `TypeError: argument of type 'int' is not iterable` — out of
    `last_committed_cursor`, which is the restart authority. One foreign line would stall every
    subsequent pull, and the traceback names a membership test rather than the ledger."""
    root = str(tmp_path)
    p = sp.ledger_path(root)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, "w", encoding="utf-8") as fh:
        fh.write(json.dumps({"round_seq": 1, "committed_cursor": "2026-10-01T00:00:00Z"}) + "\n")
        fh.write("42\n")
    assert [type(r).__name__ for r in sp.read_ledger(root)] == ["dict"], "the non-object must not be read"
    assert sp.last_committed_cursor(root) == "2026-10-01T00:00:00Z"


def test_a_JSON_STRING_containing_the_key_names_does_not_MASQUERADE_as_a_committed_row(tmp_path):
    """🔴 THE WORSE HALF, and the one a type check is the only defence against. `"committed_cursor" in r`
    on a **str** is a SUBSTRING test, so the line `"committed_cursor round_seq"` is ADMITTED by
    `committed_rows` as a committed round. It then fails in `rows[-1]["committed_cursor"]` on string
    indices — but a different string could have been admitted and then INDEXED successfully by accident,
    which is a wrong cursor rather than an error.

    ⚠️ This is why the gate is `isinstance`, not a `try/except` around the membership test: the failure
    is not that the operation raises, it is that it SUCCEEDS on the wrong type."""
    root = str(tmp_path)
    p = sp.ledger_path(root)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, "w", encoding="utf-8") as fh:
        fh.write(json.dumps({"round_seq": 1, "committed_cursor": "2026-10-01T00:00:00Z"}) + "\n")
        fh.write(json.dumps("committed_cursor round_seq") + "\n")
    rows = sp.read_ledger(root)
    assert [type(r).__name__ for r in rows] == ["dict"], f"a string was read as a row: {rows}"
    assert sp.committed_rows(rows) == [{"round_seq": 1, "committed_cursor": "2026-10-01T00:00:00Z"}]
    assert sp.last_committed_cursor(root) == "2026-10-01T00:00:00Z", "the real cursor must still win"


def test_a_LIST_line_is_skipped_too_and_the_real_rows_survive(tmp_path):
    """The third parseable shape, and the ordering half: a foreign line BETWEEN two real rows must not
    cost the rows around it. Losing the tail to one bad line is the failure `read_ledger`'s own
    docstring exists to prevent, and a type gate must not reintroduce it."""
    root = str(tmp_path)
    p = sp.ledger_path(root)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, "w", encoding="utf-8") as fh:
        fh.write(json.dumps({"round_seq": 1, "committed_cursor": "A"}) + "\n")
        fh.write("[1, 2, 3]\n")
        fh.write(json.dumps({"round_seq": 2, "committed_cursor": "B"}) + "\n")
    rows = sp.read_ledger(root)
    assert [r.get("round_seq") for r in rows] == [1, 2], rows
    assert sp.last_committed_cursor(root) == "B", "the row AFTER the foreign line must still be read"


def test_committed_rows_is_PUBLIC_so_it_gates_at_its_OWN_boundary():
    """🔴 THE HOLE IN MY FIRST VERSION OF THIS UNIT, found by Muse's Hypothesis properties.

    I gated `read_ledger` and argued in the PR that `committed_rows` was deliberately NOT double-gated —
    "the gate is at the reader, where the type enters the system" — on the grounds that a redundant check
    invites an unkillable mutant. That reasoning was wrong, and the reason is specific:
    **`committed_rows` is PUBLIC and its docstring makes the promise itself** ("it must never crash the
    restart path or masquerade as a committed round"). A function that states a contract owns enforcing
    it at its own boundary; the check is not redundant with the reader's, it is the contract's.

    Muse's third property calls it DIRECTLY with a mixed list and it raised
    `TypeError: argument of type 'int' is not iterable` — the reader gate cannot help a caller that does
    not go through the reader, and `last_committed_cursor` is not the only caller it can ever have.

    ⚠️ And the str case is still the dangerous one at this boundary: `"committed_cursor" in r` on a str
    is a SUBSTRING test, so `'x committed_cursor y round_seq z'` was ADMITTED as a committed round."""
    mixed = [
        42,
        "x committed_cursor y round_seq z",
        {"round_seq": 1, "committed_cursor": "A"},
        None,
        [1, 2],
        3.5,
    ]
    assert sp.committed_rows(mixed) == [{"round_seq": 1, "committed_cursor": "A"}]
    # every non-dict shape, alone, must be a no-op rather than a raise
    for one in (42, "x committed_cursor y round_seq z", None, [1, 2], 3.5, True):
        assert sp.committed_rows([one]) == [], one


# ── Tern batch 25, unit C1 ─────────────────────────────────────────────────────────────────────────
# P-1: a MORE_DATA_PENDING round with no usable next address committed `committed_cursor: null`, and
# each restart then stopped on that row. P-2: a row whose `round` is not a dict stopped `_row_key`.


def _ledger_lines(root):
    p = sp.ledger_path(root)
    if not os.path.exists(p):
        return []
    with open(p, encoding="utf-8") as fh:
        return [json.loads(x) for x in fh if x.strip()]


@pytest.mark.parametrize("bad", [None, "", 20260814, ["2026-08-20T09:30:00Z"]])
def test_more_pending_with_no_usable_next_address_commits_nothing_and_stops_named(tmp_path, bad):
    root = str(tmp_path)
    seen = []
    pull = scripted([(b"round-one", True, bad)])
    summary = sync(root, pull, on_transition=lambda step, reason: seen.append(step))
    assert summary["stopped"] == "no-next-cursor"
    assert summary["failure"] == "protocol_failure"
    assert summary["rounds_committed"] == 0
    assert summary["cursor"] == T0
    assert _ledger_lines(root) == []
    assert committed_files(root) == []
    assert seen == ["SYNCING", "ERROR"]
    assert len(pull.calls) == 1


def test_a_refused_next_address_leaves_the_restart_on_the_last_good_cursor(tmp_path):
    """The second pass must pull the same address again, not stop where the first pass stopped."""
    root = str(tmp_path)
    sync(root, scripted([(b"one", True, T1), (b"two", True, None)]))
    assert [r["committed_cursor"] for r in _ledger_lines(root)] == [T1]
    assert sp.last_committed_cursor(root) == T1
    pull = scripted([(b"two", False, None)])
    summary = sync(root, pull)
    assert pull.calls == [("Summary", T1)]
    assert summary["stopped"] == "no-more-data"


def test_a_null_cursor_row_already_in_the_ledger_is_no_commit(tmp_path):
    """A ledger that an older build poisoned: the restart skips the null row and resumes from the row before it."""
    root = str(tmp_path)
    p = sp.ledger_path(root)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, "w", encoding="utf-8") as fh:
        fh.write(json.dumps({"round_seq": 0, "committed_cursor": T1, "round": {"from": T0, "sha256": "a"}}) + "\n")
        fh.write(json.dumps({"round_seq": 1, "committed_cursor": None, "round": {"from": T1, "sha256": "b"}}) + "\n")
    assert sp.last_committed_cursor(root) == T1
    pull = scripted([(b"again", False, None)])
    summary = sync(root, pull)
    assert pull.calls == [("Summary", T1)]
    assert summary["stopped"] == "no-more-data"
    assert _ledger_lines(root)[-1]["round_seq"] == 1


@pytest.mark.parametrize("bad_round", [["from", "sha256"], "round", 7, None])
def test_a_row_whose_round_is_not_a_dict_is_no_commit(bad_round):
    good = {"round_seq": 0, "committed_cursor": "A", "round": {"from": "Z", "sha256": "s"}}
    bad = {"round_seq": 1, "committed_cursor": "B", "round": bad_round}
    assert sp.committed_rows([good, bad]) == [good]


def test_a_row_with_no_round_key_still_commits():
    """`round` is optional at this boundary; only a present, non-dict `round` is refused."""
    row = {"round_seq": 3, "committed_cursor": "C"}
    assert sp.committed_rows([row]) == [row]


def test_a_non_dict_round_in_the_ledger_does_not_stop_the_sync(tmp_path):
    root = str(tmp_path)
    p = sp.ledger_path(root)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, "w", encoding="utf-8") as fh:
        fh.write(json.dumps({"round_seq": 0, "committed_cursor": T1, "round": {"from": T0, "sha256": "a"}}) + "\n")
        fh.write(json.dumps({"round_seq": 1, "committed_cursor": T2, "round": "foreign"}) + "\n")
    pull = scripted([(b"next", False, None)])
    summary = sync(root, pull)
    assert pull.calls == [("Summary", T1)]
    assert summary["stopped"] == "no-more-data"


# ── The whole summary and every transition, per stop path ───────────────────────────────────────────
# The diff-scoped mutation gate on #6568 found 21 survivors in `sync_spool`: a renamed summary key, a
# changed counter, a reason replaced by None. Each test below pins the WHOLE summary dict and every
# (step, reason) pair, so an extra key, a wrong count or a lost reason turns it red.


def _sync_logged(root, rounds):
    log = []
    summary = sync(root, scripted(rounds), on_transition=lambda step, reason: log.append((step, reason)))
    return summary, log


def test_two_committed_rounds_report_the_exact_summary_and_transitions(tmp_path):
    summary, log = _sync_logged(str(tmp_path), [(b"aa", True, T1), (b"bbb", False, None)])
    assert summary == {"rounds_committed": 2, "bytes": 5, "cursor": T1, "stopped": "no-more-data", "failure": None}
    assert log == [("SYNCING", f"spool sync from {T0}"), ("VERIFIED", f"spool Summary: sync complete at {T1}")]


def test_the_device_error_terminal_reports_the_exact_summary_and_reason(tmp_path):
    summary, log = _sync_logged(str(tmp_path), [(FakeAs11Error("data unavailable"), False, None)])
    assert summary == {
        "rounds_committed": 0,
        "bytes": 0,
        "cursor": T0,
        "stopped": "data-unavailable",
        "failure": "protocol_failure",
    }
    assert log == [("SYNCING", f"spool sync from {T0}"), ("ERROR", "spool Summary: data unavailable")]


def test_a_transport_loss_reports_the_exact_summary_and_reason(tmp_path):
    summary, log = _sync_logged(str(tmp_path), [(OSError("link lost"), False, None)])
    assert summary == {
        "rounds_committed": 0,
        "bytes": 0,
        "cursor": T0,
        "stopped": "transport",
        "failure": "transport_failure",
    }
    assert log == [("SYNCING", f"spool sync from {T0}"), ("RECOVERING", "spool Summary: link lost")]


def test_a_refused_next_address_reports_the_exact_summary_and_reason(tmp_path):
    summary, log = _sync_logged(str(tmp_path), [(b"aa", True, None)])
    assert summary == {
        "rounds_committed": 0,
        "bytes": 0,
        "cursor": T0,
        "stopped": "no-next-cursor",
        "failure": "protocol_failure",
    }
    assert log == [
        ("SYNCING", f"spool sync from {T0}"),
        ("ERROR", "spool Summary: MORE_DATA_PENDING with next address None"),
    ]


def test_a_skipped_committed_round_moves_the_reported_cursor_to_its_next_address(tmp_path):
    """The skip path reports the in-loop cursor. A transport loss right after the skip shows it."""
    root = str(tmp_path)
    sync(root, scripted([(b"x", False, None)]))
    summary, _log = _sync_logged(root, [(b"x", True, T1), (OSError("link lost"), False, None)])
    assert summary == {
        "rounds_committed": 0,
        "bytes": 0,
        "cursor": T1,
        "stopped": "transport",
        "failure": "transport_failure",
    }


def test_a_re_served_committed_round_with_no_more_data_reports_no_new_data(tmp_path):
    root = str(tmp_path)
    sync(root, scripted([(b"x", False, None)]))
    summary, _log = _sync_logged(root, [(b"x", False, None)])
    assert summary == {"rounds_committed": 0, "bytes": 0, "cursor": T0, "stopped": "no-new-data", "failure": None}


# ── Tern batch 27, unit C3 ─────────────────────────────────────────────────────────────────────────
# CLK-cpap_spool-1: no code checked the trailing Z, so an unzoned cursor became the restart point.
# CLK-cpap_spool-2: the dedupe key is the raw cursor text, so one instant in two spellings committed
# one round twice. A cursor with no trailing Z now stops the pass, wherever it comes from.
UNZONED = ["2026-08-14T16:00:00", "2026-08-14T16:00:00+00:00", "2026-08-14T16:00:00z"]


@pytest.mark.parametrize("bad", UNZONED)
def test_a_next_address_with_no_trailing_Z_commits_nothing_and_stops_named(tmp_path, bad):
    root = str(tmp_path)
    seen = []
    pull = scripted([(b"round-one", True, bad)])
    summary = sync(root, pull, on_transition=lambda step, reason: seen.append((step, reason)))
    assert summary == {
        "rounds_committed": 0,
        "bytes": 0,
        "cursor": T0,
        "stopped": "unzoned-cursor",
        "failure": "protocol_failure",
    }
    assert _ledger_lines(root) == [] and committed_files(root) == []
    assert seen == [
        ("SYNCING", f"spool sync from {T0}"),
        ("ERROR", f"spool Summary: cursor {bad!r} is no device stamp with a trailing Z"),
    ]
    assert len(pull.calls) == 1


@pytest.mark.parametrize("bad", UNZONED)
def test_an_unzoned_committed_cursor_stops_the_pass_before_any_pull(tmp_path, bad):
    root = str(tmp_path)
    sync(root, scripted([(b"a", False, None)]))
    with open(sp.ledger_path(root), "a", encoding="utf-8") as fh:
        fh.write(json.dumps({"round_seq": 1, "committed_cursor": bad, "round": {}}) + "\n")
    seen = []
    pull = scripted([(b"b", False, None)])
    summary = sync(root, pull, on_transition=lambda step, reason: seen.append((step, reason)))
    assert summary["stopped"] == "unzoned-cursor" and summary["cursor"] == bad
    assert summary["rounds_committed"] == 0 and pull.calls == []
    # The ERROR reason names the spool type and the committed cursor that stopped the pass.
    assert seen == [
        ("SYNCING", f"spool sync from {bad}"),
        ("ERROR", f"spool Summary: cursor {bad!r} is no device stamp with a trailing Z"),
    ]
    assert len(_ledger_lines(root)) == 2, "the refused pass appends no line"


def test_an_unzoned_epoch_start_stops_the_pass_before_any_pull(tmp_path):
    pull = scripted([(b"a", False, None)])
    summary = sync(str(tmp_path), pull, epoch_start="2026-08-01T00:00:00.000")
    assert summary["stopped"] == "unzoned-cursor" and pull.calls == []


def test_the_unzoned_stop_needs_no_transition_seam(tmp_path):
    summary = sync(str(tmp_path), scripted([(b"a", True, "2026-08-14T16:00:00")]), on_transition=None)
    assert summary["stopped"] == "unzoned-cursor"


def test_zoned_cursor_reads_the_trailing_Z_only():
    assert sp.zoned_cursor(T0) is True
    assert sp.zoned_cursor("2026-08-01T00:00:00.000Z") is True
    for bad in [*UNZONED, None, 20260814, "", ["2026-08-14T16:00:00Z"]]:
        assert sp.zoned_cursor(bad) is False, bad


# ── WU2 · one cursor per type ─────────────────────────────────────────────────


T3 = "2026-09-01T00:00:00Z"


def test_each_type_carries_its_own_cursor_in_one_ledger(tmp_path):
    """WU2 done-when 1: three types in one ledger produce three independent cursors.

    Before WU2 the start cursor read `rows[-1]["committed_cursor"]` over the WHOLE ledger, so the
    second type began at the first type's address and the span between them was never pulled."""
    root = str(tmp_path)
    first = {
        "Summary": scripted([(b"s1", True, T1), (b"s2", False, None)]),
        "Periodic": scripted([(b"p1", True, T2), (b"p2", False, None)]),
        "Events": scripted([(b"e1", False, None)]),
    }
    for stype, pull in first.items():
        sync(root, pull, spool_type=stype)
    assert [p.calls[0] for p in first.values()] == [("Summary", T0), ("Periodic", T0), ("Events", T0)], (
        "every type's FIRST pass starts at epoch_start, not at another type's cursor"
    )
    assert sp.last_committed_cursor(root, "Summary") == T1
    assert sp.last_committed_cursor(root, "Periodic") == T2
    assert sp.last_committed_cursor(root, "Events") == T0
    assert sp.last_committed_cursor(root) == T0, "with no type named, the last row of any type answers"
    assert [r["round_seq"] for r in _ledger_lines(root)] == [0, 1, 2, 3, 4], "the sequence stays ledger-wide"


def test_a_second_pass_resumes_from_its_own_type_cursor(tmp_path):
    root = str(tmp_path)
    sync(root, scripted([(b"s1", True, T1), (b"s2", False, None)]), spool_type="Summary")
    sync(root, scripted([(b"e1", True, T3), (b"e2", False, None)]), spool_type="Events")
    again = scripted([(b"s3", False, None)])
    sync(root, again, spool_type="Summary")
    assert again.calls == [("Summary", T1)], "Summary resumes at T1, not at the Events row's cursor"


def test_two_types_serving_identical_bytes_at_one_address_both_commit(tmp_path):
    """The committed name is content-addressed, so the two types SHARE the file. The dedupe set is
    per type, or the second type's cursor would never leave `epoch_start`."""
    root = str(tmp_path)
    sync(root, scripted([(b"same", True, T1), (b"same2", False, None)]), spool_type="A")
    sync(root, scripted([(b"same", True, T1), (b"same2", False, None)]), spool_type="B")
    rows = _ledger_lines(root)
    assert [r["spool_type"] for r in rows] == ["A", "A", "B", "B"]
    assert sp.last_committed_cursor(root, "B") == T1
    assert len(committed_files(root)) == 2, "two addresses, two files — not four"


def test_a_type_with_no_row_of_its_own_starts_at_epoch_start(tmp_path):
    root = str(tmp_path)
    sync(root, scripted([(b"s1", True, T1), (b"s2", False, None)]), spool_type="Summary")
    fresh = scripted([(b"n1", False, None)])
    sync(root, fresh, spool_type="NewType")
    assert fresh.calls == [("NewType", T0)]
    assert sp.last_committed_cursor(root, "NewType") == T0


# ── WU8 · the byte budget beside the round cap ────────────────────────────────


def test_a_pass_with_neither_bound_refuses(tmp_path):
    # An unbounded loop against a device that can keep answering MORE_DATA_PENDING is a night, not a
    # pass. One of the two bounds must be a number, and the refusal names both.
    root = str(tmp_path)
    with pytest.raises(ValueError, match="max_rounds or max_bytes"):
        sync(root, scripted([(b"a", True, T1)]), max_rounds=None, max_bytes=None)


def test_a_non_positive_byte_budget_refuses(tmp_path):
    root = str(tmp_path)
    for bad in (0, -1):
        with pytest.raises(ValueError, match="positive byte count"):
            sync(root, scripted([(b"a", True, T1)]), max_bytes=bad)


def test_the_byte_budget_stops_the_pass_after_a_committed_round(tmp_path):
    # The budget reads AFTER the commit, so the round that crossed it is KEPT. A budget that read
    # first would discard retrieved bytes and leave the cursor behind them.
    root = str(tmp_path)
    pull = scripted([(b"abcde", True, T1), (b"fghij", True, T2)])
    s = sync(root, pull, max_bytes=4)
    assert s["stopped"] == "byte-budget"
    assert s["rounds_committed"] == 1 and s["bytes"] == 5
    assert s["cursor"] == T1 and len(pull.calls) == 1
    assert len(committed_files(root)) == 1


def test_a_budget_stop_announces_itself_on_the_transition_seam(tmp_path):
    # The daemon's lifecycle reads this seam, and a pass that stopped on a bound must say so there as
    # well as in the summary. A silent budget stop looks exactly like a job that was never armed.
    seen = []
    root = str(tmp_path)
    s = sync(
        root, scripted([(b"abcde", True, T1)]), max_bytes=4, on_transition=lambda step, why: seen.append((step, why))
    )
    assert s["stopped"] == "byte-budget"
    assert seen[-1][0] == "SYNCING" and "byte budget" in seen[-1][1] and T1 in seen[-1][1]


def test_the_next_pass_resumes_from_a_budget_stop_and_loses_no_span(tmp_path):
    # A budget stop commits its cursor like any other round, so the span beyond it is still owed and
    # the next pass asks for it. A budget that lost a span would be the cursor-hole class again.
    root = str(tmp_path)
    sync(root, scripted([(b"abcde", True, T1), (b"fghij", True, T2)]), max_bytes=4)
    second = scripted([(b"klmno", False, None)])
    s = sync(root, second, max_bytes=4)
    assert second.calls == [("Summary", T1)]
    assert s["stopped"] == "no-more-data" and s["rounds_committed"] == 1


def test_the_device_terminal_outranks_the_byte_budget(tmp_path):
    # A pass that finished the span reports FINISHING it. Naming the bound it also met would read as
    # a truncation to every consumer, and the daemon would schedule a retry for nothing.
    root = str(tmp_path)
    s = sync(root, scripted([(b"abcde", False, None)]), max_bytes=1)
    assert s["stopped"] == "no-more-data" and s["rounds_committed"] == 1


def test_an_absent_round_cap_lets_the_byte_budget_bound_the_pass(tmp_path):
    # `max_rounds=None` is the waveform shape: the rounds are unknown, the bytes are the real bound.
    root = str(tmp_path)
    cursors = [f"2026-01-01T00:{i:02d}:00Z" for i in range(1, 40)]
    pull = scripted([(b"xy", True, c) for c in cursors])
    s = sync(root, pull, max_rounds=None, max_bytes=20)
    assert s["stopped"] == "byte-budget"
    assert s["rounds_committed"] == 10 and s["bytes"] == 20
    assert len(pull.calls) == 10


def test_an_absent_byte_budget_keeps_the_round_cap_alone(tmp_path):
    # The Summary box has always run on the round cap. Absence of a budget changes nothing for it.
    root = str(tmp_path)
    pull = scripted([(b"a", True, T1), (b"b", True, T2)])
    s = sync(root, pull, max_rounds=2, max_bytes=None)
    assert s["stopped"] == "max-rounds" and s["rounds_committed"] == 2


# ── `round_seq` is an integer (board #19366, N3) ─────────────────────────────────────────────────────
@pytest.mark.parametrize("bad", ["3", None, 2.0, True, [1]])
def test_committed_rows_drops_a_row_whose_round_seq_is_no_integer(bad):
    good = {"round_seq": 0, "committed_cursor": "A"}
    assert sp.committed_rows([good, {"round_seq": bad, "committed_cursor": "B"}]) == [good]


def test_a_ledger_row_with_a_text_round_seq_does_not_stop_the_next_number(tmp_path):
    """`sync_spool` adds 1 to the last `round_seq`. A text one there stopped each pass with a TypeError."""
    rows = [{"round_seq": 4, "committed_cursor": "A"}, {"round_seq": "5", "committed_cursor": "B"}]
    kept = sp.committed_rows(rows)
    assert kept[-1]["round_seq"] + 1 == 5


# ── board #22599, S1 to S7 (ruling #22613) ────────────────────────────────────────────────────────
@pytest.mark.parametrize("tail", [b'{"ts": "2026-', b"\x00" * 16])
def test_a_row_written_after_a_torn_last_line_is_a_row_that_a_restart_reads(tmp_path, tail):
    """S1 and S2. The first row of the next pass joined the torn bytes, and its committed file got no row."""
    root = str(tmp_path)
    sync(root, scripted([(b"r0", True, T1), (b"r1", False, None)]))
    with open(sp.ledger_path(root), "ab") as fh:
        fh.write(tail)
    out = sync(root, scripted([(b"r1-longer", True, T2), (b"r2", False, None)]))
    assert out["rounds_committed"] == 2
    rows = sp.committed_rows(sp.read_ledger(root))
    assert [r["round_seq"] for r in rows] == [0, 1, 2, 3]
    assert sorted(r["file"] for r in rows) == committed_files(root)
    with open(sp.ledger_path(root), "rb") as fh:
        lines = fh.read().split(b"\n")
    assert lines[2] == tail and lines[-1] == b"" and len(lines) == 6  # the torn bytes stay, on a line of their own


@pytest.mark.parametrize("garbage", [b"\xff\xfe garbage\n", b"[" * 200000 + b"\n", b"\xc3\n"])
def test_a_line_that_is_no_text_or_too_deep_is_skipped_and_the_restart_goes_on(tmp_path, garbage):
    """S3 and S7. Each of these lines stopped `read_ledger`, so each restart stopped at the same point."""
    root = str(tmp_path)
    sync(root, scripted([(b"r0", True, T1)]), max_rounds=1)
    with open(sp.ledger_path(root), "ab") as fh:
        fh.write(garbage)
    assert sp.last_committed_cursor(root) == T1
    out = sync(root, scripted([(b"r1", False, None)]))
    assert out["stopped"] == "no-more-data" and len(sp.read_ledger(root)) == 2


@pytest.mark.parametrize("key", ["from", "sha256"])
@pytest.mark.parametrize("bad", [[1], {}, 7, True])
def test_a_row_with_a_round_key_that_is_no_text_is_no_committed_row(tmp_path, key, bad):
    """S4. A list or a dict in the dedupe key stopped each pass with `unhashable type`."""
    good = {"round_seq": 0, "committed_cursor": T1, "round": {"from": T0, "sha256": "s"}}
    row = {**good, "round": {**good["round"], key: bad}}
    assert sp.committed_rows([good, row]) == [good]
    root = str(tmp_path)
    sp.ensure_layout(root)
    sp.append_ledger(root, row)
    out = sync(root, scripted([(b"r0", False, None)]))
    assert out["stopped"] == "no-more-data" and out["cursor"] == T0  # the row is no restart authority


def test_a_ledger_row_has_sorted_keys_and_its_file_names_its_encoding(tmp_path, monkeypatch):
    """Two equal rows give equal bytes, whatever the order of their keys. The bytes are ASCII, so only the
    call shows the encoding: without it the locale of the host decides."""
    root = str(tmp_path)
    sp.ensure_layout(root)
    seen, real = [], open

    def spy(file, *args, **kwargs):
        if file == sp.ledger_path(root):
            seen.append((args, kwargs))
        return real(file, *args, **kwargs)

    monkeypatch.setattr("builtins.open", spy)
    sp.append_ledger(root, {"b": 1, "a": 2})
    sp.append_ledger(root, {"a": 2, "b": 1})
    monkeypatch.undo()
    with open(sp.ledger_path(root), "rb") as fh:
        assert fh.read() == b'{"a": 2, "b": 1}\n' * 2
    assert [c for c in seen if c[0] == ("a",)] == [(("a",), {"encoding": "utf-8"})] * 2


def test_a_row_with_no_round_key_stays_a_committed_row():
    row = {"round_seq": 0, "committed_cursor": T1, "round": {}}
    assert sp.committed_rows([row, {**row, "round": {"from": None, "sha256": None}}]) == [
        row,
        {**row, "round": {"from": None, "sha256": None}},
    ]


@pytest.mark.parametrize(
    "bad",
    [
        "../../outsideZ",
        "Z",
        "not a stampZ",
        "2026-01-01T00:00:00Z\n",
        " 2026-01-01T00:00:00Z",
        "2026-01-01T00:00:00.Z",
        "2026-01-01 00:00:00Z",
        "2026-01-01T00:00Z",
        "2026-01-01T00:00:0\u0663Z",
        "2026-01-01T00:00:00Z/../xZ",
    ],
)
def test_a_next_address_that_is_no_whole_stamp_writes_no_file(tmp_path, bad):
    """S5. `../../outsideZ` ended in Z, and its round went to a file outside the store."""
    assert sp.zoned_cursor(bad) is False
    root = str(tmp_path / "store")
    out = sync(root, scripted([(b"r0", True, bad)]))
    assert out["stopped"] == "unzoned-cursor" and out["rounds_committed"] == 0
    assert committed_files(root) == [] and not os.path.exists(sp.ledger_path(root))
    assert sorted(os.listdir(tmp_path)) == ["store"]


@pytest.mark.parametrize("good", [T0, "2026-08-01T00:00:00.000Z", "2026-08-01T00:00:00.5Z"])
def test_each_stamp_that_the_device_serves_is_a_zoned_cursor(good):
    assert sp.zoned_cursor(good) is True


def test_two_committed_rounds_that_point_at_each_other_end_the_pass(tmp_path):
    """S6. With a byte budget and no round cap this pass had no end, because a skip adds no byte."""
    root = str(tmp_path)
    sync(root, scripted([(b"a", True, T1), (b"b", True, T2)]))
    with open(sp.ledger_path(root), "rb") as fh:
        before = fh.read()
    # T0 is committed and points at T1. T1 is committed and points back at T0. A third pull is an IndexError.
    pull = scripted([(b"a", True, T1), (b"b", True, T0)])
    rows = sp.committed_rows(sp.read_ledger(root))
    rows[-1]["committed_cursor"] = T0
    with open(sp.ledger_path(root), "w") as fh:
        fh.write("".join(json.dumps(r, sort_keys=True) + "\n" for r in rows))
    out = sync(root, pull, max_rounds=None, max_bytes=1 << 20)
    assert pull.calls == [("Summary", T0), ("Summary", T1)]
    assert out["stopped"] == "no-new-data" and out["rounds_committed"] == 0 and out["cursor"] == T0
    assert len(before.splitlines()) == len(sp.read_ledger(root)) == 2


# ── the small limits of the spool (Dipper, board #22599) ───────────────────────


def test_a_subclass_of_the_device_error_stops_the_driver_too(tmp_path):
    """It read as `transport`, which a driver tries again. A plain error stays a transport stop."""

    class Rejected(FakeAs11Error):
        pass

    s = sync(str(tmp_path), scripted([(Rejected("no such spool"), None, None)]))
    assert (s["stopped"], s["failure"]) == ("data-unavailable", FailureClass.PROTOCOL_FAILURE.label)
    s = sync(str(tmp_path), scripted([(RuntimeError("link lost"), None, None)]))
    assert (s["stopped"], s["failure"]) == ("transport", FailureClass.TRANSPORT_FAILURE.label)


@pytest.mark.parametrize("body,name", [(None, "NoneType"), ("text", "str"), ([], "list")])
@pytest.mark.parametrize("more", [True, False])
def test_a_round_with_no_bytes_object_is_a_protocol_stop(tmp_path, body, name, more):
    seen = []
    s = sync(str(tmp_path), scripted([(body, more, T1)]), on_transition=lambda *a: seen.append(a))
    assert (s["stopped"], s["failure"], s["rounds_committed"]) == (
        "no-body",
        FailureClass.PROTOCOL_FAILURE.label,
        0,
    )
    assert seen[-1] == ("ERROR", f"spool Summary: the round carries no bytes but {name}")
    assert committed_files(str(tmp_path)) == [] and sp.read_ledger(str(tmp_path)) == []


def test_a_round_with_no_bytes_object_needs_no_listener(tmp_path):
    assert sync(str(tmp_path), scripted([(None, False, None)]))["stopped"] == "no-body"


def test_an_empty_last_round_is_no_new_data_and_commits_nothing(tmp_path):
    root = str(tmp_path)
    s = sync(root, scripted([(b"one", True, T1), (b"", False, None)]))
    assert (s["stopped"], s["failure"], s["rounds_committed"], s["cursor"]) == ("no-new-data", None, 1, T1)
    assert len(committed_files(root)) == 1 and len(sp.read_ledger(root)) == 1
    assert sp.last_committed_cursor(root) == T1


def test_each_stop_with_no_new_data_tells_the_listener_how_it_ended(tmp_path):
    """The listener stayed in SYNCING after a pass that had ended (Tern, board #23077)."""
    begin = ("SYNCING", f"spool sync from {T0}")
    done = ("VERIFIED", f"spool Summary: no new data at {T0}")
    empty, again = str(tmp_path / "empty"), str(tmp_path / "again")
    assert _sync_logged(empty, [(b"", False, None)])[1] == [begin, done]
    sync(again, scripted([(b"x", False, None)]))
    assert _sync_logged(again, [(b"x", False, None)])[1] == [begin, done]
    # MORE that points at an address of this pass: the pass ends, and nobody may read it as complete.
    summary, log = _sync_logged(again, [(b"x", True, T0)])
    assert (summary["stopped"], summary["failure"]) == ("no-new-data", None)
    pending = f"spool Summary: more data pending, and {T0} was asked before in this pass"
    assert log == [begin, ("SYNCING", pending)]


def test_an_empty_round_with_more_still_moves_the_cursor(tmp_path):
    """Its next address is the only way past the empty span."""
    root = str(tmp_path)
    s = sync(root, scripted([(b"", True, T1), (b"two", False, None)]))
    assert (s["stopped"], s["rounds_committed"]) == ("no-more-data", 2)
    assert [r["committed_cursor"] for r in sp.read_ledger(root)] == [T1, T1]


def test_round_seq_continues_from_the_highest_and_not_from_the_last(tmp_path):
    root = str(tmp_path)
    for seq in (7, -3):
        row = sp.make_row(
            device=None,
            session=None,
            spool_type="Summary",
            cursor_in=T0,
            committed_cursor=T1,
            round_seq=seq,
            data=b"x%d" % seq,
            status=sp.STATUS_MORE,
            filename="x",
        )
        sp.append_ledger(root, row)
    sync(root, scripted([(b"new", False, None)]))
    assert [r["round_seq"] for r in sp.read_ledger(root)] == [7, -3, 8]


def test_the_first_row_of_a_ledger_has_number_0(tmp_path):
    sync(str(tmp_path), scripted([(b"one", False, None)]))
    assert [r["round_seq"] for r in sp.read_ledger(str(tmp_path))] == [0]


@pytest.mark.parametrize("count", [0, -1])
def test_a_pass_of_no_rounds_is_refused_before_it_says_syncing(tmp_path, count):
    seen = []
    with pytest.raises(ValueError, match="^max_rounds must be a positive round count$"):
        sync(str(tmp_path), scripted([]), max_rounds=count, on_transition=lambda *a: seen.append(a))
    assert seen == []


def test_a_pass_of_one_round_is_legal(tmp_path):
    assert sync(str(tmp_path), scripted([(b"one", True, T1)]), max_rounds=1)["stopped"] == "max-rounds"
