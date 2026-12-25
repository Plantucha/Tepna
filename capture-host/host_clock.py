# tepna-capture — host_clock.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# HOST CLOCK PROVENANCE — what disciplined this box's clock, and may we believe it?
#
# WHY THIS EXISTS. The capture host pushes its own time into all three sensors (H10, Verity, O2Ring), so
# a wrong host clock does not produce an obviously broken night — it produces a night that is
# SELF-CONSISTENTLY wrong. Cross-device work (PAT) still succeeds, because that only needs a common
# base; but the absolute wall time is wrong and nothing looks amiss. Every pill stays green. That is the
# same failure class as claiming export-inertness without computing it: confidence with no evidence.
# Until now nothing in the capture path consulted the host's sync state at all.
#
# THE RULE THIS ENCODES: an untrusted host clock must NOT stop us syncing the devices — keeping the
# three on one base is what PAT depends on, and a device left at its 2019 firmware default is strictly
# worse. What it must do is STAMP THE SESSION as absolute-time-unverified, so the wrongness is recorded
# rather than silently inherited.
#
# Read-only and unprivileged: `timedatectl show` + `show-timesync --all`. No writes, no sudo.

from __future__ import annotations
import asyncio, ipaddress, re
from datetime import datetime, timezone
import proc_util

# Stratum 1 is a reference clock (GPS/PPS/atomic); each hop adds a stratum. Beyond this the chain is
# too long to call a session's absolute time well-sourced — 15 is "unsynchronised" by RFC 5905.
MAX_TRUSTED_STRATUM = 4
# THE TIMEBASE-DECISION BAR (O2RING-ADAPTIVE-TIMEBASE Stage 3) — STRICTER than absolute-time trust.
# `classify()` grants absolute_ok up to stratum 4; but trusting the host's RATE (to discipline the O2Ring
# PPG axis rather than ride its ±40 ppm crystal) is a higher bar: a stratum-2+ NTP client is absolute_ok
# yet its frequency stability may be worse than the crystal. So host-discipline is EARNED — the source
# must be a genuine reference clock (stratum ≤ 1, PPS/GPS-backed) AND, where chrony reports it, a
# frequency skew within the bar. Everything else defaults to the device crystal (the safe floor).
TIMEBASE_MAX_STRATUM = 1
# chrony's `Skew` is the estimated frequency-error bound (ppm). 1 ppm is ~40× tighter than the crystal's
# ±40 ppm, so below it the host rate is unambiguously the better reference; above it, fall back. Absent
# (timesyncd, or chrony not yet settled) ⇒ decided on stratum alone — a stratum-1 source is rate-accurate
# by construction, so its absence is not held against it.
TIMEBASE_MAX_SKEW_PPM = 1.0
# The oldest reference update that still earns the host RATE: three polls with no accepted update, at the
# longest poll that this box sets by default (2048 s, `tepna-clock.sh ntp`; the default of chrony itself is
# 1024 s). After that the box runs on its own oscillator, and the skew that chrony reports is the bound of
# an old measurement. An operator who sets a longer poll can thus lose the host rate between two polls,
# which falls to the safe floor. An absent age is not held against the source, the same rule as an absent
# skew, and the reason names it. The absolute-time trust does not read this limit.
TIMEBASE_MAX_REFERENCE_AGE_S = 3 * 2048
# systemd reports `Ignored=yes` when it received a reply but REFUSED it (root distance too large, etc).
# A refused packet is not a sync, no matter how healthy the rest of the line looks.


def parse_ntp_message(blob: str) -> dict:
    """`NTPMessage={ Leap=0, ..., Stratum=1, ..., Reference=PPS, ..., Jitter=170us }` → dict.

    Kept as a PURE function so the trust rules can be tested without a machine that happens to have the
    right clock state. Values stay strings except the few we genuinely need numerically."""
    out: dict = {}
    if not blob:
        return out
    inner = blob.strip()
    if inner.startswith("{"):
        inner = inner[1:]
    if inner.endswith("}"):
        inner = inner[:-1]
    # Split on commas that separate key=value pairs. Timestamps contain commas? They do not in
    # systemd's format ("Sat 2026-07-18 18:04:29 EDT"), but they DO contain spaces — so split on
    # comma and keep the first '=' only.
    for part in inner.split(","):
        if "=" not in part:
            continue
        k, v = part.split("=", 1)
        out[k.strip()] = v.strip()
    return out


_CHRONY_REFID_RE = re.compile(r"^\s*([0-9A-Fa-f]+)\s*(?:\(([^)]*)\))?\s*$")

# chrony's `Ref time (UTC)` line: "Sun Jul 26 01:07:19 2026". Parsed by explicit regex + month map, NOT
# strptime: %a/%b are locale-dependent and chronyc always prints English abbreviations, so on a non-C
# locale strptime would turn a healthy line into a parse failure. The weekday is skipped — it carries no
# information the date does not.
_CHRONY_REFTIME_RE = re.compile(r"^\s*[A-Za-z]{3}\s+([A-Za-z]{3})\s+(\d{1,2})\s+(\d{2}):(\d{2}):(\d{2})\s+(\d{4})\s*$")
_MONTHS = {
    "Jan": 1,
    "Feb": 2,
    "Mar": 3,
    "Apr": 4,
    "May": 5,
    "Jun": 6,
    "Jul": 7,
    "Aug": 8,
    "Sep": 9,
    "Oct": 10,
    "Nov": 11,
    "Dec": 12,
}


def parse_chrony_tracking(blob: str) -> dict:
    """`chronyc tracking` → the same shape `parse_ntp_message` produces, so `classify()` grades a
    chrony-disciplined host by exactly the same rules as a timesyncd one.

    WHY THIS EXISTS. Ubuntu Server (and RHEL) default to **chrony**, not systemd-timesyncd, and
    `timedatectl show-timesync` is a timesyncd interface — it tells you nothing on a chrony box. Without
    this reader the daemon still sees `NTPSynchronized=yes` and grades the host `disciplined`, but via
    the weakest branch ("synchronised; stratum not yet reported"): it believes the flag with none of the
    evidence behind it. On a box whose upstream is a stratum-1 PPS source that is a real loss, and
    chrony is the better clock — the fix belongs here, not in a downgrade of the time daemon.

    ⚠️ STRATUM MEANS TWO DIFFERENT THINGS AND THEY MUST NOT BE MIXED. `timedatectl`'s
    `NTPMessage.Stratum` is the stratum of the SERVER we synced to. `chronyc tracking`'s `Stratum` is
    THIS HOST's stratum, which is the server's + 1. Feeding chrony's number straight into
    `MAX_TRUSTED_STRATUM` would silently tighten the trust threshold by one hop and make the two
    readers disagree about an identical clock. So this normalises to the SERVER's stratum — the
    definition already recorded in every CLOCK sidecar written so far, which must stay comparable.

    The one clamp: a host at tracking-stratum 1 holds its OWN reference clock (PPS/GPS), so there is no
    network server above it. It is reported as source-stratum 1 rather than 0 — a locally attached
    reference is not less trustworthy than a stratum-1 server, and `classify()` treats `<= 0` as
    invalid. Stated here rather than hidden in the arithmetic.
    """
    out: dict = {}
    if not blob:
        return out
    for line in blob.splitlines():
        if ":" not in line:
            continue
        k, v = line.split(":", 1)
        out[k.strip()] = v.strip()
    res: dict = {}
    raw_stratum = _num(out.get("Stratum"))
    if raw_stratum is not None:
        n = int(raw_stratum)
        # chrony reports Stratum 0 with a null Reference ID when it has no usable source at all.
        res["stratum"] = None if n <= 0 else max(1, n - 1)
        res["host_stratum"] = n  # kept verbatim: the normalisation above must stay auditable
    elif out.get("Stratum"):  # values arrive stripped (the loop above), so a blank line is ""
        # A Stratum line chrony printed and this reader could not read: distinct from an absent one, so
        # classify() grades it holdover instead of the trusted "not yet reported" arm.
        res["stratum_unparsed"] = True
    m = _CHRONY_REFID_RE.match(out.get("Reference ID", ""))
    if m:
        refid, name = m.group(1), (m.group(2) or "").strip()
        # A refclock's ID is ASCII packed into 4 bytes (PPS, GPS, NMEA); a network server's is its IP in
        # hex. chrony prints the decoded form in parentheses, so prefer that and fall back to the hex.
        res["reference"] = name or refid or None
        if _is_ip(name):  # both callers pass `-n`, so chrony prints the address of a server, never its name
            res["server"] = name
        elif name:
            res["server"] = None  # a reference-clock name is not a server address
    rd = _num(out.get("Root dispersion"))
    if rd is not None:
        res["root_dispersion_ms"] = round(rd * 1000.0, 4)  # chrony prints seconds
    rms = _num(out.get("RMS offset"))
    if rms is not None:
        res["jitter_us"] = round(rms * 1e6, 1)  # closest analogue to timesyncd's Jitter
    # chrony's `Skew` is the estimated ERROR BOUND on the clock's frequency, in ppm — the single best
    # measure of how precisely the box's rate is disciplined, and the field the adaptive-timebase decision
    # (O2RING-ADAPTIVE-TIMEBASE Stage 3) will gate host-discipline on. Already in ppm, so no unit convert.
    # timesyncd exposes no equivalent, so this is chrony-only and stays absent (None) on the timesyncd path.
    skew = _num(out.get("Skew"))
    if skew is not None:
        res["skew_ppm"] = skew
    leap = (out.get("Leap status") or "").lower()
    if leap:
        # "Not synchronised" is chrony's own verdict and outranks timedatectl's cached NTPSynchronized.
        res["leap_ok"] = leap != "not synchronised"
    # `Ref time (UTC)` is the instant chrony last ACCEPTED a measurement and updated the clock — the
    # "when did this box last actually sync" fact the monitor's box-health tile shows. datetime() does
    # the calendar validation (Feb 30, hour 25 raise), so an out-of-range component becomes absence,
    # never a rolled-onto-plausible instant — the same honesty rule as clock.js `_ckMk`.
    mt = _CHRONY_REFTIME_RE.match(out.get("Ref time (UTC)", ""))
    if mt:
        try:
            res["last_sync_utc"] = datetime(
                int(mt.group(6)),
                _MONTHS.get(mt.group(1), 0),
                int(mt.group(2)),
                int(mt.group(3)),
                int(mt.group(4)),
                int(mt.group(5)),
            ).strftime("%Y-%m-%dT%H:%M:%SZ")
        except ValueError:
            pass  # an unknown month (map -> 0) or an impossible date: absent, not fabricated
    return res


def _is_ip(text: str) -> bool:
    """True for an IPv4 or an IPv6 address. PURE."""
    try:
        ipaddress.ip_address(text)
    except ValueError:
        return False
    return True


# systemd prints each time of the NTP message with `format_timespan` (`timedatectl.c`, `time-util.c`, read at
# v255): the UNIT follows the size of the value, so one field is '213us' today and '2.5s' tomorrow. From one
# minute on, the text has several parts ('1min 2s 500ms'). The two fields read here come from a 16.16 count of
# seconds, which ends below 19 h, so a larger unit than `h` is no value of theirs.
_SPAN_UNIT_US = {"us": 1.0, "ms": 1e3, "s": 1e6, "min": 6e7, "h": 3.6e9}
_SPAN_PART_RE = re.compile(r"(\d+(?:\.\d+)?)([a-z]+)")


def _span_us(text: str | None) -> float | None:
    """A systemd time text → microseconds: '1.113ms' → 1113.0, '1min 2.5s' → 62500000.0, '0' → 0.0. PURE.

    None when the text is absent, and None when ONE part has no unit or an unknown one ('infinity')."""
    if text == "0":  # systemd prints a zero with no unit
        return 0.0
    parts = (text or "").split()
    if not parts:
        return None
    total = 0.0
    for part in parts:
        m = _SPAN_PART_RE.fullmatch(part)
        if m is None or m.group(2) not in _SPAN_UNIT_US:
            return None
        total += float(m.group(1)) * _SPAN_UNIT_US[m.group(2)]
    return round(total, 1)


def _num(text: str | None):
    """'0.000123 seconds' → 0.000123, '36' → 36.0. Unit-naive: only for a field whose unit is FIXED (each
    line of `chronyc tracking`) or that has none (a stratum, a packet count). A systemd time goes through
    `_span_us`. None when absent/unparseable — never a fabricated 0."""
    if not text:
        return None
    m = re.match(r"^\s*(-?\d+(?:\.\d+)?)", text)
    return float(m.group(1)) if m else None


def classify(state: dict) -> dict:
    """Trust verdict for a host-clock state. PURE — this is the part worth gating.

    Three outcomes, and the distinction that matters is between *disciplined* and *holdover*:
      disciplined — an accepted NTP sync from a plausible stratum. Absolute time is sourced.
      holdover    — the box is running on its own oscillator/RTC. It may be seconds or years out and it
                    CANNOT know which. Data is still worth capturing; the session is marked.
      unknown     — we could not read the state (no timedatectl, container, permission). Absence of
                    evidence is not evidence of health, so this is NOT treated as trusted.
    """
    if not state.get("available"):
        return {
            "trust": "unknown",
            "absolute_ok": False,
            "reason": "host clock state unreadable — treating absolute time as unverified",
        }
    if not state.get("ntp_enabled"):
        return {
            "trust": "holdover",
            "absolute_ok": False,
            "reason": "network time is disabled — the clock is free-running on the RTC",
        }
    if not state.get("synchronized"):
        return {
            "trust": "holdover",
            "absolute_ok": False,
            "reason": "NTP enabled but never synchronised — running on the RTC, drift unknown",
        }
    if state.get("ignored"):
        return {
            "trust": "holdover",
            "absolute_ok": False,
            "reason": "the NTP reply was received but REFUSED (root distance too large)",
        }
    # A stratum that was REPORTED but could not be read is not the same as one that was never reported.
    # `read_state` used to parse it with `.isdigit()`, so anything non-integer ("16.0", "n/a") became
    # None and fell into the "not yet reported" branch below — which TRUSTS. That is a fail-OPEN on the
    # single field gating absolute-time trust: an unreadable stratum would have been graded `disciplined`.
    # Absence of evidence is not evidence of health (this module's governing rule), so an unparseable
    # value is holdover, while a genuinely absent one keeps the documented benefit of the doubt.
    if state.get("stratum_unparsed"):
        return {
            "trust": "holdover",
            "absolute_ok": False,
            "reason": "NTP reported a stratum we could not parse — absolute time unverified",
        }
    # chrony's Stratum 0 means NO usable source. Its server stratum is None (there is no server), so the
    # verbatim host stratum is the evidence, and a None stratum here must not take the benefit of the doubt.
    hs = state.get("host_stratum")
    if hs is not None and hs <= 0:
        return {
            "trust": "holdover",
            "absolute_ok": False,
            "reason": f"chrony reports host stratum {hs} — no usable source, absolute time unverified",
        }
    st = state.get("stratum")
    if st is None:
        # Synchronised per systemd but no NTPMessage yet (it clears on restart). Believe the flag, say so.
        return {"trust": "disciplined", "absolute_ok": True, "reason": "synchronised; stratum not yet reported"}
    if st <= 0 or st > MAX_TRUSTED_STRATUM:
        return {
            "trust": "holdover",
            "absolute_ok": False,
            "reason": f"stratum {st} is outside the trusted chain (1-{MAX_TRUSTED_STRATUM})",
        }
    ref = state.get("reference") or "?"
    return {
        "trust": "disciplined",
        "absolute_ok": True,
        "reason": f"synchronised to stratum {st} via {state.get('server') or 'NTP'} (ref {ref})",
    }


def timebase_decision(state: dict) -> dict:
    """Which RATE reference this capture should be analysed on. PURE — the part worth gating.

    O2RING-ADAPTIVE-TIMEBASE §2. Two outcomes:
      device-crystal   — DEFAULT. The O2Ring's 125.000 Hz crystal (±40 ppm), trustworthy anywhere; the
                         safe floor. Anything short of an EARNED host is analysed on it.
      host-disciplined — the host clock governs the rate. EARNED, not merely absolute_ok: the source must
                         be a reference clock (stratum ≤ TIMEBASE_MAX_STRATUM) AND, where chrony reports
                         it, a frequency skew within TIMEBASE_MAX_SKEW_PPM. A stratum-2+ NTP client is
                         absolute_ok but its rate may be worse than the crystal, so it stays on the crystal.

    An old reference update also loses the host rate, and so does one that is later than the clock itself:
    see TIMEBASE_MAX_REFERENCE_AGE_S.

    Returns { timebase, reason } — the fact stamped per capture so a reader sees which clock governed the
    night and why. This does NOT stop syncing or change absolute-time handling; it only picks the RATE."""
    c = classify(state)
    if not c.get("absolute_ok"):
        return {
            "timebase": "device-crystal",
            "reason": f"host clock not disciplined ({c.get('reason')}) — device crystal",
        }
    st = state.get("stratum")
    if st is None or st > TIMEBASE_MAX_STRATUM:
        return {
            "timebase": "device-crystal",
            "reason": (f"source-stratum {st} above the rate-trust bar (≤{TIMEBASE_MAX_STRATUM}) — device crystal"),
        }
    skew = state.get("chrony_skew_ppm")
    if skew is not None and skew > TIMEBASE_MAX_SKEW_PPM:
        return {
            "timebase": "device-crystal",
            "reason": (f"chrony skew {skew} ppm exceeds the {TIMEBASE_MAX_SKEW_PPM} ppm bar — device crystal"),
        }
    age = state.get("reference_age_s")
    if age is not None and age < 0:
        return {
            "timebase": "device-crystal",
            "reason": f"the last reference update is {-age} s in the future of this clock — device crystal",
        }
    if age is not None and age > TIMEBASE_MAX_REFERENCE_AGE_S:
        return {
            "timebase": "device-crystal",
            "reason": (
                f"the last reference update is {age} s old, above the {TIMEBASE_MAX_REFERENCE_AGE_S} s bar"
                " — device crystal"
            ),
        }
    return {
        "timebase": "host-disciplined",
        "reason": (
            f"stratum-{st} reference, skew {'n/a' if skew is None else str(skew) + ' ppm'}"
            f"{', reference age n/a' if age is None else ''} — host rate trusted"
        ),
    }


# ── chrony SOURCES — "this box against every clock it can see" (VIGIL-GPS-STRATUM1-2026-10-10) ────
# `chronyc tracking` says what disciplines the box; `chronyc sources` says how far the box's clock sits
# from EACH source right now, including a locally attached PPS and the LAN's other stratum-1 servers.
# That comparison is the whole point of the monitor's enhanced clock card: an owner reading "+3.6 µs
# against our own PPS, −151 µs against the NTP250" learns in one glance that the box is the better clock.
# All units are normalised to SECONDS — chrony prints ns/us/ms/s per cell and a reader that forwards
# the strings would make the UI do unit arithmetic in four flavours.
_UNIT_S = {"ns": 1e-9, "us": 1e-6, "ms": 1e-3, "s": 1.0}
_QTY_RE = re.compile(r"^([+-]?\d+(?:\.\d+)?)(ns|us|ms|s)$")
_SRC_RE = re.compile(
    r"^([\^=#])([*+\-?x~])\s+(\S+)\s+(\d+)\s+(-?\d+)\s+(\d+)\s+(\S+)\s+"
    r"([+-]?\d+(?:\.\d+)?(?:ns|us|ms|s))\[\s*([+-]?\d+(?:\.\d+)?(?:ns|us|ms|s))\]\s+\+/-\s+(\d+(?:\.\d+)?(?:ns|us|ms|s))\s*$"
)
_STATS_RE = re.compile(
    r"^(\S+)\s+(\d+)\s+(\d+)\s+(\S+)\s+([+-]?\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+"
    r"([+-]?\d+(?:\.\d+)?(?:ns|us|ms|s))\s+(\d+(?:\.\d+)?(?:ns|us|ms|s))\s*$"
)
_SYSTIME_RE = re.compile(r"^System time\s*:\s*(\d+(?:\.\d+)?) seconds (fast|slow) of NTP time")
# chrony's one-character columns, spelled out so the UI never has to know the glyphs.
_SRC_MODE = {"^": "server", "=": "peer", "#": "refclock"}
_SRC_STATE = {
    "*": "selected",
    "+": "combined",
    "-": "excluded",
    "?": "unreachable",  # chrony's `?` also covers "polled fine, not selected" — resolved by reach below
    "x": "falseticker",
    "~": "unstable",
}


def _qty_s(text: str | None) -> float | None:
    """'+3645ns' → 3.645e-06 seconds; None when the cell is not a chrony quantity (never a fabricated 0)."""
    m = _QTY_RE.match((text or "").strip())
    return float(m.group(1)) * _UNIT_S[m.group(2)] if m else None


def parse_chrony_sources(blob: str) -> list[dict]:
    """`chronyc -n sources` → one dict per source. Header/rule lines do not match and are skipped."""
    out: list[dict] = []
    for line in blob.splitlines():
        m = _SRC_RE.match(line.strip())
        if not m:
            continue
        mode, st, name, stratum, poll, reach, lastrx, off, adj, err = m.groups()
        # chrony prints `?` both for a source it cannot reach AND for one that answered every poll but
        # lost the selection (every network server does, while the preferred PPS wins). The reach
        # register tells them apart: 0 = nothing answered; anything else = polled, not selected. The
        # card showed six "unreachable" servers at reach 377 on 2026-10-11 — a true word for the wrong state.
        reach_n = int(reach, 8)  # chrony prints the 8-poll shift register in OCTAL — parsed ONCE, used twice
        state = _SRC_STATE[st]
        if st == "?" and reach_n:
            state = "not selected"
        out.append(
            {
                "name": name,
                "mode": _SRC_MODE[mode],
                "state": state,
                "stratum": int(stratum),
                "poll": int(poll),
                "reach": reach_n,
                "last_rx": lastrx,  # as printed: seconds, or '23m' / '2h' past the minute
                "offset_s": _qty_s(off),  # source minus this box, NTP sign convention
                "adjusted_offset_s": _qty_s(adj),
                "error_s": _qty_s(err),
            }
        )
    return out


def parse_chrony_sourcestats(blob: str) -> dict[str, dict]:
    """`chronyc -n sourcestats` → {name: {np, nr, span, freq_ppm, freq_skew_ppm, offset_s, stddev_s}}."""
    out: dict[str, dict] = {}
    for line in blob.splitlines():
        m = _STATS_RE.match(line.strip())
        if not m:
            continue
        name, np_, nr, span, freq, skew, off, sd = m.groups()
        out[name] = {
            "np": int(np_),
            "nr": int(nr),
            "span": span,
            "freq_ppm": float(freq),
            "freq_skew_ppm": float(skew),
            "offset_s": _qty_s(off),
            "stddev_s": _qty_s(sd),
        }
    return out


def parse_chrony_system_offset(blob: str) -> float | None:
    """`chronyc tracking`'s 'System time : X seconds fast|slow of NTP time' → signed seconds (fast = +)."""
    for line in blob.splitlines():
        m = _SYSTIME_RE.match(line.strip())
        if m:
            v = float(m.group(1))
            return v if m.group(2) == "fast" else -v
    return None


async def read_sources() -> dict:
    """This box against every clock it can see, read-only. `available: False` when chronyc is absent."""
    rc1, srcs = await _run("chronyc", "-n", "sources")
    if rc1 != 0:
        return {"available": False, "sources": [], "tracking": {}}
    rc2, stats = await _run("chronyc", "-n", "sourcestats")
    by_name = parse_chrony_sourcestats(stats) if rc2 == 0 else {}
    rows = parse_chrony_sources(srcs)
    for r in rows:
        st = by_name.get(r["name"])
        r["stddev_s"] = st["stddev_s"] if st else None
        r["span"] = st["span"] if st else None
    rc3, trk = await _run("chronyc", "-n", "tracking")
    tracking: dict = {}
    if rc3 == 0:
        t = parse_chrony_tracking(trk)
        tracking = {
            "reference": t.get("reference"),
            "host_stratum": t.get("host_stratum"),
            "system_offset_s": parse_chrony_system_offset(trk),
            "rms_offset_us": t.get("jitter_us"),
            "root_dispersion_ms": t.get("root_dispersion_ms"),
            "skew_ppm": t.get("skew_ppm"),
        }
    return {"available": True, "sources": rows, "tracking": tracking}


async def _run(*args: str, timeout: float = 4.0) -> tuple[int, str]:
    try:
        p = await asyncio.create_subprocess_exec(
            *args, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL
        )
        out, _ = await proc_util.communicate(p, timeout)
        return p.returncode or 0, (out or b"").decode("utf-8", "replace")
    except (FileNotFoundError, OSError, asyncio.TimeoutError):
        return 127, ""


def _kv(text: str) -> dict:
    d = {}
    for line in text.splitlines():
        if "=" in line:
            k, v = line.split("=", 1)
            d[k.strip()] = v.strip()
    return d


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def reference_age_s(last_sync_utc: str | None, now: datetime) -> int | None:
    """Whole seconds from the last accepted reference update to `now`. PURE.

    None when the daemon reported no such instant. Negative when the update is later than `now`: the clock
    went back after it, and the caller must see that and not a zero."""
    if last_sync_utc is None:
        return None
    then = datetime.strptime(last_sync_utc, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
    # chrony prints whole seconds, so `now` loses its fraction too: 0.9 s before is 0 or 1, never -1.
    return int((now.replace(microsecond=0) - then).total_seconds())


async def read_state() -> dict:
    """Current host-clock provenance + its trust verdict. Never raises."""
    rc1, t = await _run("timedatectl", "show")
    rc2, s = await _run("timedatectl", "show-timesync", "--all")
    a = _kv(t) if rc1 == 0 else {}
    b = _kv(s) if rc2 == 0 else {}
    msg = parse_ntp_message(b.get("NTPMessage") or "")
    # WHICH DAEMON IS ACTUALLY DISCIPLINING THIS BOX. Ubuntu Server defaults to chrony, on which
    # `show-timesync` returns nothing useful — so try chrony whenever timesyncd gave us no NTPMessage.
    # `-n` keeps it off DNS: this must never block on name resolution, and an IP is the honest record.
    time_source = "timesyncd" if msg.get("Stratum") else None
    ch: dict = {}
    if not time_source:
        rc3, c = await _run("chronyc", "-n", "tracking")
        if rc3 == 0:
            ch = parse_chrony_tracking(c)
            if ch:
                time_source = "chrony"
    # `_num` rather than `.isdigit()` — it already handles the unit-suffixed/whitespace forms systemd
    # uses elsewhere, and it lets us tell "absent" from "present but unreadable" (see classify()).
    _raw_stratum = msg.get("Stratum")
    _stratum_num = _num(_raw_stratum)
    _raw_packets = msg.get("PacketCount")
    _packets_num = _num(_raw_packets)
    _dispersion_us = _span_us(msg.get("RootDispersion"))
    state = {
        "available": rc1 == 0,
        "ntp_enabled": a.get("NTP") == "yes",
        # chrony's own `Leap status` outranks timedatectl's cached NTPSynchronized: chrony knows it has
        # lost its sources before systemd's flag catches up, and the safe direction is to believe the
        # daemon that is actually steering the clock.
        "synchronized": (a.get("NTPSynchronized") == "yes" and ch.get("leap_ok", True)),
        "server": ch.get("server")
        if time_source == "chrony"
        else (b.get("ServerName") or b.get("ServerAddress") or None),
        "stratum": (
            ch.get("stratum") if time_source == "chrony" else (int(_stratum_num) if _stratum_num is not None else None)
        ),
        # True == systemd gave us a Stratum we could not read. Distinct from a missing one; classify()
        # treats it as holdover rather than inheriting the trusted "not yet reported" branch.
        "stratum_unparsed": bool(ch.get("stratum_unparsed"))
        if time_source == "chrony"
        else bool(_raw_stratum) and _stratum_num is None,  # parse_ntp_message strips each value
        # `Reference=PPS` means the upstream is a pulse-per-second reference clock — i.e. that server is
        # itself GPS/atomic-disciplined. Worth recording: it is the difference between "some NTP box"
        # and a real stratum-1. chrony reports the same idea as its decoded Reference ID.
        "reference": (ch.get("reference") if time_source == "chrony" else (msg.get("Reference") or None)),
        "root_dispersion_ms": (
            ch.get("root_dispersion_ms")
            if time_source == "chrony"
            else (None if _dispersion_us is None else round(_dispersion_us / 1000.0, 4))
        ),
        # Clock-frequency precision (ppm error bound). chrony-only — timesyncd's NTPMessage has no analogue,
        # so it is None on that path rather than a fabricated 0. Recorded per capture (CLOCK sidecar) as the
        # "what clock precision governed this night" fact; the Stage-3 timebase decision reads it.
        # `ch` stays empty off the chrony path (it is filled only when chrony answered), so these read None there.
        "chrony_skew_ppm": ch.get("skew_ppm"),
        "jitter_us": (ch.get("jitter_us") if time_source == "chrony" else _span_us(msg.get("Jitter"))),
        # When the clock was last actually stepped/slewed from a source (chrony's Ref time). timesyncd
        # reports no equivalent instant, so it is None on that path rather than a borrowed timestamp.
        "last_sync_utc": ch.get("last_sync_utc"),
        "reference_age_s": reference_age_s(ch.get("last_sync_utc"), _utc_now()),
        # chrony has no "we received it and refused it" counter; absent means absent, not false-clean.
        "ignored": msg.get("Ignored") == "yes",
        "packet_count": int(_packets_num) if _packets_num is not None else None,
        # WHICH daemon produced the numbers above. Provenance about the provenance: a CLOCK sidecar with
        # a stratum but no named source is unreadable after the fact unless it says who was asked.
        "time_source": time_source,
        # chrony's raw tracking stratum, un-normalised, so the -1 in parse_chrony_tracking stays auditable.
        "host_stratum": ch.get("host_stratum"),
    }
    state.update(classify(state))
    # The RATE reference this capture should be analysed on (O2RING-ADAPTIVE-TIMEBASE Stage 3). Stamped
    # per capture (CLOCK sidecar) so a reader — and PpgDex, once it consumes the stamp — sees which clock
    # governed the night. `timebase_decision` reads chrony_skew_ppm + stratum from the state built above.
    state["timebase"] = timebase_decision(state)["timebase"]
    return state
