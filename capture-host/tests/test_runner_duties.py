# tepna-capture — tests/test_runner_duties.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""Each device runner calls each shared helper, or an exemption here says why not.

A repair used to go into one runner and not reach the others: the Muse runner lacked the recovery
pause, the thinned link log and the GATT record, and the ring and the Muse did not publish a failed
write. The runners come from the DISPATCH in `_spawn`, so a new device cannot be absent from this test.

A source test proves that a call EXISTS. Each duty's behaviour has its own test beside its runner."""

import ast

import pytest

import capture
from tests._srcscan import module_source

# A duty done in a function that the runner delegates to.
DELEGATES = {"run_oxyii": ("_oxyii_live_frame",)}
# `run_muse` supervises a child program: it owns no link and no writer.
EXEMPT_RUNNERS = {"run_muse"}
DUTIES = ("writer_health", "_RECOVER", "_log_link_error", "_gatt_record_rail", "_retry_sleep")

_TREE = ast.parse(module_source("capture.py"))
_FUNCS = {n.name: n for n in ast.walk(_TREE) if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))}


def _names(func: str) -> set:
    return {n.id for n in ast.walk(_FUNCS[func]) if isinstance(n, ast.Name)}


def _runners() -> set:
    return {n for n in _names("_spawn") if n.startswith("run_")}


def test_the_dispatch_names_the_runners_this_box_uses():
    """The population. An empty or partial read of `_spawn` would pass every check below."""
    assert {"run_polar", "run_oxyii", "run_muse_athena"} <= _runners()
    assert EXEMPT_RUNNERS <= _runners(), "an exemption for a runner that is gone"


@pytest.mark.parametrize("duty", DUTIES)
def test_every_runner_meets_the_duty(duty):
    absent = {r for r in _runners() - EXEMPT_RUNNERS if not any(duty in _names(f) for f in (r, *DELEGATES.get(r, ())))}
    assert not absent, f"{duty} is not called by {sorted(absent)}"


def test_the_link_error_list_is_the_dispatch():
    assert set(capture.LINK_ERROR_SITES) == _runners() - EXEMPT_RUNNERS


# `run_viatom` serves an older ring that no configuration of this box names, and the ring advertises in
# short bursts only: a scan of 6 s would miss it more often than its connect does.
FIND_EXEMPT = {"run_viatom"}


def test_every_runner_finds_its_sensor_before_it_connects():
    bare = {r for r in _runners() - EXEMPT_RUNNERS if "_connect" in _names(r)}
    assert bare == FIND_EXEMPT
    finds = {r for r in _runners() if {"_connect_found", "_connect_scan"} & _names(r)}
    assert finds == _runners() - EXEMPT_RUNNERS - FIND_EXEMPT
