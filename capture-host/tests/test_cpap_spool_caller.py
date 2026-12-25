# tepna-capture — tests/test_cpap_spool_caller.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# Every assertion here was verified by RE-APPLYING the defect it names (the round-2 discipline): the
# rule was reverted in the module, the test was observed to fail, and the rule restored. A test
# written from reading the code passes while catching nothing.

import json
import pathlib
import sys

import cpap_spool_caller as C


# ── window_hours ─────────────────────────────────────────────────────────────
def test_window_hours_covers_exactly_the_half_open_interval():
    assert C.window_hours(13, 2) == {13, 14}, "[13,15) is 13 and 14 — 15 belongs to the next window"


def test_window_hours_wraps_midnight_without_clipping():
    # The scar this replaces: `at_hour <= h < at_hour + window_h` silently CLIPPED at 23:59, so a
    # 23:00 window got one hour instead of two.
    assert C.window_hours(23, 2) == {23, 0}


def test_window_hours_of_a_zero_window_is_empty_not_one_hour():
    assert C.window_hours(10, 0) == set()


def test_window_hours_clamps_a_negative_window_rather_than_reversing_it():
    assert C.window_hours(10, -5) == set()


def test_window_hours_saturates_at_the_whole_day():
    assert C.window_hours(10, 99) == set(range(24)), "a >24 h window is the day, never a repeat"


# ── harvest_conflict ─────────────────────────────────────────────────────────
def test_the_shipped_defaults_do_not_conflict():
    assert C.harvest_conflict(C.SPOOL_AT_HOUR_DEFAULT, C.SPOOL_WINDOW_H_DEFAULT, 13, 2) == []


def test_conflict_names_the_offending_hours_not_merely_true():
    assert C.harvest_conflict(12, 3, 13, 2) == [13, 14]


def test_conflict_is_detected_across_the_midnight_wrap():
    # A 23:00 spool window and a 00:00 harvest overlap at hour 0 — the case interval arithmetic misses.
    assert C.harvest_conflict(23, 2, 0, 2) == [0]


# ── spool_arming ─────────────────────────────────────────────────────────────
def test_absent_flag_defaults_off_and_says_it_never_inherits():
    a = C.spool_arming({})
    assert a["armed"] is False
    assert "never inherits" in a["why"], "an absent flag must not read like an explicit False"


def test_an_explicit_false_is_reported_differently_from_an_absent_key():
    a = C.spool_arming({"cpap": {"spool_pull": {"enabled": False}}})
    assert a["armed"] is False and a["why"] == "cpap.spool_pull.enabled=False"


def test_enabled_arms_with_the_documented_defaults():
    a = C.spool_arming({"cpap": {"spool_pull": {"enabled": True}}})
    assert a == {"armed": True, "why": "", "at_hour": 10, "window_h": 2}


def test_an_out_of_range_hour_refuses_and_names_the_value():
    a = C.spool_arming({"cpap": {"spool_pull": {"enabled": True, "at_hour": 24}}})
    assert a["armed"] is False and "24" in a["why"]


def test_a_window_that_would_never_open_refuses():
    a = C.spool_arming({"cpap": {"spool_pull": {"enabled": True, "window_h": 0}}})
    assert a["armed"] is False and "never open" in a["why"]


def test_an_ENABLED_harvest_with_no_hour_clashes_at_its_default_13():
    a = C.spool_arming({"cpap": {"enabled": True, "spool_pull": {"enabled": True, "at_hour": 13}}})
    assert a["armed"] is False and "hour(s) 13, 14" in a["why"]
    a = C.spool_arming({"cpap": {"enabled": True, "spool_pull": {"enabled": True, "at_hour": 9}}})
    assert a["armed"] is True


def test_a_window_overlapping_the_ENABLED_harvest_refuses_and_names_the_hour():
    a = C.spool_arming({"cpap": {"enabled": True, "at_hour": 13, "spool_pull": {"enabled": True, "at_hour": 13}}})
    assert a["armed"] is False
    assert "13" in a["why"] and "2.4 GHz" in a["why"], "the refusal must say why overlap matters"


def test_the_same_overlap_is_ALLOWED_when_the_harvest_is_disabled():
    # A disabled harvest's at_hour is a dormant number; refusing against it would block a legitimate
    # config for a job that never runs.
    a = C.spool_arming({"cpap": {"enabled": False, "at_hour": 13, "spool_pull": {"enabled": True, "at_hour": 13}}})
    assert a["armed"] is True


def test_a_non_overlapping_window_arms_beside_an_enabled_harvest():
    a = C.spool_arming({"cpap": {"enabled": True, "at_hour": 13, "spool_pull": {"enabled": True, "at_hour": 10}}})
    assert a["armed"] is True and a["at_hour"] == 10


# ── pull_blocked ─────────────────────────────────────────────────────────────
def test_clear_when_nothing_is_in_the_way():
    assert C.pull_blocked(recovering=False, streaming=[], cpap_capturing=False) is None


def test_recovery_outranks_everything_else():
    why = C.pull_blocked(recovering=True, streaming=["H10"], cpap_capturing=True)
    assert why == "adapter mid-recovery"


def test_a_missing_key_outranks_a_recovery_because_no_wait_repairs_it():
    why = C.pull_blocked(recovering=True, streaming=["H10"], cpap_capturing=True, paired=False)
    assert why == "no pairing key: pair the CPAP again"


def test_the_live_controller_outranks_a_merely_nearby_wearable():
    why = C.pull_blocked(recovering=False, streaming=["H10"], cpap_capturing=True)
    assert "one connection" in why, "the AS11's single socket is the tighter constraint"


def test_a_streaming_wearable_blocks_and_the_reason_NAMES_it():
    why = C.pull_blocked(recovering=False, streaming=["Polar H10"], cpap_capturing=False)
    assert why == "streaming: Polar H10"


def test_the_streaming_reason_is_bounded_to_three_names():
    why = C.pull_blocked(recovering=False, streaming=list("abcdef"), cpap_capturing=False)
    assert why == "streaming: a, b, c", "an unbounded list would flood the journal line"


# ── spool_pull_cycle ─────────────────────────────────────────────────────────
import asyncio  # noqa: E402

import pytest  # noqa: E402

CREDS = {"masterPairKey": "aa" * 32, "clientId": "tepna"}


def _run(coro):
    return asyncio.run(coro)


class _Link:
    """A scripted transport. Records whether it was disconnected — the leak assertion's instrument."""

    def __init__(self, *, bad_tuple=False):
        self.disconnected = 0
        self.bad_tuple = bad_tuple

    async def __call__(self):
        if self.bad_tuple:
            return ("write", "recv")  # malformed: two members, not three
        return ("write", "recv", self._disc)

    async def _disc(self):
        self.disconnected += 1


async def _establish(_key, _cid, _w, _r):
    return b"k" * 32


def _cipher(_key):
    return ("seal", "unseal")


def _cycle(link, **kw):
    kw.setdefault("sync", _sync_ok)
    return C.spool_pull_cycle(
        connect=link,
        creds=CREDS,
        root="/tmp/x",
        epoch_start=C.SPOOL_EPOCH_START_DEFAULT,
        establish=_establish,
        cipher_factory=_cipher,
        pull_round=_never_called,
        **kw,
    )


async def _sync_ok(pull_round, root, **kw):
    return {"rounds_committed": 1, "cursor": kw["epoch_start"], "root": root}


async def _never_called(*_a, **_k):  # pragma: no cover — bound, never driven by these tests
    raise AssertionError("pull_round must be reached only through sync's injected seam")


def test_a_cycle_reads_the_key_before_the_connect():
    """An Unpair that lands during the connect must not become a KeyError on an open link."""
    link, creds, got = _Link(), dict(CREDS), []

    async def connect_and_forget():
        conn = await link()
        creds.clear()
        return conn

    async def establish(key, cid, _w, _r):
        got.append((key, cid))
        return b"k" * 32

    out = _run(
        C.spool_pull_cycle(
            connect=connect_and_forget,
            creds=creds,
            root="/tmp/x",
            epoch_start=C.SPOOL_EPOCH_START_DEFAULT,
            establish=establish,
            cipher_factory=_cipher,
            pull_round=_never_called,
            sync=_sync_ok,
        )
    )
    assert out["rounds_committed"] == 1 and link.disconnected == 1
    assert got == [(bytes.fromhex(CREDS["masterPairKey"]), CREDS["clientId"])]


def test_a_cycle_returns_syncs_summary_and_always_disconnects():
    link = _Link()
    out = _run(_cycle(link))
    assert out["rounds_committed"] == 1
    assert link.disconnected == 1, "the link must close on the success path too"


def test_the_link_is_closed_even_when_sync_raises():
    link = _Link()

    async def _boom(*_a, **_k):
        raise RuntimeError("device went away mid-round")

    with pytest.raises(RuntimeError):
        _run(_cycle(link, sync=_boom))
    assert link.disconnected == 1, "a raise mid-sync must not leak the one AS11 socket"


def test_a_malformed_connect_tuple_does_not_raise_NameError_from_the_finally():
    # The scar: `disconnect` bound after the unpack would raise NameError in the finally and BURY
    # the real ValueError. The test asserts which error surfaces, not merely that one does.
    link = _Link(bad_tuple=True)
    with pytest.raises(ValueError):
        _run(_cycle(link))
    assert link.disconnected == 0, "nothing to close — but the real error must survive"


def test_the_epoch_start_floor_is_recent_not_epochal():
    # A 1970 floor would make the FIRST attended pull an unbounded backfill of the whole device.
    assert C.SPOOL_EPOCH_START_DEFAULT.startswith("2026-"), "run one is specified as bounded"


def test_the_round_closure_hands_pull_spool_round_its_arguments_IN_ORDER():
    # `as11_pull.pull_spool_round(write, recv_frame, seal, unseal, spool_type, from_dt)` — a
    # positional contract, so a transposed pair (seal/unseal, or spool_type/from_dt) type-checks,
    # runs, and fails only against real hardware. Pin it here where it costs nothing.
    seen = {}

    async def _capture_round(*args, **kw):
        seen["args"] = args
        seen["kw"] = kw
        return (b"body", False, None)

    async def _sync_drives_the_seam(pull_round, _root, **kw):
        return {"body": await pull_round(kw["spool_type"], kw["epoch_start"])}

    link = _Link()
    out = _run(
        C.spool_pull_cycle(
            connect=link,
            creds=CREDS,
            root="/tmp/x",
            epoch_start="2026-08-01T00:00:00.000Z",
            spool_type="Summary",
            establish=_establish,
            cipher_factory=_cipher,
            pull_round=_capture_round,
            sync=_sync_drives_the_seam,
        )
    )

    assert out["body"] == (b"body", False, None)
    assert seen["args"] == ("write", "recv", "seal", "unseal", "Summary", "2026-08-01T00:00:00.000Z")
    # WU8 · the round size rides as a KEYWORD, and its absence travels as `None` rather than a number.
    assert seen["kw"] == {"max_spool_size": None}


# ── THE CONTROL ARM, AS A MECHANISM ─────────────────────────────────────────
# This file's header reports a revert that its author ran once, by hand, on one tree. Nothing in the
# repo re-ran it, so the sentence could outlive the property it attests. `tests/_plant.py` plants the
# revert inside the suite instead, and refuses unless the planted code reaches the interpreter.
def test_the_midnight_WRAP_rule_is_LOAD_BEARING_under_its_own_revert():
    from tests._plant import plant_source, planted

    name = "cpap_spool_caller.py"
    revert = plant_source(name, "(int(at_hour) + i) % 24", "(int(at_hour) + i)")
    with planted(name, revert) as p:
        assert "window_hours" in p.changed, "the plant must move window_hours, not merely the file"
        # The scar: arithmetic on a value that is modulo 24. 23:00 + 2 h becomes the hour 24.
        assert p.module.window_hours(23, 2) == {23, 24}
        # And this is the cost, which the hour set alone does not show. The spool window now
        # overlaps a 00:00 harvest and `harvest_conflict` cannot see it, so arming would accept the
        # config that the rule exists to refuse.
        assert p.module.harvest_conflict(23, 2, 0, 1) == []
    assert C.window_hours(23, 2) == {23, 0}, "the restore put the real rule back"
    assert C.harvest_conflict(23, 2, 0, 1) == [0], "and the conflict is visible again"


# ── WU2 · the type list ──────────────────────────────────────────────────────


def test_a_scalar_spool_type_stays_one_type():
    assert C.spool_type_list("Summary") == ("Summary",)


def test_a_list_keeps_its_configured_order():
    # Order is load-bearing: the device serves one request at a time, so the first entry is the one
    # a short window reaches.
    assert C.spool_type_list(["Summary", "Periodic"]) == ("Summary", "Periodic")


def test_a_tuple_reads_as_a_list():
    assert C.spool_type_list(("A", "B")) == ("A", "B")


def test_a_repeated_type_drops_out_rather_than_pulling_twice():
    assert C.spool_type_list(["A", "B", "A"]) == ("A", "B")


@pytest.mark.parametrize("empty", [[], ()])
def test_an_empty_list_refuses(empty):
    with pytest.raises(ValueError, match="no type"):
        C.spool_type_list(empty)


@pytest.mark.parametrize(("bad", "named"), [(None, "NoneType"), (5, "int"), ({"a": 1}, "dict")])
def test_a_value_that_is_neither_string_nor_list_refuses_and_names_its_type(bad, named):
    # The NAME is the point: a refusal that always says "NoneType" tells the owner nothing about the
    # config line that caused it.
    with pytest.raises(ValueError, match=f"got {named}"):
        C.spool_type_list(bad)


@pytest.mark.parametrize("bad", [[""], ["   "], [None], [["A"]], ["A", 7]])
def test_a_blank_or_non_string_entry_refuses(bad):
    # Such a name reaches the device as something it cannot match, and its -32602 would then read as
    # evidence about a type nobody configured (brief Do-4).
    with pytest.raises(ValueError, match="non-empty strings"):
        C.spool_type_list(bad)


# ── WU2 · one BLE session, one pass per type ─────────────────────────────────


class _CountedLink(_Link):
    """`_Link` plus a connect counter — the instrument for "refuses before the radio"."""

    def __init__(self):
        super().__init__()
        self.opened = 0

    async def __call__(self):
        self.opened += 1
        return await super().__call__()


def _recording_sync(seen, fail_on=(), rounds=1):
    async def _sync(_pull_round, _root, **kw):
        stype = kw["spool_type"]
        seen.append(stype)
        if stype in fail_on:
            raise RuntimeError(f"{stype}: link went away")
        return {
            "rounds_committed": rounds,
            "bytes": 2,
            "cursor": f"c-{stype}",
            "stopped": "no-more-data",
            "failure": None,
        }

    return _sync


def test_a_list_of_types_pulls_each_in_order_inside_one_link():
    link = _CountedLink()
    seen = []
    out = _run(_cycle(link, sync=_recording_sync(seen), spool_type=["A", "B", "C"]))
    assert seen == ["A", "B", "C"]
    assert link.opened == 1 and link.disconnected == 1, "one BLE session for the whole list"
    assert out["spool_types"] == ["A", "B", "C"]
    assert out["cursors"] == {"A": "c-A", "B": "c-B", "C": "c-C"}
    assert out["rounds_committed"] == 3 and out["bytes"] == 6
    assert out["cursor"] == "c-C", "the LAST pass answers for the in-pass address"
    assert out["stopped"] == "no-more-data", "every pass drained, so the weakest claim is the drained word"
    assert out["stopped_types"] == {"A": "no-more-data", "B": "no-more-data", "C": "no-more-data"}
    assert out["failed_types"] == [] and out["failure"] is None


def _stopping_sync(words: dict):
    """One pass per type, each ending with the word `words` names for it."""

    async def _sync(_pull_round, _root, **kw):
        stype = kw["spool_type"]
        return {
            "rounds_committed": 1,
            "bytes": 2,
            "cursor": f"c-{stype}",
            "stopped": words[stype],
            "failure": None,
        }

    return _sync


def test_a_type_a_budget_stopped_does_not_report_the_pull_as_finished():
    """Shrike ABS-gate 998. Type A stopped with bytes still on the device and type B drained. The
    summed byte count over `stopped=no-more-data` told an operator the pull had taken everything."""
    link = _CountedLink()
    out = _run(
        _cycle(
            link,
            sync=_stopping_sync({"A": "byte-budget", "B": "no-more-data"}),
            spool_type=["A", "B"],
        )
    )
    assert out["stopped"] == "byte-budget", "the weakest claim answers, never the last pass"
    assert out["stopped_types"] == {"A": "byte-budget", "B": "no-more-data"}, (
        "each type keeps its own word, so the reduction above loses nothing"
    )


def test_a_failing_type_carries_no_word_of_its_own():
    """A pass that raised wrote no summary, so its word is an absence and never a borrowed one."""
    link = _CountedLink()
    seen = []
    out = _run(_cycle(link, sync=_recording_sync(seen, fail_on=("B",)), spool_type=["A", "B", "C"]))
    assert out["stopped_types"] == {"A": "no-more-data", "B": None, "C": "no-more-data"}


@pytest.mark.parametrize(
    ("weaker", "stronger"),
    [
        ("nonesuch", "transport"),
        ("transport", "data-unavailable"),
        ("data-unavailable", "no-next-cursor"),
        ("no-next-cursor", "unzoned-cursor"),
        ("unzoned-cursor", "byte-budget"),
        ("byte-budget", "max-rounds"),
        ("max-rounds", "no-new-data"),
        ("no-new-data", "no-more-data"),
        ("no-more-data", None),
    ],
)
def test_the_rank_orders_every_adjacent_pair_of_terminal_words(weaker, stronger):
    """Each boundary of the pre-stated rank, pinned in both input orders. The first pair is the
    open end: a word the table does not know outranks every known word, so a terminal added later
    reads pessimistically rather than as a finished pull."""
    assert C.weakest_stopped([weaker, stronger]) == weaker
    assert C.weakest_stopped([stronger, weaker]) == weaker


def test_no_pass_at_all_leaves_the_word_absent():
    """An empty list answers None. A pull with no pass reported no terminal, and any word here would
    state a pass that never ran."""
    assert C.weakest_stopped([]) is None


def test_a_pull_where_no_pass_reported_a_terminal_keeps_the_absence():
    assert C.weakest_stopped([None, None]) is None


def test_a_failing_middle_type_leaves_the_first_committed_and_the_third_attempted():
    """WU2 done-when 2. The isolation is the point: the link is already open, so the next type costs
    no reconnect, and each type's cursor is its own transaction."""
    link = _CountedLink()
    seen = []
    out = _run(_cycle(link, sync=_recording_sync(seen, fail_on=("B",)), spool_type=["A", "B", "C"]))
    assert seen == ["A", "B", "C"], "type 3 must still be attempted"
    assert out["failed_types"] == ["B"]
    assert out["failure"] == "RuntimeError: B: link went away"
    assert out["cursors"] == {"A": "c-A", "B": None, "C": "c-C"}
    assert out["rounds_committed"] == 2
    assert link.opened == 1 and link.disconnected == 1


def test_a_scalar_type_still_propagates_its_failure_to_the_caller():
    # The daemon loop's LinkBusy arm reads that exception to give the day back (the 2026-10-13 scar),
    # so the one-type path must not classify a failure into a summary.
    link = _CountedLink()
    with pytest.raises(RuntimeError, match="Summary: link went away"):
        _run(_cycle(link, sync=_recording_sync([], fail_on=("Summary",)), spool_type="Summary"))
    assert link.disconnected == 1, "the link closes on the failing path too"


def test_a_one_element_list_keeps_the_one_type_summary_shape():
    out = _run(_cycle(_CountedLink(), spool_type=["Summary"]))
    assert out["rounds_committed"] == 1
    assert "cursors" not in out, "the absence of the many-type fields is how a reader tells them apart"


def test_a_classified_failure_outranks_a_later_exception():
    async def _sync(_pull_round, _root, **kw):
        if kw["spool_type"] == "A":
            return {
                "rounds_committed": 0,
                "bytes": 0,
                "cursor": "c-A",
                "stopped": "data-unavailable",
                "failure": "protocol-failure",
            }
        raise RuntimeError("late")

    out = _run(_cycle(_CountedLink(), sync=_sync, spool_type=["A", "B"]))
    assert out["failure"] == "protocol-failure", "a classified failure says more than a transport error"
    assert out["failed_types"] == ["B"]


def test_every_type_failing_names_no_cursor_rather_than_a_stale_one():
    seen = []
    out = _run(_cycle(_CountedLink(), sync=_recording_sync(seen, fail_on=("A", "B")), spool_type=["A", "B"]))
    assert out["cursor"] is None and out["stopped"] is None, "absence is null, never a borrowed address"
    assert out["rounds_committed"] == 0 and out["failed_types"] == ["A", "B"]


def test_a_bad_type_list_refuses_before_the_radio_opens():
    link = _CountedLink()
    with pytest.raises(ValueError, match="no type"):
        _run(_cycle(link, spool_type=[]))
    assert link.opened == 0, "a config error must cost no connection"


def test_the_cycle_hands_every_collaborator_the_value_it_was_GIVEN():
    """The call list IS the contract. A passthrough that nulls or drops one argument returns the very
    same summary, so only the recorded arguments can see it. The mutation gate reads this file for the
    whole of `spool_pull_cycle`, not merely the lines WU2 moved."""
    seen = {}

    async def _est(key, cid, writer, recv):
        seen["establish"] = (key, cid, writer, recv)
        return b"k" * 32

    def _ciph(key):
        seen["cipher"] = key
        return ("seal", "unseal")

    async def _sync(pull_round, root, **kw):
        seen["sync"] = (pull_round, root, kw)
        return {
            "rounds_committed": 1,
            "bytes": 3,
            "cursor": kw["epoch_start"],
            "stopped": "no-more-data",
            "failure": None,
        }

    def _tr(_step, _reason):  # pragma: no cover — bound to prove it arrives, never driven here
        raise AssertionError("the transition seam belongs to sync, not to the cycle")

    link = _Link()
    out = _run(
        C.spool_pull_cycle(
            connect=link,
            creds=CREDS,
            root="/srv/spool-root",
            epoch_start="2026-08-01T00:00:00.000Z",
            device="AS11-7",
            session="s-1",
            establish=_est,
            cipher_factory=_ciph,
            pull_round=_never_called,
            sync=_sync,
            on_transition=_tr,
        )
    )
    assert seen["establish"] == (bytes.fromhex(CREDS["masterPairKey"]), "tepna", "write", "recv")
    assert seen["cipher"] == b"k" * 32, "the cipher is built from the key establish returned"
    pull_round, root, kw = seen["sync"]
    assert callable(pull_round) and root == "/srv/spool-root"
    assert kw["device"] == "AS11-7" and kw["session"] == "s-1"
    assert kw["epoch_start"] == "2026-08-01T00:00:00.000Z"
    assert kw["max_rounds"] == 64, "the documented default must REACH sync, not stop at the signature"
    assert kw["on_transition"] is _tr
    assert kw["spool_type"] == "Summary"
    assert out["rounds_committed"] == 1 and link.disconnected == 1


def test_the_round_size_and_the_byte_budget_reach_their_own_collaborators():
    # WU8 · two knobs, two destinations. `max_spool_size` belongs to the ROUND (it goes on the wire);
    # `max_bytes` belongs to the PASS (`sync_spool` reads it). A swap type-checks and runs, and the
    # only symptom is a device that refuses or a pass that never stops — so pin each at its own site.
    seen = {}

    async def _round(*_args, **kw):
        seen["round"] = kw
        return (b"body", False, None)

    async def _sync(pull_round, _root, **kw):
        seen["sync"] = kw
        await pull_round(kw["spool_type"], kw["epoch_start"])
        return {"rounds_committed": 1, "bytes": 4, "cursor": "c", "stopped": "no-more-data", "failure": None}

    _run(
        C.spool_pull_cycle(
            connect=_Link(),
            creds=CREDS,
            root="/tmp/x",
            epoch_start="2026-08-01T00:00:00.000Z",
            spool_type="Summary",
            establish=_establish,
            cipher_factory=_cipher,
            pull_round=_round,
            sync=_sync,
            max_spool_size=262144,
            max_bytes=500000,
        )
    )
    assert seen["round"] == {"max_spool_size": 262144}
    assert seen["sync"]["max_bytes"] == 500000
    assert "max_spool_size" not in seen["sync"]


# ── WU8 · the measurement the journal must carry ─────────────────────────────


class _Clock:
    """A scripted monotonic clock: each call takes the next value. PURE and exact.

    A real clock makes a duration assertion a race. The cycle reads the clock twice for each pass, so
    a two-type pull takes four values."""

    def __init__(self, values):
        self.values = list(values)

    def __call__(self):
        return self.values.pop(0)


async def _sync_counted(_pull_round, _root, **kw):
    return {
        "rounds_committed": 2,
        "bytes": 180000,
        "cursor": kw["epoch_start"],
        "stopped": "no-more-data",
        "failure": None,
    }


def test_a_one_type_pull_stamps_its_own_wall_seconds():
    # Brief 8.2 asks for wall seconds. The one-type shape keeps its discriminator: no `passes` and no
    # `cursors` key, so a reader still tells the two pull shapes apart by absence.
    # The clock delta carries a fourth decimal, so the stamp pins its millisecond precision: a
    # coarser or finer rounding reads a different number here.
    out = _run(_cycle(_Link(), sync=_sync_counted, mono=_Clock([10.0, 12.5678])))
    assert out["elapsed_s"] == 2.568
    assert "passes" not in out and "cursors" not in out


def test_every_pass_of_a_many_type_pull_carries_its_seconds_and_the_total_sums_them():
    out = _run(
        _cycle(
            _Link(),
            spool_type=["Summary", "Leak0p5Hz"],
            sync=_sync_counted,
            mono=_Clock([0.0, 1.2344, 1.2344, 3.579]),
        )
    )
    # Both deltas carry a fourth decimal, and the total is the sum of the millisecond stamps. So the
    # per-pass precision and the total's arithmetic both read off these three numbers.
    assert [p["elapsed_s"] for p in out["passes"]] == [1.234, 2.345]
    assert out["elapsed_s"] == 3.579
    assert out["bytes"] == 360000 and out["rounds_committed"] == 4


def test_a_failed_pass_keeps_the_seconds_it_spent_on_the_link():
    # A type that burned the link and gave nothing sizes the next night as much as one that gave
    # bytes, so the stamp lands on the error path too.
    async def _sync(_pull_round, _root, **kw):
        if kw["spool_type"] == "Leak0p5Hz":
            raise RuntimeError("device refused the type")
        return {"rounds_committed": 1, "bytes": 7, "cursor": "c", "stopped": None, "failure": None}

    out = _run(
        _cycle(
            _Link(),
            spool_type=["Summary", "Leak0p5Hz"],
            sync=_sync,
            mono=_Clock([0.0, 2.0, 2.0, 92.0]),
        )
    )
    assert out["failed_types"] == ["Leak0p5Hz"]
    assert [p["elapsed_s"] for p in out["passes"]] == [2.0, 90.0]
    assert out["elapsed_s"] == 92.0


def test_the_journal_string_names_bytes_rounds_and_seconds_for_each_selector():
    summary = {
        "passes": [
            {"spool_type": "Summary", "elapsed_s": 2.0, "summary": {"bytes": 7, "rounds_committed": 1}},
            {"spool_type": "Leak0p5Hz", "elapsed_s": 90.04, "error": "RuntimeError: refused"},
            # A selector FOLLOWS the failed one on purpose: a failure ends that pass and never the
            # measurement, so a reader still sizes every type a pull tried.
            {
                "spool_type": "MaskPressure6p25Hz",
                "elapsed_s": 4.5,
                "summary": {"bytes": 11, "rounds_committed": 2},
            },
        ]
    }
    assert C.pass_measurements(summary) == (
        "Summary=7B/1r/2.0s, Leak0p5Hz=failed/90.0s, MaskPressure6p25Hz=11B/2r/4.5s"
    )


def test_a_one_type_summary_reads_as_an_empty_measurement_string():
    # `sync_spool`'s own summary carries no `passes`, so the caller logs no per-type line at all.
    assert C.pass_measurements({"rounds_committed": 1, "bytes": 7}) == ""


def test_an_unstamped_pass_reads_its_absences_and_never_a_zero():
    # A hand-built aggregate, which is what a reader or an older caller hands this helper. A `0B` or a
    # `0.0s` here would read as a pull that gave nothing in no time, and an index on the absent key
    # would raise inside a log call and kill the spool loop task.
    summary = {
        "passes": [
            {"spool_type": "A", "summary": {"cursor": "c-A"}},
            {"spool_type": "B", "error": "RuntimeError: link went away"},
        ]
    }
    assert C.pass_measurements(summary) == "A=?B/?r/?s, B=failed/?s"


# ── write_archive_edf ────────────────────────────────────────────────────────
def _edf(answer, types=("Summary", "RespiratoryFlow6p25Hz")):
    seen = []

    async def _run(*argv, timeout):
        seen.append((argv, timeout))
        return answer

    return asyncio.run(C.write_archive_edf(_run, "/srv/x/spool", types)), seen


def test_the_archive_edf_step_runs_the_tool_in_a_child_for_one_week():
    files = [{"file": "a", "new": True}, {"file": "b", "new": False}, {"file": "c", "new": True}]
    report, seen = _edf((1, json.dumps({"files": files, "problems": ["x.bin: the round file is absent"]})))
    assert report == {"files": 3, "new": 2, "problems": ["x.bin: the round file is absent"]}
    tool = pathlib.Path(C.__file__).resolve().with_name("cpap_archive_edf.py")
    assert tool.exists()
    assert seen == [((sys.executable, str(tool), "/srv/x/spool", "/srv/x/spool/edf", "--days", "7"), 300)]


def test_a_pull_of_summary_records_alone_has_no_waveform_to_write():
    assert _edf((0, "{}"), ("Summary",)) == (None, [])
    assert _edf((0, "{}"), ()) == (None, [])


def test_an_archive_edf_step_with_no_result_says_why_and_counts_nothing():
    report, _seen = _edf((124, "timed out"))
    assert report == {"files": None, "new": None, "problems": ["exit 124: timed out"]}
    report, _seen = _edf((1, "Traceback\n" + "y" * 200 + "\n"))
    assert report["problems"] == ["exit 1: " + "y" * 200]


def test_a_caller_that_names_no_identity_writes_NULL_not_a_made_up_unit():
    """Board #9699. With no `device` and no `session`, `sync` must get `None` for both. The old
    defaults were "AS11-01" and "", and every ledger row carried them."""
    seen = {}

    async def _sync(_pull_round, _root, **kw):
        seen.update(kw)
        return {"rounds_committed": 0, "bytes": 0, "cursor": None, "stopped": "no-more-data", "failure": None}

    _run(_cycle(_Link(), sync=_sync))
    assert seen["device"] is None and seen["session"] is None, seen


# ── a value that is no number is a refusal that names the flag (board #19366, N2) ────────────────────
@pytest.mark.parametrize("key", ["at_hour", "window_h"])
@pytest.mark.parametrize("bad", [None, "ten", [10]])
def test_an_hour_that_is_no_number_refuses_and_names_the_flag(key, bad):
    a = C.spool_arming({"cpap": {"spool_pull": {"enabled": True, key: bad}}})
    assert a == {
        "armed": False,
        "why": f"cpap.spool_pull.{key}={bad!r} is not a whole number",
        "at_hour": None,
        "window_h": None,
    }


def test_a_number_in_a_string_arms_as_before():
    a = C.spool_arming({"cpap": {"spool_pull": {"enabled": True, "at_hour": "9", "window_h": "3"}}})
    assert a == {"armed": True, "why": "", "at_hour": 9, "window_h": 3}


# ── the edges of the arming rule (the mutation run of this change) ───────────────────────────────
def _armed(at_hour, window_h, harvest_at=None):
    """The arming of one spool window. `harvest_at` enables the Wi-Fi harvest at that hour."""
    cpap = {} if harvest_at is None else {"enabled": True, "at_hour": harvest_at}
    return C.spool_arming({"cpap": {**cpap, "spool_pull": {"enabled": True, "at_hour": at_hour, "window_h": window_h}}})


@pytest.mark.parametrize("hour", [0, 23])
def test_the_first_and_the_last_hour_of_the_day_arm(hour):
    assert _armed(hour, 1) == {"armed": True, "why": "", "at_hour": hour, "window_h": 1}


def test_an_hour_below_zero_refuses():
    a = _armed(-1, 1)
    assert a["armed"] is False and a["why"] == "cpap.spool_pull.at_hour=-1 is not an hour 0-23"


def test_a_window_of_one_hour_arms():
    assert _armed(9, 1) == {"armed": True, "why": "", "at_hour": 9, "window_h": 1}


def test_the_harvest_hour_of_the_config_is_the_hour_the_rule_reads():
    """A harvest at 05 is not the default 13. The spool window at 05 collides, and the one at 13 does not."""
    a = _armed(5, 1, harvest_at=5)
    assert a["armed"] is False and "at hour(s) 05 " in a["why"]
    assert _armed(13, 1, harvest_at=5)["armed"] is True


def test_the_harvest_window_is_two_hours_long():
    a = _armed(14, 1, harvest_at=13)
    assert a["armed"] is False and "at hour(s) 14 " in a["why"]
    assert _armed(15, 1, harvest_at=13) == {"armed": True, "why": "", "at_hour": 15, "window_h": 1}


# ── an hour is a whole number or a refusal (board #20068) ────────────────────────────────────────────
@pytest.mark.parametrize("key", ["at_hour", "window_h"])
@pytest.mark.parametrize("bad", [float("inf"), 9.7, -0.5])
def test_an_infinite_hour_or_an_hour_with_a_fraction_refuses_and_names_the_flag(key, bad):
    a = C.spool_arming({"cpap": {"spool_pull": {"enabled": True, key: bad}}})
    assert a == {
        "armed": False,
        "why": f"cpap.spool_pull.{key}={bad!r} is not a whole number",
        "at_hour": None,
        "window_h": None,
    }


def test_a_float_hour_with_no_fraction_arms_at_that_hour():
    a = C.spool_arming({"cpap": {"spool_pull": {"enabled": True, "at_hour": 9.0, "window_h": 3.0}}})
    assert a == {"armed": True, "why": "", "at_hour": 9, "window_h": 3}
    assert type(a["at_hour"]) is int and type(a["window_h"]) is int


def test_a_text_hour_of_digits_arms_as_before():
    a = C.spool_arming({"cpap": {"spool_pull": {"enabled": True, "at_hour": "9"}}})
    assert a["armed"] is True and a["at_hour"] == 9


@pytest.mark.parametrize("bad", [None, "noon", 12.5, float("inf")])
def test_a_harvest_hour_that_is_no_whole_number_refuses_and_names_its_flag(bad):
    cfg = {"cpap": {"enabled": True, "at_hour": bad, "spool_pull": {"enabled": True, "at_hour": 3}}}
    assert C.spool_arming(cfg) == {
        "armed": False,
        "why": f"cpap.at_hour={bad!r} is not a whole number",
        "at_hour": None,
        "window_h": None,
    }


def test_a_harvest_with_no_stated_hour_is_checked_at_hour_13():
    spool = {"enabled": True, "at_hour": 13, "window_h": 1}
    clash = C.spool_arming({"cpap": {"enabled": True, "spool_pull": spool}})
    assert clash["armed"] is False and "overlaps the Wi-Fi harvest window at hour(s) 13" in clash["why"]
    assert C.spool_arming({"cpap": {"enabled": True, "spool_pull": {**spool, "at_hour": 9}}})["armed"] is True


@pytest.mark.parametrize("bad", [True, False])
def test_a_bool_is_no_hour(bad):
    """`true` is 1 for `int`, so the pull was armed at hour 1 (board #20104)."""
    a = C.spool_arming({"cpap": {"spool_pull": {"enabled": True, "at_hour": bad}}})
    assert (a["armed"], a["why"]) == (False, f"cpap.spool_pull.at_hour={bad!r} is not a whole number")
    cfg = {"cpap": {"enabled": True, "at_hour": bad, "spool_pull": {"enabled": True, "at_hour": 3}}}
    assert C.spool_arming(cfg)["why"] == f"cpap.at_hour={bad!r} is not a whole number"


# ── the harvest hour has one reader (board #20137) ──────────────────────────────────────────────────
@pytest.mark.parametrize("raw,hour", [(0, 0), (13, 13), (23, 23), (9.0, 9), ("9", 9)])
def test_a_harvest_hour_of_the_day_reads_as_that_hour(raw, hour):
    got = C.harvest_hour({"at_hour": raw})
    assert got == (hour, "") and type(got[0]) is int


def test_a_harvest_with_no_hour_in_the_config_reads_13():
    assert C.harvest_hour({}) == (13, "")


@pytest.mark.parametrize("bad", [None, "noon", 13.7, True, False, float("inf"), float("nan")])
def test_a_harvest_hour_that_is_no_whole_number_names_its_key(bad):
    assert C.harvest_hour({"at_hour": bad}) == (None, f"cpap.at_hour={bad!r} is not a whole number")


@pytest.mark.parametrize("bad", [-1, 24, 37])
def test_a_harvest_hour_outside_the_day_names_its_key(bad):
    assert C.harvest_hour({"at_hour": bad}) == (None, f"cpap.at_hour={bad} is not an hour 0-23")
    cfg = {"cpap": {"enabled": True, "at_hour": bad, "spool_pull": {"enabled": True, "at_hour": 3}}}
    assert C.spool_arming(cfg)["why"] == f"cpap.at_hour={bad} is not an hour 0-23"


@pytest.mark.parametrize("bad,shown", [(-1.0, "-1.0"), ("24", "'24'"), (1e30, "1e+30")])
def test_a_harvest_hour_outside_the_day_prints_the_value_as_the_config_states_it(bad, shown):
    """The reason printed the converted number: a string lost its quotes and 1e30 became 31 digits
    (board #20863). The other reason of this reader prints the stated value, and so does this one."""
    assert C.harvest_hour({"at_hour": bad}) == (None, f"cpap.at_hour={shown} is not an hour 0-23")


def test_the_harvest_window_is_two_hours_and_wraps_midnight():
    assert C.harvest_window({"enabled": True}) == frozenset({13, 14})
    assert C.harvest_window({"enabled": True, "at_hour": 23}) == frozenset({23, 0})


@pytest.mark.parametrize("ccfg", [{}, {"enabled": False, "at_hour": 9}, {"enabled": True, "at_hour": 9.5}])
def test_a_harvest_that_does_not_run_has_no_window(ccfg):
    assert C.harvest_window(ccfg) == frozenset()


# ── the limits of a card read ───────────────────────────────────────────────────────────────────────
def test_absent_limits_read_as_the_defaults():
    assert C.harvest_limits({}) == ({"max_run_sec": 5400.0, "timeout_sec": 20.0, "retries": 5}, "")


def test_stated_limits_are_read_as_numbers():
    got = C.harvest_limits({"max_run_sec": 60, "timeout_sec": "0.5", "retries": 0})
    assert got == ({"max_run_sec": 60.0, "timeout_sec": 0.5, "retries": 0}, "")


@pytest.mark.parametrize("key", ["max_run_sec", "timeout_sec"])
@pytest.mark.parametrize(
    "bad", ["long", None, True, 0, -1, float("inf"), float("nan"), [5], 10**400, 5e-324, 0.099, 86401, 1e308]
)
def test_a_limit_that_bounds_nothing_refuses_by_name(key, bad):
    assert C.harvest_limits({key: bad}) == (
        None,
        f"cpap.{key}={C.shown(bad)} is not a number of seconds from 0.1 to 86400",
    )


@pytest.mark.parametrize("bad", ["few", None, True, 2.5, -1])
def test_a_count_of_retries_that_is_no_count_refuses_by_name(bad):
    assert C.harvest_limits({"retries": bad}) == (None, f"cpap.retries={bad!r} is not a whole number of 0 or more")


def test_shown_prints_a_value_of_80_characters_whole_and_cuts_one_of_81():
    """A reason goes into an alert. A value of 20,000 characters gave an alert of 20,158 (board #20957)."""
    assert C.SHOWN_MAX == 80
    assert C.shown("x" * 78) == "'" + "x" * 78 + "'"
    assert C.shown("x" * 79) == "'" + "x" * 79 + "… (cut, 81 characters)"
    assert C.shown(13.5) == "13.5" and C.shown(None) == "None"


_LONG_WORD = "w" * 200
_LONG_WORD_SHOWN = "'" + "w" * 79 + "… (cut, 202 characters)"
_LONG_HOUR = "9" * 200
_LONG_HOUR_SHOWN = "'" + "9" * 79 + "… (cut, 202 characters)"


def test_each_reason_of_the_harvest_hour_cuts_a_long_value():
    assert C.harvest_hour({"at_hour": _LONG_WORD}) == (None, f"cpap.at_hour={_LONG_WORD_SHOWN} is not a whole number")
    assert C.harvest_hour({"at_hour": _LONG_HOUR}) == (None, f"cpap.at_hour={_LONG_HOUR_SHOWN} is not an hour 0-23")


@pytest.mark.parametrize("key", ["at_hour", "window_h"])
def test_a_spool_value_that_is_no_whole_number_cuts_a_long_value(key):
    why = C.spool_arming({"cpap": {"spool_pull": {"enabled": True, key: _LONG_WORD}}})["why"]
    assert why == f"cpap.spool_pull.{key}={_LONG_WORD_SHOWN} is not a whole number"


@pytest.mark.parametrize("bad,shown", [("24", "'24'"), (1e30, "1e+30"), (-1.0, "-1.0"), (_LONG_HOUR, _LONG_HOUR_SHOWN)])
def test_a_spool_hour_outside_the_day_prints_the_value_as_the_config_states_it(bad, shown):
    """This reason printed the converted number, and its twin for the harvest hour printed the stated
    value (board #20937). A string of 200 digits printed 200 digits."""
    assert _armed(bad, 2)["why"] == f"cpap.spool_pull.at_hour={shown} is not an hour 0-23"


@pytest.mark.parametrize(
    "bad,shown",
    [(0, "0"), ("0", "'0'"), (-2.0, "-2.0"), (-int(_LONG_HOUR), "-" + "9" * 79 + "… (cut, 201 characters)")],
)
def test_a_spool_window_that_never_opens_prints_the_value_as_the_config_states_it(bad, shown):
    assert _armed(9, bad)["why"] == f"cpap.spool_pull.window_h={shown} would never open"


# ── board #22604, C1 to C5 (ruling #22613) ────────────────────────────────────────────────────────
@pytest.mark.parametrize("word", ["false", "no", "0", "off", "true", 1, 1.0, [True]])
def test_only_the_bool_true_arms_the_pull(word):
    """C1. The text "false" is true in Python, and it armed a pull from the device."""
    a = C.spool_arming({"cpap": {"spool_pull": {"enabled": word}}})
    assert a == {
        "armed": False,
        "why": f"cpap.spool_pull.enabled={word!r} is not true or false",
        "at_hour": None,
        "window_h": None,
    }


@pytest.mark.parametrize("off", [False, None, 0, ""])
def test_an_enabled_key_that_is_off_keeps_its_message(off):
    a = C.spool_arming({"cpap": {"spool_pull": {"enabled": off, "at_hour": 9}}})
    expected = (
        "cpap.spool_pull.enabled=False"
        if off is False or off is None
        else f"cpap.spool_pull.enabled={off!r} is not true or false"
    )
    assert a == {"armed": False, "why": expected, "at_hour": None, "window_h": None}


@pytest.mark.parametrize(
    "cfg, why",
    [
        ({"cpap": "on"}, "cpap='on' is no mapping"),
        ({"cpap": ["spool_pull"]}, "cpap=['spool_pull'] is no mapping"),
        ({"cpap": {"spool_pull": True}}, "cpap.spool_pull=True is no mapping"),
        ({"cpap": {"spool_pull": ["enabled"]}}, "cpap.spool_pull=['enabled'] is no mapping"),
    ],
)
def test_a_config_value_that_is_no_mapping_names_itself(cfg, why):
    """C2. Each of these raised an AttributeError that named no key."""
    assert C.spool_arming(cfg) == {"armed": False, "why": why, "at_hour": None, "window_h": None}


@pytest.mark.parametrize("empty", [None, {}, 0, ""])
def test_an_empty_cpap_or_spool_pull_value_reads_as_absent(empty):
    absent = "cpap.spool_pull.enabled absent -> defaults OFF (never inherits)"
    assert C.spool_arming({"cpap": empty})["why"] == absent
    assert C.spool_arming({"cpap": {"spool_pull": empty}})["why"] == absent


@pytest.mark.parametrize(
    "bad", ["1_0", "\u0663", b"9", " 9", "9 ", "-3", "+3", "9.0", "", [9], 9.5, float("nan"), float("inf")]
)
def test_a_value_that_int_reads_and_no_person_wrote_as_a_number_is_no_whole_number(bad):
    """C3. `int` read "1_0" as 10, an Arabic-Indic digit as 3 and bytes as a number."""
    assert C.whole_hour(bad) is None


@pytest.mark.parametrize("raw, value", [(0, 0), (-3, -3), (9.0, 9), (-0.0, 0), ("9", 9), ("007", 7), (10**30, 10**30)])
def test_an_int_a_float_with_no_fraction_and_a_text_of_ascii_digits_are_whole_numbers(raw, value):
    got = C.whole_hour(raw)
    assert got == value and type(got) is int


@pytest.mark.parametrize("window_h, armed", [(24, True), (25, False), (1e30, False)])
def test_a_window_of_more_than_a_day_does_not_arm(window_h, armed):
    a = C.spool_arming({"cpap": {"spool_pull": {"enabled": True, "window_h": window_h}}})
    assert a["armed"] is armed
    if not armed:
        assert a == {
            "armed": False,
            "why": f"cpap.spool_pull.window_h={window_h!r} is more than the 24 hours of a day",
            "at_hour": None,
            "window_h": None,
        }


@pytest.mark.parametrize("bad", [float("nan"), float("inf"), 10**400])
def test_a_delay_that_is_no_finite_number_is_off(bad):
    """C4. `nan` and `inf` passed as a delay, and an int above the float range raised."""
    assert C.after_therapy_seconds({"after_therapy_s": bad}) is None


def test_a_finite_delay_stays_a_float():
    got = C.after_therapy_seconds({"after_therapy_s": 0})
    assert got == 0.0 and type(got) is float
    assert C.after_therapy_seconds({"after_therapy_s": 1e308}) == 1e308


@pytest.mark.parametrize("bad", ["Summary ", " Summary", "Summary\n", "\tSummary"])
def test_a_type_name_with_a_space_at_an_end_is_refused(bad):
    """C5. A padded name went to the device and got a cursor of its own in the ledger."""
    why = f"spool_type entry {bad!r} has a space at an end — the device matches the exact name"
    for value in (bad, ["Summary", bad]):
        with pytest.raises(ValueError) as exc:
            C.spool_type_list(value)
        assert str(exc.value) == why
    assert C.spool_type_list(["Summary", "summary", "Sum mary"]) == ("Summary", "summary", "Sum mary")


def test_a_text_of_more_digits_than_int_converts_is_no_whole_number_and_does_not_raise():
    """Tern #22653. `int` raises a ValueError above its digit limit, and `spool_arming` is in the start path."""
    long = "9" * 5000
    assert C.whole_hour(long) is None
    a = C.spool_arming({"cpap": {"spool_pull": {"enabled": True, "at_hour": long}}})
    assert a == {
        "armed": False,
        "why": "cpap.spool_pull.at_hour='" + "9" * 79 + "… (cut, 5002 characters) is not a whole number",
        "at_hour": None,
        "window_h": None,
    }


_LONG_WORD = "w" * 200
_LONG_WORD_SHOWN = "'" + "w" * 79 + "… (cut, 202 characters)"


@pytest.mark.parametrize(
    "cpap,why",
    [
        (_LONG_WORD, f"cpap={_LONG_WORD_SHOWN} is no mapping"),
        ({"spool_pull": _LONG_WORD}, f"cpap.spool_pull={_LONG_WORD_SHOWN} is no mapping"),
        ({"spool_pull": {"enabled": _LONG_WORD}}, f"cpap.spool_pull.enabled={_LONG_WORD_SHOWN} is not true or false"),
        (
            {"spool_pull": {"enabled": True, "window_h": _LONG_HOUR}},
            f"cpap.spool_pull.window_h={_LONG_HOUR_SHOWN} is more than the 24 hours of a day",
        ),
    ],
)
def test_each_reason_of_the_spool_pull_cuts_a_long_value(cpap, why):
    assert C.spool_arming({"cpap": cpap})["why"] == why


@pytest.mark.parametrize(
    "key,rule",
    [
        ("retries", "is not a whole number of 0 or more"),
        ("timeout_sec", "is not a number of seconds from 0.1 to 86400"),
        ("max_run_sec", "is not a number of seconds from 0.1 to 86400"),
    ],
)
def test_each_reason_of_the_harvest_limits_cuts_a_long_value(key, rule):
    assert C.harvest_limits({key: _LONG_WORD}) == (None, f"cpap.{key}={_LONG_WORD_SHOWN} {rule}")


def test_a_negative_hour_as_text_is_no_whole_number():
    assert C.harvest_hour({"at_hour": "-1"}) == (None, "cpap.at_hour='-1' is not a whole number")


# ── the small limits of the caller (Dipper, board #22604) ───────────────────────────────────────────
@pytest.mark.parametrize("key", ["max_run_sec", "timeout_sec"])
@pytest.mark.parametrize("edge", [0.1, 86400])
def test_a_time_limit_at_each_bound_is_legal(key, edge):
    limits, why = C.harvest_limits({key: edge})
    assert (limits[key], why) == (float(edge), "")


@pytest.mark.parametrize(
    "text",
    [
        "null",
        "3",
        "{}",
        "[]",
        '{"error": "no store"}',
        '{"files": [{"file": "a"}], "problems": []}',
        '{"files": [{"new": "yes"}], "problems": []}',
        '{"files": []}',
        '{"files": null, "problems": []}',
        '{"files": {}, "problems": []}',
        '{"files": [], "problems": "x"}',
    ],
)
def test_an_archive_edf_answer_with_another_shape_is_stated_and_does_not_raise(text):
    assert _edf((0, text))[0] == {"files": None, "new": None, "problems": [f"exit 0: {text}"]}


def test_an_archive_edf_step_with_no_text_is_stated():
    assert _edf((1, None))[0] == {"files": None, "new": None, "problems": ["exit 1: None"]}


class _StuckLink(_Link):
    async def _disc(self):
        self.disconnected += 1
        raise OSError("the adapter is gone")


_STUCK = ("tepna.cpap", 30, "CPAP spool pull: the disconnect failed: OSError: the adapter is gone")


def test_a_disconnect_that_raises_keeps_the_summary_and_is_logged(caplog):
    link = _StuckLink()
    assert _run(_cycle(link))["rounds_committed"] == 1
    assert link.disconnected == 1 and caplog.record_tuples == [_STUCK]


def test_a_disconnect_that_raises_does_not_replace_the_error_of_the_pull(caplog):
    """`LinkBusy` gives the day back, so the caller must see it and not the fault of the close."""

    async def _busy(*_a, **_k):
        raise BlockingIOError("the link is busy")

    with pytest.raises(BlockingIOError, match="^the link is busy$"):
        _run(_cycle(_StuckLink(), sync=_busy))
    assert caplog.record_tuples == [_STUCK]


def test_a_transport_stop_of_one_type_still_asks_each_type_after_it():
    """One word covers a lost link and a time-out, so a slow type must not block the others."""
    asked = []

    async def _sync(_pull_round, _root, **kw):
        asked.append(kw["spool_type"])
        return {"rounds_committed": 0, "bytes": 0, "cursor": "c", "stopped": "transport", "failure": "x"}

    _run(_cycle(_Link(), sync=_sync, spool_type=["Summary", "TypeB", "TypeC"]))
    assert asked == ["Summary", "TypeB", "TypeC"]


def test_a_round_with_no_body_ranks_between_a_refusal_and_a_missing_address():
    assert C.weakest_stopped(["no-next-cursor", "no-body"]) == "no-body"
    assert C.weakest_stopped(["no-body", "data-unavailable"]) == "data-unavailable"
