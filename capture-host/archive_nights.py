# tepna-capture — archive_nights.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""What the Archive page says about each night: its size, its second copy and the check of its seal.

`GET /api/archive-nights` serves `listing`. It reads three records that other parts of the box wrote:

  · THE COPY. `nightarchive` and the network copy write `.archived` into a night after the copy was verified.
    `copied` repeats that mark with its time. It is not a new look at the other machine: the retention gate asks
    for that proof itself, before it deletes a night.
  · THE SEAL CHECK. `seal_audit` keeps one state for each seal file in `<root>/seal-audit/state.json`. This
    module repeats the state of the seal in the outbox. A seal that is newer than the check is `not-checked`.
  · THE NIGHT ITSELF: names and sizes only. No file of a night is opened.

It writes nothing and asks no other machine. A value that nobody could read is null, and never 0."""

from __future__ import annotations

import datetime as _dt
import json
import os

import diskguard
import nightarchive
import seal_audit
import seal_prune
import sealbox
import storage_targets

SCHEMA = "tepna.archive-nights/1"
#: `capture._NIGHT_SETTLE_S`, the default of `storage.settle_sec`. A test holds the two equal.
SETTLE_S = 1200.0


def copy_target(cfg: dict) -> str | None:
    """The name that a mark of today holds, or None when no copy job runs."""
    acfg = cfg.get("archive") or {}
    if not acfg.get("enabled"):
        return None
    try:
        target = storage_targets.validate(acfg["target"]) if isinstance(acfg.get("target"), dict) else None
    except storage_targets.StorageError:
        target = None  # the copy job refuses this target too
    if target is not None and target["kind"] == "transfer":
        return storage_targets.target_name(target)
    return nightarchive.mount_target(acfg["dest"]) if acfg.get("dest") else None


def _iso(epoch: float) -> str:
    return _dt.datetime.fromtimestamp(epoch, _dt.timezone.utc).isoformat(timespec="seconds")


def copy_of(night_dir: str, target: str) -> dict:
    """`copied` · `changed` (a mark that is not for these files or not for this target) · `none`."""
    mark = nightarchive._MARKER
    try:
        at = _iso(os.stat(os.path.join(night_dir, mark)).st_mtime)
    except FileNotFoundError:
        return {"state": "none", "at": None}
    except OSError:
        return {"state": "unknown", "at": None}
    same = not nightarchive._names_other_target(night_dir, target, mark)
    return {"state": "copied" if same and not nightarchive._grew_since_marker(night_dir, mark) else "changed", "at": at}


def size_of(night_dir: str) -> dict:
    """`files` and `bytes` of the night. One file that cannot be read makes the sum unknown."""
    try:
        seen = nightarchive._signatures(night_dir, nightarchive._MARKER)
    except OSError:
        return {"files": None, "bytes": None}
    sizes = [s[0] for s in seen.values() if s is not None]
    return {"files": len(seen), "bytes": sum(sizes) if len(sizes) == len(seen) else None}


def last_check(root: str) -> tuple[str | None, dict]:
    """`(time, {seal path: entry})` of the newest seal check, or `(None, {})` when there is none to read."""
    try:
        with open(os.path.join(root, seal_audit.AUDIT_DIR, "state.json"), "rb") as fh:
            saved = json.load(fh)
        at, seals = saved["at"], saved["seals"]
        _dt.datetime.fromisoformat(at).timestamp()
    except (OSError, ValueError, KeyError, TypeError):
        return None, {}
    return (at, seals) if isinstance(seals, dict) else (None, {})


def seals_by_night(outbox: str, at: str | None, checked: dict) -> dict[str, dict]:
    """night → `{state, kind}` for each seal that is in the outbox now."""
    mine = {os.path.basename(p): e for p, e in checked.items() if seal_audit.is_outbox(os.path.dirname(p), outbox)}
    out: dict[str, dict] = {}
    for path in seal_audit.seal_files(outbox):
        found = seal_prune._SEAL_RE.match(os.path.basename(path))
        if found is None:
            continue
        entry = mine.get(os.path.basename(path))
        row = {"state": "not-checked", "kind": None}
        if at is not None and isinstance(entry, dict):
            try:
                if os.stat(path).st_mtime <= _dt.datetime.fromisoformat(at).timestamp():
                    row = {"state": entry.get("state"), "kind": entry.get("kind")}
            except OSError:
                row = {"state": "unknown", "kind": None}
        night = found.group(1)
        if night not in out or out[night]["state"] == "verified":
            out[night] = row  # two seals of one night: the one that is not verified shows
    return out


def listing(cfg: dict, root: str) -> dict:
    """Each night of the box, newest first. `copy` is null when no copy job runs, and `seal` is null when the
    night has no seal in the outbox."""
    captures = os.path.join(root, "captures")
    if os.path.isdir(captures):
        os.listdir(captures)  # a tree that cannot be listed raises here, and does not read as a box with no night
    settle = float((cfg.get("storage") or {}).get("settle_sec", SETTLE_S))
    target = copy_target(cfg)
    seal_on = bool((cfg.get("seal") or {}).get("enabled"))
    at, checked = last_check(root) if seal_on else (None, {})
    seals: dict[str, dict] | None = None
    if seal_on:
        try:
            seals = seals_by_night(sealbox.outbox_from_cfg(cfg, root), at, checked)
        except OSError:
            seals = None  # the outbox cannot be listed, and `seals_read` says so
    writing = diskguard.active_nights(captures, settle)
    return {
        "schema": SCHEMA,
        "copy_on": target is not None,
        "seal_on": seal_on,
        "seals_read": seals is not None,
        "seal_check_at": at,
        "nights": [
            {
                "night": n,
                "writing": n in writing,
                **size_of(os.path.join(captures, n)),
                "copy": copy_of(os.path.join(captures, n), target) if target is not None else None,
                "seal": (seals or {}).get(n),
            }
            for n in sorted(diskguard.list_nights(captures), reverse=True)
        ],
    }
