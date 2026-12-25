# tepna-capture — verity_sdk_config.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""THE DECISIONS behind `tools/verity_sdk_trial.py` — one night of Verity Sense SDK mode at 176 Hz PPG.

WHAT THE TRIAL CHANGES. Two keys on the Verity device block of `/opt/tepna/capture-host/config.yaml`:
`sdk_mode` to `true`, and `rates.ppg` to 176. Either one alone does nothing visible. SDK mode only
WIDENS the rate menu to 28/44/55/135/176 Hz, and `ppg: 176` without it falls back to 55 Hz by design.
A capture that silently ran at 55 Hz would read exactly like a 176 Hz night that disproved the
hypothesis.

THE FALLBACK RULE, AS `chosen_rate` ACTUALLY WRITES IT. An exact match returns first; otherwise the
NEAREST offered rate wins and a tie goes to the LOWER one. This line used to say "the highest rate the
device offers at or under the request", which is a DIFFERENT rule that happens to agree here: 176 is
on the SDK menu, so the exact-match branch answers before any fallback runs. Measured over the SDK
menu for every integer target from 1 to 200 (rig-x870, 2026-11-09): the two rules answer differently
on 71 targets (37-43, 50-54, 96-134, 156-175), and on 27 more (1-27) the stated rule has no answer at
all, where the function returns 28. So the conclusion above is right for a reason the old sentence did
not give, and `tests/test_verity_sdk_config.py` now holds that conclusion against the real function
rather than against a sentence (residue 2026-11-09-the-sdk-trial-doc-states-a-rate-rule-the-function-does-not-use).

WHY A TEXT EDIT AND NOT A YAML ROUND-TRIP. `config.yaml` carries measured findings in its comments,
and a PyYAML dump drops every one of them. So the edit writes two values in place, and the proof
(`only_two_keys_moved`) parses BOTH versions and restores the two values to show the rest compares
equal. A diff can be read; an equality over the parsed tree cannot be talked around.

WHY THIS FILE IS SEPARATE FROM THE CLI. `tools/` is outside the coverage floor by construction
(`coverage_scope.py`'s header holds the measurement), so the logic that can return a WRONG answer —
which block is the Verity, which keys moved, what the operator is warned about — lives here, inside
the floor, and the argparse/IO half lives in `tools/verity_sdk_trial.py`. Same
split as `blind_spots.py` / `tools/find_blindspots.py`, for the same reason.

REFUSALS ARE AN EXCEPTION, NOT AN EXIT. Every refusal here raises `Refusal`. The CLI turns it into a
`SystemExit`, so a caller that is not a CLI (a test, a future gate) can still read the reason.
"""

from __future__ import annotations

import copy
import difflib
import os
import re
import stat
import tempfile
from typing import Any, Callable

WANT_PPG = 176
BAK_TAG = "verity-sdk-trial"
RESTART = "sudo /usr/local/lib/tepna/tepna-restart.sh restart"
SDK_RATES = (28, 44, 55, 135, 176)

_MAC = re.compile(r"([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}")


class Refusal(Exception):
    """The edit cannot be made safely, and the reason says why. Never a partial write."""


def redact(s: str) -> str:
    """No MAC address leaves this script's output."""
    return _MAC.sub("<MAC>", s)


def device_blocks(lines: list[str]) -> list[tuple[int, int, str]]:
    """Every `- name:` item under `devices:`, as (start, end, name). End is exclusive."""
    out: list[tuple[int, int, str]] = []
    in_devices = False
    start = None
    name = ""
    for i, ln in enumerate(lines):
        if re.match(r"^devices:\s*$", ln):
            in_devices = True
            continue
        if in_devices and re.match(r"^[A-Za-z_]", ln):  # a new top-level key ends the list
            if start is not None:
                out.append((start, i, name))
                start = None
            in_devices = False
            continue
        if not in_devices:
            continue
        m = re.match(r"^(\s*)-\s+name:\s*(.+?)\s*$", ln)
        if m:
            if start is not None:
                out.append((start, i, name))
            start, name = i, m.group(2)
    if start is not None:
        out.append((start, len(lines), name))
    return out


def find_verity(lines: list[str]) -> tuple[int, int, str]:
    """The ONE device block whose name holds `verity`. Zero and two are both refusals."""
    hits = [b for b in device_blocks(lines) if "verity" in b[2].lower()]
    if not hits:
        raise Refusal("no device block whose name contains 'Verity'")
    if len(hits) > 1:
        raise Refusal(f"{len(hits)} Verity device blocks — this edit touches exactly one")
    return hits[0]


def key_line(lines: list[str], lo: int, hi: int, key: str) -> int | None:
    """The index of `<key>:` inside [lo, hi), or `None`. The absence is a value here, not a zero."""
    for i in range(lo, hi):
        if re.match(rf"^\s*{re.escape(key)}:\s*(.*)$", lines[i]):
            return i
    return None


def split_comment(text: str) -> tuple[str, str]:
    """The text before an inline comment, and the comment with the whitespace that introduces it.

    `config.yaml` carries measured findings as trailing comments on the very lines this edit rewrites,
    so a value read must not include one and a line rewritten must not drop one. YAML requires
    whitespace before a `#` that opens a comment, which is what this splits on.
    """
    m = re.search(r"\s+#.*$", text)
    if m is None:
        return text, ""
    return text[: m.start()], m.group(0)


def value_of(line: str) -> str:
    """The text after the first colon, with any trailing comment and newline removed."""
    return split_comment(line.split(":", 1)[1].rstrip("\n"))[0].strip()


def comment_of(line: str) -> str:
    """The line's own trailing comment, so a rewritten line carries it forward. Empty when none."""
    return split_comment(line.rstrip("\n"))[1]


def indent_of(line: str) -> int:
    return len(line) - len(line.lstrip())


def rates_span(lines: list[str], lo: int, hi: int) -> tuple[int, int] | None:
    """The `rates:` key and the end of its block, or `None` when the key is absent."""
    i = key_line(lines, lo, hi, "rates")
    if i is None:
        return None
    base = indent_of(lines[i])
    # A BOUNDED scan, and the bound is the point. A hand-advanced `while` index times out under the
    # capture-host mutation gate rather than failing (CLAUDE.md §🧪), because a mutant of the advance
    # can stop the loop terminating. An UNDECIDED mutant is unmeasured, not killed, and no timeout
    # bound converts one into the other — so the scanner carries its own ceiling. Measured here: CI
    # read `verity_sdk_config.x_rates_span__mutmut_24` as a timeout at 489 generated and 488 decided,
    # where this box decided all 489.
    end = hi
    for j in range(i + 1, hi):
        if lines[j].strip() and indent_of(lines[j]) <= base:
            end = j
            break
    return i, end


def body_indent_of(lines: list[str], lo: int, hi: int) -> int:
    """The indent the block's own keys sit at, so an inserted key lines up with them."""
    # The regex wants a lowercase key as the first non-space character, so the `- name:` item line
    # cannot match it and needs no second guard.
    for i in range(lo, hi):
        if re.match(r"^\s+[a-z_]+:", lines[i]):
            return indent_of(lines[i])
    raise Refusal("the Verity block has no body keys to match indentation against")


def rate_keys_indent(lines: list[str], r0: int, r1: int) -> int:
    """The indent of the keys under `rates:`. A block of another shape is a refusal with its own reason.

    `rates: {ppg: 55}` and a `rates:` with no key both came out of the proof as "a third value moved",
    or as a traceback. Neither text tells the operator what to change (read 49, V4)."""
    if value_of(lines[r0]):
        raise Refusal(
            "`rates:` holds its values on the same line — write one rate on each line below it, then run again"
        )
    for i in range(r0 + 1, r1):
        if re.match(r"^\s+[a-z_]+:", lines[i]):
            return indent_of(lines[i])
    raise Refusal("`rates:` holds no rate — remove that line or give it one, then run again")


def edit(lines: list[str], ppg: int) -> tuple[list[str], list[str]]:
    """Return (new lines, what changed). Only `sdk_mode` and `rates.ppg` may move."""
    lo, hi, _ = find_verity(lines)
    out = list(lines)
    notes: list[str] = []
    pad = " " * body_indent_of(out, lo, hi)

    sdk_at = key_line(out, lo, hi, "sdk_mode")
    if sdk_at is None:
        # An absent key has no line to overwrite, so it goes beside the most specific anchor present.
        # `None` is the absence here and `0` is a real index, so each fallback tests `is None`.
        # BEFORE `streams:`, never after it: its list can stand on the lines below, and a key put
        # between the two takes the list away from `streams`.
        sdk_at = key_line(out, lo, hi, "streams")
        if sdk_at is None:
            anchor = key_line(out, lo, hi, "address")
            sdk_at = (lo if anchor is None else anchor) + 1
        out.insert(sdk_at, f"{pad}sdk_mode: true\n")
        notes.append("sdk_mode: ABSENT -> true (inserted)")
        hi += 1
    elif value_of(out[sdk_at]) == "true":
        notes.append("sdk_mode: already true (unchanged)")
    else:
        notes.append(f"sdk_mode: {value_of(out[sdk_at])} -> true")
        out[sdk_at] = f"{pad}sdk_mode: true{comment_of(out[sdk_at])}\n"

    span = rates_span(out, lo, hi)
    if span is None:
        out.insert(sdk_at + 1, f"{pad}rates:\n")
        out.insert(sdk_at + 2, f"{pad}  ppg: {ppg}\n")
        notes.append(f"rates: ABSENT -> rates.ppg = {ppg} (inserted)")
        return out, notes

    r0, r1 = span
    rate_pad = " " * rate_keys_indent(out, r0, r1)
    j = key_line(out, r0 + 1, r1, "ppg")
    if j is None:
        out.insert(r0 + 1, f"{rate_pad}ppg: {ppg}\n")
        notes.append(f"rates.ppg: ABSENT -> {ppg} (inserted)")
    elif value_of(out[j]) == str(ppg):
        notes.append(f"rates.ppg: already {ppg} (unchanged)")
    else:
        notes.append(f"rates.ppg: {value_of(out[j])} -> {ppg}")
        out[j] = f"{' ' * indent_of(out[j])}ppg: {ppg}{comment_of(out[j])}\n"
    return out, notes


def _verity_devices(doc: Any) -> list[dict]:
    """Every parsed device whose name holds `verity`. A missing `devices:` key is an empty list."""
    devices = (doc or {}).get("devices") or []
    return [d for d in devices if "verity" in str(d.get("name", "")).lower()]


def only_two_keys_moved(before: str, after: str, ppg: int, load: Callable[[str], Any]) -> list[str]:
    """Parse BOTH and prove the diff is exactly `sdk_mode` + `rates.ppg` on the Verity device.

    `load` is the YAML loader the caller supplies, so this module imports no parser. Returns one
    line per problem, and an empty list only when the parsed trees agree everywhere else.
    """
    was, now = load(before), load(after)
    new_devs = _verity_devices(now)
    if len(new_devs) != 1:
        return [f"the written file holds {len(new_devs)} Verity devices"]
    old_devs = _verity_devices(was)
    if not old_devs:
        return ["the file on disk holds no Verity device, so there is nothing to compare against"]

    dev, old = new_devs[0], old_devs[0]
    problems = []
    if dev.get("sdk_mode") is not True:
        problems.append(f"sdk_mode reads {dev.get('sdk_mode')!r}, not True")
    if (dev.get("rates") or {}).get("ppg") != ppg:
        problems.append(f"rates.ppg reads {(dev.get('rates') or {}).get('ppg')!r}, not {ppg}")

    # Put the two values back as they were on disk: everything else must now compare EQUAL.
    probe = copy.deepcopy(now)
    pd = _verity_devices(probe)[0]
    if "sdk_mode" in old:
        pd["sdk_mode"] = old["sdk_mode"]
    else:
        pd.pop("sdk_mode", None)
    old_rates = old.get("rates") or {}
    if not old_rates:
        pd.pop("rates", None)
    elif "ppg" in old_rates:
        pd["rates"]["ppg"] = old_rates["ppg"]
    else:
        pd["rates"].pop("ppg", None)
    if probe != was:
        problems.append("a third value moved — the write changes more than the two keys")
    return problems


def read_back_problems(intended: str, written: str, kept: str, ppg: int, load: Callable[[str], Any]) -> list[str]:
    """Prove the write AFTER it happened, over the bytes that are now on disk.

    `intended` is the text this run meant to write, `written` is the config read back from disk and
    `kept` is the backup read back from disk. The pre-write proof ran over strings in memory, so it
    cannot see a short write, a concurrent writer or a backup that did not land. Returns one line per
    problem, and an empty list only when the disk holds the intended text and the proof passes over
    the two files as they now stand.

    A proof that RAISES is a problem too, and never a traceback. A cut file does not parse, or it parses
    to another shape, and the caller must then still put the old config back (read 49, V1). The reason
    names the type only, because the text of a parser error quotes the config.
    """
    problems = []
    if written != intended:
        problems.append("the config on disk differs from the text this run wrote")
    try:
        return problems + only_two_keys_moved(kept, written, ppg, load)
    except Exception as e:
        return problems + [f"the proof could not read the two texts ({type(e).__name__})"]


def verity_streams(text: str, load: Callable[[str], Any]) -> list[str]:
    """The streams of the Verity device, read by the YAML loader the caller supplies.

    A reader of the `streams:` line alone sees only the list on one line. A list with one stream on each
    line gave no stream, and the operator got no warning about `ppi`, `hr`, `gyro` or `mag`."""
    out: list[str] = []
    for d in _verity_devices(load(text)):
        got = d.get("streams") or []
        out += [got] if isinstance(got, str) else [str(s) for s in got]
    return out


def revert_problem(kept: list[str], now: list[str]) -> str | None:
    """Why the backup must NOT replace the config of now, or `None` when only the trial is between them.

    `revert` copies a whole file back, so each change after `apply` goes with it (read 49, V2). The test
    puts the trial edit on the backup and compares the TEXT with the config of now. A parsed tree does not
    show the comments, and the comments of this config hold measured findings.

    The rate comes from the config of now, because `apply --ppg` can write another rate than the default.
    """
    try:
        lo, hi, _ = find_verity(now)
        rate = key_line(now, lo, hi, "ppg")
        if rate is None or not re.fullmatch(r"[0-9]+", value_of(now[rate])):
            return "the config of now holds no PPG rate, so it is not the trial config"
        trial, _ = edit(kept, int(value_of(now[rate])))
    except Refusal as e:
        return str(e)
    if trial != now:
        return "the config of now differs from the backup by more than the trial"
    return None


def write_like(path: str, text: str, model: str) -> None:
    """Put `text` at `path` in one step, with the owner and the mode of `model`.

    The text goes to a temporary file beside `path`, and a rename puts it in place. So a full disk or a
    kill leaves the old file whole. The config can hold a token, and its mode on the box is 0600. A plain
    copy gives the backup the default mode, which other users can read. Raises `OSError` on a failure,
    with `path` as it was and no temporary file left.
    """
    path = os.path.realpath(path)  # a rename onto a link replaces the link, not the file it names
    st = os.stat(model)
    fd, tmp = tempfile.mkstemp(prefix=".config.", suffix=".yaml.tmp", dir=os.path.dirname(path))
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="") as f:
            f.write(text)
            f.flush()
            os.fsync(f.fileno())
        os.chown(tmp, st.st_uid, st.st_gid)
        os.chmod(tmp, stat.S_IMODE(st.st_mode))
        os.replace(tmp, path)
    except BaseException:
        os.unlink(tmp)
        raise


def warn_about(lines: list[str], load: Callable[[str], Any]) -> list[str]:
    """What the operator reads before writing. Measured costs first, then the recommendation.

    A text that does not parse is a refusal, and its reason names the type only (read 49, V1)."""
    find_verity(lines)  # refuses on zero or two Verity blocks
    w: list[str] = []
    try:
        streams = verity_streams("".join(lines), load)
    except Exception as e:
        raise Refusal(f"the config does not parse ({type(e).__name__})") from None
    silenced = [s for s in streams if s in ("ppi", "hr")]
    if silenced:
        w.append(
            f"SDK mode disables {' + '.join(silenced)} on a Verity. Those streams go silently absent "
            "for the night. The fleet derives Verity HR from raw PPG, so this costs nothing it uses."
        )
    for k in ("gyro", "mag"):
        if k in streams:
            w.append(
                f"`{k}` is in `streams`: DEVICE-RATE-TRUTH §5 decides it off, and it is part of the "
                "98.4 MB of a 254.4 MB night."
            )
    w.append(
        "Battery: 176 Hz measured 8.60 %/h against 4.74, i.e. ~11.6 h of runtime instead of 21.1. "
        "One night per charge instead of two, so charge the armband to full before the trial."
    )
    w.append(
        "The rate is fixed at PMD START, i.e. at connect, and SDK mode does not survive a power "
        f"cycle. So the daemon must restart for the trial to begin: {RESTART}"
    )
    w.append(
        "On the evidence alone the recommendation is 44-55 Hz: rMSSD, per-epoch HR error and PAT "
        "residIQR all read FLAT from 44 Hz up. 176 Hz is an operational call, not a technical result."
    )
    return w


def show_block(lines: list[str]) -> str:
    """The Verity block as it stands, redacted."""
    lo, hi, _ = find_verity(lines)
    return redact("".join(lines[lo:hi]).rstrip())


def config_root(lines: list[str]) -> str | None:
    """The capture root the config names, or `None` when it names none.

    🔴 §∅. It answered `/` for a config with no `root:` key, and that is a default standing in for a
    value nobody measured. The trial's free-space line then stat'd `/` and printed the number as the
    capture root's headroom (`tools/verity_sdk_trial.py` `free_space`), so an operator checking the
    host before the 176 Hz trial read a figure about the wrong filesystem. `None` says the config
    names no root, which is what the file states."""
    i = key_line(lines, 0, len(lines), "root")
    if i is None:
        return None
    return value_of(lines[i])


def diff_text(before: list[str], after: list[str]) -> str:
    """The unified diff, redacted. Empty when the two agree."""
    d = difflib.unified_diff(before, after, "config.yaml", "config.yaml (trial)")
    return redact("".join(d).rstrip())
