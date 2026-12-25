# tepna-capture — gps_zone.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
"""gps-zone — the box takes the zone of the place its GPS receiver reads (VIGIL-ZONE-TRAVELS, TZ-3).

The owner ruled on 2026-12-04 that vigil records in the local zone of wherever it is. Before this
helper an operator had to set the zone by hand on the monitor page after a trip, and every night before
that step recorded in the old zone.

One pass:

  1. Read one fix from gpsd (`?WATCH` JSON on 127.0.0.1:2947). A fix of mode 2 or 3 counts.
  2. Look the zone up in the timezone-boundary polygons that the pinned `timezonefinder` package
     holds (`requirements-gps-zone.txt`). The package carries its data in the wheel, so a lookup needs
     no network. A fix at sea matches only an `Etc/` ocean zone, and the pass refuses (`no-land-zone`).
     When the package is absent the pass refuses (`no-boundary-table`) and changes nothing.
  3. Refuse a zone that the box's own tzdata does not know (`zone-not-in-tzdata`): `timedatectl` would
     reject it.
  4. Keep a zone with the same rules. Two zones are the same here when their UTC offsets agree at
     12:00 UTC on each day of this year. A box near a zone seam keeps its zone name when the sibling
     zone keeps the same clock.
  5. Set the zone only while no sample file is open (`live_loss.open_files` in `/api/state` is 0). An
     absent count is no zero: the pass refuses with `open-files-unknown`. The set goes through the
     `/api/clock/tz` door, because only that handler re-anchors the capture clock (§A1).

Without `--apply` the pass prints its plan and changes nothing. Each pass prints ONE JSON line.

Usage:
    .venv/bin/python gps_zone.py              # plan only
    .venv/bin/python gps_zone.py --apply      # set the zone when the plan says `set`
"""

from __future__ import annotations

import argparse
import json
import os
import socket
import time
import urllib.request
from datetime import datetime, timedelta, timezone, tzinfo
from typing import Any, Callable
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

BASE = "http://127.0.0.1:8760"
GPSD = ("127.0.0.1", 2947)

Lookup = Callable[[float, float], str | None]


def boundary_lookup() -> Lookup | None:
    """The polygon lookup (lat, lon) -> zone name, or None when `timezonefinder` is not installed."""
    try:
        from timezonefinder import TimezoneFinder
    except ImportError:
        return None
    tf = TimezoneFinder()
    return lambda lat, lon: tf.timezone_at_land(lng=lon, lat=lat)


def offsets(zone: str, year: int, tzget: Callable[[str], tzinfo] = ZoneInfo) -> tuple[int, ...] | None:
    """The zone's UTC offset in minutes at 12:00 UTC on each day of `year`.

    EACH DAY, because two zones can agree in January and in July and change their clocks on different
    dates: Cairo and Athens differ by an hour on 31 days of 2030 (board #19024).

    None for an unknown zone. `tzget` maps a zone name to its rules; the tests plant it."""
    try:
        tz = tzget(zone)
    except (ZoneInfoNotFoundError, ValueError):
        return None
    got = []
    noon = datetime(year, 1, 1, 12, tzinfo=timezone.utc)
    for day in range((noon.replace(year=year + 1) - noon).days):
        off = (noon + timedelta(days=day)).astimezone(tz).utcoffset()
        assert off is not None  # a ZoneInfo always answers for an aware instant
        got.append(int(off.total_seconds() // 60))
    return tuple(got)


def same_rules(a: str, b: str, year: int) -> bool:
    """Do the two zones show the same clock on each day of the year? An unknown zone matches nothing."""
    oa, ob = offsets(a, year), offsets(b, year)
    return oa is not None and oa == ob


def pick(lat: float, lon: float, lookup: Lookup | None, current: str | None, year: int) -> dict[str, Any]:
    """The zone decision for one fix. `action` is `set`, `keep` or `refuse`; `reason` names why."""
    out: dict[str, Any] = {"current": current, "zone": None}
    if not (-90.0 <= lat <= 90.0 and -180.0 <= lon <= 180.0):
        return {**out, "action": "refuse", "reason": "bad-fix"}
    if lookup is None:
        return {**out, "action": "refuse", "reason": "no-boundary-table"}
    zone = lookup(lat, lon)
    if zone is None:
        return {**out, "action": "refuse", "reason": "no-land-zone"}
    out["zone"] = zone
    if offsets(zone, year) is None:
        return {**out, "action": "refuse", "reason": "zone-not-in-tzdata"}
    if current is not None and same_rules(current, zone, year):
        return {**out, "zone": current, "found": zone, "action": "keep", "reason": "same-rules"}
    return {**out, "action": "set", "reason": "zone-differs"}


def open_files(state: dict[str, Any]) -> int | None:
    """The daemon's count of open sample files. None when the state does not carry one."""
    ll = state.get("live_loss")
    n = ll.get("open_files") if isinstance(ll, dict) else None
    return n if isinstance(n, int) and not isinstance(n, bool) else None


def read_fix(
    addr: tuple[str, int] = GPSD,
    timeout: float = 10.0,
    connect: Callable[..., Any] = socket.create_connection,
    clock: Callable[[], float] = time.monotonic,
) -> dict[str, float] | None:
    """The first gpsd TPV report with mode 2 or 3 and a position, or None by the deadline."""
    deadline = clock() + timeout
    with connect(addr, timeout=timeout) as sock:
        sock.sendall(b'?WATCH={"enable":true,"json":true};\n')
        buf = b""
        while clock() < deadline:
            chunk = sock.recv(4096)
            if not chunk:
                return None
            buf += chunk
            *lines, buf = buf.split(b"\n")
            for raw in lines:
                try:
                    msg = json.loads(raw)
                except ValueError:  # a partial or non-JSON line from gpsd carries no fix; read the next one
                    continue
                if (
                    isinstance(msg, dict)
                    and msg.get("class") == "TPV"
                    and msg.get("mode") in (2, 3)
                    and isinstance(msg.get("lat"), (int, float))
                    and isinstance(msg.get("lon"), (int, float))
                ):
                    return {"lat": float(msg["lat"]), "lon": float(msg["lon"]), "mode": msg["mode"]}
    return None


def get_json(url: str, opener: Callable[..., Any] = urllib.request.urlopen, timeout: float = 8.0) -> Any:
    with opener(url, timeout=timeout) as resp:
        return json.loads(resp.read().decode())


def door_headers(token: str | None) -> dict[str, str]:
    """The headers of a tz POST. The token header goes only when the box sets one."""
    headers = {"Content-Type": "application/json"}
    if token:
        headers["X-Tepna-Token"] = token
    return headers


def post_tz(
    base: str,
    zone: str,
    token: str | None,
    opener: Callable[..., Any] = urllib.request.urlopen,
    timeout: float = 30.0,
) -> Any:
    """POST the zone to the `/api/clock/tz` door. A Request that carries data is a POST."""
    req = urllib.request.Request(
        base.rstrip("/") + "/api/clock/tz",
        data=json.dumps({"timezone": zone}).encode(),
        headers=door_headers(token),
    )
    with opener(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode())


def web_token(path: str) -> str | None:
    """`web.token` from the capture config, or None when the file or the key is absent.

    A config that is no YAML is a ValueError, the error that `main` answers. Its text names the line and never
    quotes it: the parser's own message prints the line, and that line can hold the token."""
    import yaml

    try:
        with open(path, "rb") as f:  # yaml reads the bytes and finds their encoding itself
            cfg = yaml.safe_load(f) or {}
    except FileNotFoundError:
        return None
    except yaml.YAMLError as exc:
        mark = getattr(exc, "problem_mark", None)
        where = "" if mark is None else f" at line {mark.line + 1}"
        raise ValueError(f"the config is not readable as YAML{where}") from None
    web = cfg.get("web") if isinstance(cfg, dict) else None
    tok = web.get("token") if isinstance(web, dict) else None
    return str(tok) if tok else None


def run(
    fix: dict[str, float] | None,
    state: dict[str, Any],
    current: str | None,
    lookup: Lookup | None,
    year: int,
) -> dict[str, Any]:
    """The plan for one pass. PURE apart from tzdata reads. A `set` waits while a file is open."""
    if fix is None:
        return {"action": "refuse", "reason": "no-fix", "current": current, "zone": None}
    plan = pick(fix["lat"], fix["lon"], lookup, current, year)
    if plan["action"] != "set":
        return plan
    n = open_files(state)
    if n is None:
        return {**plan, "action": "refuse", "reason": "open-files-unknown"}
    if n > 0:
        return {**plan, "action": "refuse", "reason": "file-open", "open_files": n}
    return plan


def main(
    argv: list[str] | None = None,
    *,
    fix_reader: Callable[[], dict[str, float] | None] = read_fix,
    fetch: Callable[[str], Any] = get_json,
    poster: Callable[..., Any] = post_tz,
    lookup_factory: Callable[[], Lookup | None] = boundary_lookup,
    today: Callable[[], datetime] = lambda: datetime.now(timezone.utc),
) -> int:
    ap = argparse.ArgumentParser(description="Set the box's zone from a GPS fix (VIGIL-ZONE-TRAVELS TZ-3).")
    ap.add_argument("--apply", action="store_true", help="set the zone when the plan says set")
    ap.add_argument("--base", default=BASE, help="the capture daemon's web root")
    ap.add_argument("--config", default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "config.yaml"))
    args = ap.parse_args(argv)
    base = args.base.rstrip("/")

    try:
        clock = fetch(base + "/api/clock")
        fix = fix_reader()
        lookup = lookup_factory() if fix is not None else None
        # LAST, because it is the interlock. The fix can take 10 s, and a file that opened in that time
        # must stop the set.
        state = fetch(base + "/api/state")
    except (OSError, ValueError) as exc:  # URLError and socket errors are OSError; bad JSON is ValueError
        print(json.dumps({"action": "refuse", "reason": "read-error", "detail": str(exc)}))
        return 1
    current = clock.get("timezone") if isinstance(clock, dict) else None
    plan = run(fix, state if isinstance(state, dict) else {}, current, lookup, today().year)
    plan["applied"] = False
    if plan["action"] == "set" and args.apply:
        try:
            r = poster(base, plan["zone"], web_token(args.config))
        except (OSError, ValueError) as exc:
            print(json.dumps({**plan, "detail": f"set failed: {exc}"}))
            return 1
        plan["applied"] = bool(isinstance(r, dict) and r.get("ok"))
        if not plan["applied"]:
            print(json.dumps({**plan, "detail": f"the door refused: {r}"}))
            return 1
    print(json.dumps(plan))
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
