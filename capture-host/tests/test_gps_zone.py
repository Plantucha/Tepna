# tepna-capture — tests/test_gps_zone.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""VIGIL-ZONE-TRAVELS TZ-3: the box takes the zone of the place its GPS fix reads, only while no sample
file is open, and only through the `/api/clock/tz` door.

The boundary lookup is planted. A small table of boxes stands in for the polygons: the decision logic
is what these tests own, and the polygon data belongs to the pinned package."""

import io
import itertools
import json
import os
import sys
import time
import types
from datetime import datetime, timedelta, timezone, tzinfo

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import gps_zone as gz  # noqa: E402

YEAR = 2026
# (lat_min, lat_max, lon_min, lon_max) -> zone. A planted stand-in for the boundary polygons.
BOXES = {
    (30.0, 46.0, 129.0, 146.0): "Asia/Tokyo",
    (48.5, 51.1, 12.0, 18.9): "Europe/Prague",
    (36.0, 43.8, -9.5, -7.05): "Europe/Lisbon",
    (36.0, 43.8, -7.05, 3.3): "Europe/Madrid",
    (38.0, 42.0, -84.0, -71.0): "America/New_York",
    (41.7, 46.0, -90.0, -82.4): "America/Detroit",
}
TOKYO = {"lat": 35.68, "lon": 139.69, "mode": 3}
SAPPORO = {"lat": 43.06, "lon": 141.35, "mode": 3}
PRAGUE = {"lat": 50.08, "lon": 14.43, "mode": 3}
BADAJOZ = {"lat": 38.88, "lon": -6.97, "mode": 2}
ELVAS = {"lat": 38.88, "lon": -7.16, "mode": 3}
AT_SEA = {"lat": 30.0, "lon": -40.0, "mode": 3}


def lookup(lat, lon):
    for (a, b, c, d), zone in BOXES.items():
        if a <= lat <= b and c <= lon <= d:
            return zone
    return None


def idle(n=0):
    return {"live_loss": {"open_files": n}}


# ── the decision ──────────────────────────────────────────────────────────────────────────────────
def test_a_fix_in_japan_sets_tokyo():
    plan = gz.run(TOKYO, idle(), "America/New_York", lookup, YEAR)
    assert (plan["action"], plan["reason"], plan["zone"]) == ("set", "zone-differs", "Asia/Tokyo")
    # Hokkaido is the case a nearest-reference-point table got wrong: it named Asia/Sakhalin.
    assert gz.run(SAPPORO, idle(), "America/New_York", lookup, YEAR)["zone"] == "Asia/Tokyo"


def test_a_fix_in_europe_sets_the_zone_the_polygon_holds():
    plan = gz.run(PRAGUE, idle(), "Asia/Tokyo", lookup, YEAR)
    assert (plan["action"], plan["zone"]) == ("set", "Europe/Prague")
    # Each side of a seam takes its own polygon's zone, an hour apart.
    assert gz.run(BADAJOZ, idle(), None, lookup, YEAR)["zone"] == "Europe/Madrid"
    assert gz.run(ELVAS, idle(), None, lookup, YEAR)["zone"] == "Europe/Lisbon"


def test_the_zone_the_box_holds_is_kept():
    plan = gz.run(TOKYO, idle(), "Asia/Tokyo", lookup, YEAR)
    assert (plan["action"], plan["reason"], plan["zone"]) == ("keep", "same-rules", "Asia/Tokyo")


def test_a_sibling_zone_with_the_same_clock_keeps_the_zone_name():
    """Detroit and New York keep one clock all year. The box keeps its name and reports the find."""
    fix = {"lat": 42.33, "lon": -83.05, "mode": 3}
    plan = gz.run(fix, idle(), "America/New_York", lookup, YEAR)
    assert plan["action"] == "keep" and plan["zone"] == "America/New_York" and plan["found"] == "America/Detroit"


def test_a_zone_with_another_summer_rule_is_not_the_same():
    assert gz.same_rules("Europe/Lisbon", "Europe/Madrid", YEAR) is False
    assert gz.same_rules("Asia/Tokyo", "Asia/Seoul", YEAR) is True
    # Phoenix keeps no summer time; Denver does. Their winter offset agrees and their summer one does not.
    assert gz.same_rules("America/Phoenix", "America/Denver", YEAR) is False
    assert gz.same_rules("Mars/Olympus", "Mars/Olympus", YEAR) is False


def test_two_zones_that_change_their_clocks_on_other_dates_are_not_the_same():
    """Board #19024. Cairo and Athens agree on 15 January and on 15 July, so two probes called them one."""
    assert gz.same_rules("Africa/Cairo", "Europe/Athens", 2030) is False
    assert gz.pick(30.04, 31.24, lambda *_: "Africa/Cairo", "Europe/Athens", 2030)["action"] == "set"


def spans(days):
    """[(value, days in a row)]. An assertion on this short list fails at once: on two 365-value tuples that
    differ on each day pytest works on its line diff for minutes, and a wrong value then reads as a hang."""
    return [(v, len(list(g))) for v, g in itertools.groupby(days)]


def test_offsets_read_each_day():
    prague = gz.offsets("Europe/Prague", YEAR)
    # the last Sunday of March to the last Sunday of October, day 88 to day 297 of 2026
    assert type(prague) is tuple and spans(prague) == [(60, 87), (120, 210), (60, 68)]
    assert set(gz.offsets("America/New_York", YEAR)) == {-300, -240}
    assert spans(gz.offsets("Asia/Kolkata", YEAR)) == [(330, 365)]
    assert gz.offsets("Mars/Olympus", YEAR) is None
    assert gz.offsets("../../etc/passwd", YEAR) is None


def test_a_fix_at_sea_changes_nothing():
    plan = gz.run(AT_SEA, idle(), "America/New_York", lookup, YEAR)
    assert (plan["action"], plan["reason"], plan["zone"]) == ("refuse", "no-land-zone", None)


def test_no_boundary_table_changes_nothing():
    plan = gz.run(TOKYO, idle(), "America/New_York", None, YEAR)
    assert (plan["action"], plan["reason"]) == ("refuse", "no-boundary-table")


def test_a_zone_the_box_tzdata_does_not_know_changes_nothing():
    plan = gz.run(TOKYO, idle(), "America/New_York", lambda la, lo: "Asia/Atlantis", YEAR)
    assert (plan["action"], plan["reason"], plan["zone"]) == ("refuse", "zone-not-in-tzdata", "Asia/Atlantis")


def test_a_fix_off_the_globe_is_refused_before_the_lookup():
    def never(la, lo):
        raise AssertionError("looked up a bad fix")

    for la, lo in ((90.5, 0.0), (-91.0, 0.0), (0.0, 180.5), (0.0, -181.0)):
        assert gz.pick(la, lo, never, None, YEAR)["reason"] == "bad-fix"
    assert gz.pick(90.0, 180.0, lambda a, b: "UTC", None, YEAR)["action"] == "set"
    assert gz.pick(-90.0, -180.0, lambda a, b: "UTC", None, YEAR)["action"] == "set"


def test_no_fix_changes_nothing():
    plan = gz.run(None, idle(), "America/New_York", lookup, YEAR)
    assert (plan["action"], plan["reason"], plan["zone"]) == ("refuse", "no-fix", None)


# ── only while no sample file is open ─────────────────────────────────────────────────────────────
def test_an_open_sample_file_holds_the_change():
    plan = gz.run(TOKYO, idle(2), "America/New_York", lookup, YEAR)
    assert (plan["action"], plan["reason"], plan["open_files"], plan["zone"]) == (
        "refuse",
        "file-open",
        2,
        "Asia/Tokyo",
    )


def test_an_absent_open_file_count_is_not_a_zero():
    for state in ({}, {"live_loss": None}, {"live_loss": {}}, {"live_loss": {"open_files": None}}):
        assert gz.run(TOKYO, state, "America/New_York", lookup, YEAR)["reason"] == "open-files-unknown"


def test_open_files_reads_only_an_integer():
    assert gz.open_files(idle(0)) == 0
    assert gz.open_files(idle(3)) == 3
    assert gz.open_files({"live_loss": {"open_files": True}}) is None
    assert gz.open_files({"live_loss": {"open_files": "0"}}) is None
    assert gz.open_files({"live_loss": [0]}) is None


def test_a_keep_needs_no_open_file_count():
    assert gz.run(TOKYO, {}, "Asia/Tokyo", lookup, YEAR)["action"] == "keep"


# ── the polygon lookup ────────────────────────────────────────────────────────────────────────────
def test_boundary_lookup_is_none_without_the_package(monkeypatch):
    monkeypatch.setitem(sys.modules, "timezonefinder", None)
    assert gz.boundary_lookup() is None


def test_boundary_lookup_calls_the_land_lookup_with_named_axes(monkeypatch):
    seen = []

    class TimezoneFinder:
        def timezone_at_land(self, *, lng, lat):
            seen.append((lat, lng))
            return "Asia/Tokyo"

    monkeypatch.setitem(sys.modules, "timezonefinder", types.SimpleNamespace(TimezoneFinder=TimezoneFinder))
    look = gz.boundary_lookup()
    assert look is not None and look(35.68, 139.69) == "Asia/Tokyo"
    assert seen == [(35.68, 139.69)]


# ── gpsd ──────────────────────────────────────────────────────────────────────────────────────────
class _Sock:
    def __init__(self, chunks):
        self.chunks, self.sent, self.asked = list(chunks), [], []

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def sendall(self, b):
        self.sent.append(b)

    def recv(self, n):
        self.asked.append(n)
        return self.chunks.pop(0) if self.chunks else b""


def _connect(sock, seen=None):
    def connect(addr, timeout=None):
        if seen is not None:
            seen.append((addr, timeout))
        return sock

    return connect


def _tpv(**kw):
    return json.dumps({"class": "TPV", **kw}).encode() + b"\n"


def test_read_fix_takes_the_first_tpv_with_a_position():
    sock = _Sock(
        [
            b'{"class":"VERSION"}\nnot json\n[1]\n',
            _tpv(mode=1, lat=1.0, lon=2.0),
            _tpv(mode=3, lat="x", lon=2.0) + _tpv(mode=3, lat=1.0, lon=None),
            _tpv(mode=2, lat=35)[:10],
            _tpv(mode=2, lat=35)[10:].replace(b"}", b',"lon":139.5}'),
        ]
    )
    seen = []
    fix = gz.read_fix(("h", 1), timeout=5.0, connect=_connect(sock, seen))
    assert fix == {"lat": 35.0, "lon": 139.5, "mode": 2}
    assert sock.sent == [b'?WATCH={"enable":true,"json":true};\n'] and seen == [(("h", 1), 5.0)]


def test_read_fix_is_none_when_gpsd_closes():
    assert gz.read_fix(connect=_connect(_Sock([_tpv(mode=1)]))) is None


def test_read_fix_is_none_at_the_deadline():
    ticks = iter([0.0, 0.0, 99.0])
    sock = _Sock([_tpv(mode=1)] * 5)
    assert gz.read_fix(timeout=10.0, connect=_connect(sock), clock=lambda: next(ticks)) is None
    assert len(sock.chunks) == 4


# ── the HTTP doors ────────────────────────────────────────────────────────────────────────────────
class _Resp(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


def test_get_json_reads_the_body():
    seen = []

    def opener(url, timeout=None):
        seen.append((url, timeout))
        return _Resp(b'{"a": 1}')

    assert gz.get_json("http://x/api/state", opener=opener) == {"a": 1}
    assert seen == [("http://x/api/state", 8.0)]


def test_post_tz_sends_the_zone_to_the_door_with_the_token():
    seen = []

    def opener(req, timeout=None):
        seen.append((req, timeout))
        return _Resp(b'{"ok": true, "timezone": "Asia/Tokyo"}')

    assert gz.post_tz("http://x/", "Asia/Tokyo", "s3", opener=opener)["ok"] is True
    req, timeout = seen[0]
    assert req.full_url == "http://x/api/clock/tz" and req.get_method() == "POST" and timeout == 30.0
    assert json.loads(req.data) == {"timezone": "Asia/Tokyo"}
    assert req.get_header("X-tepna-token") == "s3" and req.get_header("Content-type") == "application/json"


def test_post_tz_sends_no_token_header_when_the_box_sets_none():
    seen = []
    gz.post_tz("http://x", "Asia/Tokyo", None, opener=lambda r, timeout=None: seen.append(r) or _Resp(b"{}"))
    assert seen[0].get_header("X-tepna-token") is None


def test_web_token_reads_the_config(tmp_path):
    p = tmp_path / "config.yaml"
    assert gz.web_token(str(p)) is None
    p.write_text("web:\n  port: 8760\n  token: abc\n")
    assert gz.web_token(str(p)) == "abc"
    p.write_text("web:\n  port: 8760\n")
    assert gz.web_token(str(p)) is None
    p.write_text("devices: []\n")
    assert gz.web_token(str(p)) is None
    p.write_text("- a\n- b\n")
    assert gz.web_token(str(p)) is None
    p.write_text("")
    assert gz.web_token(str(p)) is None


# ── one pass ──────────────────────────────────────────────────────────────────────────────────────
class _Box:
    """The capture daemon's two GET doors and its tz door, planted."""

    def __init__(self, zone="America/New_York", state=None, door=None):
        self.zone, self.state, self.posts = zone, idle() if state is None else state, []
        self.door = door if door is not None else {"ok": True}

    def fetch(self, url):
        if url.endswith("/api/clock"):
            return {"timezone": self.zone} if self.zone is not None else []
        assert url.endswith("/api/state")
        return self.state

    def post(self, base, zone, token):
        self.posts.append((base, zone, token))
        if isinstance(self.door, Exception):
            raise self.door
        return self.door


def _main(argv, box, fix=TOKYO, look=lookup, capsys=None):
    rc = gz.main(
        argv,
        fix_reader=lambda: fix,
        fetch=box.fetch,
        poster=box.post,
        lookup_factory=lambda: look,
        today=lambda: datetime(YEAR, 12, 5, tzinfo=timezone.utc),
    )
    return rc, json.loads(capsys.readouterr().out)


def test_a_plan_without_apply_changes_nothing(capsys):
    box = _Box()
    rc, out = _main(["--base", "http://b/"], box, capsys=capsys)
    assert rc == 0 and out["action"] == "set" and out["zone"] == "Asia/Tokyo" and out["applied"] is False
    assert box.posts == []


def test_apply_sets_the_zone_through_the_door(capsys, tmp_path):
    cfg = tmp_path / "config.yaml"
    cfg.write_text("web:\n  token: t0k\n")
    box = _Box()
    rc, out = _main(["--apply", "--base", "http://b/", "--config", str(cfg)], box, capsys=capsys)
    assert rc == 0 and out["applied"] is True
    assert box.posts == [("http://b", "Asia/Tokyo", "t0k")]


def test_apply_holds_while_a_file_is_open(capsys):
    box = _Box(state=idle(1))
    rc, out = _main(["--apply"], box, capsys=capsys)
    assert rc == 0 and out["reason"] == "file-open" and box.posts == []


def test_apply_on_a_keep_posts_nothing(capsys):
    box = _Box(zone="Asia/Tokyo")
    rc, out = _main(["--apply"], box, capsys=capsys)
    assert rc == 0 and out["action"] == "keep" and box.posts == []


def test_a_refusing_door_is_a_failed_pass(capsys, tmp_path):
    for door in ({"ok": False, "detail": "bad timezone"}, ["ok"]):
        box = _Box(door=door)
        rc, out = _main(["--apply", "--config", str(tmp_path / "none.yaml")], box, capsys=capsys)
        assert rc == 1 and out["applied"] is False and out["detail"].startswith("the door refused: ")


def test_a_door_that_does_not_answer_is_a_failed_pass(capsys, tmp_path):
    box = _Box(door=OSError("connection refused"))
    rc, out = _main(["--apply", "--config", str(tmp_path / "none.yaml")], box, capsys=capsys)
    assert rc == 1 and out["detail"] == "set failed: connection refused" and out["applied"] is False


def test_a_read_error_is_a_failed_pass_that_changes_nothing(capsys):
    box = _Box()

    def down(url):
        raise OSError("down")

    rc = gz.main(["--apply"], fix_reader=lambda: TOKYO, fetch=down, poster=box.post, lookup_factory=lambda: lookup)
    assert rc == 1 and json.loads(capsys.readouterr().out) == {
        "action": "refuse",
        "reason": "read-error",
        "detail": "down",
    }

    def no_gpsd():
        raise ValueError("bad json")

    rc = gz.main([], fix_reader=no_gpsd, fetch=box.fetch, poster=box.post, lookup_factory=lambda: lookup)
    assert rc == 1 and json.loads(capsys.readouterr().out)["detail"] == "bad json"
    assert box.posts == []


def test_no_fix_skips_the_boundary_load(capsys):
    def never():
        raise AssertionError("loaded the polygons with no fix")

    box = _Box()
    rc = gz.main([], fix_reader=lambda: None, fetch=box.fetch, poster=box.post, lookup_factory=never)
    assert rc == 0 and json.loads(capsys.readouterr().out)["reason"] == "no-fix"


def test_a_clock_answer_with_no_zone_reads_as_no_current_zone(capsys):
    box = _Box(zone=None, state=[])
    rc, out = _main([], box, capsys=capsys)
    # The state is no object, so its open-file count is absent and the set waits.
    assert rc == 0 and out["current"] is None and out["reason"] == "open-files-unknown"


# ── exact shapes and defaults (mutation survivors on #7117) ───────────────────────────────────────
class _ProbeTz(tzinfo):
    """A fixed-offset zone that records each UTC instant it converts."""

    def __init__(self, off):
        self.off, self.asked = off, []

    def utcoffset(self, dt):
        return self.off

    def dst(self, dt):
        return None

    def tzname(self, dt):
        return "PROBE"

    def fromutc(self, dt):
        self.asked.append(dt.replace(tzinfo=None))
        return dt + self.off


def test_offsets_probe_noon_utc_on_each_day_of_the_year():
    tz, names = _ProbeTz(timedelta(hours=9)), []
    old = os.environ.get("TZ")
    # A host zone away from UTC: a naive probe would read 12:00 local, which is 03:00 UTC here.
    os.environ["TZ"] = "Asia/Tokyo"
    time.tzset()
    try:
        got = gz.offsets("Probe/Zone", YEAR, tzget=lambda name: names.append(name) or tz)
    finally:
        if old is None:
            del os.environ["TZ"]
        else:
            os.environ["TZ"] = old
        time.tzset()
    assert spans(got) == [(540, 365)] and names == ["Probe/Zone"]
    steps = [b - a for a, b in itertools.pairwise(tz.asked)]
    assert tz.asked[0] == datetime(YEAR, 1, 1, 12) and spans(steps) == [(timedelta(days=1), 364)]
    assert len(gz.offsets("Probe/Zone", 2028, tzget=lambda name: tz)) == 366, "a leap year has one more"


def test_offsets_floor_a_negative_offset_with_seconds():
    # -75 s floors to -2 minutes. A true division would truncate it to -1.
    got = gz.offsets("Probe/Zone", YEAR, tzget=lambda name: _ProbeTz(timedelta(seconds=-75)))
    assert spans(got) == [(-2, 365)]


def test_refusals_carry_exactly_their_keys():
    assert gz.pick(91.0, 0.0, None, "UTC", YEAR) == {
        "current": "UTC",
        "zone": None,
        "action": "refuse",
        "reason": "bad-fix",
    }
    assert gz.run(None, idle(), "America/New_York", lookup, YEAR) == {
        "action": "refuse",
        "reason": "no-fix",
        "current": "America/New_York",
        "zone": None,
    }
    assert gz.run(TOKYO, {}, "America/New_York", lookup, YEAR) == {
        "current": "America/New_York",
        "zone": "Asia/Tokyo",
        "action": "refuse",
        "reason": "open-files-unknown",
    }


def test_door_headers_name_the_body_type_and_the_token():
    assert gz.door_headers(None) == {"Content-Type": "application/json"}
    assert gz.door_headers("") == {"Content-Type": "application/json"}
    assert gz.door_headers("s3") == {"Content-Type": "application/json", "X-Tepna-Token": "s3"}


def test_a_base_strips_only_its_trailing_slash(capsys, tmp_path):
    seen = []
    gz.post_tz("http://hostX/", "Asia/Tokyo", None, opener=lambda r, timeout=None: seen.append(r) or _Resp(b"{}"))
    assert seen[0].full_url == "http://hostX/api/clock/tz"
    box = _Box()
    rc, _ = _main(["--apply", "--base", "http://hostX/", "--config", str(tmp_path / "none.yaml")], box, capsys=capsys)
    assert rc == 0 and box.posts == [("http://hostX", "Asia/Tokyo", None)]


def test_web_token_reads_a_utf8_config(tmp_path):
    p = tmp_path / "config.yaml"
    p.write_bytes("web:\n  token: t\u00f6k\u00e9n\n".encode("utf-8"))
    assert gz.web_token(str(p)) == "t\u00f6k\u00e9n"
    # A UTF-16 file with a BOM: yaml finds the encoding in the bytes, and a text-mode read cannot.
    p.write_bytes("web:\n  token: t\u00f6k\u00e9n\n".encode("utf-16"))
    assert gz.web_token(str(p)) == "t\u00f6k\u00e9n"


def test_read_fix_defaults_to_gpsd_and_ten_seconds_and_takes_mode_3():
    seen, sock = [], _Sock([_tpv(mode=3, lat=50.0, lon=14.0)])
    assert gz.read_fix(connect=_connect(sock, seen)) == {"lat": 50.0, "lon": 14.0, "mode": 3}
    assert seen == [(("127.0.0.1", 2947), 10.0)] and sock.asked == [4096]


def test_read_fix_reads_nothing_once_the_clock_reaches_the_deadline():
    ticks = iter([0.0, 10.0])
    sock = _Sock([_tpv(mode=3, lat=50.0, lon=14.0)])
    assert gz.read_fix(timeout=10.0, connect=_connect(sock), clock=lambda: next(ticks)) is None
    assert sock.asked == []


def test_read_fix_reads_past_a_bad_line_in_the_same_chunk():
    sock = _Sock([b"not json\n" + _tpv(mode=2, lat=1.0, lon=2.0)])
    assert gz.read_fix(connect=_connect(sock)) == {"lat": 1.0, "lon": 2.0, "mode": 2}


def test_help_names_the_tool_and_each_flag(capsys, monkeypatch):
    monkeypatch.setenv("COLUMNS", "200")
    with pytest.raises(SystemExit):
        gz.main(["--help"])
    out = capsys.readouterr().out
    assert "Set the box's zone from a GPS fix (VIGIL-ZONE-TRAVELS TZ-3)." in out
    assert "set the zone when the plan says set" in out and "the capture daemon's web root" in out


def test_the_default_config_lies_beside_the_script(capsys, monkeypatch):
    paths = []
    monkeypatch.setattr(gz, "web_token", lambda p: paths.append(p) or None)
    box = _Box()
    rc, out = _main(["--apply"], box, capsys=capsys)
    assert rc == 0 and out["applied"] is True
    assert paths == [os.path.join(os.path.dirname(os.path.abspath(gz.__file__)), "config.yaml")]


def test_the_open_file_check_runs_after_the_slow_fix(capsys, tmp_path):
    """The fix can take 10 s. A capture that opens in that time must stop the set, so the state is read last."""
    box = _Box()
    order = []

    def fix():
        order.append("fix")
        box.state = idle(1)
        return TOKYO

    def look():
        order.append("lookup")
        return lookup

    def fetch(url):
        order.append(url.rsplit("/", 1)[1])
        return box.fetch(url)

    rc = gz.main(
        ["--apply", "--config", str(tmp_path / "none.yaml")],
        fix_reader=fix,
        fetch=fetch,
        poster=box.post,
        lookup_factory=look,
        today=lambda: datetime(YEAR, 12, 5, tzinfo=timezone.utc),
    )
    out = json.loads(capsys.readouterr().out)
    assert order == ["clock", "fix", "lookup", "state"]
    assert out["reason"] == "file-open" and box.posts == [] and rc == 0


def test_a_config_that_is_no_yaml_is_a_refusal_that_never_quotes_the_file(capsys, tmp_path):
    cfg = tmp_path / "config.yaml"
    cfg.write_text("web:\n  token: [t0k-made-up\nx: 1\n")
    box = _Box()
    rc, out = _main(["--apply", "--config", str(cfg)], box, capsys=capsys)
    assert rc == 1 and out["applied"] is False and box.posts == []
    assert out["detail"] == "set failed: the config is not readable as YAML at line 3"
    cfg.write_bytes(b"web: \x01\n")  # a character error carries no line
    with pytest.raises(ValueError, match="^the config is not readable as YAML$") as got:
        gz.web_token(str(cfg))
    assert got.value.__suppress_context__, "a traceback must not print the parser's own text either"
    cfg.write_text("web: t0k\n")
    assert gz.web_token(str(cfg)) is None, "a web key that is no mapping holds no token"
