# tepna-capture — tests/test_journal_nulls.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""The `no_host_journal` fixture: six journal readers, all null, and a named reader still wins."""

import datetime as dt
import inspect

import pytest

import journal_nulls
import loss_audit

SIX = ["journal", "clock_events", "job_spans", "journal_shape_of", "probe_armed", "stall_attr"]
DEV = [{"name": "Polar H10 0284", "model": "H10"}]


def test_the_six_reader_names_are_the_ones_audit_night_takes():
    assert list(journal_nulls.READER_NAMES) == SIX
    # the signature, never `__kwdefaults__`: mutmut 3.9 wraps each function in a `(*args, **kwargs)`
    # trampoline whose `__kwdefaults__` is None, and `inspect.signature` follows its `__wrapped__`
    params = inspect.signature(loss_audit.audit_night).parameters.values()
    kw = {p.name for p in params if p.kind is p.KEYWORD_ONLY and p.default is not p.empty}
    assert set(SIX) <= kw


def test_five_null_readers_report_unavailable_whatever_they_are_asked():
    nulls = journal_nulls.null_readers()
    assert sorted(nulls) == sorted(SIX)
    t = dt.datetime(2026, 9, 20)
    for name in SIX[:-1]:
        assert nulls[name](t, t) is None and nulls[name](t, t, "dir", run=object()) is None, name


def test_the_stall_null_has_the_shape_the_real_reader_returns_for_an_unreadable_journal(tmp_path):
    t = dt.datetime(2026, 9, 20)
    got = journal_nulls.null_readers()["stall_attr"](t, t, str(tmp_path), run=object())
    assert isinstance(got, dict) and sorted(got) == ["callback_watch", "stall_sampler"]
    assert got["callback_watch"]["armed"] is None and got["callback_watch"]["events"] is None
    assert got["callback_watch"]["reason"] == loss_audit.STALL_UNREAD_REASON
    assert got["stall_sampler"]["present"] is False and got["stall_sampler"]["rows"] is None
    boom = lambda *_a, **_k: (_ for _ in ()).throw(OSError("no journalctl"))  # noqa: E731
    assert got == loss_audit.read_stall_attribution(t, t, str(tmp_path), run=boom)


@pytest.mark.usefixtures("no_host_journal")
def test_the_fixture_replaces_all_six_defaults_of_audit_night_and_the_five_of_write_night():
    for name in SIX[:-1]:
        assert inspect.unwrap(loss_audit.audit_night).__kwdefaults__[name] is journal_nulls._null, name
    assert inspect.unwrap(loss_audit.audit_night).__kwdefaults__["stall_attr"] is journal_nulls._null_stall
    kw = inspect.unwrap(loss_audit.write_night).__kwdefaults__
    assert sorted(k for k, v in kw.items() if v is journal_nulls._null) == sorted(SIX[:-1])
    assert "stall_attr" not in kw  # write_night has no such parameter; audit_night's null answers
    assert kw["commit"] is None  # a default that is no reader stays as it was


def test_the_defaults_come_back_when_the_test_ends():
    for name in SIX:
        assert inspect.unwrap(loss_audit.audit_night).__kwdefaults__[name] not in (
            journal_nulls._null,
            journal_nulls._null_stall,
        ), name
    assert inspect.unwrap(loss_audit.write_night).__kwdefaults__["journal"] is loss_audit.read_journal


@pytest.mark.usefixtures("no_host_journal")
def test_an_audit_that_names_no_reader_reads_no_journal(tmp_path):
    night = tmp_path / "2026-09-20"
    night.mkdir()
    a = loss_audit.audit_night(str(night), DEV)
    assert a["clock_events_source"] == "unavailable"
    assert a["probe_armed_source"] == "unavailable"


@pytest.mark.usefixtures("no_host_journal")
def test_a_reader_a_test_names_still_wins(tmp_path):
    night = tmp_path / "2026-09-20"
    night.mkdir()
    a = loss_audit.audit_night(str(night), DEV, clock_events=lambda *_a, **_k: [])
    assert a["clock_events_source"] == "journalctl -u tepna-capture"
    assert a["probe_armed_source"] == "unavailable"


@pytest.mark.parametrize("module", ["test_loss_audit", "test_probe_night", "test_solid_night_inputs"])
def test_the_three_files_that_call_audit_night_use_the_fixture(module):
    mod = __import__(module)
    marks = mod.pytestmark if isinstance(mod.pytestmark, list) else [mod.pytestmark]
    names = [a for m in marks for a in m.args if m.name == "usefixtures"]
    assert names == ["no_host_journal"]
