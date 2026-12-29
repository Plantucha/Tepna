# tepna-capture — settings_schema.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# ALLOWLIST for anything the monitor is permitted to change in config.yaml.
#
# Deliberately narrow. The UI can adjust capture behaviour, but it must NEVER be able to write an
# arbitrary key or an out-of-range value into the daemon's config: a bad `adapter`, `web.host` or `root`
# would lock the box out of its own radio, its own web surface, or its own storage, with no way back
# except editing the file by hand on a headless Pi. Those keys are absent from this table ON PURPOSE.
#
# Each entry: (type, min, max, needs_restart, DEFAULT, help). The default is the SINGLE SOURCE
# OF TRUTH — it is the same value the daemon falls back to, so the UI can never advertise a
# default that differs from what actually happens when the key is absent from config.yaml. `needs_restart` drives the UI's "reconnect needed"
# hint — stream changes only take effect when the device's PMD session is re-negotiated.
#
# EVERY KEY HERE NEEDS A RESTART TODAY. `adapter_watchdog`, the link log task and `clock_watchdog` each
# read their keys one time, before their loop, and `clock_watchdog` does not start at all when
# `time.auto_sync_devices` is false at the start. The ten keys of those tasks said `False`, so the page
# showed "saved" and no restart button while the daemon continued with the old value. Set a key to
# `False` only together with a reader that looks at the live value in each loop.
from __future__ import annotations

from typing import Any

SETTINGS: dict[str, tuple] = {
    # link health / RSSI
    "link.log_enabled": (
        bool,
        None,
        None,
        True,
        True,
        "Write the LINK provenance sidecar (connection/RSSI/battery per night)",
    ),
    "link.rssi_enabled": (bool, None, None, True, True, "Poll connection RSSI (needs the privileged helper)"),
    "link.rssi_interval_sec": (float, 5, 600, True, 25, "How often to read RSSI while it is working"),
    "link.rssi_retry_sec": (float, 60, 3600, True, 600, "Slow re-probe when RSSI is unavailable"),
    # device clocks
    "time.auto_sync_devices": (bool, None, None, True, True, "Set device clocks from the host on connect"),
    "time.drift_check_sec": (float, 60, 3600, True, 300, "How often to check for a device-clock jump"),
    "time.resync_jump_sec": (float, 5, 600, True, 30, "Skew change that triggers a re-sync"),
    # BLE adapter watchdog
    # The heap probe (#2999). Advertised so the window can be set without editing code, and so its
    # defaults are compared against capture.py by the source scan — the check this section lost when it
    # had to drop its literal to get past the leaf-keyed version of that scan.
    "heap_probe.enabled": (
        bool,
        None,
        None,
        True,
        False,
        "Trace what accumulates on the heap during a night (owner-armed; costs allocation time)",
    ),
    "heap_probe.start_after_min": (
        float,
        0,
        240,
        True,
        30,
        "Minutes to wait AFTER capture starts before tracing — not after boot",
    ),
    "heap_probe.interval_min": (float, 1, 240, True, 60, "Minutes between heap snapshots"),
    "heap_probe.snapshots": (int, 1, 12, True, 2, "How many snapshots to take before stopping"),
    "heap_probe.top": (int, 1, 50, True, 15, "How many growth rows to record per snapshot"),
    # Daemon-RSS part A. `log_sec` sets the JOURNAL cadence only — the status file carries the block on
    # every tick regardless, because the file answers "what is it now" and the journal answers "how did
    # it get there". 0 keeps the block and writes no line.
    "mem.log_sec": (
        float,
        0,
        3600,
        True,
        60,
        "Seconds between memory lines in the journal (RSS, glibc arenas, gc counters); 0 logs none",
    ),
    "watchdog.enabled": (bool, None, None, True, True, "Auto-recover a wedged BLE controller"),
    "watchdog.interval_sec": (float, 15, 600, True, 60, "Watchdog check interval"),
    "watchdog.grace_checks": (int, 1, 10, True, 2, "Consecutive wedged checks before a power-cycle"),
    "watchdog.max_adapter_cycles": (int, 1, 10, True, 3, "Hard cap on controller power-cycles"),
    # O2Ring
    "o2ring.ppg_fs": (
        float,
        100,
        200,
        True,
        125.000,
        "O2Ring pleth ADC sample rate (crystal 125.000; the observed ~125.7 row rate is marker-inflated, see capture.O2PPG_FS_DEFAULT)",
    ),
    "power.drop_not_worn_sec": (
        float,
        0,
        3600,
        True,
        180.0,
        "Drop a not-worn strap after this many seconds to save its battery (0 = never)",
    ),
    "power.not_worn_recheck_sec": (
        float,
        30,
        1800,
        True,
        90.0,
        "How often to reconnect and check whether a dropped strap is back on",
    ),
    "power.reconnect_backoff_cap_sec": (
        float,
        60,
        900,
        True,
        180.0,
        "Ceiling of the reconnect backoff for an absent device (each attempt is a 30 s scan; 180 ≈ 17 attempts/hour)",
    ),
    "o2ring.rtc_resync_sec": (
        float,
        60,
        604800,
        True,
        21600.0,
        "O2Ring RTC drift-backstop interval (s); the RTC is otherwise synced only on first contact + each new recording session",
    ),
}


class SettingsError(ValueError):
    pass


def coerce(key: str, value):
    """Validate one setting → the coerced value. Raises SettingsError on anything not allowlisted or
    out of range, so a malformed request can never reach config.yaml."""
    if key not in SETTINGS:
        raise SettingsError(f"{key} is not a settable key")
    typ, lo, hi, _restart, _dflt, _help = SETTINGS[key]
    if typ is bool:
        if isinstance(value, bool):
            return value
        if isinstance(value, str) and value.lower() in ("true", "false"):
            return value.lower() == "true"
        raise SettingsError(f"{key} expects a boolean")
    # `int(2.9)` is 2 and `float(True)` is 1.0, so the cast below stored a value that nobody sent.
    if isinstance(value, bool):
        raise SettingsError(f"{key} expects {typ.__name__}, not a boolean")
    if typ is int and isinstance(value, float) and not value.is_integer():
        raise SettingsError(f"{key} expects int, a whole number (got {value})")
    try:
        v = typ(value)
    except (TypeError, ValueError, OverflowError):  # int(inf) overflows, and a JSON body can carry Infinity
        raise SettingsError(f"{key} expects {typ.__name__}") from None
    if v != v:  # NaN — an empty UI field used to arrive here as float('nan')
        raise SettingsError(f"{key} got an empty/invalid number")
    if (lo is not None and v < lo) or (hi is not None and v > hi):
        raise SettingsError(f"{key} must be between {lo} and {hi} (got {v})")
    return v


def get_nested(cfg: dict, key: str):
    # `cur: Any` because the walk descends through arbitrary config: inferred from `cfg` it is a
    # `dict`, and `cur.get(part)` then assigns `Any | None` to it. The loop's own `isinstance` check
    # is the real guard and it stays.
    cur: Any = cfg
    for part in key.split("."):
        if not isinstance(cur, dict):
            return None
        cur = cur.get(part)
    return cur


def set_nested(cfg: dict, key: str, value) -> None:
    parts = key.split(".")
    cur = cfg
    for p in parts[:-1]:
        nxt = cur.get(p)
        if not isinstance(nxt, dict):
            nxt = {}
            cur[p] = nxt
        cur = nxt
    cur[parts[-1]] = value


def describe(cfg: dict) -> list[dict]:
    """Current value + bounds for every allowlisted setting, for the UI to render. Defaults come from
    SETTINGS itself (each entry's `dflt`), not a caller-supplied map."""
    out = []
    for key, (typ, lo, hi, restart, dflt, help_) in SETTINGS.items():
        cur = get_nested(cfg, key)
        out.append(
            {
                "key": key,
                "value": cur if cur is not None else dflt,
                "default": dflt,
                "is_default": cur is None or cur == dflt,
                "type": typ.__name__,
                "min": lo,
                "max": hi,
                "needs_restart": restart,
                "help": help_,
            }
        )
    return out
