# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Michal Planicka
"""An inner limit ends before the limit around it (Tern, board #26628, 2026-12-25).

Three files hold the limits of one mutation run:

- `capture-host/mutation_diff.py`: `GATE_BUDGET_SEC` (mutation time) and `GATE_STEP_SEC` (the full step).
- `.github/workflows/capture-host-ci.yml`: `timeout-minutes` of the job `mutation-diff`.
- `.mergify.yml`: `checks_timeout` of the queue, which counts from the start of the batch.

Batch #8963 showed the fault: the queue limit (90 min) was below the tool limit (120 min) and the job
limit (180 min), so the queue closed the batch with no verdict. This file reads the three values and
fails when the order breaks.
"""

from __future__ import annotations

import pathlib
import re

import pytest

import mutation_diff as M

ROOT = pathlib.Path(__file__).resolve().parents[2]
WORKFLOW = ROOT / ".github" / "workflows" / "capture-host-ci.yml"
MERGIFY = ROOT / ".mergify.yml"


def job_timeout_min(text: str, job: str) -> int | None:
    """`timeout-minutes` of one job of a workflow, or None when the job or the key is absent."""
    block = re.search(rf"^  {re.escape(job)}:\n((?:    .*\n|\n)*)", text, re.M)
    if block is None:
        return None
    key = re.search(r"^    timeout-minutes: (\d+)\s*$", block.group(1), re.M)
    return int(key.group(1)) if key else None


def checks_timeout_min(text: str) -> int | None:
    """`checks_timeout` of the queue rule in minutes, or None when the key is absent or not in minutes."""
    key = re.search(r"^    checks_timeout: (\d+) minutes\s*$", text, re.M)
    return int(key.group(1)) if key else None


def order_gaps(budget_sec: float, step_sec: float, job_min: int | None, queue_min: int | None) -> list[str]:
    """Each broken part of the order, in words. An absent value is a gap of its own: it is never read as 0."""
    if job_min is None or queue_min is None:
        return [f"a limit is absent: job {job_min!r} min, queue {queue_min!r} min"]
    gaps = []
    if budget_sec > step_sec:
        gaps.append(f"mutation limit {budget_sec}s is above the step limit {step_sec}s")
    if M.JOB_PREP_MIN * 60 + step_sec >= job_min * 60:
        gaps.append(f"preparation {M.JOB_PREP_MIN} min + step limit {step_sec}s reaches the job limit {job_min} min")
    if M.QUEUE_START_WAIT_MIN + job_min >= queue_min:
        gaps.append(
            f"wait {M.QUEUE_START_WAIT_MIN} min + job limit {job_min} min reaches the queue limit {queue_min} min"
        )
    return gaps


def _files() -> tuple[str, str]:
    # mutmut's scratch tree is a copy of `capture-host/` alone, so the two files are absent there.
    # In a checkout of the repo they exist, and the test below then reads them.
    if not MERGIFY.exists() or not WORKFLOW.exists():
        pytest.skip("no repo root here: `.mergify.yml` and the workflow are outside this tree")
    return WORKFLOW.read_text(encoding="utf-8"), MERGIFY.read_text(encoding="utf-8")


def test_the_three_files_hold_the_order_of_the_limits():
    workflow, mergify = _files()
    job, queue = job_timeout_min(workflow, "mutation-diff"), checks_timeout_min(mergify)
    assert (job, queue) == (65, 90), (
        "the numbers of the ruling moved: read board #26628 and move the comments with them"
    )
    assert order_gaps(M.GATE_BUDGET_SEC, M.GATE_STEP_SEC, job, queue) == []


def test_the_readers_find_the_job_of_the_name_and_no_other():
    text = "jobs:\n  test:\n    timeout-minutes: 19\n\n  mutation-diff:\n    name: m\n    timeout-minutes: 65\n  after:\n    timeout-minutes: 7\n"
    assert job_timeout_min(text, "mutation-diff") == 65
    assert job_timeout_min(text, "test") == 19
    assert job_timeout_min(text, "absent") is None
    assert job_timeout_min("jobs:\n  mutation-diff:\n    name: m\n", "mutation-diff") is None
    assert checks_timeout_min("queue_rules:\n  - name: default\n    checks_timeout: 90 minutes\n") == 90
    assert checks_timeout_min("queue_rules:\n  - name: default\n    checks_timeout: 2 hours\n") is None
    assert checks_timeout_min("queue_rules:\n  - name: default\n") is None


def test_each_broken_order_gives_a_gap_of_its_own_name():
    """The plants: the old numbers and each single fault. A check that cannot fail proves nothing."""
    assert order_gaps(3300, 3300, 65, 90) == []
    # the state before the ruling: 7200 s in the tool, 180 min on the job, 90 min in the queue
    old = order_gaps(7200, 7200, 180, 90)
    assert len(old) == 1 and "reaches the queue limit 90 min" in old[0]
    # one fault at a time
    assert order_gaps(3301, 3300, 65, 90) == ["mutation limit 3301s is above the step limit 3300s"]
    assert order_gaps(3300, 3720, 65, 90) == ["preparation 3 min + step limit 3720s reaches the job limit 65 min"]
    assert order_gaps(3300, 3300, 66, 90) == ["wait 24 min + job limit 66 min reaches the queue limit 90 min"]
    # the two edges that still hold: one second and one minute inside
    assert order_gaps(3300, 3719, 65, 90) == []
    assert order_gaps(3300, 3300, 65, 90) == []
    # an absent value is named, and it is not read as zero
    assert order_gaps(3300, 3300, None, 90) == ["a limit is absent: job None min, queue 90 min"]
    assert order_gaps(3300, 3300, 65, None) == ["a limit is absent: job 65 min, queue None min"]
