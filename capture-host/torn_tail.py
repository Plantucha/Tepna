# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Michal Planicka
"""The one resume rule of an append-only text file: cut a torn last row, then say if rows are left.

A crash or a power loss can leave a last line with no newline. An append after it fuses two rows into one
that no reader can parse (CAPTURE-FILESET-RESUME §3.5), so the tail goes back to the last whole line first.

The read takes the END of the file, block by block. Three writers each held a copy that read the whole
file, at the moment when every stream of a set resumes together (board #18909: 256 MB took 128 ms and
259 MB of memory on the event loop)."""

import os

BLOCK = 64 * 1024  # one block holds hundreds of rows, so a second read is for a file with no newline


def cut_torn_tail(path: str) -> bool:
    """True when `path` holds at least one whole line after the cut, so the caller appends to it."""
    if not os.path.exists(path):
        return False
    with open(path, "rb+") as fh:
        size = fh.seek(0, os.SEEK_END)
        keep = 0
        for end in range(size, 0, -BLOCK):
            start = max(0, end - BLOCK)
            fh.seek(start)
            cut = fh.read(end - start).rfind(b"\n")
            if cut >= 0:
                keep = start + cut + 1
                break
        if keep < size:
            fh.truncate(keep)
    return keep > 0
