# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Michal Planicka
"""The opening page of the workbench: its server parts, and its facts against the monitor's own verdicts.

The page has no rule of its own. These tests hold the two ways in which that can stop being true: a rule that
the monitor renamed or that reads a field the short state does not carry, and an alarm of the monitor that the
page leaves out of "Needs attention". All values are made up."""

from __future__ import annotations

import copy
import json
import os
import re
import shutil
import subprocess
from typing import Any

import pytest

import workbench
from test_webmon_api import _mk, _serve

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _read(name):
    with open(os.path.join(HERE, name), encoding="utf-8") as fh:
        return fh.read()


MONITOR = _read("monitor.html")

STATE: dict[str, Any] = {
    "adapter": "00:00:00:00:00:01",
    "adapter_present": True,
    "adapter_listed": True,
    "host_time": "2031-03-15T09:12:40",
    "host_clock": {"absolute_ok": True, "stratum": 1, "time_source": "PPS", "jitter_us": 8},
    "heartbeat_ms": 1_000_000,
    "storage": {"free_gb": 61.0, "free_pct": 52, "low": False, "keep_nights": 60, "retention_held": []},
    "qc": {
        "ok": True,
        "night": "2031-03-14",
        "total_rows": 9000,
        "system_files": {"managed": 4, "drifted": 0},
        "missing": [],
        "degraded": [],
        "gaps": [],
    },
    "host": {"adapter_ok": True, "started_at": "2031-03-09T05:00:00"},
    "alerts": {"enabled": True, "last_ok": 1_900_000_000, "delivered": 3},
    "archive": {"last": "2031-03-13", "failed": {}, "ok": True, "verified": True, "detail": ""},
    "cpap": {"enabled": True, "state": "ok", "files": 3},
    "cpap_live": None,
    "autopull": {"trigger": "on charge", "new": 1, "drain": "ok"},
    "radio_distress": {"H10": {"state": "ok", "detail": "quiet"}},
    "radio_distress_adapter": None,
    "radio_switches": [],
    "power": {"Ring": {"state": "pw_idle", "cache": {"battery": "ok"}, "counters": {}}},
    "loop": {"ticks": 100, "lag_max_ms": 12, "stalls": 0, "lag_last_ms": 1},
    "gates": {},
    "tasks": {},
    "ble": {"ops": {"connect": {"attempts": 4, "successes": 4, "rate": 1}}, "backoff_rate": {"H10": {"rate": 1.0}}},
    "live_loss": {"open_files": 5, "findings": [], "last": []},
    "solid": {"status": "PASS", "night": "2031-03-14"},
    "gatt": {"store": "loaded", "units": {"unit-a": {"db_hash": "abcdef0123", "chars": 9}}},
    "devices": [
        {"name": "H10", "model": "H10", "streams": ["ecg"], "connected": True, "battery": 72, "worn": True,
         "device_time": "2031-03-15T09:12:39", "clock_synced": "2031-03-15T06:00:00", "clock_skew_sec": 0.1,
         "clock_rate_windows": 6, "clock_rate_ppm": 12.0, "clock_rate_span_s": 3600,
         "last_sample": "2031-03-15T09:12:39"},
        {"name": "Ring", "model": "O2Ring-S", "streams": ["spo2"], "connected": True, "battery": 60},
    ],
    "streams": [
        {"key": "ecg", "label": "ECG", "device": "H10", "active": True, "health": "ok"},
        {"key": "spo2", "label": "SpO2", "device": "Ring", "active": True, "health": "ok"},
    ],
}  # fmt: skip


def _state(**over):
    return {**copy.deepcopy(STATE), **over}


# Enough of a document for the detached elements of `MON`. It has no `getElementById`, so the page does not start.
_STUB = """
const document = {createElement: () => ({className:'', textContent:'', innerHTML:'', style:{}, hidden:false})};
"""


def _js(expr, **data):
    """The value of one JavaScript expression over the page's script and `data`."""
    node = shutil.which("node")
    if not node:  # pragma: no cover - CI always has node; a dev box might not
        pytest.skip("node is not installed")
    consts = "".join(f"const {k} = {json.dumps(v)};\n" for k, v in data.items())
    prog = (
        _STUB
        + workbench.shared_script(MONITOR)
        + _read("workbench.js")
        + consts
        + f"console.log(JSON.stringify({expr}));"
    )
    r = subprocess.run([node, "-e", prog], capture_output=True, text=True, timeout=30)
    assert r.returncode == 0, r.stderr[-2000:]
    return json.loads(r.stdout)


def _facts(state):
    return _js("(({main, more, att, unknown}) => ({main, more, att, unknown}))(WB.facts(s))", s=state)


# ── the server parts ────────────────────────────────────────────────────────────────────────────────────


def test_a_rule_that_the_monitor_does_not_have_is_named():
    with pytest.raises(LookupError, match="renderPower"):
        workbench.shared_script(MONITOR.replace("function renderPower(", "function renderPwr("))
    with pytest.raises(LookupError, match="style block"):
        workbench.shared_style(MONITOR.replace("\nbody.light{", "\nbody.pale{"))


def test_the_cut_text_is_the_text_of_the_monitor():
    """A rule arrives whole: each code line of the cut stands in monitor.html."""
    lines = set(MONITOR.splitlines())
    for name in workbench.SHARED_NAMES:
        text = workbench._cut(MONITOR, name)
        assert text and all(ln in lines for ln in text.splitlines()), name
        assert not re.search(r"(?m)^\s*//", text), name


def test_the_short_state_copies_the_fields_and_computes_nothing(tmp_path):
    app, *_ = _mk(tmp_path, status={"H10": {"connected": True, "battery": 88}})

    async def go(c):
        return await (await c.get("/api/state")).json(), await (await c.get("/api/summary")).json()

    full, short = _serve(app, go)
    for k in workbench.STATE_KEYS:
        if k != "heartbeat_ms":  # the clock of the daemon moved between the two answers
            assert short[k] == full.get(k), k
    assert [set(d) for d in short["devices"]] == [set(workbench.DEVICE_FIELDS)]
    assert all(short["devices"][0][k] == full["devices"][0].get(k) for k in workbench.DEVICE_FIELDS)
    assert re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d", short["host_time"])


def test_an_absent_field_stays_null():
    out = workbench.summary({"devices": [{"name": "A"}], "streams": [{"key": "ecg"}]}, "2031-03-15T09:12:40")
    assert set(out) == {*workbench.STATE_KEYS, "host_time", "devices", "streams"}
    assert out["storage"] is None and out["devices"][0]["battery"] is None and out["streams"][0]["health"] is None


def test_each_block_name_is_a_name_of_the_state(tmp_path):
    app, *_ = _mk(tmp_path)

    async def go(c):
        return await (await c.get("/api/state")).json()

    full = _serve(app, go)
    assert set(workbench.STATE_KEYS) <= set(full)
    assert set(workbench.DEVICE_FIELDS) <= set(full["devices"][0])


def test_the_rules_read_no_device_field_that_the_short_state_drops():
    """A rule that reads a dropped field sees `undefined` and says that all is well."""
    text = "\n".join(workbench._cut(MONITOR, n) for n in ("clockStatus", "driftChip", "clkChip", "writeFailChip"))
    text += "\n".join(workbench._cut(MONITOR, n) for n in ("retryChip", "streamState", "battAsOf"))
    read = set(re.findall(r"\bdev\.(\w+)", text))
    page = _read("workbench.js")
    read |= set(re.findall(r"\bd\.(battery\w*|last_\w+|connected|clock\w*)", page))
    assert "clock_skew_floor_sec" in read and "battery_alert" in read
    assert read <= set(workbench.DEVICE_FIELDS)
    rows = set(re.findall(r"\bs\.(\w+)", workbench._cut(MONITOR, "streamState")))
    assert rows == {"active", "health", "healthWhy"} and rows <= set(workbench.STREAM_FIELDS)
    blocks = set(
        re.findall(r"\bs\.(\w+)", _read("workbench.js").split("function facts(s)")[1].split("function stateOf")[0])
    )
    assert blocks <= {*workbench.STATE_KEYS, "devices", "streams"}


def test_the_routes_serve_the_page_and_the_parts(tmp_path):
    app, *_ = _mk(tmp_path)

    async def go(c):
        out = {}
        for name in ("workbench", "workbench.css", "workbench.js", "workbench-shared.js"):
            for path in (f"/{name}", f"/monitor/{name}"):
                r = await c.get(path)
                assert r.status == 200 and "no-cache" in r.headers["Cache-Control"], path
                out[path] = await r.text()
        return out

    got = _serve(app, go)
    for name in ("workbench", "workbench.css", "workbench.js", "workbench-shared.js"):
        assert got[f"/{name}"] == got[f"/monitor/{name}"]
    assert got["/workbench"] == _read("workbench.html") and got["/workbench.js"] == _read("workbench.js")
    assert got["/workbench-shared.js"] == workbench.shared_script(MONITOR)
    assert got["/workbench.css"] == workbench.shared_style(MONITOR) + _read("workbench.css")


def test_a_changed_monitor_gives_new_rules_and_an_equal_one_is_not_cut_again(tmp_path, monkeypatch):
    import webmon

    for name in ("workbench.html", "workbench.js", "workbench.css"):
        shutil.copy(os.path.join(HERE, name), tmp_path / name)
    mon = tmp_path / "monitor.html"
    mon.write_text(MONITOR, encoding="utf-8")
    monkeypatch.setattr(webmon, "_HERE", str(tmp_path))
    calls = []
    real = workbench.shared_script
    monkeypatch.setattr(workbench, "shared_script", lambda html: calls.append(1) or real(html))
    app, *_ = _mk(tmp_path)

    async def go(c):
        async def ask():
            return await (await c.get("/workbench-shared.js")).text()

        first, second = await ask(), await ask()
        assert first == second and len(calls) == 1
        mon.write_text(MONITOR.replace("STATE_STALE_MS = 15000", "STATE_STALE_MS = 16000"), encoding="utf-8")
        os.utime(mon, ns=(1, 1))
        return await ask()

    assert "STATE_STALE_MS = 16000" in _serve(app, go) and len(calls) == 2


def test_the_page_asks_for_nothing_from_outside():
    for name in ("workbench.html", "workbench.css", "workbench.js"):
        assert not re.search(r"https?://|@import|//cdn", _read(name)), name


def test_each_link_to_the_monitor_opens_a_view_that_exists():
    asked = set(re.findall(r'\./#(\w+)"', _read("workbench.html"))) | set(
        re.findall(r"to: '(\w+)'", _read("workbench.js"))
    )
    known = set(re.findall(r'id="view-(\w+)"', MONITOR))
    assert asked and asked <= known
    m = re.search(r"^function viewOfHash.*$", MONITOR, re.M)
    assert m and "showView(viewOfHash(location.hash))" in MONITOR
    for v in ("scope", "devices", "settings", "storage", "nights"):
        assert f"'{v}'" in m.group(0)


# ── the facts of the page ───────────────────────────────────────────────────────────────────────────────


def test_a_quiet_box_has_no_item_and_no_unknown():
    f = _facts(_state())
    assert f["att"] == [] and f["unknown"] == []
    assert [r["name"] for r in f["main"]] == [
        "Capture host", "Streams", "Bluetooth radio", "Host clock", "Sensor clocks", "Copy to the archive"
    ]  # fmt: skip
    assert {r["k"] for r in f["main"]} == {"ok"}


_ALARMS = {
    "Push alerts": {"alerts": {"enabled": True, "last_error": "refused"}},
    "Capture host": {"host": {"adapter_ok": False, "adapter_mac": "00:00"}},
    "Host clock": {"host_clock": {"absolute_ok": False, "reason": "no source"}},
    "System files": {"qc": {**STATE["qc"], "system_files": {"managed": 4, "drifted": 2}}},
    "Disk": {"storage": {**STATE["storage"], "low": True}},
    "Quality of this night": {"qc": {**STATE["qc"], "ok": False, "missing": ["H10:ecg"]}},
    "CPAP capture": {"qc": {**STATE["qc"], "cpap_stream": {"state": "never-started"}}},
    "CPAP card": {"cpap": {"enabled": True, "state": "error"}},
    "Bluetooth table": {"gatt": {"store": "unreadable", "units": {}}},
    "Storage": {"storage": {**STATE["storage"], "retention_held": ["2031-03-01"]}},
    "Bluetooth radio": {"radio_distress": {"H10": {"state": "distressed", "detail": "x"}}},
    "Ring power": {"power": {"Ring": {"state": "pw_cooldown", "cache": {"battery": "low"}}}},
    "Event loop": {"loop": {**STATE["loop"], "lag_max_ms": 2400}},
    "Bluetooth operations": {"ble": {**STATE["ble"], "backoff_rate": {"H10": {"rate": 44.0}}}},
    "Open files": {"live_loss": {"open_files": 2, "findings": [{"kind": "gone", "path": "a/b"}]}},
    "Verdict of the last night": {"solid": {"status": "FAIL", "night": "2031-03-14"}},
    "Automatic copy of the ring": {"autopull": {"trigger": "on charge", "drain": "refused: busy"}},
    "Copy to the archive": {"archive": {"last": "2031-03-12", "failed": {"2031-03-13": "no route"}}},
    "Bluetooth adapter": {"adapter_present": False},
}


@pytest.mark.parametrize("name", _ALARMS)
def test_each_alarm_of_the_monitor_is_in_the_list(name):
    """One planted alarm, one row. The quiet box above has none, so the row comes from the alarm."""
    att = _facts(_state(**_ALARMS[name]))["att"]
    assert [r["name"] for r in att] == [name]


def test_the_list_covers_each_check_of_the_monitor():
    """A new check of the monitor needs its alarm above, or this leg reds."""
    f = _facts(_state())
    names = {r["name"] for r in f["main"] + f["more"]}
    assert names - {"Streams", "Sensor clocks"} <= set(_ALARMS)
    strip = set(re.findall(r'<div class="lab">([^<$]+)</div>', workbench._cut(MONITOR, "renderBoxHealth")))
    assert strip == set(_js("Object.keys(N)", N=dict.fromkeys(strip))) and len(strip) == 9
    page = _read("workbench.js").split("const NAMES")[1].split("};")[0]
    assert all(lab in page for lab in strip)


def test_a_device_problem_is_named_with_its_reason():
    s = _state()
    s["devices"][0].update(worn=False, flush_failures=3)
    s["devices"][1].update(battery_alert={"pct": 10, "at": "2031-03-15 08:00"}, clock_synced=None, ring_rtc_push="x")
    s["streams"][1].update(health="weak")
    att = {r["name"]: r for r in _facts(s)["att"]}
    assert set(att) == {"H10: not worn", "H10: write failing", "Ring: battery 10 %", "Ring: weak", "Sensor clocks"}
    assert att["H10: write failing"]["k"] == "low" and att["Ring: battery 10 %"]["k"] == "low"
    assert att["H10: not worn"]["since"] == "last sample 09:12"
    assert "Ring: clock unconfirmed" in att["Sensor clocks"]["detail"]


def test_a_stream_without_a_device_still_has_a_row():
    s = _state(devices=[], streams=[{"key": "zz", "label": "Lost", "active": True, "health": "stall"}])
    assert [r["name"] for r in _facts(s)["att"]] == ["Lost: no data"]


def test_an_absent_block_is_unknown_and_never_good():
    f = _facts(
        {**dict.fromkeys(workbench.STATE_KEYS), "host_time": "2031-03-15T09:12:40", "devices": [], "streams": []}
    )
    assert f["att"] == []
    assert {r["name"] for r in f["unknown"]} == {
        "Capture host", "Bluetooth radio", "Host clock", "Copy to the archive", "Bluetooth adapter", "Disk"
    }  # fmt: skip
    assert not [r for r in f["main"] + f["more"] if r["k"] == "ok"]


def test_the_five_states():
    s = _state()
    got = _js(
        "[[null,null,false,0],[null,null,true,0],[s,0,false,1000],[s,0,true,1000],[s,0,false,15001],[e,0,false,1],"
        "[s,0,false,1000,'x'],[s,0,true,1000,'x']]"
        ".map(a => WB.stateOf(...a))",
        s=s,
        e=_state(devices=[], streams=[]),
    )
    assert got == ["loading", "error", "normal", "old", "old", "empty", "fault", "error"]


def test_a_tooltip_that_a_browser_wrote_without_an_escape_cannot_become_markup():
    card = (
        '<div class="ov-stat" style="border-left-color:var(--status-ok)"><div class="lab">Box</div>'
        '<div class="val" title="a><img src=x onerror=alert(1) ">up</div><div class="sub"><img src=x </div></div>'
    )
    row = _js("WB.boxCards(h)[0]", h=card)
    assert "up" in row["word"] and "<" not in row["word"] + row["detail"], row


def test_a_text_from_the_box_cannot_become_markup():
    bad = "<img src=x onerror=alert(1)>"
    s = _state(host_clock={"absolute_ok": False, "reason": bad}, archive={"failed": {bad: bad}, "last": bad})
    s["devices"][0].update(name=bad, last_error=bad, worn=False)
    s["streams"][0].update(device=bad, label=bad)
    html = _js(
        "(f => WB.tilesHtml(s, f) + WB.attHtml(f) + f.main.concat(f.more).map(r => r.name + r.word + r.detail).join('')"
        " + WB.battHtml(s.devices, {}))(WB.facts(s))",
        s=s,
    )
    assert "<img" not in html and "&lt;img" in html


# ── the nights ──────────────────────────────────────────────────────────────────────────────────────────


def _node(files, **kw):
    return {"files": files, "loadable": True, "hours": 8.0, "coverage": 0.98, "gaps_s": 60, "span_s": 28800, **kw}


NIGHT = {
    "night": "2031-03-14",
    "ECGDex": _node(["captures/2031-03-14/Polar_H10_x_ECG.txt"]),
    "OxyDex": _node(["captures/2031-03-14/Wellue_O2Ring_x_SPO2.csv"], coverage=0.7, hours=None, gaps_s=None),
}


def test_a_night_shows_what_is_there_and_says_what_is_not():
    got = _js("[WB.recentHtml([n]), WB.recordedHtml(n), WB.appsHtml(n), WB.recentHtml([])]", n=NIGHT)
    recent, recorded, apps, empty = got
    assert "2031-03-14" in recent and 'aria-label="Complete"' in recent and 'aria-label="Partial"' in recent
    assert recent.count('aria-label="Not recorded"') == 2
    assert "8.0 h" in recorded and "0.2 %" in recorded and "not measured" in recorded and "NaN" not in recorded
    assert re.search(r"<b>ECGDex</b><span class=\"st ok\">opens", apps)
    assert re.search(r"<b>CPAPDex</b><span class=\"st none\">no input", apps)
    assert re.search(r"<b>HRVDex</b><span class=\"st none\">needs a different input", apps)
    assert "No night is recorded yet" in empty


def _timeline(frame, offset=0):
    # 2031-03-14 22:40 to 2031-03-15 06:40 on the wall clock of the box.
    t0 = 1931294400 + offset
    states = ["captured"] * 4 + ["gap"] + ["captured"] * 3
    return {
        "t0": t0,
        "t1": t0 + 28800,
        "writer_offset": {"frame": frame, "offset_sec": offset},
        "devices": [{"name": "H10", "streams": {"acc": {}, "ecg": {"states": states, "coverage_pct": None}}}],
    }


def test_the_strip_shows_the_wall_clock_of_the_box():
    html = _js("[a, b].map(t => WB.stripHtml(t, 900))", a=_timeline("absolute", -25200), b=_timeline("floating"))
    assert "22:40 to 06:40" in html[0] and html[0] == html[1]
    assert "H10 · 02:40–03:40 · file open, no rows came" in html[0] and html[0].count("<rect") == 3
    assert "coverage not measurable" in html[0]


def test_a_night_with_no_file_has_no_strip():
    tl = {**_timeline("floating"), "devices": [{"name": "H10", "streams": {}}]}
    assert "there is no strip" in _js("WB.stripHtml(t, 900)", t=tl)


def test_a_battery_that_was_not_read_is_unknown():
    hist = {
        "Ring": {"points": [[1931294400000, 60], [1931380800000, 44]], "last": 44, "d24": -16},
        "Old": {"points": []},
    }
    html = _js("WB.battHtml(d, h)", d=[{"name": "H10", "battery": 31, "connected": True}], h=hist)
    assert '<span class="st part">31 %' in html and "-16 % in 24 h" in html and "last read 2031-03-15" in html
    assert '<span class="st unk">unknown' in html


# ── the read of #9329 ───────────────────────────────────────────────────────────────────────────────────


def test_the_short_state_carries_the_value_of_each_field():
    d = {k: f"d-{k}" for k in workbench.DEVICE_FIELDS}
    s = {k: f"s-{k}" for k in workbench.STREAM_FIELDS}
    out = workbench.summary({"devices": [{**d, "secret": 1}], "streams": [{**s, "ring": [1]}], "qc": {"ok": True}}, "T")
    assert out["devices"] == [d] and out["streams"] == [s]
    assert out["qc"] == {"ok": True} and out["host_time"] == "T"


def test_the_shared_style_is_four_blocks_with_a_line_end_after_each():
    page = ":root{\n--a:1;\n}\nbody.light{\n--a:2;\n}\n.ev{x:1}\n.ev-measured{y:1}\n"
    note = "#noteBtn{z:1}\n"
    marks = f"/* NIGHT NOTE: style (start) */\n{note}/* NIGHT NOTE: style (end) */\n"
    assert workbench.shared_style(page + marks) == page + note


def test_an_absent_offset_shows_no_time_and_says_so():
    tl = _timeline("absolute")
    tl["writer_offset"]["offset_sec"] = None
    html = _js("WB.stripHtml(t, 900)", t=tl)
    assert "The clock offset of this night is absent" in html and "<rect" in html
    assert not re.search(r"\d\d:\d\d", html) and "<line" not in html and "NaN" not in html


def test_the_strip_names_the_end_of_the_data():
    tl = _timeline("floating")
    tl["devices"][0]["streams"]["ecg"]["states"] = ["captured"] * 4 + ["degraded"] * 2 + ["idle"] * 2
    html = _js("WB.stripHtml(t, 900)", t=tl)
    assert "last data at about 04:40" in html and "offset" not in html
    tl["devices"][0]["streams"]["ecg"]["states"] = ["idle"] * 8
    assert "last data" not in _js("WB.stripHtml(t, 900)", t=tl)


def test_the_heading_of_the_newest_night_says_what_it_is():
    solid = {"state": "ok", "v": {"status": "FAIL", "result": {"devices": {"Verity": {"status": "FAIL"}}}}}
    got = _js(
        "(MON.NIGHT_SOLID[n.night] = v, [WB.newestHtml(n), WB.newestHtml({...n, waits: 'recording'}), WB.newestHtml()])",
        n=NIGHT,
        v=solid,
    )
    assert got[0][0] == "Last night, " and "Verity failed" in got[0][1]
    assert got[1][0] == "Newest night, " and "recording now" in got[1][1]
    assert got[2] == ["Last night, ", ""]


def test_the_table_of_the_nights_gives_the_reason_of_a_bad_audit():
    solid = {"state": "ok", "v": {"status": "FAIL", "result": {"devices": {"Verity": {"status": "FAIL"}}}}}
    bad, good = _js(
        "[v, {state: 'ok', v: {status: 'PASS'}}].map(x => (MON.NIGHT_SOLID[n.night] = x, WB.recentHtml([n])))",
        n=NIGHT,
        v=solid,
    )
    assert '<span class="dim sm">Verity failed</span>' in bad and "dim sm" not in good


def test_no_device_is_neutral_and_each_count_has_its_name():
    empty, full = _js("[a, b].map(s => WB.tilesHtml(s, WB.facts(s)))", a=_state(devices=[], streams=[]), b=_state())
    assert "No device is set up" in empty and 'class="seal none"' in empty and "✓</span><div><b>No" not in empty
    assert "No item needs attention" not in empty
    assert "streams live" in full and "devices linked" in full and "all streaming" not in full


_PAGE = """
const ELS = {};
const el = () => ({className:'', textContent:'', innerHTML:'', style:{}, dataset:{}, hidden:false, clientWidth:900,
  classList:{toggle(){}, contains(){return false}}});
const document = {createElement: el, getElementById: id => ELS[id] ||= el(), body: el(), hidden: false,
  addEventListener(){}, querySelectorAll: () => []};
const addEventListener = () => {};
const localStorage = {getItem: () => null, setItem(){}};
const fetch = async url => {
  const a = ANSWERS[url.split('?')[0]];
  if (a === undefined) throw new Error('refused');
  return {ok: true, status: 200, json: async () => a};
};
"""


def _page(answers, look, plant=""):
    """The value of `look` on the started page, after its first answers. `plant` runs before the page starts."""
    node = shutil.which("node")
    if not node:  # pragma: no cover - CI always has node; a dev box might not
        pytest.skip("node is not installed")
    prog = (
        f"const ANSWERS = {json.dumps(answers)};\n"
        + _PAGE
        + workbench.shared_script(MONITOR)
        + plant
        + _read("workbench.js")
        + f"setTimeout(() => {{ console.log(JSON.stringify({look})); process.exit(0); }}, 300);"
    )
    r = subprocess.run([node, "-e", prog], capture_output=True, text=True, timeout=30)
    assert r.returncode == 0, r.stderr[-2000:]
    return json.loads(r.stdout)


_LOOK = "{state: document.body.dataset.state, banner: ELS.banner.innerHTML, view: ELS.view.hidden, recent: (ELS.recent || {}).innerHTML, open: (ELS.lnOpen || {}).hidden}"


def _answers(**kw):
    return {
        "/api/summary": _state(),
        "/api/nights": {"nights": [NIGHT], "pending": 0},
        "/api/battery": {"devices": {}},
        "/api/timeline": _timeline("floating"),
        **kw,
    }


def test_the_started_page_draws_its_answers():
    got = _page(_answers(), _LOOK)
    assert got["state"] == "normal" and got["banner"] == "" and got["view"] is False
    assert "2031-03-14" in got["recent"] and got["open"] is False


def test_a_night_link_is_absent_when_no_night_exists():
    assert _page(_answers(**{"/api/nights": {"nights": [], "pending": 0}}), _LOOK)["open"] is True


def test_a_fault_of_the_page_does_not_blame_the_box():
    got = _page(_answers(), _LOOK, plant="MON.renderBle = () => { throw new Error('planted'); };\n")
    assert got["state"] == "fault" and got["view"] is True
    assert "This page has a fault" in got["banner"] and "planted" in got["banner"]
    assert "does not answer" not in got["banner"]
    none = _page({}, _LOOK)
    assert none["state"] == "error" and "The box does not answer" in none["banner"]


def test_a_fault_in_the_list_of_nights_does_not_say_that_the_list_is_late():
    got = _page(_answers(), _LOOK, plant="MON.nHas = () => { throw new Error('planted'); };\n")
    assert "cannot draw this part (planted)" in got["recent"] and "did not arrive" not in got["recent"]
    late = _answers()
    del late["/api/nights"]
    assert "did not arrive" in _page(late, _LOOK)["recent"]
