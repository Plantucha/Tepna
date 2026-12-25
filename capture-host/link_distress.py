# tepna-capture — link_distress.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# IS THIS RADIO COPING? — the continuous signal the failover mechanism never had.
#
# The mechanism itself is old and wired (capture.py DUAL-RADIO FAILOVER, P1.5): it picks a healthy
# spare, repoints the process-global pin, re-bonds, and every device task follows. What it lacked was
# a reason to fire other than "the recovery ladder is spent" — i.e. WEDGED. A radio that is up,
# answering, and simply cannot hold its links produced no trigger at all, and the night it happened
# (2026-08-29, the O2Ring reconnect storm) nothing switched and nothing said why.
#
# 🔴 THE BANDS ARE PRE-STATED AND MEASURED PER ARM — see
# `briefs/RADIO-FAILOVER-DISTRESS-SIGNAL-2026-08-29-BRIEF.md`, written before this file existed. That
# ordering is the point: `auto_stop`'s eps came from the wrong reference state precisely because the
# number was chosen after looking at a trace, and it nearly truncated a live recording.
#
# WHAT IS AND IS NOT A SIGNAL, from that measurement:
#   · RECONNECT RATE is the signal. The storm reads 13.72/h against that device's own 0.23 median on
#     that adapter — ~60×, separable by a wide margin rather than a hair.
#   · `down%` is NOT, and it is the obvious choice, which is why it is named here: medians of 35–78 %
#     for the H10 and the ring are WEAR — the strap comes off inside its own connected span — so a
#     trigger on it fires on an ordinary night. Carried as report-only.
#   · `frames_dropped`/`frames_duplicated` are EMPTY in every data row — 695 608 rows across the
#     corpus, never a value, and EMPTY IS NOT ZERO (§∅). The earlier wording here, "was 0 in every
#     file", is how the next consumer talks itself into reading a zero: measured 2026-09-27 by a
#     throwaway script that coerced "" to 0 with an `isdigit()` fallback and duly reported "no
#     drops" from a column that says nothing. Not usable here, not proposed. Both columns were
#     RETIRED from the writer on 2026-11-30 (`writers.RETIRED_LINK_COLUMNS`), which removes the trap
#     from new files and from none of the archived ones — `link_counts` below therefore reads EVERY
#     column by header name, and a file that still declares the pair parses here unchanged.

from __future__ import annotations

import datetime as _dt
import itertools
import math
import re
import statistics

__all__ = [
    "OK",
    "DISTRESSED",
    "UNKNOWN",
    "LINK_DOWN",
    "FLOOR_PER_H",
    "BASELINE_MULT",
    "HYSTERESIS_S",
    "MIN_BASELINE_NIGHTS",
    "baseline_median",
    "band_for",
    "counter_growth",
    "assess",
    "switch_event",
]

OK = "ok"
DISTRESSED = "distressed"
UNKNOWN = "unknown"
LINK_DOWN = "link-down"  # the `reason` of an UNKNOWN that no history will cure

# Above every non-storm observation in the corpus (highest 4.67/h, Verity on the Sena) and far below
# the storm (13.72/h). An ABSOLUTE floor, so a device whose own baseline is near zero cannot be called
# distressed by a couple of ordinary reconnects.
FLOOR_PER_H = 8.0

# ...and a RELATIVE arm, so a device with a legitimately high baseline is not distressed by being
# itself. BOTH must be exceeded. This is what makes the rule per-arm rather than global — the same
# reason a wedge verdict is judged against an adapter's own history and never a sibling's.
BASELINE_MULT = 10.0

# A reconnect storm is SUSTAINED — the 2026-08-29 one ran five hours. A mask-off, a charger touch or
# a doorway is not. Deliberately much looser than the threshold is tight: switching late costs a bad
# hour, flapping a device between radios all night costs the night.
HYSTERESIS_S = 900.0

# Below this there is no baseline, and therefore no verdict. A new adapter — the AX210 has ZERO
# nights — gets no learned threshold, no affinity and no assumed superiority until three exist.
MIN_BASELINE_NIGHTS = 3


def baseline_median(per_night_rates):
    """`(median, n)` for one device on one adapter, or `(None, n)` below the minimum. PURE.

    None is "no baseline", NOT zero: a zero baseline would make `BASELINE_MULT` collapse and leave
    the floor deciding alone, which is exactly the global rule this exists to avoid."""
    vals = []
    for r in per_night_rates or []:
        try:
            v = float(r)
        except (TypeError, ValueError):
            continue  # a MEDIAN over the rates that parsed; the caller is given the count it was
            # computed from, so a dropped sample narrows the claim rather than hiding
        if v == v and v not in (float("inf"), float("-inf")) and v >= 0:
            vals.append(v)
    if len(vals) < MIN_BASELINE_NIGHTS:
        return None, len(vals)
    return statistics.median(vals), len(vals)


def band_for(median, *, floor_per_h: float = FLOOR_PER_H, mult: float = BASELINE_MULT):
    """The rate a device must EXCEED on this adapter, or None when there is no baseline. PURE."""
    if median is None:
        return None
    return max(float(floor_per_h), float(mult) * float(median))


def counter_growth(epochs):
    """Reconnects in a series of `link_epoch` samples in time order: the sum of the steps UP. PURE.

    The ONE definition for the live rate and for the baseline (board #23121). The baseline counted the
    DISTINCT values, so two reconnects between two samples were one there and two in the live rate, and a
    device looked worse than its own history. A step down is a restart that set the counter back: it is no
    reconnect, and the steps before and after it still count."""
    return sum(max(0, b - a) for a, b in itertools.pairwise(epochs))


def assess(
    observed_per_h,
    per_night_rates,
    sustained_s,
    *,
    floor_per_h: float = FLOOR_PER_H,
    mult: float = BASELINE_MULT,
    hysteresis_s: float = HYSTERESIS_S,
    link_down: bool = False,
) -> dict:
    """`{state, detail, observed, band, median, nights, sustained_s}` — is this link distressed? PURE.

    UNKNOWN is a real answer and is never folded into OK: without ≥3 nights on THIS adapter there is
    no baseline, and calling that healthy would let a brand-new radio look proven on its first night.
    A caller must not be able to read a refusal as an all-clear.

    `sustained_s` is the time the STORM held, not the length of the history the rate was read from.
    `link_down` says that the window held no connected sample and no reconnect: a link that is not there
    has no rate, and 0/h read as `ok` counted it among the healthy links of the adapter."""
    median, nights = baseline_median(per_night_rates)
    try:
        obs = float(observed_per_h)
        held = float(sustained_s)
        # 🔴 NaN PASSES `float()` AND FAILS EVERY COMPARISON, so an unusable rate would fall through
        # every guard below and arrive at DISTRESSED — a spurious radio switch from a value that says
        # nothing. `math.isfinite` is the check; `>= 0` catches a negative rate, which is not a
        # measurement either. Found by the test, not by reading the code.
        if not (math.isfinite(obs) and math.isfinite(held)) or obs < 0 or held < 0:
            raise ValueError  # non-finite or negative
    except (TypeError, ValueError):
        return {
            "state": UNKNOWN,
            "detail": f"unusable inputs: observed={observed_per_h!r} sustained={sustained_s!r}",
            "observed": None,
            "band": None,
            "median": median,
            "nights": nights,
            "sustained_s": None,
        }
    band = band_for(median, floor_per_h=floor_per_h, mult=mult)
    base = {
        "observed": round(obs, 2),
        "band": None if band is None else round(band, 2),
        "median": None if median is None else round(median, 3),
        "nights": nights,
        "sustained_s": round(held, 1),
    }
    if link_down:
        return {
            **base,
            "state": UNKNOWN,
            "reason": LINK_DOWN,
            "detail": f"{LINK_DOWN}: no connected sample and no reconnect in the window, so there is no rate",
        }
    if band is None:
        return {
            **base,
            "state": UNKNOWN,
            "detail": f"no baseline — {nights} night(s) on this adapter, {MIN_BASELINE_NIGHTS} "
            f"needed; a new radio is not proven by its first night",
        }
    if obs <= band:
        return {
            **base,
            "state": OK,
            "detail": f"{obs:.1f}/h within band {band:.1f}/h "
            f"(max of {floor_per_h:.1f} floor, {mult:.0f}x median {median:.2f})",
        }
    if held < float(hysteresis_s):
        return {
            **base,
            "state": OK,
            "detail": f"{obs:.1f}/h over band {band:.1f}/h but held only {held:.0f}s of "
            f"{float(hysteresis_s):.0f}s — not yet sustained",
        }
    return {
        **base,
        "state": DISTRESSED,
        "detail": f"{obs:.1f}/h over band {band:.1f}/h (max of {floor_per_h:.1f} floor, "
        f"{mult:.0f}x median {median:.2f}) sustained {held:.0f}s",
    }


# How many independently-distressed links it takes before the ADAPTER is the suspect. Two, because the
# quantity being diagnosed is adapter-wide pathology (interference, USB bandwidth, firmware) and its
# signature is multiple links degrading TOGETHER: one link storming alone is a device/link pathology
# that MOVES WITH THE DEVICE (the 2026-08-29 O2Ring storm; the UB500 losing minutes on wearables and
# ZERO on CPAP), and relocating every healthy sibling for it is the category mismatch the report-only
# comment in capture.py names. Not configurable, deliberately: lowering it to 1 re-creates that
# mismatch with a config knob instead of a code change.
ADAPTER_CORROBORATION = 2


def adapter_verdict(per_device: dict) -> dict:
    """Fold `{device: verdict}` into ONE verdict at the granularity of the thing a failover moves. PURE.

    The failover pin is a single process-global — switching relocates EVERY wearable — so the verdict
    that may drive it must be about the ADAPTER, not about any one link. The fold therefore demands
    CORROBORATION: ≥2 rated links distressed at once. A single distressed link is reported in the
    detail (it is real, and the operator should see it) but the adapter-level state stays `ok` —
    that is the true claim at this granularity, not a softening: a per-link pathology moves with the
    device, and a switch would drag the healthy siblings onto a radio their own baselines never
    complained about.

    UNKNOWN when NO link carries a usable (ok/distressed) verdict — an adapter whose every link is
    unbaselined is unjudged, and a caller must not read that as an all-clear (same rule as `assess`).
    The detail always carries the COUNTS with their filter — rated vs unknown vs absent is the
    difference between "quiet" and "unexamined", and a bare state cannot show it."""
    per_device = per_device or {}
    rated = {n: v for n, v in per_device.items() if (v or {}).get("state") in (OK, DISTRESSED)}
    unknown = [n for n, v in per_device.items() if (v or {}).get("state") == UNKNOWN]
    bad = {n: v for n, v in rated.items() if v.get("state") == DISTRESSED}
    base = {
        "distressed": sorted(bad),
        "rated": len(rated),
        "unknown": len(unknown),
    }
    if not rated:
        return {
            **base,
            "state": UNKNOWN,
            "detail": f"no link carries a usable verdict ({len(unknown)} unknown) — an unjudged "
            f"adapter is not a healthy one",
        }
    if len(bad) >= ADAPTER_CORROBORATION:
        worst = max(bad.values(), key=lambda v: v.get("observed") or 0)
        return {
            **base,
            "state": DISTRESSED,
            # The constituent evidence rides along so the switch event can carry value + band without
            # a second lookup — a reasonless adapter verdict would be the half-silent event again.
            "worst": worst,
            "detail": f"{len(bad)} of {len(rated)} rated link(s) distressed together "
            f"({', '.join(sorted(bad))}) — adapter-wide, not device-local",
        }
    if bad:
        ((name, v),) = bad.items()
        return {
            **base,
            "state": OK,
            "detail": f"1 of {len(rated)} rated link(s) distressed ({name}: {v.get('detail')}) — "
            f"device-local until a second link corroborates; a per-link pathology moves "
            f"with the device, not the radio",
        }
    return {
        **base,
        "state": OK,
        "detail": f"{len(rated)} rated link(s) all within band ({len(unknown)} unknown)",
    }


def switch_event(*, device, from_mac, to_mac, verdict, cause="reconnect-rate", reserved=(), preemption=None):
    """The record a switch emits. PURE.

    🔴 IT CARRIES WHICH SIGNAL FIRED AND ITS VALUE, not merely that a switch happened. A switch that
    leaves only "failed over" is half-silent, and silent healing is the defect class this whole unit
    exists inside: it happens, and nothing that survives the night says why. `band` and `median` ride
    along so a reader can tell a marginal trip from a 60x one without re-deriving the threshold."""
    v = verdict or {}
    return {
        "event": "radio-failover",
        "device": device,
        "from": from_mac,
        "to": to_mac,
        "cause": cause,
        "observed_per_h": v.get("observed"),
        "band_per_h": v.get("band"),
        "baseline_median_per_h": v.get("median"),
        "baseline_nights": v.get("nights"),
        "sustained_s": v.get("sustained_s"),
        # BLE-TRANSPORT-REDESIGN §1.7: an adapter reservation is a LEASE, and taking a leased adapter
        # must be RECORDED AS A DECISION. Before this, commandeering the CPAP's dedicated radio left
        # only a log line — measured 60/67/65 times per night on 2026-09-05/06/07 — so "a reservation
        # the code can override by writing a sentence" was invisible to anything that survives the
        # night. Behaviour is unchanged: it still preempts, because refusing is a data-loss trade the
        # brief explicitly does not make. What changes is that the preemption is now evidence.
        #
        # ⚠️ `reserved` rides along so `preemption: null` is READABLE rather than ambiguous:
        #   reserved == []           -> nothing could be preempted
        #   reserved != [], null     -> a lease existed and was RESPECTED
        #   preemption != null       -> a lease was TAKEN, and this says whose and why
        "reserved_adapters": [str(r) for r in reserved],
        "preemption": preemption,
        "detail": v.get("detail"),
    }


# ── the BASELINE PRODUCER — what makes the signal above more than report-only ────────────────────
# `assess` refuses without >=3 nights per device per adapter, and nothing wrote those nights, so on
# every box today every verdict is honestly UNKNOWN. This is the missing half.
#
# 🔴 THE RATE IS OVER THE CONNECTED SPAN, NOT THE FILE. Measured 2026-08-29 while deriving the bands:
# normalising over the whole file gives `down% = 100` for a backup strap that was never worn and
# dilutes every rate by the hours a device sat in a drawer. The question is "how often did this link
# drop WHILE IT WAS UP", and only the connected span asks it.
LINK_ADAPTER_RE = re.compile(r"adapter=([0-9A-Fa-f:]{17})")
MIN_SESSION_H = 1.0  # below this a "rate" is one reconnect over a few minutes — noise, not a night
MIN_SAMPLES = 20


def link_counts(text):
    """`(adapter_mac, night, {device: (reconnects, connected_h, samples)})` for ONE LINK.csv. PURE.

    `night` is the evening date of the noon-to-noon night that holds the first dated row (owner ruling
    2026-10-13), or None when no row has a date. A restart after midnight puts its files in the folder of
    the next date, so the folder name would make two nights of one.

    The adapter comes from the file's own `# adapter=<MAC> hci=<hciN>` header, so a rate is
    attributable to the radio that produced it without the caller guessing — which matters because
    the wearables moved UB500 -> Sena mid-corpus, making the two arms SEQUENTIAL populations that must
    never be pooled.

    The counts are INSIDE the file, because a restart sets `link_epoch` back. `rates_of` adds the files of
    one night and applies the minima."""
    lines = str(text or "").splitlines()
    if not lines:
        return None, None, {}
    m = LINK_ADAPTER_RE.search(lines[0])
    adapter = m.group(1).upper() if m else None
    hdr = None
    first = None
    rows = {}
    for line in lines[1:]:
        parts = line.split(";")  # splitlines() already dropped every line ending
        if hdr is None:
            if "Phone timestamp" in parts:
                hdr = parts
            continue
        try:
            it, idev, ic, ie = (hdr.index(x) for x in ("Phone timestamp", "device", "connected", "link_epoch"))
        except ValueError:
            return adapter, None, {}
        if len(parts) <= max(it, idev, ic, ie):
            continue
        if "event" in hdr and any(parts[hdr.index("event") :]):
            continue  # an edge row: the archived nights of the baseline have none, so it must not count here
        try:
            t = _dt.datetime.fromisoformat(parts[it]).timestamp()
            # A BLANK epoch is ABSENCE (§∅): the writer blanks an unknown `link_epoch` rather than write
            # a 0. Read as 0 it was one more distinct epoch, a reconnect nobody saw. The row's stamp and
            # `connected` flag are still measured, so it still spans the night; only its epoch is unknown.
            ep = int(parts[ie]) if parts[ie].strip() else None
        except (ValueError, TypeError):
            continue  # a row with no usable timestamp or epoch cannot be placed in a night
        first = t if first is None else min(first, t)
        rows.setdefault(parts[idev], []).append((t, parts[ic].strip().lower() in ("1", "true"), ep))
    out = {}
    for dev, rs in rows.items():
        rs.sort(key=lambda r: r[0])  # by stamp alone: a None epoch must never be compared
        on = [r for r in rs if r[1]]
        epochs = [r[2] for r in on if r[2] is not None]
        if not epochs:
            continue  # no connected row carried an epoch: the reconnect count was never measured
        out[dev] = (counter_growth(epochs), (on[-1][0] - on[0][0]) / 3600.0, len(on))
    night = None if first is None else (_dt.datetime.fromtimestamp(first) - _dt.timedelta(hours=12)).date().isoformat()
    return adapter, night, out


def rates_of(counts):
    """`{device: reconnects_per_hour}` over the files of ONE night on ONE adapter. PURE.

    Reconnects and connected time are added, then divided. Three files of one evening are one night, and
    counted as three they made a baseline of "3 nights" out of the first (board #23121).

    A device with fewer than `MIN_SAMPLES` rows or a connected time under `MIN_SESSION_H` is omitted
    rather than given a rate: one reconnect across four minutes is 15/h, which would trip any band."""
    total = {}
    for per_dev in counts:
        for dev, (n, hours, samples) in per_dev.items():
            a = total.get(dev, (0, 0.0, 0))
            total[dev] = (a[0] + n, a[1] + hours, a[2] + samples)
    return {d: n / h for d, (n, h, k) in total.items() if k >= MIN_SAMPLES and h >= MIN_SESSION_H}


def merge_baselines(prior, adapter, rates, *, keep=14):
    """Fold ONE night's rates into the baseline record. PURE; returns a NEW dict.

    Keeps the most recent `keep` nights per (adapter, device). Bounded because a baseline that grows
    forever eventually describes a radio that no longer exists — and because the median should track
    the box as it is now, not as it was two months ago. Newest LAST, so a reader can see the trend."""
    out = {a: {d: list(v) for d, v in devs.items()} for a, devs in (prior or {}).items()}
    if not adapter or not rates:
        return out
    slot = out.setdefault(adapter, {})
    for dev, rate in rates.items():
        try:
            r = float(rate)
        except (TypeError, ValueError):
            continue  # merging baselines: an unparseable rate is NOT a zero rate, and folding it
            # in as one would drag every merged baseline toward the floor
        if not math.isfinite(r) or r < 0:
            continue
        slot.setdefault(dev, []).append(round(r, 4))
        slot[dev] = slot[dev][-int(keep) :]
    return out
