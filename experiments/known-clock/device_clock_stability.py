# device_clock_stability.py — Tepna
# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
"""Each recording device's oscillator against the capture box's host clock, night by night.

THE MEASUREMENT. The capture host writes one `*_PMDARRIVAL.csv` row per radio packet: the host stamp
at which the packet LANDED and the device's own stamp of the last sample in it. `host - device` is a
phase series that carries the device oscillator plus the radio transport. This tool bins that phase
(median and minimum per bin), drops the bins a transport backlog lifted, cuts it at every step, and hands each segment to `capture-host/allan.py`
unchanged. It never reads the per-sample `Phone timestamp` of a raw stream file: that column is drawn
from the device axis between anchors, so it is not a second clock at short averaging times.

The O2Ring stream carries no device clock (WEARABLE-DRIFT-DIRECT §7.1). Its real-time clock is read
from `*_RTCLOG.csv` (`rtc_offset_s`, ring minus host) between two host pushes.

ABSENCE IS NULL: a segment too short for a rate or a curve publishes `None` and a named reason.

Usage:
    python3 experiments/known-clock/device_clock_stability.py <captures-root> <out.json> [--days A..B]

Memory: one fragment is held at a time, as bins. Reads only; writes the one output file.
"""

import datetime as _dt
import ipaddress
import json
import os
import re
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "..", "capture-host"))
import allan  # noqa: E402  (the repo's own estimator; this tool adds no second one)

GPS_INSTALL = "2026-10-10"  # VIGIL-GPS-STRATUM1-2026-10-10-BRIEF.md, DONE
BIN_S = 10.0  # tau0 of every curve
STEP_S = 0.5  # a change of the lower envelope larger than this, that holds, is a step; the segment is cut there
STALL_S = 5.0  # a hole between two packets longer than this is a link stall
MIN_SEG_S = 3600.0  # a segment shorter than this publishes no rate and no curve
TDEV_TAU = 160.0  # one common tau for every TDEV, so the values compare (allan.stability docstring)
ENV_BINS = 30  # five minutes of bins on each side: the lower envelope of the phase
BACKLOG_S = 0.25  # a bin this far above the envelope is transport backlog, and leaves the series
FROZEN_SHARE = 0.67  # this share of bins jumping means the device stamp is not a clock
ZONE_S = 3600.0  # a step of this size is the host's civil zone, not the device

# device family -> (file prefix, the one `meas` that is the reference stream, whether the host ever
# writes the device clock). No radio address is written here: a sidecar's own `device` column ends in
# the unit's serial, the serial carries the tail of the address, and `CLOCKSYNC.csv` is keyed by address.
STREAMS = {
    "Polar H10": ("Polar_H10_", "ecg", True),
    "Polar Verity Sense": ("Polar_VeritySense_", "ppg", True),
    "Muse S Athena": ("Muse_S-Athena_", "MUSE_FRAME", False),
}
CLOCK_WRITES = ("resynced", "synced")  # the events at which the host SET the device clock

_ORD = {}


def host_seconds(stamp):
    """`YYYY-MM-DDTHH:MM:SS.mmm` as floating wall-clock seconds (Clock Contract §1). None when malformed."""
    if len(stamp) < 19 or stamp[10] != "T":
        return None
    day = stamp[:10]
    base = _ORD.get(day)
    if base is None:
        try:
            base = _dt.date(int(day[:4]), int(day[5:7]), int(day[8:10])).toordinal() * 86400.0
        except ValueError:
            return None
        _ORD[day] = base
    try:
        return base + int(stamp[11:13]) * 3600 + int(stamp[14:16]) * 60 + float(stamp[17:])
    except ValueError:
        return None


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


def robust_rate_ppm(times, phase):
    """Median slope over every pair at least a quarter of the span apart, on at most 240 evenly taken
    bins. Positive means `host - device` grows: the device runs SLOW against the host."""
    n = len(times)
    if n < 8:
        return None
    step = max(1, n // 240)
    t = times[::step]
    x = phase[::step]
    need = (t[-1] - t[0]) / 4.0
    slopes = []
    for i in range(len(t)):
        for j in range(i + 1, len(t)):
            dt = t[j] - t[i]
            if dt >= need:
                slopes.append((x[j] - x[i]) / dt)
    m = median(slopes)
    return None if m is None else m * 1e6


def read_fragment(path, meas_want):
    """Bins of one arrival file: `{bin index: [phases]}`, the stalls, and the row counts."""
    bins = {}
    stalls = []
    rows = used = 0
    prev = None
    with open(path, encoding="utf-8", errors="replace") as fh:
        head = fh.readline().rstrip("\n").split(";")
        try:
            i_ts, i_meas, i_last = head.index("Phone timestamp"), head.index("meas"), head.index("last_sensor_ns")
        except ValueError:
            return None
        for line in fh:
            parts = line.rstrip("\n").split(";")
            if len(parts) <= i_last or parts[i_meas] != meas_want:
                continue
            rows += 1
            host = host_seconds(parts[i_ts])
            try:
                dev_ns = int(parts[i_last])
            except ValueError:
                continue
            if host is None or dev_ns <= 0:  # 0 is an absent stamp, never a time
                continue
            used += 1
            if prev is not None and host - prev > STALL_S:
                stalls.append((prev, host - prev))
            prev = host
            bins.setdefault(int(host // BIN_S), []).append(host - dev_ns / 1e9)
    return {"bins": bins, "stalls": stalls, "rows": rows, "used": used}


def curve_of(phase, times):
    s = allan.stability(phase, BIN_S, tdev_tau=TDEV_TAU, sample_times=times)
    if not s.get("ok"):
        return {"ok": False, "reason": s.get("reason")}
    cls = s.get("classification") or {}
    return {
        "ok": True,
        "curve": s.get("curve"),
        "optimal_tau": s.get("optimal_tau"),
        "adev_min": s.get("adev_min"),
        "noise": cls.get("noise"),
        "slope": cls.get("slope"),
        "phase_noise": s.get("phase_noise"),
        "lag1_noise": (s.get("lag1_noise") or {}).get("noise"),
        "tdev_s": s.get("tdev"),
        "mtie": s.get("mtie"),
        "pooled": s.get("pooled"),
    }


def analyse_fragment(path, meas_want, writes=()):
    frag = read_fragment(path, meas_want)
    if frag is None:
        return {"ok": False, "reason": "no-arrival-columns"}
    bins = frag["bins"]
    out = {"rows": frag["rows"], "used": frag["used"]}
    if not bins:
        out.update(ok=False, reason="no-row-of-the-reference-stream")
        return out
    keys = sorted(bins)
    times = [(k + 0.5) * BIN_S for k in keys]
    med = [median(bins[k]) for k in keys]
    low = [min(bins[k]) for k in keys]
    out["span_s"] = round(times[-1] - times[0] + BIN_S, 1)
    out["start"] = times[0]
    st = frag["stalls"]
    out["stalls"] = {
        "n": len(st),
        "total_s": round(sum(d for _, d in st), 1),
        "max_s": round(max((d for _, d in st), default=0.0), 1),
        "over_60s": sum(1 for _, d in st if d > 60.0),
    }
    # A device stamp that does not advance with the host is not a clock. Decided by RUN LENGTH: the
    # share of bin-to-bin jumps above the step size, never by the value of any one stamp.
    jumps = sum(1 for i in range(1, len(med)) if abs(med[i] - med[i - 1]) > STEP_S)
    out["jump_share"] = round(jumps / max(1, len(med) - 1), 4)
    if len(med) >= 30 and out["jump_share"] >= FROZEN_SHARE:
        out.update(ok=False, reason="device-stamp-does-not-advance-with-the-host")
        return out
    # A packet can only land LATE, so transport backlog lifts `host - device` and then lets it fall
    # back. The lower envelope over ENV_BINS on each side does not see a backlog shorter than that,
    # and a change of the envelope that holds is a step of the device clock.
    n = len(low)
    back = [None] * n
    fwd = [None] * n
    for i in range(n):
        lo_i = max(0, i - ENV_BINS)
        back[i] = min(low[lo_i:i]) if i > lo_i else None
        fwd[i] = min(low[i : i + ENV_BINS])
    cuts = [0]
    steps = []
    i = 1
    while i < n:
        d = fwd[i] - back[i]
        if abs(d) <= STEP_S:
            i += 1
            continue
        j = i
        while j + 1 < n and abs(fwd[j + 1] - back[j + 1]) > STEP_S and (fwd[j + 1] - back[j + 1] > 0) == (d > 0):
            j += 1
        at = i if d > 0 else j  # a rise shows first at the step; a fall shows last at the step
        size = fwd[at] - back[at]
        kind = "clock-set" if abs(size) > 1000.0 else "step"
        if abs(abs(size) - ZONE_S) < 2.0:
            kind = "host-zone"
        steps.append({"t": times[at], "size_s": round(size, 3), "hole_s": round(times[at] - times[at - 1], 1), "kind": kind})
        cuts.append(at)
        i = j + 1
    # THE HOST WROTE THE DEVICE CLOCK: a logged write ends the free run, whatever its size. A resync
    # of a few milliseconds is far under the transport noise, so no detector on the phase can see it.
    inside = [w for w in writes if times[0] + 30.0 < w <= times[-1]]
    out["clock_writes"] = len(inside)
    for w in inside:
        cuts.append(next(k for k in range(n) if times[k] >= w))
    cuts = sorted(set(cuts))
    cuts.append(n)
    # bins that sit in a backlog are transport, not clock: they leave the series as holes
    backlog = 0
    keep = [True] * n
    for a, b in zip(cuts, cuts[1:]):
        for i in range(a, b):
            env = min(low[max(a, i - ENV_BINS) : min(b, i + ENV_BINS + 1)])
            if low[i] - env > BACKLOG_S:
                keep[i] = False
                backlog += 1
    out["backlog"] = {"bins": backlog, "share": round(backlog / n, 4), "seconds": backlog * BIN_S}
    out["steps"] = steps
    segs = []
    for a, b in zip(cuts, cuts[1:]):
        idx_keep = [i for i in range(a, b) if keep[i]]
        if not idx_keep:
            continue
        t, m, lo = [times[i] for i in idx_keep], [med[i] for i in idx_keep], [low[i] for i in idx_keep]
        span = t[-1] - t[0] + BIN_S
        seg = {"start": t[0], "span_s": round(span, 1), "bins": len(t), "fill": round(len(t) * BIN_S / span, 4)}
        if span < MIN_SEG_S:
            seg.update(ok=False, reason="segment-shorter-than-one-hour")
            segs.append(seg)
            continue
        seg["ok"] = True
        seg["rate_ppm_median"] = robust_rate_ppm(t, m)
        seg["rate_ppm_min"] = robust_rate_ppm(t, lo)
        # hour by hour: the rate inside each whole hour of the segment
        hours = []
        h0 = t[0]
        while h0 + 3600.0 <= t[-1] + BIN_S:
            idx = [i for i in range(len(t)) if h0 <= t[i] < h0 + 3600.0]
            if len(idx) >= 180:  # at least half of the hour's bins
                r = robust_rate_ppm([t[i] for i in idx], [lo[i] for i in idx])
                if r is not None:
                    hours.append(round(r, 3))
            h0 += 3600.0
        seg["hourly_rate_ppm_min"] = hours
        # the phase left after the segment's own rate is taken out, as a peak-to-peak wander
        r = seg["rate_ppm_min"]
        if r is not None:
            res = [lo[i] - (r * 1e-6) * (t[i] - t[0]) for i in range(len(t))]
            seg["wander_p2p_ms"] = round((quantile(res, 0.99) - quantile(res, 0.01)) * 1e3, 3)
        seg["bin_spread_ms"] = round(median([m[i] - lo[i] for i in range(len(t))]) * 1e3, 3)
        seg["adev_median"] = curve_of(m, t)
        seg["adev_min"] = curve_of(lo, t)
        segs.append(seg)
    out["segments"] = segs
    out["ok"] = True
    return out


def host_clock_day(folder):
    """What the box said about its own clock that day (`Tepna_*_CLOCK.csv`)."""
    refs = {}
    disp = []
    skew = []
    rows = 0
    for name in sorted(os.listdir(folder)):
        if not (name.startswith("Tepna_") and name.endswith("_CLOCK.csv")):
            continue
        with open(os.path.join(folder, name), encoding="utf-8", errors="replace") as fh:
            head = fh.readline().rstrip("\n").split(";")
            col = {h: i for i, h in enumerate(head)}
            for line in fh:
                p = line.rstrip("\n").split(";")
                if len(p) < len(head):
                    continue
                rows += 1
                key = "stratum %s / %s" % (p[col["stratum"]] or "?", source_label(p[col["reference"]] or "?")) if "stratum" in col and "reference" in col else "?"
                refs[key] = refs.get(key, 0) + 1
                for name_, bag in (("root_dispersion_ms", disp), ("chrony_skew_ppm", skew)):
                    if name_ in col and p[col[name_]] != "":
                        try:
                            bag.append(abs(float(p[col[name_]])))
                        except ValueError:
                            pass
    return {
        "rows": rows,
        "references": refs,
        "root_dispersion_ms_median": median(disp),
        "abs_skew_ppm_median": median(skew),
        "abs_skew_ppm_p95": quantile(skew, 0.95),
    }


def ring_rtc(root, days):
    """Runs of ring RTC reads between two host pushes. One rate per run of four hours or more."""
    events = []
    for day in days:
        folder = os.path.join(root, day)
        for name in sorted(os.listdir(folder)):
            if not name.endswith("_RTCLOG.csv"):
                continue
            with open(os.path.join(folder, name), encoding="utf-8", errors="replace") as fh:
                fh.readline()
                for line in fh:
                    p = line.rstrip("\n").split(";")
                    if len(p) < 3 or p[1] not in ("push", "read"):
                        continue
                    t = host_seconds(p[0])
                    if t is None:
                        continue
                    off = None
                    if p[1] == "read":
                        try:
                            off = float(p[2])
                        except ValueError:
                            continue  # a read with no offset measured nothing
                    events.append((t, p[1], off))
    events.sort(key=lambda e: e[0])
    runs = []
    cur = []
    counts = {"push": 0, "read": 0}

    def close():
        if len(cur) >= 2:
            span = cur[-1][0] - cur[0][0]
            if span >= 4 * 3600.0:
                # ring minus host: a positive slope is a ring that runs FAST
                ppm = (cur[-1][1] - cur[0][1]) / span * 1e6
                runs.append(
                    {
                        "start": cur[0][0],
                        "span_h": round(span / 3600.0, 2),
                        "reads": len(cur),
                        "ring_fast_ppm": round(ppm, 2),
                        "quantum_ppm": round(0.1 / span * 1e6, 2),
                    }
                )

    for t, kind, off in events:
        counts[kind] += 1
        if kind == "push":
            close()
            cur = []
        elif cur and abs(off - cur[-1][1]) > 1000.0:  # a zone change of the host, not the ring
            close()
            cur = [(t, off)]
        else:
            cur.append((t, off))
    close()
    return {"events": counts, "runs": runs}


def device_field(path):
    """The `device` column of a sidecar's first data row, upper case, or "" when the file has none."""
    with open(path, encoding="utf-8", errors="replace") as fh:
        fh.readline()
        p = fh.readline().rstrip("\n").split(";")
    return p[1].upper() if len(p) > 1 else ""


def address_of(field, addresses):
    """The logged address whose last three bytes the sidecar's device serial carries, or None."""
    for a in addresses:
        tail = a.replace(":", "").upper()[-6:]
        if len(tail) == 6 and tail in field:
            return a
    return None


def source_label(ref):
    """A time source by kind. A network address names a host, so it never leaves this tool."""
    try:
        return "LAN server" if ipaddress.ip_address(ref).is_private else "internet server"
    except ValueError:
        return ref  # a reference id such as PPS, not an address


def clock_writes(root, days):
    """`{address: [host seconds]}` of every logged write of a device clock, and the days that hold a log."""
    by_addr = {}
    logged = set()
    for day in days:
        path = os.path.join(root, day, "CLOCKSYNC.csv")
        if not os.path.exists(path):
            continue
        logged.add(day)
        with open(path, encoding="utf-8", errors="replace") as fh:
            fh.readline()
            for line in fh:
                p = line.rstrip("\n").split(";")
                if len(p) >= 4 and p[3] in CLOCK_WRITES:
                    t = host_seconds(p[0])
                    if t is not None:
                        by_addr.setdefault(p[2], []).append(t)
    return {a: sorted(v) for a, v in by_addr.items()}, logged


def clocksync(root, days, family):
    out = {}
    for day in days:
        path = os.path.join(root, day, "CLOCKSYNC.csv")
        if not os.path.exists(path):
            continue
        period = "before" if day < GPS_INSTALL else "after"
        with open(path, encoding="utf-8", errors="replace") as fh:
            fh.readline()
            for line in fh:
                p = line.rstrip("\n").split(";")
                if len(p) < 4:
                    continue
                key = "%s | %s | %s" % (family.get(p[2], "a device with no sidecar"), p[3], period)
                out[key] = out.get(key, 0) + 1
    return out


def main(argv):
    root, out_path = argv[1], argv[2]
    days = sorted(d for d in os.listdir(root) if re.fullmatch(r"\d{4}-\d\d-\d\d", d))
    if "--days" in argv:
        lo, hi = argv[argv.index("--days") + 1].split("..")
        days = [d for d in days if lo <= d <= hi]
    try:
        commit = subprocess.run(["git", "-C", HERE, "rev-parse", "HEAD"], capture_output=True, text=True, check=True).stdout.strip()
    except (OSError, subprocess.CalledProcessError):
        commit = None
    result = {
        "schema": "tepna.device-clock-stability/1",
        "tool": "experiments/known-clock/device_clock_stability.py",
        "commit": commit,
        "root": root,
        "days": {"first": days[0] if days else None, "last": days[-1] if days else None, "n": len(days)},
        "gps_install": GPS_INSTALL,
        "params": {"bin_s": BIN_S, "step_s": STEP_S, "stall_s": STALL_S, "min_segment_s": MIN_SEG_S, "envelope_bins": ENV_BINS, "backlog_s": BACKLOG_S, "frozen_share": FROZEN_SHARE, "tdev_tau_s": TDEV_TAU},
        "fragments": [],
        "host": {},
    }
    writes, logged = clock_writes(root, days)
    family = {}
    result["sync_log_days"] = {"n": len(logged), "first": min(logged) if logged else None}
    for day in days:
        folder = os.path.join(root, day)
        result["host"][day] = host_clock_day(folder)
        for name in sorted(os.listdir(folder)):
            if not name.endswith("_PMDARRIVAL.csv"):
                continue
            for device, (prefix, meas, written) in STREAMS.items():
                if name.startswith(prefix):
                    path = os.path.join(folder, name)
                    addr = address_of(device_field(path), writes) if written else None
                    if addr is not None:
                        family[addr] = device
                    rec = analyse_fragment(path, meas, writes.get(addr, ()))
                    # Without the day's log a write cannot be seen, so the free run is unproven.
                    rec["sync_log"] = day in logged if written else True
                    rec.update(day=day, device=device, file=name, period="before" if day < GPS_INSTALL else "after")
                    result["fragments"].append(rec)
        print(day, len(result["fragments"]), flush=True)
    result["ring_rtc"] = ring_rtc(root, days)
    result["clocksync"] = clocksync(root, days, family)
    with open(out_path, "w", encoding="utf-8") as fh:
        json.dump(result, fh, indent=1, sort_keys=True)
        fh.write("\n")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
