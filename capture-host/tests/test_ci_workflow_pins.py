# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
"""CI runs each action at a commit hash, and each workflow states a token that can only read.

A tag of an action can move: whoever controls the action's repository can put other code behind `v7`, and
the next run takes it. A commit hash cannot move. The release name stays beside the hash as a comment,
because Dependabot reads it and raises both together (`.github/dependabot.yml`, monthly).

A job that has to write states that itself, beside its reason."""

import pathlib
import re

import pytest
import yaml

WORKFLOWS = pathlib.Path(__file__).resolve().parents[2] / ".github" / "workflows"
_USES = re.compile(r"^\s*(?:- )?uses:\s*(.+?)\s*$", re.M)
_PINNED = re.compile(r"[\w.-]+/[\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+")


def unpinned(text: str) -> list[str]:
    return [u for u in _USES.findall(text) if not _PINNED.fullmatch(u)]


def read_only(text: str) -> bool:
    top = (yaml.safe_load(text) or {}).get("permissions")
    return isinstance(top, dict) and top.get("contents") == "read" and set(top.values()) == {"read"}


def _files() -> list[pathlib.Path]:
    if not WORKFLOWS.exists():  # pragma: no cover - capture-host shipped alone
        pytest.skip("no .github/workflows beside this capture-host")
    files = sorted([*WORKFLOWS.glob("*.yml"), *WORKFLOWS.glob("*.yaml")])
    assert len(files) >= 13, files  # a glob that finds nothing passes every rule below
    return files


def test_every_action_has_a_commit_hash_and_its_release_name():
    texts = {p.name: p.read_text(encoding="utf-8") for p in _files()}
    assert sum(len(_USES.findall(t)) for t in texts.values()) >= 46
    assert {n: bad for n, t in texts.items() if (bad := unpinned(t))} == {}


def test_every_workflow_states_a_token_that_can_only_read():
    assert [p.name for p in _files() if not read_only(p.read_text(encoding="utf-8"))] == []


def test_one_action_has_one_hash_in_all_workflows():
    """Two hashes for one action mean that a bump reached one file and not the other."""
    seen: dict[str, set[str]] = {}
    for p in _files():
        for use in _USES.findall(p.read_text(encoding="utf-8")):
            name, _, pin = use.partition("@")
            seen.setdefault("/".join(name.split("/")[:2]), set()).add(pin)
    assert {n: pins for n, pins in seen.items() if len(pins) != 1} == {}


@pytest.mark.parametrize(
    "use",
    ["actions/checkout@v7", "actions/checkout@v7 # v7.0.1", "actions/checkout@" + "a" * 40, "actions/checkout@main"],
)
def test_a_tag_a_branch_and_a_hash_with_no_name_are_found(use):
    assert unpinned(f"      - uses: {use}\n        uses: a/b/c@{'0' * 40} # v1.2.3\n") == [use]


@pytest.mark.parametrize(
    ("top", "ok"),
    [
        ("permissions:\n  contents: read\n", True),
        ("permissions:\n  contents: read\n  actions: read\n", True),
        ("permissions:\n  contents: read\n  actions: write\n", False),
        ("permissions:\n  actions: read\n", False),
        ("permissions: write-all\n", False),
        ("jobs:\n  a:\n    permissions:\n      contents: read\n", False),
        ("", False),
    ],
)
def test_only_a_read_scope_at_the_top_level_counts(top, ok):
    assert read_only(top) is ok
