# tepna-capture — cpap_spool_caller.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# THE CALLER for the P4 spool transaction (CPAP-SPOOL-ACQUISITION brief Do-3; the last unchecked box
# of CPAP-ACQ-P4-SPOOL-TRANSACTION §7, "the single daemon-wiring touch (nightly pull), announced").
#
# `cpap_spool.sync_spool` has been a complete, 100%-covered transaction driver wired into NOTHING
# since #1711 — `tools/find_unwired.py` carries it as a declared, dated suppression precisely so the
# gap stayed visible instead of reading as finished work. This module closes it.
#
# WHAT THIS MODULE IS: the DECISION half — when may a stored-spool pull run, and when it may not,
# WHICH RULE SAID SO. All pure. The daemon touch in `capture.py` is deliberately thin, because a
# decision that only exists inside an async loop is a decision no test can reach (the lesson that
# produced `apply_instance`, and `autopull_arming` before it).
#
# 🔴 THREE INDEPENDENT REASONS A PULL MUST DEFER, and they are NOT interchangeable:
#   1. THE AS11 HOLDS EXACTLY ONE CONNECTION. The live-stream controller and the shadow detector
#      already queue behind each other on it (`is_capturing=cpap_ctl._running`, the coexistence
#      lesson of 2026-08-25). A spool pull is a third claimant on the same single socket.
#   2. A WEARABLE IS STREAMING. Reused verbatim from `cpap_harvest.blocking_devices` — a harvest is
#      unsafe when a radio carries real sample traffic near the body. BLE-to-BLE contention is if
#      anything tighter than the Wi-Fi case that rule was written for.
#   3. THE ADAPTER IS MID-RECOVERY (`_RECOVER`) — do not add radio traffic to a healing radio.
#
# ⚠️ AND A FOURTH THAT IS A CONFIG ERROR, NOT A RUNTIME STATE: the spool window must not OVERLAP the
# Wi-Fi harvest window. Both are 2.4 GHz on one box. The harvest schedule exists because concurrent
# 2.4 GHz traffic cost a measured 5-7 dB and 17 reconnects across three sensors (`cpap_harvest`
# §due_now); pointing a BLE pull into that same window re-creates the contention the schedule was
# built to avoid — and it would do so silently, because each job's own interlock only sees its own
# kind of traffic. A runtime interlock CANNOT catch this: the harvest holds no lock the pull can
# read, so the two would simply both run. It is therefore checked where it is knowable — at arming,
# from config alone — and it REFUSES rather than warns.

from __future__ import annotations

import json
import logging
import math
import os
import sys

log = logging.getLogger("tepna.cpap")

# The morning window. Therapy has ended (the owner is up), and it clears the 13:00 Wi-Fi harvest
# window [13,15) by a full hour on the near side. It is a DEFAULT, not a constraint: `at_hour` is
# configurable, and `harvest_conflict` is what actually holds the separation.
SPOOL_AT_HOUR_DEFAULT = 10
SPOOL_WINDOW_H_DEFAULT = 2
# Seconds after a retained therapy session ends before the post-therapy pull. The device writes the
# night's Summary record after the mask comes off; 300 s leaves it room. `null` turns the pull off.
SPOOL_AFTER_THERAPY_S_DEFAULT = 300.0


def window_hours(at_hour: int, window_h: int) -> set[int]:
    """The set of clock hours a `[at_hour, at_hour+window_h)` window covers, MODULO 24.

    Set expansion rather than interval arithmetic, deliberately. `cpap_harvest.due_now` carries a
    scar from exactly this: `at_hour <= h < at_hour + window_h` is arithmetic on a value that is
    modulo 24, and it silently CLIPPED a window that started late in the day. A set of at most 24
    small integers cannot clip, cannot wrap wrongly, and is checkable by reading it."""
    w = max(0, min(24, int(window_h)))
    return {(int(at_hour) + i) % 24 for i in range(w)}


def harvest_conflict(spool_at: int, spool_window_h: int, harvest_at: int, harvest_window_h: int) -> list[int]:
    """The hours where the spool window overlaps the Wi-Fi harvest window. Empty list = clear.

    Returns the offending HOURS, not a bool, so a refusal can name them — a refusal that cannot say
    which hour collided is a refusal the operator has to re-derive by hand."""
    return sorted(window_hours(spool_at, spool_window_h) & window_hours(harvest_at, harvest_window_h))


def after_therapy_seconds(scfg: dict) -> float | None:
    """`cpap.spool_pull.after_therapy_s` as seconds, or None for OFF. PURE.

    Absent takes the default. `null`, `false`, a negative number or a non-number is OFF. A typo must
    not arm a pull at a delay nobody chose."""
    raw = scfg.get("after_therapy_s", SPOOL_AFTER_THERAPY_S_DEFAULT)
    if isinstance(raw, bool) or not isinstance(raw, (int, float)) or raw < 0:
        return None
    # `nan` and `inf` are no delay (board #22604, C4). `nan` compares false with each clock, and with `inf`
    # the window pull was too early at each minute after a therapy end. An int above the float range is
    # no delay either: `float` raises on it.
    try:
        seconds = float(raw)
    except OverflowError:
        return None
    return seconds if math.isfinite(seconds) else None


# The most characters of a config value that a reason prints. A reason goes into an alert and into
# `status.json`, and a value of 20,000 characters gave an alert of 20,158 (board #20957, D4).
SHOWN_MAX = 80


def shown(raw) -> str:
    """`raw` as the config states it, cut at `SHOWN_MAX` characters. PURE.

    A cut value says that it is cut and gives its full length, so a reader does not take the 80
    characters for the whole value."""
    text = repr(raw)
    if len(text) <= SHOWN_MAX:
        return text
    return f"{text[:SHOWN_MAX]}… (cut, {len(text)} characters)"


def whole_hour(raw) -> "int | None":
    """`raw` as a whole number, or None when it is not one. PURE.

    `int` raises a TypeError on a null, a ValueError on a word and an OverflowError on an infinity. It
    also cuts 9.7 to 9 with no error, and the pull was then armed at an hour the config did not state
    (board #20068). A float with a fraction is no whole number here. A bool is an int in Python, so
    `true` armed the pull at hour 1 (board #20104). A bool is no hour.

    `int` is not called on text (board #22604, C3): it reads `"1_0"` as 10, a digit of each script as a
    number, and bytes. An int passes, a float with no fraction passes, and a text of ASCII digits only
    passes as before. No other type is a whole number here."""
    if isinstance(raw, bool):
        return None
    if isinstance(raw, int):
        return raw
    if isinstance(raw, float):
        return int(raw) if raw.is_integer() else None
    if isinstance(raw, str) and raw.isascii() and raw.isdigit():
        try:
            return int(raw)
        except ValueError:  # more digits than `int` converts (Tern #22653): no hour, and no raise at the start
            return None
    return None


# The Wi-Fi harvest: its hour when the config states none, and the width of its window
# (`cpap_harvest.due_now` has the same default width).
HARVEST_AT_HOUR_DEFAULT = 13
HARVEST_WINDOW_H = 2


def harvest_hour(ccfg: dict) -> "tuple[int | None, str]":
    """`cpap.at_hour` as `(hour, "")`, or `(None, why)` when it is no hour of the day. PURE.

    The one reader of this key. Two sites in `capture.py` read it with a bare `int`, which cut 13.7 to
    13 and read `true` as 1 with no message. A null or a word raised an error that did not name the key
    (board #20137). An hour of 37 also passed, and the window arithmetic is modulo 24, so the harvest
    ran at 13:00 while the log said 37:00."""
    raw = ccfg.get("at_hour", HARVEST_AT_HOUR_DEFAULT)
    hour = whole_hour(raw)
    if hour is None:
        return None, f"cpap.at_hour={shown(raw)} is not a whole number"
    if not 0 <= hour <= 23:
        return None, f"cpap.at_hour={shown(raw)} is not an hour 0-23"
    return hour, ""


# The two time limits stay inside these bounds, in seconds. Below 0.1 s each request ends before its answer
# can come, and a limit above one day does not end a run before the next one is due.
HARVEST_SECONDS = (0.1, 86400.0)

# The three limits of a card read, each with the value that applies when the config states none.
HARVEST_LIMITS = {"max_run_sec": 5400.0, "timeout_sec": 20.0, "retries": 5}


def harvest_limits(ccfg: dict) -> "tuple[dict | None, str]":
    """`max_run_sec`, `timeout_sec` and `retries` as `(values, "")`, or `(None, why)`. PURE.

    A bare `float` or `int` raised on a word or a null and did not name the key. `keep_running` starts
    the task again, so one such word was a crash loop. `inf` is no limit, and `nan` compares false with
    each clock, so neither bounds a run. A time near 0 or far above a day is no limit in use either. The client makes one attempt for `retries: 0`."""
    out: dict = {}
    for key, default in HARVEST_LIMITS.items():
        raw = ccfg.get(key, default)
        if key == "retries":
            count = whole_hour(raw)
            if count is None or count < 0:
                return None, f"cpap.{key}={shown(raw)} is not a whole number of 0 or more"
            out[key] = count
        else:
            try:
                seconds = math.nan if isinstance(raw, bool) else float(raw)
            except (TypeError, ValueError, OverflowError):
                seconds = math.nan
            low, high = HARVEST_SECONDS
            if not low <= seconds <= high:
                return None, f"cpap.{key}={shown(raw)} is not a number of seconds from {low:g} to {high:g}"
            out[key] = seconds
    return out, ""


def harvest_window(ccfg: dict) -> "frozenset[int]":
    """The clock hours that the Wi-Fi harvest can use. PURE.

    Empty when the harvest is off, and empty when its hour is refused: `cpap_poller` does not start on
    a refused hour, so no harvest can contend."""
    hour, _why = harvest_hour(ccfg)
    if not ccfg.get("enabled") or hour is None:
        return frozenset()
    return frozenset(window_hours(hour, HARVEST_WINDOW_H))


def _not_armed(why: str) -> dict:
    return {"armed": False, "why": why, "at_hour": None, "window_h": None}


def spool_arming(cfg: dict) -> dict:
    """Is the stored-spool pull armed, and — when it is not — WHICH FLAG SAID SO. PURE.

    ⚠️ `cpap.spool_pull.enabled` DEFAULTS OFF AND NEVER INHERITS, for the reason `pull.on_close`
    does not inherit and `pull.on_doff` does: on_doff was SPLIT OUT of a live flag and had to
    reproduce existing behaviour exactly, whereas this names a path that HAS NEVER RUN ANYWHERE.
    There is no behaviour to preserve, so any inheritance would arm it as a side effect of a deploy
    rather than as a decision somebody made. It is turned on by an edit made on purpose.

    That matters more here than it did there, because of what is still owed: the FIRST WITNESSED
    PULL has not happened (CPAP-SPOOL-ACQUISITION Do-1, attended, waiting on the owner). Landing the
    caller disabled is the point — the code is reviewable and testable now, and the radio-touching
    first run stays an attended event.

    `enabled` is read WITHOUT a literal fallback (`scfg.get("enabled")`, not `.get("enabled", False)`)
    for one reason only: it preserves the difference between ABSENT and an explicit `False`, which is
    what the arming line reports back. `autopull_arming` makes the same distinction for the same
    reason — "absent -> defaults OFF" and "=False" are different operator situations and a message
    that conflates them sends someone to edit a key that is already what they wanted.

    ⚠️ `_maybe_start_as11_shadow` gives a DIFFERENT reason for the same shape — that it "stays out of
    settings_schema's shared-leaf default check" — and I checked before copying it: there is no such
    check. `settings_schema.SETTINGS` is an explicit dotted-key allowlist and `describe()` reads its
    defaults from that table (`each entry's dflt`), so how a key is read in `capture.py` has no
    bearing on it either way. The claim is inert, and it is recorded here rather than propagated."""
    # A value that is no mapping names itself (board #22604, C2). `spool_pull: true` is a probable slip
    # for `spool_pull: {enabled: true}`, and it raised an AttributeError that named no key.
    ccfg = cfg.get("cpap") or {}
    if not isinstance(ccfg, dict):
        return _not_armed(f"cpap={shown(ccfg)} is no mapping")
    scfg = ccfg.get("spool_pull") or {}
    if not isinstance(scfg, dict):
        return _not_armed(f"cpap.spool_pull={shown(scfg)} is no mapping")
    enabled = scfg.get("enabled")
    if enabled is not True:
        # Only the bool `true` arms (board #22604, C1). The test was the truth of the value, and the text
        # "false" is true in Python, so a quoted `"false"` armed a pull from the device.
        if "enabled" not in scfg:
            return _not_armed("cpap.spool_pull.enabled absent -> defaults OFF (never inherits)")
        if enabled is False or enabled is None:
            return _not_armed("cpap.spool_pull.enabled=False")
        return _not_armed(f"cpap.spool_pull.enabled={shown(enabled)} is not true or false")
    # A value that `int` cannot read is a refusal that names the flag (board #19366, N2). `null` raised
    # a TypeError and a word raised a ValueError, and the call is in the start path of the daemon.
    hours: dict[str, int] = {}
    stated: dict[str, str] = {}
    for key, default in (("at_hour", SPOOL_AT_HOUR_DEFAULT), ("window_h", SPOOL_WINDOW_H_DEFAULT)):
        raw = scfg.get(key, default)
        hour = whole_hour(raw)
        if hour is None:
            return {
                "armed": False,
                "why": f"cpap.spool_pull.{key}={shown(raw)} is not a whole number",
                "at_hour": None,
                "window_h": None,
            }
        hours[key] = hour
        stated[key] = shown(raw)
    at_hour, window_h = hours["at_hour"], hours["window_h"]
    if not 0 <= at_hour <= 23:
        return {
            "armed": False,
            "why": f"cpap.spool_pull.at_hour={stated['at_hour']} is not an hour 0-23",
            "at_hour": None,
            "window_h": None,
        }
    if window_h < 1:
        return {
            "armed": False,
            "why": f"cpap.spool_pull.window_h={stated['window_h']} would never open",
            "at_hour": None,
            "window_h": None,
        }
    if window_h > 24:
        return _not_armed(f"cpap.spool_pull.window_h={stated['window_h']} is more than the 24 hours of a day")
    # Only when the harvest is ENABLED can it contend. A disabled harvest's at_hour is a dormant
    # number, and refusing against it would block a legitimate config for a job that never runs.
    if ccfg.get("enabled"):
        # The harvest hour gets the same read (board #20068). A null or a word there raised in this
        # start path. With no harvest hour the overlap has no check, so the pull is not armed.
        harvest, harvest_why = harvest_hour(ccfg)
        if harvest is None:
            return {
                "armed": False,
                "why": harvest_why,
                "at_hour": None,
                "window_h": None,
            }
        clash = harvest_conflict(at_hour, window_h, harvest, HARVEST_WINDOW_H)
        if clash:
            return {
                "armed": False,
                "at_hour": None,
                "window_h": None,
                "why": "cpap.spool_pull window overlaps the Wi-Fi harvest window at hour(s) "
                + ", ".join(f"{h:02d}" for h in clash)
                + " — both are 2.4 GHz and neither interlock can see the other",
            }
    return {"armed": True, "why": "", "at_hour": at_hour, "window_h": window_h}


def pull_blocked(*, recovering: bool, streaming: list[str], cpap_capturing: bool, paired: bool = True) -> str | None:
    """WHY a due pull must defer this minute, or None when it is clear to run. PURE.

    Ordered most-fundamental first so the reported reason is the one an operator should act on: a
    healing adapter outranks a busy one, and the AS11's single socket outranks a wearable that is
    merely nearby. Every branch returns a STRING naming its rule, because the failure this whole
    lane keeps rediscovering is a path that declines to run and says nothing (`autopull_arming`:
    *"the symptom was an ABSENT LOG LINE"*).

    A deferral must NOT consume the day — that belongs to the caller and is why this returns a
    reason rather than a decision to skip. `cpap_harvest.due_now` learned it the same way: a daily
    job that burns its one chance on a late-sleeping user silently skips days."""
    if not paired:
        # First: an Unpair empties the key while the daemon runs, and no wait repairs that.
        return "no pairing key: pair the CPAP again"
    if recovering:
        return "adapter mid-recovery"
    if cpap_capturing:
        return "the AS11 live-stream controller holds the one connection"
    if streaming:
        return "streaming: " + ", ".join(streaming[:3])
    return None


# The floor a FIRST sync pulls from when the ledger is empty. After that the ledger's last committed
# cursor is the authority and this is never consulted again (`sync_spool`: `cursor = rows[-1][...] if
# rows else epoch_start`). It is deliberately RECENT rather than epochal: the first attended pull is
# specified as "a small bounded range (one day)", and a floor of 1970 would make run one an unbounded
# backfill of every session the device holds — the opposite of bounded, on the one run a human watches.
SPOOL_EPOCH_START_DEFAULT = "2026-08-01T00:00:00.000Z"


def spool_type_list(value) -> tuple[str, ...]:
    """Normalise a configured `spool_type` into the LIST one pull walks, in config order (WU2).

    A scalar stays one type, so every config in the field reads unchanged. A list keeps its order,
    because the device serves one request at a time and the first type is the one a short window
    reaches. A repeat drops out rather than pulling the same span twice.

    An empty list, a non-list, or an entry that is not a non-empty string REFUSES. Such a type would
    reach the device as a name it cannot match, and the -32602 it answers would then read as evidence
    about a type nobody configured (brief Do-4)."""
    if isinstance(value, str):
        items: list = [value]
    elif isinstance(value, (list, tuple)):
        items = list(value)
    else:
        raise ValueError(f"spool_type must be a string or a list of strings — got {type(value).__name__}")
    out: list[str] = []
    for item in items:
        if not isinstance(item, str) or not item.strip():
            raise ValueError(f"spool_type entries must be non-empty strings — got {item!r}")
        if item != item.strip():
            # Board #22604, C5. The device matches the exact name, and the ledger keeps a cursor for it.
            raise ValueError(f"spool_type entry {item!r} has a space at an end — the device matches the exact name")
        if item not in out:
            out.append(item)
    if not out:
        raise ValueError("spool_type names no type — a pull with no type is not a pull")
    return tuple(out)


# ── the many-type pull keeps the WEAKEST completion claim ─────────────────────────────────────────
# `sync_spool` ends one pass with one terminal word. A many-type pull runs one pass per type, so the
# merged summary holds many words and one field. Before 2026-12-12 it kept the LAST pass's word, so a
# pull whose first type hit its byte budget and whose second type drained printed `stopped=no-more-data`
# over the summed bytes of both (Shrike ABS-gate 998). The operator read a finished pull.
#
# The rank below is PRE-STATED and orders the words by how much completion each one claims, weakest
# first: a transport fault examined least, a budget stopped us with data still on the device, and the
# two drained words say the device offered nothing more. A word this table does not know ranks WORSE
# than every known word, so a terminal added later reads pessimistically until someone places it. A
# `None` ranks last, so it wins only when no pass reported a terminal at all — which is what the field
# said before any of this, and claims nothing.
STOPPED_RANK: dict[str | None, int] = {
    "transport": 1,
    "data-unavailable": 2,
    "no-body": 3,
    "no-next-cursor": 4,
    "unzoned-cursor": 5,
    "byte-budget": 6,
    "max-rounds": 7,
    "no-new-data": 8,
    "no-more-data": 9,
    None: 10,
}
UNKNOWN_STOPPED_RANK = 0


def weakest_stopped(words: list[str | None]) -> str | None:
    """The terminal word of the pass that claims the LEAST completion. PURE.

    An empty list answers None: a pull with no pass reported no terminal, and a borrowed word would
    state a pass that never ran (§∅)."""
    if not words:
        return None
    return min(words, key=lambda w: STOPPED_RANK.get(w, UNKNOWN_STOPPED_RANK))


def _merge_passes(types: tuple[str, ...], passes: list[dict]) -> dict:
    """One summary for a many-type pull: the counters summed, one cursor per type (WU2).

    The one-type pull does not come here — it returns `sync_spool`'s own dict, so every reader
    written against that shape keeps working. `cursors`, `stopped_types` and `failed_types` are the
    three fields a many-type reader needs, and their ABSENCE is how a caller tells the two pulls
    apart."""
    summaries = [p["summary"] for p in passes if "summary" in p]
    failure = next((s["failure"] for s in summaries if s.get("failure")), None)
    if failure is None:
        failure = next((p["error"] for p in passes if "error" in p), None)
    return {
        # Indexed, never `.get(k, 0)`: a counter nobody measured is not a zero (§∅), and
        # `sync_spool`'s summary carries all four of these keys on every path it returns from.
        "rounds_committed": sum(s["rounds_committed"] for s in summaries),
        "bytes": sum(s["bytes"] for s in summaries),
        "cursor": summaries[-1]["cursor"] if summaries else None,
        # The WEAKEST word, never the last one: see `weakest_stopped` above. `stopped_types` below
        # keeps each type's own word, so the reduction loses nothing.
        "stopped": weakest_stopped([s["stopped"] for s in summaries]),
        "failure": failure,
        "spool_types": list(types),
        "cursors": {p["spool_type"]: p.get("summary", {}).get("cursor") for p in passes},
        "stopped_types": {p["spool_type"]: p.get("summary", {}).get("stopped") for p in passes},
        "failed_types": [p["spool_type"] for p in passes if "error" in p],
        # Indexed, like the counters above: `spool_pull_cycle` stamps every pass it appends, so a
        # pass with no duration is a caller that built the list by hand and not a zero-second pull.
        # The stamps are millisecond-quantized already, so the total sums them IN MILLISECONDS and
        # re-rounds nothing. A `round(sum(...), 3)` over three-decimal floats only hid its own noise:
        # every precision at or above 3 read the same value, so no input could observe the constant.
        "elapsed_s": sum(round(p["elapsed_s"] * 1000) for p in passes) / 1000,
        "passes": passes,
    }


def pass_measurements(summary: dict) -> str:
    """The WU8 measurement of a many-type pull, as one journal string. PURE.

    Brief section 8.2 asks for bytes per night per selector, rounds and wall seconds, and the journal
    is where a reader takes them. Each selector reads `<type>=<bytes>B/<rounds>r/<seconds>s`.

    A failed pass holds no counters, so it reads `failed` and keeps its seconds — a type that burned
    90 s and gave nothing sizes the next night as much as one that gave bytes. A one-type pull returns
    `sync_spool`'s own summary with no `passes` key, so it reads as an empty string and the caller
    logs nothing."""
    out: list[str] = []
    for p in summary.get("passes") or ():
        # Every counter reads by PRESENCE and writes its absence as `?`, never as 0 (§∅). Two reasons,
        # and the second is the load-bearing one: a zero would read as a pull that gave nothing, and an
        # index on an absent key would raise INSIDE a log call and kill the spool loop task.
        secs = p.get("elapsed_s")
        got = (p.get("summary") or {}).get("bytes")
        rounds = (p.get("summary") or {}).get("rounds_committed")
        dur = "?s" if secs is None else f"{secs:.1f}s"
        if "summary" not in p:
            out.append(f"{p['spool_type']}=failed/{dur}")
            continue
        size = "?B" if got is None else f"{got}B"
        rnd = "?r" if rounds is None else f"{rounds}r"
        out.append(f"{p['spool_type']}={size}/{rnd}/{dur}")
    return ", ".join(out)


# The days that each pull writes again. The device keeps its waveforms for about 105 h, so a week holds
# each night that a pull can still add to.
ARCHIVE_EDF_DAYS = 7


async def write_archive_edf(run, root: str, types: tuple[str, ...]) -> dict | None:
    """Write the pulled waveforms as EDF files under `root`/edf, or None when the pull took none.

    `run(*argv, timeout=)` returns `(exit code, output)`. The work runs in a child process: it decodes a
    week of samples, and the event loop of the daemon must not wait for that."""
    if set(types) <= {"Summary"}:
        return None
    tool = os.path.join(os.path.dirname(os.path.abspath(__file__)), "cpap_archive_edf.py")
    days = ("--days", str(ARCHIVE_EDF_DAYS))
    rc, text = await run(sys.executable, tool, root, os.path.join(root, "edf"), *days, timeout=300)
    try:
        result = json.loads(text)
        files, problems = result["files"], result["problems"]
        if not (isinstance(files, list) and isinstance(problems, list)):
            raise TypeError  # caught two lines down, where the reason of a bad answer is written
        return {"files": len(files), "new": sum(f["new"] for f in files), "problems": problems}
    except (ValueError, TypeError, KeyError):
        # No JSON, or JSON with another shape. The pull is on disk already, so this step states the
        # fault and does not raise: a raise here left the pull in the state "running".
        return {"files": None, "new": None, "problems": [f"exit {rc}: {str(text).strip()[-200:]}"]}


async def spool_pull_cycle(
    *,
    connect,
    creds,
    root,
    epoch_start,
    spool_type="Summary",
    device=None,
    session=None,
    max_rounds=64,
    max_spool_size=None,
    max_bytes=None,
    establish=None,
    cipher_factory=None,
    sync=None,
    pull_round=None,
    on_transition=None,
    mono=None,
):
    """ONE short-connect transactional sync pass → `sync_spool`'s summary dict.

    Structure mirrors `cpap_shadow_runner.poll_cycle` deliberately, including the two scars it
    carries, because this opens the same link on the same single-socket device:

      - the tuple unpack is INSIDE the try. If `connect()` returns a malformed tuple the link is
        ALREADY OPEN, and unpacking outside would leak it — the connection-leak class that wedged
        the box for 27 minutes on 2026-08-25 (a CONNECTED peripheral stops advertising, so every
        later poll dies `BleakDeviceNotFoundError` forever).
      - `disconnect` is bound to None BEFORE the try, or a failed unpack raises `NameError` in the
        `finally` and buries the real error under it.

    AN ABSENT IDENTITY IS NULL (board #9699, 2026-11-29). `device` and `session` go verbatim into every
    ledger row. The defaults were `"AS11-01"` and `""`, and the daemon passed neither, so each row
    named a unit id that no unit carries and a session that is no session. A caller that knows them
    passes them; a caller that does not gets `null` in the row.

    Every collaborator is injected and defaulted lazily rather than at def-time, so importing this
    module costs no bleak/protocol import and a test binds a script with no radio anywhere."""
    import as11_cipher
    import as11_pull
    import cpap_spool

    establish = establish or as11_pull.establish
    cipher_factory = cipher_factory or as11_cipher.make_cipher
    sync = sync or cpap_spool.sync_spool
    pull_round = pull_round or as11_pull.pull_spool_round
    if mono is None:
        import time

        mono = time.monotonic

    # BEFORE the radio: a config error must refuse without opening the link (WU2).
    types = spool_type_list(spool_type)

    # Also before the radio: an Unpair empties `creds` in place, and one that lands during the connect must
    # not become a KeyError on an open link.
    pair_key, client_id = bytes.fromhex(creds["masterPairKey"]), creds["clientId"]

    conn = await connect()
    disconnect = None
    try:
        write, recv_frame, disconnect = conn
        key = await establish(pair_key, client_id, write, recv_frame)
        seal, unseal = cipher_factory(key)

        async def _round(stype, from_dt):
            # WU8 · the round SIZE travels with the round. `None` keeps `as11_link`'s shipped number.
            return await pull_round(write, recv_frame, seal, unseal, stype, from_dt, max_spool_size=max_spool_size)

        async def _one(stype):
            return await sync(
                _round,
                root,
                device=device,
                session=session,
                spool_type=stype,
                epoch_start=epoch_start,
                max_rounds=max_rounds,
                max_bytes=max_bytes,
                on_transition=on_transition,
            )

        if len(types) == 1:
            # The one-type path keeps its behaviour EXACTLY: `sync_spool`'s own summary, and a
            # failure that propagates to the daemon loop. That propagation is what gives a busy
            # link its day back (`_cpap_spool_loop`'s LinkBusy arm, the 2026-10-13 scar).
            # `elapsed_s` ADDS a key and removes none, so every reader of that shape keeps working,
            # and a raise still propagates with no stamp — an unfinished pass has no duration (§∅).
            t0 = mono()
            one = await _one(types[0])
            one["elapsed_s"] = round(mono() - t0, 3)
            return one
        passes: list[dict] = []
        for stype in types:
            t0 = mono()
            try:
                passes.append({"spool_type": stype, "summary": await _one(stype)})
            except Exception as exc:  # noqa: BLE001 — isolation is the point; classified into the summary
                # ISOLATED, and only with more than one type configured: the brief requires type 3 to
                # be attempted after type 2 fails. The link is already open, so the next type costs
                # no reconnect, and each type's cursor is its own transaction.
                # A `transport` stop does not end the pull either. That word covers a lost link and a
                # time-out, and one slow type would then block each type after it, every day. On a lost
                # link the cost is one time-out for each type that is left.
                passes.append({"spool_type": stype, "error": f"{type(exc).__name__}: {exc}"})
            # A failed pass spent real seconds on the link, so it carries them too. Brief section 8.2
            # wants wall seconds per selector, and a type that burned 90 s and gave nothing is the
            # reading that sizes the next night.
            passes[-1]["elapsed_s"] = round(mono() - t0, 3)
        return _merge_passes(types, passes)
    finally:
        if disconnect is not None:
            try:
                await disconnect()
            except Exception as exc:  # noqa: BLE001 — logged; the rounds are on disk and the answer stays
                # A raise here replaced a good summary, and it replaced `LinkBusy`, which gives the day
                # back. The line is a warning, because the link can still be open: then the device does
                # not advertise, and each later pull finds no device.
                log.warning("CPAP spool pull: the disconnect failed: %s: %s", type(exc).__name__, exc)
