# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Michal Planicka
"""The two resume rules of an append-only text file.

`cut_torn_tail` is for a file of columns: it cuts a torn last row, then says if rows are left. A row of
columns cut in its last number still reads as a whole row with a wrong value, so it cannot stay.
`end_torn_line` is for a file of JSON lines: half of an object never parses, so the bytes stay for a person
to read, and the next row gets a line of its own.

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


def header_absent(path: str) -> bool:
    """True when no line of `path` after its leading `#` comments exists, so the header is still owed.

    A crash can leave a whole comment and a torn header. The cut keeps the comment and the file resumes,
    and before this test no process ever wrote the column names. Call it after the cut."""
    with open(path, "rb") as fh:
        return all(line.startswith(b"#") for line in fh)


def end_torn_line(path: str) -> None:
    """End a last line that has no newline, so that the next row does not fuse with it. No byte goes away."""
    if os.path.exists(path) and os.path.getsize(path) > 0:
        with open(path, "ab+") as fh:  # append mode: a row that a second writer adds meanwhile stays whole
            fh.seek(-1, os.SEEK_END)
            if fh.read() != b"\n":  # the last byte, which is all that is left
                fh.write(b"\n")
