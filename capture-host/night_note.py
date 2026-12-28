# tepna-capture — night_note.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""night_note — what a person says about a night ("woke up", "mask off"), kept BESIDE the night.

The monitor page has a button. One press and one save add one note to `captures/notes/<night>.json`.

🔴 THE TEXT IS PRIVATE. It is in that file and in no other place. No function here logs it, returns it or
puts it into an exception, and the route answers with a count and a time only.

WHY THE FILE IS NOT IN THE NIGHT FOLDER. `seal.py` puts each file of a night folder into the sealed copy,
and `nightarchive` compares the folder with its marker. A note in the folder would go into the sealed copy,
and a late note would make a finished night read as a night that grew.

WHICH NIGHT. The noon-to-noon rule of `nightqc.night_key_band`, applied to the time of the PRESS. No name
from the request reaches a path.

NOTHING IS LOST. Notes are added, never changed. A file that is there and does not read as notes moves aside
under a free name before a new file starts. A file that does not OPEN raises, and nothing is written.
"""

from __future__ import annotations

import datetime as _dt
import errno
import json
import os
import threading
from typing import Any

FOLDER = "notes"
SCHEMA = {"name": "tepna.night-notes", "version": 1}
BY_MONITOR = "monitor"
#: The longest note, in characters. A longer one is refused and never cut.
TEXT_MAX = 500
#: The longest time between the press and the save. A page that waited longer has no credible press time.
PRESS_AGE_MAX_MS = 12 * 3600 * 1000

#: The most unread files that move aside for one night. The search for a free name ends there.
UNREAD_MAX = 99

#: A person can read the file, so a letter with an accent stays a letter.
_JSON = json.JSONEncoder(indent=2, ensure_ascii=False)

#: One writer at a time: a save reads the file, adds a note and replaces the file.
_LOCK = threading.Lock()


def press_time(now_s: float, age_ms: Any) -> _dt.datetime | None:
    """The local civil time of the press, or `None` when the age is no credible number of milliseconds.

    The page sends an AGE and not a time, so the clock of a phone never enters the file. The subtraction is
    on the epoch, so a clock change between the press and the save does not move the press."""
    if isinstance(age_ms, bool) or not isinstance(age_ms, int) or not 0 <= age_ms <= PRESS_AGE_MAX_MS:
        return None
    return _dt.datetime.fromtimestamp(now_s - age_ms / 1000)


def night_of(at: _dt.datetime) -> str:
    """The night that `at` belongs to: from 12:00 on D to 11:59 on D+1 it is D."""
    return (at - _dt.timedelta(hours=12)).date().isoformat()


def place(at: _dt.datetime) -> dict:
    """`{night, at}`: the night and the stamp that a note of the time `at` gets."""
    return {"night": night_of(at), "at": at.isoformat(timespec="seconds")}


def clean_text(raw: Any) -> str | None:
    """The note without outer white space, or `None` when it is no text, is empty or is too long.

    Half of a surrogate pair is legal in JSON and has no UTF-8 form, so no file can hold it."""
    if not isinstance(raw, str):
        return None
    text = raw.strip()
    try:
        text.encode("utf-8")
    except UnicodeEncodeError:
        return None
    return text if 0 < len(text) <= TEXT_MAX else None


def _notes_in(raw: bytes) -> list | None:
    """The notes of a file, or `None` when the bytes are not a note file of this schema.

    A file of another version can have keys that a save here would drop, so it counts as not read."""
    try:
        obj = json.loads(raw)
    except ValueError:
        return None
    notes = obj.get("notes") if isinstance(obj, dict) and obj.get("schema") == SCHEMA else None
    return notes if isinstance(notes, list) else None


def _move_aside(path: str) -> None:
    """Give an unread file the first free name, so its bytes stay. No free name raises, and nothing moves."""
    names = (f"{path}.unread-{n}" for n in range(1, UNREAD_MAX + 1))
    free = next((p for p in names if not os.path.lexists(p)), None)
    if free is None:
        raise OSError(errno.EEXIST, "no free name for an unread file")
    os.rename(path, free)


def add(captures: str, *, at: _dt.datetime, text: str, by: str = BY_MONITOR) -> dict:
    """Add one note and return `{night, at, count}` — never the text. An `OSError` goes to the caller."""
    where = place(at)
    folder = os.path.join(captures, FOLDER)
    path = os.path.join(folder, f"{where['night']}.json")
    with _LOCK:
        os.makedirs(folder, mode=0o700, exist_ok=True)
        notes: list | None = []
        try:
            with open(path, "rb") as old:
                notes = _notes_in(old.read())
        except FileNotFoundError:
            pass  # the first note of this night
        if notes is None:
            _move_aside(path)
            notes = []
        notes.append({"at": where["at"], "text": text, "by": by})
        # Bytes, so the text encoding of the host has no part in the file.
        body = _JSON.encode({"schema": SCHEMA, "night": where["night"], "notes": notes}) + "\n"
        tmp = path + ".tmp"
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with open(fd, "wb") as fh:
            fh.write(body.encode())
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp, path)
        # The new name is in the folder, so a power cut after "Saved" needs the folder on the disk too.
        dir_fd = os.open(folder, os.O_RDONLY)
        try:
            os.fsync(dir_fd)
        finally:
            os.close(dir_fd)
    return {**where, "count": len(notes)}
