# device_clock_summary.py — Tepna
# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
"""The published numbers and the two figures of `papers/wearable-clocks-stratum1.html`.

Reads the per-fragment record that `device_clock_stability.py` wrote and reduces it. It measures
nothing itself: every number here is a count, a median or a quantile of that record.

THE PRIMARY POPULATION is the fragments of a day that holds a `CLOCKSYNC.csv`. Without that log a
host write of the device clock cannot be seen, so a free run is unproven; those fragments are
counted and reported apart, never pooled.

Usage:
    python3 experiments/known-clock/device_clock_summary.py <full.json> <record.json> <figures-dir>
"""

import collections
import datetime as _dt
import json
import math
import os
import subprocess
import sys

DEVICES = ("Polar H10", "Polar Verity Sense", "Muse S Athena")
KEY = {"Polar H10": "h10", "Polar Verity Sense": "verity", "Muse S Athena": "muse"}
# fixed categorical order (blue, orange, aqua): the colour follows the device, never its rank
COLOR = {"Polar H10": "#257de0", "Polar Verity Sense": "#f47230", "Muse S Athena": "#00b894"}
LONG_S = 4 * 3600.0
INK, MUTED, GRID = "#191919", "#666666", "#e4e4e4"


def median(vals):
    s = sorted(vals)
    n = len(s)
    if not n:
        return None
    return s[n // 2] if n % 2 else 0.5 * (s[n // 2 - 1] + s[n // 2])


def quantile(vals, q):
    s = sorted(vals)
    if not s:
        return None
    return s[min(len(s) - 1, max(0, int(round(q * (len(s) - 1)))))]


def rnd(v, n=2):
    return None if v is None else round(v, n)


def sd(vals):
    if len(vals) < 2:
        return None
    m = sum(vals) / len(vals)
    return math.sqrt(sum((v - m) ** 2 for v in vals) / (len(vals) - 1))


def stats(vals):
    return {
        "n": len(vals),
        "median": rnd(median(vals)),
        "q25": rnd(quantile(vals, 0.25)),
        "q75": rnd(quantile(vals, 0.75)),
        "min": rnd(min(vals, default=None)),
        "max": rnd(max(vals, default=None)),
        "sd": rnd(sd(vals)),
    }


def group(full, device, period, logged):
    frs = [f for f in full["fragments"] if f["device"] == device and f["period"] == period and bool(f.get("sync_log", True)) == logged]
    ok = [f for f in frs if f.get("ok")]
    segs = [(f, s) for f in ok for s in f["segments"]]
    good = [(f, s) for f, s in segs if s["ok"] and s.get("rate_ppm_min") is not None]
    long_ = [(f, s) for f, s in good if s["span_s"] >= LONG_S]
    fast = lambda rows: [-s["rate_ppm_min"] for _, s in rows]  # noqa: E731  device FAST is positive
    curves = [s["adev_min"] for _, s in good if s["adev_min"]["ok"]]
    by_tau = collections.defaultdict(list)
    for c in curves:
        for p in c["curve"]:
            by_tau[p["tau"]].append(p["adev"])
    steps = [st for f in ok for st in f["steps"]]
    span_h = sum(f["span_s"] for f in ok) / 3600.0
    hourly = [max(s["hourly_rate_ppm_min"]) - min(s["hourly_rate_ppm_min"]) for _, s in good if len(s["hourly_rate_ppm_min"]) >= 4]
    refusals = collections.Counter(f.get("reason") for f in frs if not f.get("ok"))
    short = sum(1 for _, s in segs if not s["ok"])
    return {
        "days": len({f["day"] for f in frs}),
        "fragments": {"eligible": len(frs), "checked": len(ok), "excluded": len(frs) - len(ok), "excluded_by_reason": dict(refusals)},
        "segments": {"all": len(segs), "one_hour_or_more": len(good), "four_hours_or_more": len(long_), "shorter_than_one_hour": short},
        "days_with_a_segment": len({f["day"] for f, _ in good}),
        "hours_in_segments": rnd(sum(s["span_s"] for _, s in good) / 3600.0, 1),
        "fast_ppm_one_hour": stats(fast(good)),
        "fast_ppm_four_hours": stats(fast(long_)),
        "hourly_rate_range_ppm": {"n": len(hourly), "median": rnd(median(hourly)), "p90": rnd(quantile(hourly, 0.9))},
        "wander_p2p_ms": {"median": rnd(median([s["wander_p2p_ms"] for _, s in good]), 1), "p90": rnd(quantile([s["wander_p2p_ms"] for _, s in good], 0.9), 1)},
        "bin_spread_ms_median": rnd(median([s["bin_spread_ms"] for _, s in good]), 1),
        "adev": {
            "curves": len(curves),
            "refused": sum(1 for _, s in good if not s["adev_min"]["ok"]),
            "noise": dict(collections.Counter(str(c["noise"]) for c in curves)),
            "phase_noise": dict(collections.Counter(str(c["phase_noise"]) for c in curves)),
            "median_by_tau": [{"tau": t, "adev": float("%.3g" % median(v)), "n": len(v)} for t, v in sorted(by_tau.items())],
            "tdev_160s_ms_median": rnd(median([c["tdev_s"]["tdev"] * 1e3 for c in curves if c.get("tdev_s")]), 2),
        },
        "steps": {
            "n": sum(1 for st in steps if st["kind"] == "step"),
            "fragments_with_one": sum(1 for f in ok if any(st["kind"] == "step" for st in f["steps"])),
            "abs_size_s_median": rnd(median([abs(st["size_s"]) for st in steps if st["kind"] == "step"]), 2),
            "abs_size_s_max": rnd(max([abs(st["size_s"]) for st in steps if st["kind"] == "step"], default=None), 1),
        },
        "clock_set": {"n": sum(1 for st in steps if st["kind"] == "clock-set"), "size_days": sorted(rnd(st["size_s"] / 86400.0, 1) for st in steps if st["kind"] == "clock-set")},
        "host_zone_steps": sum(1 for st in steps if st["kind"] == "host-zone"),
        "clock_writes": {"n": sum(f.get("clock_writes", 0) for f in ok), "fragments_with_one": sum(1 for f in ok if f.get("clock_writes"))},
        "stalls": {
            "n": sum(f["stalls"]["n"] for f in ok),
            "over_60s": sum(f["stalls"]["over_60s"] for f in ok),
            "total_h": rnd(sum(f["stalls"]["total_s"] for f in ok) / 3600.0, 1),
            "max_s": max((f["stalls"]["max_s"] for f in ok), default=None),
            "recorded_h": rnd(span_h, 1),
            "per_100_h": rnd(100.0 * sum(f["stalls"]["n"] for f in ok) / span_h, 1) if span_h else None,
        },
        "backlog_h": rnd(sum(f["backlog"]["seconds"] for f in ok) / 3600.0, 2),
        "points": [{"day": f["day"], "fast_ppm": rnd(-s["rate_ppm_min"]), "span_h": rnd(s["span_s"] / 3600.0, 2)} for f, s in good],
    }


def host(full, period):
    cut = full["gps_install"]
    days = [(d, h) for d, h in sorted(full["host"].items()) if (d < cut) == (period == "before")]
    refs = collections.Counter()
    for _, h in days:
        refs.update(h["references"])
    total = sum(refs.values())
    return {
        "days": len(days),
        "rows": total,
        "reference_share_pct": {k: rnd(100.0 * v / total, 1) for k, v in refs.most_common(4)} if total else {},
        "root_dispersion_ms_median_of_days": rnd(median([h["root_dispersion_ms_median"] for _, h in days if h["root_dispersion_ms_median"] is not None]), 3),
        "abs_skew_ppm_median_of_days": rnd(median([h["abs_skew_ppm_median"] for _, h in days if h["abs_skew_ppm_median"] is not None]), 3),
        "abs_skew_ppm_p95_median_of_days": rnd(median([h["abs_skew_ppm_p95"] for _, h in days if h["abs_skew_ppm_p95"] is not None]), 2),
    }


def ring(full, period):
    cut = _dt.date(*[int(x) for x in full["gps_install"].split("-")]).toordinal() * 86400.0
    runs = [r for r in full["ring_rtc"]["runs"] if (r["start"] < cut) == (period == "before")]
    v = [r["ring_fast_ppm"] for r in runs]
    out = stats(v)
    out["span_h_median"] = rnd(median([r["span_h"] for r in runs]))
    out["quantum_ppm_median"] = rnd(median([r["quantum_ppm"] for r in runs]))
    return out


# ── figures ───────────────────────────────────────────────────────────────────────────────────────
W, H, L, R, T, B = 720, 380, 64, 150, 18, 46


def _marker(kind, x, y, color, filled=True, title=""):
    fill = color if filled else "#ffffff"
    common = 'fill="%s" stroke="%s" stroke-width="1.5"' % (fill, color)
    t = "<title>%s</title>" % title if title else ""
    if kind == "h10":
        return '<circle cx="%.1f" cy="%.1f" r="4" %s>%s</circle>' % (x, y, common, t)
    if kind == "verity":
        return '<rect x="%.1f" y="%.1f" width="7.6" height="7.6" %s>%s</rect>' % (x - 3.8, y - 3.8, common, t)
    return '<path d="M%.1f %.1f l4.6 8 h-9.2 z" %s>%s</path>' % (x, y - 5.0, common, t)


def _frame(title, xlab, ylab):
    return [
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 %d %d" role="img" aria-label="%s" style="width:100%%;height:auto;background:#fff;border:1px solid #e4e4e4;border-radius:4px;font-family:system-ui,sans-serif">' % (W, H, title),
        '<text x="%d" y="%d" font-size="11" fill="%s" text-anchor="middle">%s</text>' % ((L + W - R) // 2, H - 8, MUTED, xlab),
        '<text transform="translate(14 %d) rotate(-90)" font-size="11" fill="%s" text-anchor="middle">%s</text>' % ((T + H - B) // 2, MUTED, ylab),
    ]


def fig_adev(summary):
    x = lambda tau: L + (math.log10(tau) - 1.0) / (math.log10(5120.0) - 1.0) * (W - L - R)  # noqa: E731
    y = lambda a: T + (-2.0 - math.log10(a)) / 4.0 * (H - T - B)  # noqa: E731  1e-2 at the top, 1e-6 at the bottom
    o = _frame("Allan deviation against averaging time, per device", "averaging time τ (s)", "Allan deviation σ_y(τ), arrival-limited")
    for e in range(-6, -1):
        o.append('<line x1="%d" x2="%d" y1="%.1f" y2="%.1f" stroke="%s"/>' % (L, W - R, y(10.0**e), y(10.0**e), GRID))
        o.append('<text x="%d" y="%.1f" font-size="10" fill="%s" text-anchor="end">1e%d</text>' % (L - 6, y(10.0**e) + 3, MUTED, e))
    for tau in (10, 40, 160, 640, 2560):
        o.append('<text x="%.1f" y="%d" font-size="10" fill="%s" text-anchor="middle">%d</text>' % (x(tau), H - B + 14, MUTED, tau))
    # the tau^-1 guide: what pure transport noise draws
    o.append('<line x1="%.1f" y1="%.1f" x2="%.1f" y2="%.1f" stroke="%s" stroke-width="1" stroke-dasharray="4 4"/>' % (x(10), y(1e-4), x(1000), y(1e-6), MUTED))
    o.append('<text x="%.1f" y="%.1f" font-size="10" fill="%s">slope τ⁻¹ (white phase)</text>' % (x(11), y(1e-4) + 26, MUTED))
    for dev in DEVICES:
        pts = [p for p in summary["after"][KEY[dev]]["adev"]["median_by_tau"] if p["n"] >= 10]
        if not pts:
            continue
        o.append('<polyline fill="none" stroke="%s" stroke-width="2" points="%s"/>' % (COLOR[dev], " ".join("%.1f,%.1f" % (x(p["tau"]), y(p["adev"])) for p in pts)))
        for p in pts:
            o.append(_marker(KEY[dev], x(p["tau"]), y(p["adev"]), COLOR[dev], True, "%s · τ %g s · σ_y %.2e · %d segments" % (dev, p["tau"], p["adev"], p["n"])))
        last = pts[-1]
        o.append('<text x="%.1f" y="%.1f" font-size="11" fill="%s">%s</text>' % (x(last["tau"]) + 10, y(last["adev"]) + {"muse": -5, "h10": 12}.get(KEY[dev], 4), INK, dev))
    o.append("</svg>")
    return "\n".join(o)


def rank_days(summary):
    """Replace each point's capture date by its ORDER. A night date of a personal recording is not
    published; the order alone carries the figure. Days with no sync log get no rank at all."""
    days = sorted({p["day"] for period in ("before", "after") for dev in summary[period].values() if "points" in dev for p in dev["points"]})
    rank = {d: i + 1 for i, d in enumerate(days)}
    for period in ("before", "after", "no_sync_log"):
        for dev in summary[period].values():
            for p in dev.get("points", []) if isinstance(dev, dict) else []:
                day = p.pop("day")
                if period != "no_sync_log":
                    p["day_rank"] = rank[day]
    summary["day_ranks"] = {"n": len(days), "last_before_install": max([rank[d] for d in days if d < summary["gps_install"]] or [0])}


def fig_rates(summary):
    n = summary["day_ranks"]["n"]
    x = lambda r: L + (r - 0.5) / float(n) * (W - L - R)  # noqa: E731
    y = lambda ppm: T + (55.0 - ppm) / 40.0 * (H - T - B)  # noqa: E731  15 … 55 ppm
    o = _frame("Device rate against the host, per free-running segment", "capture day with a sync log, in order (rank, not date)", "device runs fast by (ppm)")
    for v in range(15, 56, 10):
        o.append('<line x1="%d" x2="%d" y1="%.1f" y2="%.1f" stroke="%s"/>' % (L, W - R, y(v), y(v), GRID))
        o.append('<text x="%d" y="%.1f" font-size="10" fill="%s" text-anchor="end">%d</text>' % (L - 6, y(v) + 3, MUTED, v))
    for r in range(20, n + 1, 20):
        o.append('<text x="%.1f" y="%d" font-size="10" fill="%s" text-anchor="middle">%d</text>' % (x(r), H - B + 14, MUTED, r))
    gx = x(summary["day_ranks"]["last_before_install"] + 0.5)
    o.append('<line x1="%.1f" x2="%.1f" y1="%d" y2="%d" stroke="%s" stroke-dasharray="4 4"/>' % (gx, gx, T, H - B, MUTED))
    o.append('<text x="%.1f" y="%d" font-size="10" fill="%s">GPS stratum 1 from here</text>' % (gx + 5, T + 10, MUTED))
    ends = {}
    for dev in DEVICES:
        for period in ("before", "after"):
            for p in summary[period][KEY[dev]]["points"]:
                if not (15.0 <= p["fast_ppm"] <= 55.0):
                    continue  # counted in the table; outside the drawn range
                o.append(_marker(KEY[dev], x(p["day_rank"]), y(p["fast_ppm"]), COLOR[dev], p["span_h"] >= 4.0, "%s · day rank %d · %.2f ppm fast · %.1f h" % (dev, p["day_rank"], p["fast_ppm"], p["span_h"])))
                ends[dev] = p["fast_ppm"]
    for dev, v in ends.items():
        o.append('<text x="%d" y="%.1f" font-size="11" fill="%s">%s</text>' % (W - R + 10, y(median([p["fast_ppm"] for p in summary["after"][KEY[dev]]["points"]])) + 4, INK, dev))
    ly = T + 70
    o.append(_marker("h10", W - R + 16, ly, MUTED, True))
    o.append('<text x="%d" y="%d" font-size="10" fill="%s">segment of 4 h or more</text>' % (W - R + 26, ly + 3, MUTED))
    o.append(_marker("h10", W - R + 16, ly + 16, MUTED, False))
    o.append('<text x="%d" y="%d" font-size="10" fill="%s">segment of 1 h to 4 h</text>' % (W - R + 26, ly + 19, MUTED))
    o.append("</svg>")
    return "\n".join(o)


def main(argv):
    full_path, out_path, fig_dir = argv[1], argv[2], argv[3]
    with open(full_path, encoding="utf-8") as fh:
        full = json.load(fh)
    summary = {"gps_install": full["gps_install"]}
    for period in ("before", "after"):
        summary[period] = {KEY[d]: group(full, d, period, True) for d in DEVICES}
        summary[period]["host"] = host(full, period)
        summary[period]["ring_rtc"] = ring(full, period)
    summary["no_sync_log"] = {KEY[d]: group(full, d, "before", False) for d in DEVICES}
    rank_days(summary)
    a, b = summary["after"], summary["before"]

    def tau_of(dev, tau):
        return next((p["adev"] for p in a[dev]["adev"]["median_by_tau"] if p["tau"] == tau), None)

    claims = {"note": "at the precision the paper renders, so CLAIM … FROM …#claims/<key> compares equal"}
    claims["captureDays"] = full["days"]["n"]
    claims["syncLogDays"] = full["sync_log_days"]["n"]
    for dev in ("h10", "verity", "muse"):
        for tag, src in (("After", a), ("Before", b)):
            g = src[dev]
            claims[dev + tag + "Days"] = g["days_with_a_segment"]
            claims[dev + tag + "Segments"] = g["segments"]["one_hour_or_more"]
            claims[dev + tag + "FastPpm"] = g["fast_ppm_one_hour"]["median"]
            claims[dev + tag + "LongSegments"] = g["fast_ppm_four_hours"]["n"]
            claims[dev + tag + "LongFastPpm"] = g["fast_ppm_four_hours"]["median"]
            claims[dev + tag + "LongSdPpm"] = g["fast_ppm_four_hours"]["sd"]
        claims[dev + "AfterAdev10"] = tau_of(dev, 10.0)
        claims[dev + "AfterAdev1280"] = tau_of(dev, 1280.0)
        claims[dev + "AfterWhitePhase"] = a[dev]["adev"]["phase_noise"].get("white-phase", 0)
        claims[dev + "AfterCurves"] = a[dev]["adev"]["curves"]
    claims["h10BeforeClockWrites"] = b["h10"]["clock_writes"]["n"]
    claims["h10AfterClockWrites"] = a["h10"]["clock_writes"]["n"]
    claims["h10ClockSets"] = a["h10"]["clock_set"]["n"] + b["h10"]["clock_set"]["n"]
    claims["museFrozenFragments"] = a["muse"]["fragments"]["excluded_by_reason"].get("device-stamp-does-not-advance-with-the-host", 0)
    claims["hostAfterPpsPct"] = a["host"]["reference_share_pct"].get("stratum 1 / PPS")
    claims["hostAfterRootDispMs"] = a["host"]["root_dispersion_ms_median_of_days"]
    claims["hostBeforeRootDispMs"] = b["host"]["root_dispersion_ms_median_of_days"]
    claims["ringAfterRuns"] = a["ring_rtc"]["n"]
    claims["ringAfterFastPpm"] = a["ring_rtc"]["median"]
    claims["ringBeforeRuns"] = b["ring_rtc"]["n"]
    claims["ringBeforeFastPpm"] = b["ring_rtc"]["median"]
    record = {
        "schema": "tepna.published-number-record/1",
        "producer": "experiments/known-clock/device_clock_summary.py",
        "measuredBy": full["tool"],
        "producerCommit": full["commit"],
        "producerCommitNote": "the branch commit HEAD sat at when the measurement ran; a squash merge replaces it, so resolve this record through publishedIn and the pull request that carried it",
        "invocation": "python3 experiments/known-clock/device_clock_stability.py <captures-root> full.json && python3 experiments/known-clock/device_clock_summary.py full.json <this file> <figures-dir>",
        "generated": _dt.date.today().isoformat(),
        "inputs": {"root": full["root"], "days": full["days"], "params": full["params"], "note": "personal recordings, never committed; docs/CORPUS-LOCATIONS.md names the root"},
        "publishedIn": "papers/wearable-clocks-stratum1.html",
        "deterministic": "no random number and no wall clock enters a result; one captures tree gives one record",
        "population": {
            "unit": "one arrival sidecar (`*_PMDARRIVAL.csv`) of a device's reference stream",
            "primary": "fragments of a day that holds a CLOCKSYNC.csv; a free-running segment of one hour or more inside them",
            "apart": "fragments of a day with no CLOCKSYNC.csv are under `result/no_sync_log`, never pooled",
        },
        "claims": claims,
        "result": summary,
    }
    # The suite re-reads every published-number record with JSON.parse and holds the file to the
    # bytes JSON.stringify writes. Python prints 4.46e-06 where that prints 0.00000446, so node writes it.
    js = "const fs=require('fs');const r=JSON.parse(fs.readFileSync(0,'utf8'));fs.writeFileSync(process.argv[1],JSON.stringify(r,null,1)+'\\n')"
    subprocess.run(["node", "-e", js, out_path], input=json.dumps(record, sort_keys=True), text=True, check=True)
    os.makedirs(fig_dir, exist_ok=True)
    with open(os.path.join(fig_dir, "fig-adev.svg"), "w", encoding="utf-8") as fh:
        fh.write(fig_adev(summary) + "\n")
    with open(os.path.join(fig_dir, "fig-rates.svg"), "w", encoding="utf-8") as fh:
        fh.write(fig_rates(summary) + "\n")
    print(json.dumps(claims, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
