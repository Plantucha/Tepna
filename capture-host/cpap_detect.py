# tepna-capture — cpap_detect.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# AS11 session-detection SHADOW adapter — the seam between the BLE read and the pure state
# machine (cpap_supervisor). This module holds NO transport and NO real clock: the device read
# and the monotonic clock are injected, so the whole poll cycle is unit-tested against fakes
# with the stdlib alone. The BLE connect/establish/get_items shim lives in the operator probe
# (probe_as11_shadow.py). The daemon hook SHIPS — `capture.py` starts this runner behind
# `as11_detector.enabled` (default OFF, `config.example.yaml`), increments 1-2 of
# `AS11-SESSION-DETECTOR-IMPLEMENTATION-2026-08-24-BRIEF.md`, which is DONE.
#
# READ-ONLY: it only feeds already-read device values into the classifier and journals the
# would-have decision. In shadow mode it drives nothing — the SESSIONDETECT.csv trace is the
# data collector that validates the machine and tunes the debounce before anything acts.
#
# Clock Contract boundary: LastTherapyUseDateTime is parsed HERE, by explicit regex (never a
# locale parse), into a monotonic integer marker the core compares to its own baseline. A
# malformed/absent stamp yields None — an unread marker, never a fabricated instant.

from __future__ import annotations

import calendar
import math
import re

from cpap_supervisor import Observation, TherapyState

__all__ = [
    "parse_use_marker",
    "extract_fields",
    "raw_state",
    "extract_leak",
    "build_observation",
    "ShadowDetector",
    "LEAK_VALID",
    "LEAK_REFUSED",
    "LEAK_UNSERVED",
]

# Explicit ISO-8601 date-time head (fractional seconds / trailing zone ignored — we only need a
# monotonic ordering, not a displayed time). Regex the format; never new Date / locale parse.
_USE_RE = re.compile(r"^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})")


def parse_use_marker(raw) -> int | None:
    """LastTherapyUseDateTime string → monotonic epoch-seconds marker (UTC-floating, like the
    Clock Contract). Component ranges are validated so calendar.timegm cannot silently roll an
    out-of-range field onto a wrong instant; anything that does not match cleanly → None."""
    if not isinstance(raw, str):
        return None
    m = _USE_RE.match(raw)
    if m is None:
        return None
    year, month, day, hour, minute, second = (int(x) for x in m.groups())
    # `monthrange` raises on the year 0, which the format above lets through.
    if not (year >= 1 and 1 <= month <= 12 and 1 <= day <= calendar.monthrange(year, month)[1]):
        return None
    if not (0 <= hour <= 23 and 0 <= minute <= 59 and 0 <= second <= 59):
        return None
    return calendar.timegm((year, month, day, hour, minute, second))  # timegm reads only these six fields


def _as_therapy_state(raw) -> TherapyState | None:
    """FGState string → enum, or None for any value that is not one of the two known states."""
    try:
        return TherapyState(raw)
    except ValueError:
        return None


RAW_STATE_MAX = 64  # a state is one short word; a longer value is an error body, and its start names it


def raw_state(get_result) -> str | None:
    """The FGState value AS SERVED, made safe for one journal cell, or None when none was served. PURE.

    `_as_therapy_state` gives None for a word it does not know, which is right for the core and leaves
    the journal unable to say WHICH word came. A `;` or a line end would move or split the row, so
    neither survives."""
    raw = get_result.get("FGState") if isinstance(get_result, dict) else None
    if raw is None:
        return None
    return "".join(c for c in str(raw) if c != ";" and c.isprintable())[:RAW_STATE_MAX].strip() or None


def _as_float(raw) -> float | None:
    """MaskPressure → float, or None if it is not a finite number (InvalidObject / missing)."""
    if isinstance(raw, bool):  # a bool is an int in Python; never a pressure
        return None
    if isinstance(raw, (int, float)):
        val = float(raw)
        return val if math.isfinite(val) else None  # a nan or inf is no pressure, and None says so
    return None


# ── `Leak` OBJECT-VALIDITY — the three readings this signal actually has ──────────────────────────
#
# The AS11 serves `Leak` while it treats and refuses the same object with `-11201 InvalidObject` while
# it idles (MEASURED, §4 of AS11-AUTO-SESSION-DETECTION-2026-08-24-BRIEF). So the signal the brief's
# open item asks about is the OBJECT'S VALIDITY, not its number, and the number is recorded beside it.
#
# ⚠️ THE STATE IS NOT A BOOLEAN, because three things can happen and only two of them are answers:
LEAK_VALID = "valid"  # the device served a finite number
LEAK_REFUSED = "refused"  # the device refused the object (-11201) — a reading ABOUT the object
LEAK_UNSERVED = "unserved"  # the read returned, carrying no number we can use
# and a BLANK state (None) is the fourth case: we never asked, or the ask failed for a reason that is
# no reading at all. §∅ — an unmeasured validity is null, never `unserved` and never `refused`.


def extract_leak(get_result) -> tuple:
    """A `Get(["Leak"])` result → `(leak, leak_state)`. PURE.

    `LEAK_UNSERVED` covers both encodings of a refusal we have NOT measured the device to use: an
    absent key and an in-band error object in place of the value. Neither can be told from the other
    here, and neither may be read as `LEAK_VALID` — a blank number beside `valid` would say the device
    answered 0 leak when it answered nothing. The refusal arm lives in the caller, because only the
    caller sees the exception the device's refusal arrives as.

    `None` is a read that never returned (the convention `build_observation` keeps), so it yields
    the BLANK state `(None, None)` — no reading at all, never `LEAK_UNSERVED`."""
    if get_result is None:
        return None, None
    val = _as_float(get_result.get("Leak")) if isinstance(get_result, dict) else None
    if val is None:
        return None, LEAK_UNSERVED
    return val, LEAK_VALID


def extract_fields(get_result: dict) -> tuple:
    """Pull (fg_state, use_marker, mask_pressure) out of a `Get` result dict. Tolerant of a
    missing item or a wrong-typed value — each maps to None rather than raising, so a partial
    read degrades to a partial Observation instead of a crash."""
    fg = _as_therapy_state(get_result.get("FGState"))
    mm = get_result.get("MachineMetrics")
    use_raw = mm.get("LastTherapyUseDateTime") if isinstance(mm, dict) else None
    use = parse_use_marker(use_raw)
    mask = _as_float(get_result.get("MaskPressure"))
    return fg, use, mask


def build_observation(get_result, host_ms: int) -> Observation:
    """A device read → an Observation. `get_result is None` means the read/connect failed
    (unreachable); any dict — even an empty one — is a reachable read whose fields may be
    partial."""
    if get_result is None:
        return Observation(host_ms=host_ms, reachable=False)
    fg, use, mask = extract_fields(get_result)
    return Observation(
        host_ms=host_ms,
        reachable=True,
        fg_state=fg,
        last_therapy_use=use,
        mask_pressure=mask,
        fg_raw=raw_state(get_result),
    )


class ShadowDetector:
    """Drives one poll cycle: read the device (injected), classify, journal the decision.

    `read` is an async callable returning a `Get` result dict, or None when the connect/read
    failed. `mono` is a monotonic seconds clock (injected for determinism). `writer`, if given,
    is a `*LifeLogWriter`-style sidecar (duck-typed on `.write(decision)` → `decision.as_row()`)
    that records EVERY would-have decision — the shadow trace. Nothing here drives the
    controller. Increment 3 of the brief, acting mode, is CLOSED AS SATISFIED (lead ruling
    2026-09-19): the detector already CAUSES action, because `auto_start` fires on this poll's
    `Therapy` sighting in 11 of 11 journal-bounded sessions, 3-17 s before the stream starts. The
    reopening criterion is verbatim an action at a therapy boundary that `auto_start` does not
    already take. So the box is closed, not unbuilt, and this adapter stays read-only.
    """

    def __init__(self, supervisor, *, read, mono, writer=None, poll_interval_s: float):
        self._sup = supervisor
        self._read = read
        self._mono = mono
        self._writer = writer
        self.poll_interval_s = poll_interval_s

    async def poll_once(self):
        get_result = await self._read()
        host_ms = int(self._mono() * 1000)
        obs = build_observation(get_result, host_ms)
        decision = self._sup.observe(obs)
        if self._writer is not None:
            self._writer.write(decision)
        return decision

    async def run(self, *, should_stop, sleep):
        """Poll until `should_stop()` returns truthy, sleeping (injected) between cycles."""
        while not should_stop():
            await self.poll_once()
            await sleep(self.poll_interval_s)
