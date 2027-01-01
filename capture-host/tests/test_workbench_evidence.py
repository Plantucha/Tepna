# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Michal Planicka
"""The Evidence page of the workbench against the registries and against the monitor.

The page has no grade of its own and no rule of its own for a clock or a late packet. These tests read the registries
as the analyzers do, and compare the counts. The devices, the times and the figures of the packets are made up."""

from __future__ import annotations

import copy
import json
import re
from pathlib import Path
from typing import Any

import pytest

import workbench
from test_webmon_api import _mk, _serve
from test_workbench import MONITOR, _read, _state
from test_workbench_sessions import _DOM, _STUB, _run, _text

PAGE = "workbench-evidence"
ROOT = Path(__file__).resolve().parents[2]
_REG = workbench.registries_script(str(ROOT))
_RULES = workbench.evidence_script(MONITOR) + _read("workbench.js")
_SCRIPTS = _RULES + _REG + _read(PAGE + ".js")
GRADES = ("measured", "validated", "emerging", "experimental", "heuristic")
# Two small registries: each grade word, a name that two analyzers share, and an entry with the fewest fields.
SMALL = {
    "OxyDex": {
        "odi": {"label": "ODI", "unit": "/h", "goodDirection": "down", "depth": "basic", "evidence": "validated",
                "cite": "A <b>source</b>"},
        "old": {"label": "Old <i>one", "unit": "", "depth": "research", "evidence": "heuristic", "cite": "c", "dormant": True},
    },
    "CPAPDex": {
        "odi": {"label": "ODI", "unit": "/h", "goodDirection": "up", "depth": "basic", "evidence": "measured", "cite": "c"},
    },
}  # fmt: skip


def _js(expr, **data):
    consts = "".join(f"const {k} = {json.dumps(v)};\n" for k, v in data.items())
    return _run(_STUB + _SCRIPTS + consts + f"console.log(JSON.stringify({expr}));")


def _kind(label, **kw):
    return {"label": label, "events": 120, "standsOut": False, "extraShare": 0.004, "nearLate": 210, "chance": 190.4,
            "lift": 1.1, **kw}  # fmt: skip


TIMING: dict[str, Any] = {
    "evidence": "experimental", "nights": ["2031-03-13", "2031-03-14"], "liveSeconds": 72000,
    "verdict": {"status": "PASS", "reason": ""},
    "rules": {"lateShare": 0.01, "beforeS": 2, "afterS": 10, "turns": 2000, "minEvents": 20, "weakShare": 0.1},
    "kinds": [
        _kind("Too few", standsOut=None, reason="4 events", extraShare=None, chance=None, lift=None),
        _kind("The same minute", control=True),
        _kind("Small one"),
        _kind("Below chance", extraShare=-0.02),
        _kind("Second", standsOut=True, extraShare=0.061, nearLate=402, lift=3.9),
        _kind("First", standsOut=True, extraShare=0.184, nearLate=1310, lift=3.2),
    ],
    "pairs": [
        {"name": "Strap", "r": -0.41, "chance": [-0.08, 0.09], "minutes": 810, "together": True},
        {"name": "Armband", "r": 0.05, "chance": [-0.09, 0.08], "minutes": 790, "together": False},
        {"name": "Ring", "r": None, "reason": "fewer than 500 minutes", "minutes": 120},
    ],
}  # fmt: skip
CLOCK = {"chrony": {"sources": [
    {"mode": "server", "name": "ntp-a", "offset_s": 0.000012, "state": "combined"},
    {"mode": "server", "name": "ntp-b", "offset_s": -0.00014, "state": "combined"},
]}}  # fmt: skip


def _page(look, *steps, hash_="", plant="", scripts=_SCRIPTS, **answers):
    """The value of `look` on the started page, after `steps`. Each step gets 60 ms for its answers."""
    a = {
        "/api/summary": _state(),
        "/api/timing": TIMING,
        "/api/clock": CLOCK,
        **{"/" + k.replace("__", "/"): v for k, v in answers.items()},
    }
    body = "".join(f"{s}; await wait(60);" for s in steps)
    return _run(
        f"const ANSWERS = {json.dumps(a)}, HASH = {json.dumps(hash_)};\n"
        + _DOM.replace("dataset.page = 'sessions'", "dataset.page = 'evidence'")
        + "const history = {replaceState: (s, t, u) => CALLS.push('address ' + u)};\n"
        + "const pick = m => ELS.mt.onclick({target: {closest: () => m && {dataset: {m}}}});\n"
        + plant
        + scripts
        + f"(async () => {{ await wait(200); {body} process.stdout.write(JSON.stringify({look}), () => process.exit(0)); }})();"
    )


_ALL = "Object.fromEntries(Object.entries(ELS).map(([k, e]) => [k, e.innerHTML]))"


# ── the server part ─────────────────────────────────────────────────────────────────────────────────────


def test_the_routes_serve_the_page_in_the_frame_of_the_overview(tmp_path):
    app, *_ = _mk(tmp_path)

    async def go(c):
        out = {}
        for name in (PAGE, PAGE + ".js", "workbench-clocks.js", "workbench-registries.js"):
            for path in (f"/{name}", f"/monitor/{name}"):
                r = await c.get(path)
                assert r.status == 200 and "no-cache" in r.headers["Cache-Control"], path
                out[path] = await r.text()
                if "registries" in path:
                    assert r.headers["Content-Encoding"] in ("gzip", "deflate") and "javascript" in r.content_type
        return out

    got = _serve(app, go)
    page = got["/" + PAGE]
    assert page == got["/monitor/" + PAGE] and '<body data-page="evidence">' in page
    assert page.count(' aria-current="page"') == 1 and f'href="{PAGE}" aria-current="page"' in page
    assert got["/workbench-clocks.js"] == workbench.evidence_script(MONITOR)
    assert got["/workbench-registries.js"] == _REG
    for asked in re.findall(r'(?:src|href)="(workbench[\w.-]*)(?:#\w+)?"', page):
        assert asked in workbench.FILES
    ids = re.findall(r'\bid="([^"]+)"', page)
    assert len(ids) == len(set(ids)) and {"banner", "pill", "theme", "footHost", "footClock", "studies"} <= set(ids)
    used = set(re.findall(r"(?:put|\$|fail)\('(\w+)'", _read(PAGE + ".js")))
    assert used and used <= set(ids)


def test_the_script_holds_the_rules_of_the_clocks():
    """Called in the test, so the mutation check sees the call."""
    text = workbench.evidence_script(MONITOR)
    for name in ("function nTmAnswer(", "function hostClockChip(", "let _clkChrony = null;", "function loadChrony("):
        assert name in text and name not in workbench.shared_script(MONITOR), name


def test_the_link_of_the_packet_delays_goes_to_the_table_of_this_page():
    to = re.search(r'href="workbench-evidence#(\w+)">what happens beside them', _read("workbench-sessions.html"))
    part = _read(PAGE + ".html").split(f'id="{to and to[1]}"')
    assert len(part) == 2 and 'id="kd"' in part[1].split("</section>")[0]
    look = f"CALLS.filter(c => c === 'scroll {to[1]}').length"
    assert _page(look, hash_=f"#{to[1]}") == 2, "after the metrics and after the table"
    assert _page(look) == 0 == _page(look, hash_="#/OxyDex/odi4")


def test_the_page_asks_for_nothing_from_outside():
    for name in (PAGE + ".html", PAGE + ".js"):
        assert not re.search(r"https?://|@import|//cdn", _read(name)), name


def test_the_rules_are_the_text_of_the_monitor():
    lines = set(MONITOR.splitlines())
    for name in workbench.EVIDENCE_NAMES:
        assert all(ln in lines for ln in workbench._cut(MONITOR, name).splitlines()), name


# ── the registries ──────────────────────────────────────────────────────────────────────────────────────


def test_each_registry_of_the_repository_is_on_the_page():
    there = {p.name for p in ROOT.glob("*dex-registry.js")} | {
        p.name for p in ROOT.glob("codegen/generated/*-registry.js")
    }
    listed = {Path(f).name for f in workbench.REGISTRIES.values()}
    assert there == listed and len(listed) == 9
    assert list(workbench.REGISTRIES) == sorted(workbench.REGISTRIES)


def test_each_entry_is_the_entry_that_the_analyzer_has():
    """The acceptance of the page: the counts equal the registries. The other side runs each whole file."""
    files = {app: (ROOT / f).read_text(encoding="utf-8") for app, f in workbench.REGISTRIES.items()}
    names = {app: re.search(r"var (\w+_REGISTRY) *=", t)[1] for app, t in files.items()}  # type: ignore[index]
    real = _run(
        f"const F = {json.dumps(files)}, N = {json.dumps(names)}, out = {{}};\n"
        "for (const a in F) { const w = {MetricRegistry: {register(){}, badge(){}}};\n"
        "  const m = {exports: {}};\n"
        "  new Function('window', 'globalThis', 'self', 'module', 'exports', F[a])(w, w, w, m, m.exports);\n"
        "  out[a] = w[N[a]] || m.exports[N[a]] || m.exports; }\n"
        "console.log(JSON.stringify(out));"
    )
    shown = _js("REG")
    for app, entries in real.items():
        assert len(entries) > 30 and shown[app] == entries, app
    counts = _js("EVI.GRADES.map(g => EVI.entriesOf(REG).filter(e => e.evidence === g).length)")
    each = [e["evidence"] for r in real.values() for e in r.values()]
    assert counts == [each.count(g) for g in GRADES] and sum(counts) == len(each)
    assert f">{len(each)} <small>entries in 9 registries" in _js("EVI.totalHtml(REG)")


def test_the_page_and_the_server_type_no_grade_count():
    """A count that somebody types is right for one day."""
    n = _js("EVI.entriesOf(REG).length")
    for name in (PAGE + ".html", PAGE + ".js", "workbench.py"):
        assert str(n) not in _read(name), name


def _root(tmp_path, **texts):
    for app, file in workbench.REGISTRIES.items():
        p = tmp_path / file
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(texts.get(app, f"var {app.upper()}_REGISTRY = {{\n  a: {{}}\n}};\n"), encoding="utf-8")
    return str(tmp_path)


def test_the_cut_keeps_the_entries_and_drops_the_lines_of_remark(tmp_path):
    text = (
        "(function(){\n  // before\n  var X_REGISTRY = {\n    // a remark\n    /* a longer\n       remark */\n"
        "    a: { cite: 'see // this /* and this */' },\n  };\n  var Y = {};\n})();\n"
    )
    got = workbench.registries_script(_root(tmp_path, OxyDex=text))
    assert "remark" not in got and "see // this /* and this */" in got and "var Y" not in got
    assert _run(got + "console.log(JSON.stringify(REG.OxyDex));") == {"a": {"cite": "see // this /* and this */"}}


def test_a_registry_is_read_as_utf_8_on_each_host(tmp_path, monkeypatch):
    seen = []

    def spy(path, *a, **kw):
        seen.append(kw.get("encoding"))
        return open(path, *a, **kw)

    root = _root(tmp_path)
    monkeypatch.setattr(workbench, "open", spy, raising=False)
    workbench.registries_script(root)
    assert seen == ["utf-8"] * len(workbench.REGISTRIES)


def test_a_registry_that_is_absent_gives_no_page_with_eight(tmp_path):
    with pytest.raises(LookupError, match="oxydex-registry.js has no registry"):
        workbench.registries_script(_root(tmp_path, OxyDex="var nothing = 1;\n"))
    (tmp_path / "oxydex-registry.js").unlink()
    with pytest.raises(FileNotFoundError):
        workbench.registries_script(str(tmp_path))


def test_the_bars_and_the_grid_have_the_counts():
    bars, grid = _js("[EVI.gradesHtml(EVI.entriesOf(R)), EVI.appsHtml(R)]", R=SMALL)
    assert re.findall(r'class="n">(\d+)<', bars) == ["1", "1", "0", "0", "1"]
    assert re.findall(r"width:([\d.]+)%", bars) == ["100.0", "100.0", "0.0", "0.0", "100.0"]
    rows = re.findall(r'<tr><th scope="row">(\w+)</th>(.*?)</tr>', grid)
    assert [(a, re.findall(r">(\w+)</td>", r)) for a, r in rows] == [
        ("OxyDex", ["none", "1", "none", "none", "1"]),
        ("CPAPDex", ["1", "none", "none", "none", "none"]),
    ]
    words = ["measured", "validated", "emerging", "experimental", "rule of thumb"]
    for h in (bars, grid):
        assert re.findall(r'class="evw">([^<]+)<', h) == words
        assert re.findall(r'class="ev ev-(\w+)"', h) == list(GRADES)


def test_the_search_finds_a_name_an_analyzer_and_a_grade():
    find = "['', 'odi', 'oxydex odi', ' Rule of Thumb ', 'zzz'].map(q => EVI.found(EVI.entriesOf(R), q).map(e => e.app + e.id))"
    assert _js(find, R=SMALL) == [
        ["OxyDexodi", "OxyDexold", "CPAPDexodi"],
        ["OxyDexodi", "CPAPDexodi"],
        ["OxyDexodi"],
        ["OxyDexold"],
        [],
    ]
    full, none = _js("[EVI.listHtml(EVI.entriesOf(R), 'OxyDex/old'), EVI.listHtml([], '')]", R=SMALL)
    assert re.findall(r'data-m="([^"]+)"( class="sel")?', full) == [
        ("OxyDex/odi", ""),
        ("OxyDex/old", ' class="sel"'),
        ("CPAPDex/odi", ""),
    ]
    assert re.findall(r'tabindex="(-?\d)"', full) == ["-1", "0", "-1"]
    assert "No metric has this name" in none and "Old &lt;i&gt;one" in full and "<i>" not in full


def test_one_metric_shows_its_entry_and_names_what_is_absent():
    one = "EVI.entriesOf(R).map(e => EVI.oneHtml(EVI.entriesOf(R), e))"
    odi, old, _ = _js(one, R=SMALL)
    facts = dict(re.findall(r"<tr><td>([^<]+)</td><td>(.*?)</td></tr>", odi))
    assert (facts["Unit"], facts["Better when"], facts["Same name in"]) == ("/h", "lower", "CPAPDex")
    for k in ("Reference data", "Size of the error", "Persons tested"):
        assert _text(facts[k]).strip().endswith("not recorded in the registry"), k
    assert "A &lt;b&gt;source&lt;/b&gt;" in odi and 'href="/OxyDex%20Reference.html"' in odi and "Value" not in facts
    facts = dict(re.findall(r"<tr><td>([^<]+)</td><td>(.*?)</td></tr>", old))
    assert (facts["Value"], facts["Unit"], facts["Better when"], facts["Same name in"]) == (
        "not calculated yet", "no unit", "no direction", "no other registry")  # fmt: skip
    assert "<h2>Old &lt;i&gt;one" in old and "<i>" not in old


# ── the clocks ──────────────────────────────────────────────────────────────────────────────────────────

SET = {"connected": True, "clock_synced": True}
RATE = {"clock_rate_ppm": -3.4, "clock_rate_windows": 48, "clock_rate_span_s": 28800}
DEVICES = [
    {"name": "Strap", **SET, **RATE, "device_time": "2031-03-14 22:40:00"},
    {"name": "Band", **SET, "clock_rate_ppm": None, "clock_rate_windows": 3, "clock_rate_span_s": 1800},
    {"name": "Ring <b>", **SET},
    {"name": "Away", **SET, **RATE, "connected": False},
]


def test_each_sensor_clock_has_the_answer_of_the_monitor():
    html, want, chips = _js(
        "[EVI.clocksHtml(D), D.map(d => MON.clockStatus(d)), D.map(d => MON.driftChip(d))]", D=DEVICES
    )
    rows = [[_text(c).strip() for c in re.findall(r"<td[^>]*>(.*?)</td>", r)] for r in html.split("</tr>")[:-1]]
    for r, w in zip(rows[:3], want):
        assert w["txt"] in r[1]
    assert want[3] is None and "no reading: no link" in rows[3][1]
    rate = re.sub(r"<[^>]*>", "", chips[0]).replace("-", "−").strip()
    assert rate.endswith("ppm") and rate.split()[-2] in rows[0][2]
    assert rows[0][3:] == ["48", "8.0 h"]
    # Three points are no rate yet, and the page says how many there are.
    assert rows[1][2:] == ["none", "3", "none"] and rows[2][2:] == rows[3][2:] == ["none"] * 3
    assert "Ring &lt;b&gt;" in html
    assert "No device is set up" in _js("EVI.clocksHtml([])")


@pytest.mark.parametrize("ppm, warns", [(500, False), (501, True), (-501, True)])
def test_a_rate_above_the_limit_of_the_monitor_has_its_warning(ppm, warns):
    html, chip = _js("[EVI.clocksHtml(D), MON.driftChip(D[0])]", D=[{**DEVICES[0], "clock_rate_ppm": ppm}])
    cell = re.findall(r'<td class="n">(.*?)</td>', html)[0]
    assert ("warn" in chip) is ('class="st part"' in cell) is warns and f"{abs(ppm)} ppm" in _text(cell)


HOST = {"absolute_ok": True, "stratum": 1, "time_source": "PPS", "reference": "PPS", "jitter_us": 4,
        "last_sync_utc": "2031-03-14T22:40:00Z", "chrony_skew_ppm": 0.02, "reason": "a pulse"}  # fmt: skip


def _host(h, net="null"):
    html = _js(f"EVI.hostHtml(H, {net})", H=h)
    return html, {k: _text(v).strip() for k, v in re.findall(r"<tr><td>([^<]+)</td><td>(.*?)</td></tr>", html)}


def test_the_clock_of_the_box_is_sourced_unsourced_or_unknown():
    html, f = _host(HOST, json.dumps(CLOCK["chrony"]))
    assert ">sourced<" in html and 'class="st ok"' in html and "S1 · PPS · PPS" in f["Source"]
    # Only the server that differs most, as in the monitor. The tooltip of the monitor names the other one.
    assert "−140 µs" in f["Network clock minus box"] and "server ntp-b" in f["Network clock minus box"]
    assert "ntp-a" not in html
    assert f["Jitter"].startswith("4 µs") and "±0.02 ppm" in f["Error of its rate"]
    html, f = _host({"absolute_ok": False, "jitter_us": 2300, "reason": "<i>"}, "undefined")
    assert ">unsourced<" in html and 'class="st part"' in html and f["Jitter"].startswith("2.3 ms")
    assert f["Source"] == f["Last answer"] == f["Error of its rate"] == "not known" and "&lt;i&gt;" in html
    assert f["Network clock minus box"] == "the page reads it"
    assert _host(HOST)[1]["Network clock minus box"] == "not known"
    assert "unknown" in _host(None)[0] and "sourced" not in _host(None)[0]


def test_a_zero_is_a_reading_and_a_hole_is_none():
    _, f = _host({**HOST, "jitter_us": 0, "chrony_skew_ppm": 0})
    assert f["Jitter"].startswith("0 µs") and "±0 ppm" in f["Error of its rate"]
    _, f = _host({**HOST, "jitter_us": None, "chrony_skew_ppm": None})
    assert f["Jitter"] == f["Error of its rate"] == "not known"


# ── the late packets ────────────────────────────────────────────────────────────────────────────────────


def test_the_rows_have_the_order_and_the_answers_of_the_monitor():
    page, mon, say = _js("[EVI.kindsHtml(T, 900), MON.nTmAnswer(T.kinds[5]), MON.nTmSay(T)]", T=TIMING)
    rows = [[_text(c) for c in re.findall(r"<td[^>]*>(.*?)</td>", r)] for r in re.findall(r"<tr>(<td.*?)</tr>", page)]
    order = ["First", "Second", "Small one", "Below chance", "The same minute (the control)", "Too few"]
    # Each row has the grade of the timing, as each row of the monitor has.
    assert page.count('class="ev ev-experimental"') == len(rows) and all("experimental" in r[1] for r in rows)
    assert [r[0] for r in rows] == order and rows[0][1].endswith(mon) and say in _text(page)
    assert rows[0][2:] == ["18.4 %", "1310", "190", "120"]
    assert rows[3][2] == "none" and rows[5][1].endswith("Not judged: 4 events") and rows[5][2:5] == ["none"] * 3
    assert "2 night folders with 20 h" in page and "needs 20 events" in page and "slowest 1 %" in page
    assert "2,000 times" in page and "weakest 10 %" in page


@pytest.mark.parametrize("width", [300, 900])
def test_the_picture_has_one_scale_and_no_bar_for_a_row_without_an_answer(width):
    svg = _js('EVI.kindsHtml(T, W).match(/<svg viewBox="0 0 (?:300|900).*?<\\/svg>/)[0]', T=TIMING, W=width)
    bars = [float(w) for w in re.findall(r'<rect [^>]*width="([\d.]+)"', svg)]
    ticks = {float(x) for x in re.findall(r'<line x1="([\d.]+)"', svg)}
    assert len(bars) == 5 and len(ticks) == 1 and "not judged: 4 events" in svg
    assert bars[0] / bars[1] == pytest.approx(1310 / 402, abs=0.02)
    assert max(ticks) < width and "NaN" not in svg
    left = 0 if width == 300 else 285
    assert (ticks.pop() - left) / bars[0] == pytest.approx(190.4 / 1310, abs=0.005)


def test_a_chance_that_is_larger_than_each_count_stays_in_the_picture():
    t = {**TIMING, "kinds": [_kind("One", nearLate=10, chance=40.0)]}
    svg = _js('EVI.kindsHtml(T, 900).match(/<svg viewBox="0 0 900.*?<\\/svg>/)[0]', T=t)
    bar, tick = re.search(r'<rect [^>]*width="([\d.]+)"', svg), re.search(r'<line x1="([\d.]+)"', svg)
    assert bar and tick and float(tick[1]) == 900 - 56
    assert (float(tick[1]) - 285) / float(bar[1]) == pytest.approx(4, abs=0.02)


def test_a_run_with_no_answer_says_so():
    t = {**TIMING, "verdict": {"status": "UNKNOWN", "reason": "no packet <b>"}, "nights": ["2031-03-14"]}
    t["kinds"], t["pairs"] = [TIMING["kinds"][0]], []
    kinds, pairs = _js("[EVI.kindsHtml(T, 900), EVI.pairsHtml(T)]", T=t)
    assert "No answer: no packet &lt;b&gt;." in kinds and "1 night folder with" in kinds and "NaN" not in kinds
    assert "No sensor gives a signal and a delay yet" in pairs


def test_a_pair_shows_its_value_and_the_range_of_chance():
    html = _js("EVI.pairsHtml(T)", T=TIMING)
    strap, band, ring = (_text(x) for x in html.split('<div class="pr">')[1:])
    assert "−0.41" in strap and "a weaker signal goes with more delay. Chance gives −0.08 to 0.09, 810 minutes" in strap
    assert " 0.05 " in band and "no clear link" in band
    assert "not judged: fewer than 500 minutes, 120 minutes" in ring and html.count("<svg") == 2
    assert html.count('class="ev ev-experimental"') == 2
    assert re.findall(r'<rect x="([\d.]+)" y="5" width="([\d.]+)"', html) == [("59.0", "41.0"), ("100.0", "5.0")]


# ── the studies ─────────────────────────────────────────────────────────────────────────────────────────


def test_a_study_has_a_link_only_when_the_box_serves_it():
    built = (ROOT / "tools" / "build-analysis.mjs").read_text(encoding="utf-8")
    served = set(re.findall(r"^ +'([^']+\.html)',?$", built, re.M))
    studies = _js("EVI.STUDIES")
    assert len(served) > 15 and len({s[0] for s in studies}) == len(studies) == 12
    assert [s[0] for s in studies if s[3] and s[3] not in served] == []
    html = _js("EVI.studiesHtml()")
    assert html.count("<a ") == 10 and html.count("not on this box") == 2
    gates = _js("EVI.gatesHtml()")
    assert gates.count("<tr>") == 5 and "<a " not in gates


# ── the started page ────────────────────────────────────────────────────────────────────────────────────


def test_the_started_page_draws_each_part_and_asks_once():
    got, calls, off = _page(f"[{_ALL}, CALLS, ELS.metrics.hidden]")
    assert off is False and got["banner"] == "" and "regMsg" not in got
    assert got["mt"].count("data-m=") == sum(len(r) for r in _js("REG").values())
    assert got["one"] and got["mt"].count('class="sel"') == 1 and "ntp-b" in got["hc"]
    assert "First" in got["kd"] and "Strap" in got["pr"] and "experimental" in got["c2"] and got["sd"] and got["gt"]
    assert sorted(c for c in calls if "summary" not in c) == ["GET /api/clock", "GET /api/timing"]


def test_a_click_shows_a_metric_and_sets_the_address():
    one, calls = _page("[ELS.one.innerHTML, CALLS]", "pick('OxyDex/odi4')")
    assert "ODI-4 · OxyDex" in one and "address #/OxyDex/odi4" in calls and "scroll one" in calls
    same = _page("[ELS.one.innerHTML, CALLS.some(c => c.startsWith('address'))]", "pick(null)")
    assert "CPAPDex" in same[0] and same[1] is False


def test_the_address_names_a_metric():
    look = "[ELS.one.innerHTML, ELS.mt.innerHTML]"
    one, rows = _page(look, hash_="#/OxyDex/odi4")
    # On a phone the facts stand below the list, so the page goes to them.
    assert _page("CALLS", hash_="#/OxyDex/odi4").count("scroll one") == 1 and "scroll one" not in _page("CALLS")
    assert "ODI-4 · OxyDex" in one and 'data-m="OxyDex/odi4" class="sel"' in rows
    for bad in ("#/OxyDex/none", "#/%E0%A4%A", "#clocks"):
        assert "· CPAPDex" in _page(look, hash_=bad)[0], bad
    assert "ODI-4 · OxyDex" in _page(look, "location.hash = '#/OxyDex/odi4'")[0]


def test_the_search_draws_the_rows_and_one_of_them_takes_the_keyboard():
    look = "[ELS.mc.innerHTML, ELS.mt.innerHTML]"
    say, rows = _page(look, "ELS.q.value = 'odi-4'; ELS.q.oninput()")
    n = rows.count("data-m=")
    assert re.fullmatch(rf"{n} of \d+ entries\.", say) and 0 < n < 20 and rows.count('tabindex="0"') == 1
    say, rows = _page(look, "ELS.q.value = 'zzz'; ELS.q.oninput()")
    assert say.startswith("0 of ") and "No metric has this name" in rows


def test_the_arrows_move_through_the_rows():
    plant = (
        "const mk = m => { const b = {tabIndex: -1, focus(){ CALLS.push('focus ' + m) }};"
        " return {dataset: {m}, className: '', offsetTop: 0, querySelector: () => b}; };\n"
        "const ROWS = ['OxyDex/odi4', 'OxyDex/odi3'].map(mk);\n"
        "document.querySelectorAll = s => s === '[data-m]' ? ROWS : [];\n"
        "const arrow = (key, i) => ELS.mt.onkeydown({key, target: {closest: () => ROWS[i]}, preventDefault(){ CALLS.push('held') }});\n"
    )
    look = "[CALLS.filter(c => /focus|held|address/.test(c)), ROWS.map(r => [r.className, r.querySelector().tabIndex])]"
    down, up = (["held", f"address #/OxyDex/{m}", f"focus OxyDex/{m}"] for m in ("odi3", "odi4"))
    assert _page(look, "arrow('ArrowDown', 0)", plant=plant) == [down, [["", -1], ["sel", 0]]]
    assert _page(look, "arrow('ArrowUp', 1)", plant=plant) == [up, [["sel", 0], ["", -1]]]
    for past in ("arrow('ArrowDown', 1)", "arrow('ArrowUp', 0)", "arrow('a', 0)"):
        assert _page(look, past, plant=plant)[0] == [], past


def test_the_list_goes_to_the_selected_row_after_a_search():
    plant = (
        "const mk = (m, offsetTop) => ({dataset: {m}, className: '', offsetTop, querySelector: () => ({})});\n"
        "let ROWS = [mk('OxyDex/odi3', 100), mk('OxyDex/odi4', 900)];\n"
        "document.querySelectorAll = s => s === '[data-m]' ? ROWS : [];\n"
    )
    one = "ROWS = [mk('OxyDex/odi3', 20)]; ELS.q.oninput()"
    both = "ROWS = [mk('OxyDex/odi3', 100), mk('OxyDex/odi4', 900)]; ELS.q.oninput()"
    assert _page("ELS.ml.scrollTop", hash_="#/OxyDex/odi4", plant=plant) == 840
    assert _page("ELS.ml.scrollTop", one, hash_="#/OxyDex/odi4", plant=plant) == 0
    assert _page("ELS.ml.scrollTop", one, both, hash_="#/OxyDex/odi4", plant=plant) == 840


def test_registries_that_did_not_arrive_give_no_grade():
    got = _page(_ALL, scripts=_RULES + _read(PAGE + ".js"))
    assert "The registries did not arrive" in got["regMsg"] and not {"gr", "dt", "one", "metrics"} & set(got)
    # The page shows the metrics only after it drew them.
    assert 'id="metrics" hidden' in _read(PAGE + ".html")
    assert "First" in got["kd"] and "ntp-b" in got["hc"]


def test_a_fault_of_one_part_stays_in_that_part():
    got = _page(_ALL, api__timing=500, api__clock=500)
    assert "The timing" in got["kd"] and "The timing" in got["pr"] and got["c2"] == ""
    assert "not known" in got["hc"] and got["mt"]
    got = _page(_ALL, api__timing=404)
    assert "the daily job did not write it" in got["kd"] and "the daily job did not write it" in got["pr"]


def test_an_answer_that_did_not_arrive_is_asked_again_but_not_an_absent_one():
    plant = "const st0 = setTimeout; globalThis.setTimeout = (f, ms) => st0(f, ms === 10000 ? 50 : ms);\n"
    look = "[CALLS.filter(c => c.includes('timing')).length, ELS.kd.innerHTML.includes('First')]"
    assert _page(look, "await wait(300)", plant=plant, api__timing=[500, TIMING]) == [2, True]
    assert _page(look, "await wait(300)", plant=plant, api__timing=404) == [1, False]
    # The mark is in the same step: a timer that the page leaves behind fires after it, and the event asks nothing.
    n = "CALLS.filter(c => c.includes('timing')).length"
    stop = f"globalThis.before = {n}; document.hidden = true; fire('visibilitychange', {{}})"
    assert _page(f"{n} - before", stop, "await wait(300)", plant=plant, api__timing=500) == 0
    # A page that opens in the background asks one time.
    assert _page(n, "await wait(300)", plant=plant + "document.hidden = true;\n", api__timing=500) == 1


def test_the_page_has_one_open_request_for_its_figures():
    plant = (
        "const f1 = fetch; let open_ = 0, most = 0;\n"
        "const slow = async (u, o) => { if (u.includes('summary')) return f1(u, o); most = Math.max(most, ++open_);"
        " await wait(80); open_--; return f1(u, o); };\n"
    )
    scripts = _SCRIPTS.replace("await fetch(", "await slow(")
    back = "document.hidden = true; fire('visibilitychange', {}); document.hidden = false; fire('visibilitychange', {})"
    look = "[most, CALLS.filter(c => c.includes('timing')).length, ELS.kd.innerHTML.includes('First')]"
    early = plant + f"setTimeout(() => {{ {back} }}, 30);\n"
    assert _page(look, "await wait(300)", plant=early, scripts=scripts) == [1, 1, True]
    # The page asks again later: a finished answer leaves the way open.
    late = "const d0 = Date.now; Date.now = () => d0() + 400000; " + back
    assert _page(look, "await wait(200)", late, "await wait(200)", plant=plant, scripts=scripts) == [1, 2, True]


def test_an_offset_of_the_network_clock_goes_when_a_later_answer_is_absent():
    late = (
        "const d0 = Date.now; Date.now = () => d0() + 400000;"
        " document.hidden = true; fire('visibilitychange', {}); document.hidden = false; fire('visibilitychange', {})"
    )
    look = "ELS.hc.innerHTML"
    assert "ntp-b" in _page(look, api__clock=[CLOCK, 500])
    gone = _page(look, late, api__clock=[CLOCK, 500])
    assert "ntp-b" not in gone and "not known" in gone


def test_a_page_that_comes_back_reads_old_figures_again():
    n = "CALLS.filter(c => c.includes('timing')).length"
    back = "document.hidden = true; fire('visibilitychange', {}); document.hidden = false; fire('visibilitychange', {})"
    assert _page(n, back) == 1
    assert _page(n, "const d0 = Date.now; Date.now = () => d0() + 400000; " + back) == 2


def test_a_new_width_draws_the_picture_again():
    look = 'ELS.kd.innerHTML.match(/<svg viewBox="0 0 (\\d+)/)[1]'
    assert (_page(look), _page(look, "ELS.kd.clientWidth = 390; fire('resize', {})")) == ("876", "366")


def test_a_text_from_the_box_cannot_become_markup():
    bad = "<img src=x>"
    t = copy.deepcopy(TIMING)
    t["evidence"] = bad
    for k in t["kinds"]:
        k.update(label=bad)
    t["kinds"][0]["reason"] = t["pairs"][2]["reason"] = bad
    for p in t["pairs"]:
        p.update(name=bad, minutes=bad)
    t["rules"].update(minEvents=bad, beforeS=bad, afterS=bad)
    dev = [{**d, "name": bad, "clock_rate_windows": bad} for d in DEVICES]
    host = {**HOST, "server": bad, "time_source": bad, "reason": bad, "chrony_skew_ppm": bad}
    clock = {"chrony": {"sources": [{"mode": "server", "name": bad, "offset_s": 1, "state": bad}]}}
    got = _page(_ALL, api__summary=_state(devices=dev, host_clock=host), api__timing=t, api__clock=clock)
    for k, h in got.items():
        assert "<img" not in h, k
    for k in ("ct", "hc", "kd", "pr"):
        assert "&lt;img" in got[k], k
