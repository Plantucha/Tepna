# tepna-capture — seal_prune.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""RETENTION FOR THE SEALED NIGHTS — which seals may leave the outbox, and the proof each one needs first.

`capture.storage_poller` calls this only when the owner sets `storage.prune_seals`. It is apart from
`sealbox`, which writes seals and talks to no network: the proof here asks the archive over ssh."""

from __future__ import annotations

import asyncio
import datetime as _dt
import os
import re

import seal_audit
import storage_targets

#: A finished seal, `<box>-<night>.tepna`. The character class is narrow on purpose: the name becomes an rsync
#: filter, and a wildcard in it would ask the remote about a different set of files.
_SEAL_RE = re.compile(r"^[A-Za-z0-9._-]+-(\d{4}-\d{2}-\d{2})\.tepna$")


def past_retention(outbox: str, held_nights: list[str], keep_nights: int, today: str) -> list[str]:
    """The file names of the seals whose raw night retention has taken, oldest first.

    A night that is not in `captures` is not evidence that retention took it: an unmounted volume lists no
    night at all. So a seal qualifies only when its night is older than the oldest night the box still holds
    AND more than `keep_nights` days old. No held night, or no window, means no candidate."""
    if keep_nights <= 0 or not held_nights:
        return []
    floor = min(held_nights)
    window = (_dt.date.fromisoformat(today) - _dt.timedelta(days=keep_nights)).isoformat()
    try:
        names = os.listdir(outbox)
    except OSError:
        return []
    dated = [(m.group(1), n) for n in names if (m := _SEAL_RE.match(n))]
    return [n for night, n in sorted(dated) if night < floor and night < window]


async def prune_copied(
    outbox: str, names: list[str], target: dict, *, delete: bool = True
) -> tuple[list[str], dict[str, str], bool]:
    """Delete each named seal from the outbox once the remote proves it holds the same bytes.

    Returns `(pruned, held, reachable)`, where `held` is `{name: why}`. The proof is a checksum comparison and
    not the size and mtime the night gate uses: a seal is one file, and after this delete the remote has the
    only copy. Only the seal goes. Its verdict and its anchor are small, and the seal audit holds the remote
    copy against them. A seal with no readable PASS record therefore stays. `reachable` is False when the
    link failed, so the caller asks again at the next poll.

    With `delete=False` nothing leaves: `pruned` then names the seals that passed the proof."""
    pruned: list[str] = []
    held: dict[str, str] = {}
    for i, name in enumerate(names):
        path = os.path.join(outbox, name)
        sha, rev = await asyncio.to_thread(seal_audit.write_time_record, path)
        if sha is None or rev is None:
            held[name] = "no readable PASS record beside it"
            continue
        confirmed, reachable = await storage_targets.confirm_night(outbox, target, only=(name,), checksum=True)
        if not reachable:
            held.update(dict.fromkeys(names[i:], "the archive did not answer"))
            return pruned, held, False
        if not confirmed:
            held[name] = "the archive does not hold the same bytes"
            continue
        if delete:
            try:
                await asyncio.to_thread(os.remove, path)
            except OSError as e:
                held[name] = f"the delete failed: {e}"
                continue
        pruned.append(name)
    return pruned, held, True
