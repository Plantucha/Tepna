# tepna-capture — metrics_text.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""The daemon's state as Prometheus text exposition (format 0.0.4), for `GET /metrics`.

A projection of the `/api/state` payload and nothing else: the renderer reads the same dict the
monitor reads, so a scraper and the monitor can never disagree about what the daemon published.

∅ ABSENCE IS NULL. Prometheus has no null, so an absent value is an ABSENT SAMPLE — the series is
not written for that scrape, which a query reads as "no data". It is never a 0: a 0 battery or a 0
row loss is a measurement, and a scrape that wrote one for a device that reported nothing would
draw a flat line of fabricated readings. A bool is a measured fact and renders as 1 or 0.
"""

import math

CONTENT_TYPE = "text/plain; version=0.0.4; charset=utf-8"

# name → (type, help). One table, so the HELP/TYPE lines and the samples cannot drift apart.
FAMILIES = {
    "tepna_heartbeat_ms": ("gauge", "Host clock at the last status round, floating wall-clock ms."),
    "tepna_adapter_present": ("gauge", "1 when the configured Bluetooth adapter is present."),
    "tepna_device_connected": ("gauge", "1 when the device has a live link."),
    "tepna_device_battery_percent": ("gauge", "Battery level the device last reported, percent."),
    "tepna_device_rows_lost": ("gauge", "Rows the writer lost on the current link."),
    "tepna_device_fsync_max_ms": ("gauge", "Slowest disk barrier for this device, ms. It runs off the event loop."),
    "tepna_device_fsync_failures": ("gauge", "Disk barriers that failed on the current link."),
    "tepna_device_retry_attempt": ("gauge", "Reconnect attempt number while the runner waits."),
    "tepna_device_retry_wait_seconds": ("gauge", "Length of the current reconnect wait, seconds."),
    "tepna_stream_active": ("gauge", "1 when the stream is carrying samples."),
    "tepna_stream_nominal_hz": ("gauge", "Nominal sample rate of the stream, Hz."),
    "tepna_stream_effective_hz": ("gauge", "Measured sample rate of the stream, Hz."),
    "tepna_loop_lag_last_ms": ("gauge", "Event-loop lag at the last tick, ms."),
    "tepna_loop_lag_max_ms": ("gauge", "Largest event-loop lag since the daemon started, ms."),
    "tepna_loop_stalls": ("gauge", "Event-loop stalls since the daemon started."),
    "tepna_loop_ticks": ("gauge", "Event-loop ticks since the daemon started."),
    "tepna_storage_free_gigabytes": ("gauge", "Free space on the captures volume, GiB (1024^3 bytes)."),
    "tepna_storage_total_gigabytes": ("gauge", "Size of the captures volume, GiB (1024^3 bytes)."),
    "tepna_storage_low": ("gauge", "1 when free space is below the retention floor."),
    "tepna_host_clock_synchronized": ("gauge", "1 when the host clock reports synchronised."),
    "tepna_host_clock_stratum": ("gauge", "NTP stratum of the host clock."),
    "tepna_host_clock_root_dispersion_ms": ("gauge", "Root dispersion of the host clock, ms."),
    "tepna_host_clock_skew_ppm": ("gauge", "Frequency skew chrony reports for the host clock, ppm."),
    "tepna_live_loss_findings": ("gauge", "Open live-loss findings."),
    "tepna_live_loss_open_files": ("gauge", "Capture files the live-loss watch holds open."),
}


def _num(v):
    """A finite number, a bool as 1/0, or None for everything else (absent, a string, a NaN)."""
    if isinstance(v, bool):
        return 1 if v else 0
    if isinstance(v, int):
        return v
    if isinstance(v, float) and math.isfinite(v):
        return v
    return None


def _label(v) -> str:
    s = "" if v is None else str(v)
    return s.replace("\\", "\\\\").replace('"', '\\"').replace("\n", "\\n")


def _obj(v) -> dict:
    return v if isinstance(v, dict) else {}


def samples(state: dict) -> list:
    """(name, labels, value) for every value the state carries. A None value is never returned."""
    out = []

    def put(metric, value, labels=None):
        v = _num(value)
        if v is not None:
            out.append((metric, dict(labels or {}), v))

    put("tepna_heartbeat_ms", state.get("heartbeat_ms"))
    put("tepna_adapter_present", state.get("adapter_present"))
    for d in state.get("devices") or []:
        d = _obj(d)
        who = {"name": d.get("name"), "model": d.get("model")}
        put("tepna_device_connected", d.get("connected"), who)
        put("tepna_device_battery_percent", d.get("battery"), who)
        put("tepna_device_rows_lost", d.get("rows_lost"), who)
        put("tepna_device_fsync_max_ms", d.get("fsync_max_ms"), who)
        put("tepna_device_fsync_failures", d.get("fsync_failures"), who)
        retry = _obj(d.get("retry"))
        put("tepna_device_retry_attempt", retry.get("attempt"), who)
        put("tepna_device_retry_wait_seconds", retry.get("wait_s"), who)
    for s in state.get("streams") or []:
        s = _obj(s)
        key = {"stream": s.get("key")}
        put("tepna_stream_active", s.get("active"), key)
        put("tepna_stream_nominal_hz", s.get("fs"), key)
        put("tepna_stream_effective_hz", s.get("effFs"), key)
    loop = _obj(state.get("loop"))
    put("tepna_loop_lag_last_ms", loop.get("lag_last_ms"))
    put("tepna_loop_lag_max_ms", loop.get("lag_max_ms"))
    put("tepna_loop_stalls", loop.get("stalls"))
    put("tepna_loop_ticks", loop.get("ticks"))
    storage = _obj(state.get("storage"))
    put("tepna_storage_free_gigabytes", storage.get("free_gb"))
    put("tepna_storage_total_gigabytes", storage.get("total_gb"))
    put("tepna_storage_low", storage.get("low"))
    clock = _obj(state.get("host_clock"))
    put("tepna_host_clock_synchronized", clock.get("synchronized"))
    put("tepna_host_clock_stratum", clock.get("stratum"))
    put("tepna_host_clock_root_dispersion_ms", clock.get("root_dispersion_ms"))
    put("tepna_host_clock_skew_ppm", clock.get("chrony_skew_ppm"))
    loss = _obj(state.get("live_loss"))
    findings = loss.get("findings")
    put("tepna_live_loss_findings", len(findings) if isinstance(findings, list) else None)
    put("tepna_live_loss_open_files", loss.get("open_files"))
    return out


def _dirty(v) -> str:
    """The build's dirty flag as a label: a bool is a fact, anything else is unknown (§∅)."""
    if v is True:
        return "true"
    if v is False:
        return "false"
    return "unknown"


def render(state: dict, build: dict | None = None) -> str:
    """The exposition text. A family with no sample this scrape writes no HELP or TYPE line either."""
    b = _obj(build)
    lines: list[str] = []
    if b.get("git") is not None:
        lines = [
            "# HELP tepna_build_info Code the daemon is running; the value is always 1.",
            "# TYPE tepna_build_info gauge",
            f'tepna_build_info{{git="{_label(b.get("git"))}",dirty="{_dirty(b.get("dirty"))}"}} 1',
        ]
    by_name: dict[str, list] = {}
    for name, labels, v in samples(state):
        by_name.setdefault(name, []).append((labels, v))
    for name, (kind, text) in FAMILIES.items():
        rows = by_name.get(name)
        if not rows:
            continue
        lines += [f"# HELP {name} {text}", f"# TYPE {name} {kind}"]
        for labels, v in rows:
            lab = ",".join(f'{k}="{_label(x)}"' for k, x in labels.items())
            lines.append(f"{name}{{{lab}}} {v}" if lab else f"{name} {v}")
    return "\n".join(lines) + "\n"
