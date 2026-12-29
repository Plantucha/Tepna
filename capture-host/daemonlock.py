# tepna-capture — daemonlock.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# One capture daemon for each root. Two copies connect to the same sensors and write the same night, and
# each one breaks the links of the other. systemd runs one unit, so a second copy comes from a start by hand.
#
# THE KERNEL HOLDS THE LOCK, NOT THE FILE. `flock` ends with the process, also after a SIGKILL or a power
# cut, so a file that stays on the disk stops nobody. The file is empty, and nothing deletes it.
#
# A LOCK THAT CANNOT BE MADE DOES NOT STOP A RECORDING. Only a second copy that holds the lock does. A
# disk or permission fault gives one warning, and the daemon records without the lock.
from __future__ import annotations

import fcntl
import logging
import os

log = logging.getLogger("tepna.daemonlock")

#: The open lock files of this process, by path. The lock lives as long as the descriptor, so nothing
#: closes it at the end of `main()`: a worker thread can still write a file then.
_held: dict[str, int] = {}


def lock_path(root: str, instance: str | None) -> str:
    """The lock file of one daemon. Each `--instance` has its own, because a box with two radios runs one
    daemon for each radio on the same root."""
    return os.path.join(root, ".tepna-capture.lock" if instance is None else f".tepna-capture@{instance}.lock")


def take(root: str, instance: str | None) -> bool:
    """Hold the lock of this daemon until the process ends. False when no lock could be made.

    Raises `SystemExit` with the reason when another process holds it. A second call in one process
    releases the first lock and takes a new one."""
    path = lock_path(root, instance)
    if path in _held:
        os.close(_held.pop(path))
    try:
        os.makedirs(root, exist_ok=True)
        # Read-only, so a file that another user made with a start by hand still takes the lock.
        fd = os.open(path, os.O_RDONLY | os.O_CREAT, 0o644)
    except OSError as e:
        log.warning("daemon lock: %s cannot be opened (%s), so nothing stops a second copy", path, e)
        return False
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        os.close(fd)
        raise SystemExit(
            f"another capture daemon runs on {root}, so this copy does not start. "
            f"`fuser -v {path}` names its process. Stop that one first."
        ) from None
    except OSError as e:
        os.close(fd)
        log.warning("daemon lock: %s takes no lock (%s), so nothing stops a second copy", path, e)
        return False
    _held[path] = fd
    return True
