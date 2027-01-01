# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Michal Planicka
"""The Analysis page of the workbench against the Nights view of the monitor.

The page has no rule of its own for the files of an analyzer, the state of a fused page or a figure of a trend. These
tests give one reply of the box to the rules of the monitor and to the page, and compare the two. All nights, devices
and values are made up."""

from __future__ import annotations

import copy
import json
import re
from pathlib import Path
from typing import Any

import pytest

import workbench
from test_webmon_api import _mk, _serve
from test_workbench import MONITOR, _read, _state, _timeline
from test_workbench_sessions import _DOM, _STUB, H10, NIGHT, P, RING, VER, VERDICT, _node, _row, _run, _text

PAGE = "workbench-analysis"
MUSE = P + "Muse_S_x_RAW.txt"
# The full address of an opened window, without the stamp `v` of the clock: only its part after `?` separates two fused
# pages.
_DOM = _DOM.replace("u.split('?')[0]), {})", r"u.replace(/([?&])v=\d+&?/, '$1')), {})").replace(
    "dataset.page = 'sessions'", "dataset.page = 'analysis'"
)
assert "'open ' + u.replace" in _DOM and "'analysis'" in _DOM
_SCRIPTS = workbench.analysis_script(MONITOR) + _read("workbench.js") + _read(PAGE + ".js")
# The fields that the index derives for the fused tab.
DERIVED = ("3 corner hat", "PAT", "PAT fused", "Event response", "Mask leak", "Breathing rate", "Clocks")


def _night(**kw):
    """A night with each input, a start of its own and each derived field."""
    return _row(
        **{
            "arrival": [H10 + "PMDARRIVAL.csv"],
            "host_clock": [P + "Tepna_x_CLOCK.csv"],
            "OxyDex": _node([RING + "SPO2.csv"]),
            "MotionDex": _node([H10 + "ACC.txt", VER + "ACC.txt"]),
            "EEGDex": _node([MUSE]),
            "Integrator": {"files": [H10 + "ECG.txt", RING + "SPO2.csv"], "loadable": True, "bytes": 9_000_000},
            **dict.fromkeys(DERIVED, True),
            **kw,
        }
    )


def _rec(name, **files):
    return {"recording": name, "files": files, "arrival": [], "sidecars": []}


NIGHTS = {
    "each input": _night(),
    "no derived field": _night(Integrator=None, **dict.fromkeys(DERIVED, False)),
    "no chest strap": _night(
        Integrator=_node([VER + "PPG.txt"], bytes=5),
        ECGDex=None,
        PulseDex=None,
        MotionDex=_node([VER + "ACC.txt"]),
        **{"PAT": False, "3 corner hat": False},
    ),
    "files that do not load": _night(
        ECGDex={**_node([H10 + "ECG.txt"]), "loadable": False},
        Integrator={"files": ["a"], "loadable": False, "bytes": 5},
    ),
    "one recording": _night(
        recordings=[
            _rec(
                NIGHT,
                ECGDex=[H10 + "late_ECG.txt"],
                PulseDex=[H10 + "late_RR.txt"],
                PPGDex=[VER + "late_PPG.txt"],
                OxyDex=[RING + "late_SPO2.csv"],
            ),
            _rec("2031-03-13"),
        ]
    ),
    "two recordings of other nights": _night(recordings=[_rec("2031-03-13"), _rec("2031-03-15")]),
    "recording now": _night(waits="recording"),
    "due": {"night": NIGHT, "error": "not computed yet", "waits": "due", "sessions": []},
    "unread": {"night": NIGHT, "error": "no access <b>", "sessions": []},
}


def _js(expr, **data):
    consts = "".join(f"const {k} = {json.dumps(v)};\n" for k, v in data.items())
    return _run(_STUB + _SCRIPTS + consts + f"console.log(JSON.stringify({expr}));")


def _weeks(*values):
    return [{"week": f"2031-0{1 + i // 4}-{1 + 7 * (i % 4):02d}", "n": 0 if v is None else 5, "value": v,
             "low": None if v is None else v - 2, "high": None if v is None else v + 2} for i, v in enumerate(values)]  # fmt: skip


def _fig(key, label, unit, grade, *values, **recent):
    now = {"moved": False, "before": 40.25, "after": 42.5, "nBefore": 20, "nAfter": 21, "reason": None}
    return {"key": key, "label": label, "unit": unit, "evidence": grade, "source": "a <made-up> source", "nights": 9,
            "last": NIGHT, "weeks": _weeks(*values), "recent": {**now, "codeChanged": False, **recent},
            "leftOut": {"too short": 2}}  # fmt: skip


_NO = {"moved": None, "before": None, "after": None, "reason": "only 3 nights after"}
TRENDS: dict[str, Any] = {
    "rules": {"minHours": 4, "spanDays": 28, "minNights": 10, "alpha": 0.01},
    "figures": [
        _fig("solid", "Solid nights", "%", "heuristic", 50, None, 70),
        _fig(
            "ahi", "Breathing events", "/h", "validated", 4, 5, 6, moved=True, before=4.5, after=6.5, codeChanged=True
        ),
        _fig("odi4", "Oxygen dips", "/h", "emerging", None, None, None, **_NO),
        _fig("rmssd", "Variability", "ms", "measured", 30, 40, 45),
    ],
    "cpap": {"changes": [], "days": 40, "reason": None},
}
CHANGED = copy.deepcopy(TRENDS)
CHANGED["cpap"]["changes"] = [
    {"date": "2031-02-02", "keys": ["pressure <b>"], "figures": {
        "solid": {"moved": False, "before": 50, "after": 60, "reason": None},
        "ahi": {"moved": True, "before": 4.5, "after": 6.5, "reason": None},
        "odi4": _NO, "rmssd": _NO}},
]  # fmt: skip
RUN_OK = {"schema": "tepna.stitch-run/1", "tool": "x", "at": "2031-03-14T09:10:11Z", "outcome": "ok", "reason": None,
          "resultAt": "2031-03-14T09:10:11Z"}  # fmt: skip


def _page(look, *steps, hash_="", plant="", **answers):
    """The value of `look` on the started page, after `steps`. Each step gets 60 ms for its answers."""
    a = {
        "/api/summary": _state(),
        "/api/nights": {"nights": [_night(night="2031-03-13"), _night()], "pending": 0},
        "/api/timeline": _timeline("floating"),
        "/api/trends": TRENDS,
        "/api/stitched/3corner/run": RUN_OK,
        f"/captures/{NIGHT}/SOLID-VERDICT.json": VERDICT,
        **{"/" + k.replace("__", "/"): v for k, v in answers.items()},
    }
    body = "".join(f"{s}; await wait(60);" for s in steps)
    return _run(
        f"const ANSWERS = {json.dumps(a)}, HASH = {json.dumps(hash_)};\n"
        + _DOM
        + plant
        + _SCRIPTS
        + f"(async () => {{ await wait(200); {body} console.log(JSON.stringify({look})); process.exit(0); }})();"
    )


# ── the server part ─────────────────────────────────────────────────────────────────────────────────────


def test_the_routes_serve_the_page_in_the_frame_of_the_overview(tmp_path):
    app, *_ = _mk(tmp_path)

    async def go(c):
        out = {}
        for name in (PAGE, PAGE + ".js", "workbench-fused.js"):
            for path in (f"/{name}", f"/monitor/{name}"):
                r = await c.get(path)
                assert r.status == 200 and "no-cache" in r.headers["Cache-Control"], path
                out[path] = await r.text()
        return out

    got = _serve(app, go)
    page = got["/" + PAGE]
    assert page == got["/monitor/" + PAGE] and '<body data-page="analysis">' in page
    assert page.count(' aria-current="page"') == 1 and f'href="{PAGE}" aria-current="page"' in page
    assert got["/workbench-fused.js"] == workbench.analysis_script(MONITOR)
    for asked in re.findall(r'(?:src|href)="(workbench[\w.-]*)(?:#\w+)?"', page):
        assert asked in workbench.FILES
    ids = re.findall(r'\bid="([^"]+)"', page)
    assert len(ids) == len(set(ids)) and {"banner", "pill", "theme", "footHost", "footClock"} <= set(ids)
    used = set(re.findall(r"(?:put|\$|fail)\('(\w+)'", _read(PAGE + ".js")))
    assert used and used <= set(ids)


def test_the_page_asks_for_nothing_from_outside():
    for name in (PAGE + ".html", PAGE + ".js"):
        assert not re.search(r"https?://|@import|//cdn", _read(name)), name


def test_the_script_holds_the_rules_of_the_fused_tab():
    """Called in the test, so the mutation check sees the call. Only the tuple of this page holds these names."""
    text = workbench.analysis_script(MONITOR)
    assert "function nFusCell(" in text and "function nTrHtml(" in text
    assert "nFusCell" not in workbench.nights_script(MONITOR)


def test_the_rules_are_the_text_of_the_monitor():
    lines = set(MONITOR.splitlines())
    for name in workbench.ANALYSIS_NAMES:
        assert all(ln in lines for ln in workbench._cut(MONITOR, name).splitlines()), name


# ── the same files and the same states as the Nights view ───────────────────────────────────────────────


@pytest.mark.parametrize("name", NIGHTS)
def test_each_card_has_the_state_of_the_cell_of_the_monitor(name):
    cells, cards = _js("[MON.NIGHT_FUSED.map(f => MON.nFusCell(n, f)), ANA.cardsOf(n)]", n=NIGHTS[name])
    apps, fused = cards
    assert len(apps) == 9 and len(fused) == len(cells) == 9
    stop = name in ("two recordings of other nights", "due", "unread")
    for h, c in zip(cells, fused):
        assert c["open"] == ("<button" in h and not stop), c["name"]
        assert (c["k"], c["word"]) == ("ok", "opens with this night") if c["open"] else c["k"] != "ok"
        if c["open"]:
            sent = re.search(r'data-node="([^"]*)"(?: data-view="([^"]*)")?', h)
            assert sent and [c["node"], c["view"]] == [sent[1], sent[2] or ""]
    for c in apps:
        v = NIGHTS[name].get(c["node"])
        assert c["open"] == bool(not stop and v and v["loadable"] and c["node"] not in ("HRVDex", "GlucoDex")), c[
            "name"
        ]


def test_a_card_that_does_not_open_says_why():
    got = _js("r.map(n => ANA.cardsOf(n).flat().map(c => [c.id, c.k, c.word, c.why]))", r=list(NIGHTS.values()))
    by = {name: {c[0]: c[1:] for c in cards} for name, cards in zip(NIGHTS, got)}
    assert by["no chest strap"]["ECGDex"] == ["none", "needs ECG", ""]
    assert by["no chest strap"]["PAT"][1] == "needs H10"
    assert by["no derived field"]["Clocks"][1] == "needs packet arrival log"
    assert by["no derived field"]["Integrator"][1] == "no inputs this night"
    assert all(c[0] == "unk" and "2031-03-13 and 2031-03-15" in c[2]
               for k, c in by["two recordings of other nights"].items() if k not in ("HRVDex", "GlucoDex"))  # fmt: skip
    assert by["unread"]["PAT"] == ["unk", "not indexed", "The box did not read this night (no access <b>)."]
    for cards in by.values():
        assert cards["HRVDex"][:2] == cards["GlucoDex"][:2] == ["none", "needs a different input"]


def test_a_night_that_still_records_does_not_say_that_an_input_is_missing():
    n = _night(waits="recording", ECGDex=None, **{"PAT": False})
    cards = {c["id"]: c for c in _js("ANA.cardsOf(n).flat()", n=n)}
    wait = _js("MON.nWaits(n)", n=n)
    assert wait
    for k in ("ECGDex", "PAT"):
        assert (cards[k]["open"], cards[k]["k"], cards[k]["word"]) == (False, "unk", wait), k


@pytest.mark.parametrize("name", ["each input", "one recording"])
def test_a_click_gives_each_page_the_files_of_the_monitor(name):
    """The acceptance of the page: each analyzer gets the same files as today, in the same order, by name."""
    n = NIGHTS[name]
    shown = _js("ANA.cardsOf(n).flat().filter(c => c.open).map(c => [c.id, c.node, c.view])", n=n)
    assert len(shown) >= 12
    for ident, node, view in shown:
        want = _js("MON.nightFiles(n, node, MON.pickRecording(n).rec).files", n=n, node=node)
        steps = (
            f"click('[data-card]', {{card: {json.dumps(ident)}}})",
            "click('[data-open]', {open: ''})",
            "await wait(150)",
        )
        nights = {"nights": [n], "pending": 0}
        files, opened = _page("[FILES, CALLS.filter(c => c.startsWith('open '))]", *steps, api__nights=nights)
        assert want and sorted(files) == sorted(set(want)), ident
        theirs = _page(
            "[FILES, CALLS.filter(c => c.startsWith('open '))]",
            f"MON.openNight(MON.nRowKey(MON.nUnfoldRow({json.dumps(n)})), {json.dumps(node)}, {json.dumps(view)}).catch(() => {{}})",
            "await wait(150)",
            api__nights=nights,
        )
        assert [files, opened] == theirs and len(opened) == 1, ident
        assert (f"view={view}" in opened[0]) == bool(view), ident


def test_the_text_names_the_lines_that_a_page_reads():
    look = "ANA.cardsOf(n).flat().map(c => [c.id, ANA.sayHtml(n, c)])"
    say = {k: _text(v) for k, v in _js(look, n=NIGHTS["each input"])}
    assert say["ECGDex"].startswith("ECGDex reads ECG. Open")
    assert say["PPGDex"].startswith("PpgDex reads PPG of the Verity, PPG of the O2Ring. Open")
    assert say["Corner hat"].startswith("Corner hat reads ECG, PPG of the Verity, PPG of the O2Ring, SpO₂")
    assert say["Clocks"].startswith("Clocks reads the log of the packets that has no line here. Open")
    assert say["GlucoDex"] == "GlucoDex: needs a different input. It cannot open with this night."
    assert "Welltory" in say["HRVDex"] or "different input" in say["HRVDex"]
    assert _js("ANA.sayHtml(n, undefined)", n=_night()).startswith("Select an analyzer")


VPPI, RACC, MLOG = VER + "PPI.txt", RING + "ACCRAW.txt", P + "Muse_S_x_PMDARRIVAL.csv"


def _says(**kw):
    look = "ANA.cardsOf(n).flat().map(c => [c.id, ANA.sayHtml(n, c)])"
    return {k: _text(v).split(". ")[0] for k, v in _js(look, n=_night(**kw))}


def test_only_the_clocks_page_reads_the_log_of_the_packets():
    """PulseDex and MotionDex open with the files of the wrist or the ring alone, and the page names those files."""
    say = _says(PulseDex=_node([VPPI]), MotionDex=_node([VER + "ACC.txt"]))
    assert (say["PulseDex"], say["MotionDex"]) == (
        "PulseDex reads RR of the Verity",
        "MotionDex reads Motion of the Verity",
    )
    assert _says(MotionDex=_node([RACC]))["MotionDex"] == "MotionDex reads Motion of the O2Ring"
    other = _says(OxyDex=_node([P + "New_device_SPO2.csv"]))
    assert other["OxyDex"] == "OxyDex reads a file that has no line here"
    assert [k for k, v in other.items() if "packets" in v] == ["Clocks"]


def test_each_page_reads_its_own_signal_of_the_headband():
    """The box has one file of the headband, in the list of EEGDex and in the list of PpgDex."""
    say = _says(
        PPGDex=_node([VER + "PPG.txt", RING + "PPG.txt", MUSE]),
        arrival=[H10 + "PMDARRIVAL.csv", MLOG],
        sidecars=[P + "Muse_S_x_RAWRUNS.txt"],
    )
    assert say["EEGDex"] == "EEGDex reads EEG"
    for name in ("PPGDex", "Corner hat", "Hat fused", "PAT", "PAT fused"):
        assert "PPG of the Muse" in say[name] and "EEG" not in say[name], name
    assert say["Clocks"] == "Clocks reads the log of the packets that has no line here"
    assert all(
        "EEG" not in v and "Muse" not in v
        for k, v in _says(sidecars=[P + "Muse_S_x_RAWRUNS.txt"]).items()
        if k != "EEGDex"
    )


# ── the picture of the inputs ───────────────────────────────────────────────────────────────────────────


def test_each_input_has_one_line_with_its_state():
    pic = _js("ANA.inputsHtml(n, t, 900, null)", n=NIGHTS["each input"], t=_timeline("floating"))
    titles = re.findall(r"<title>([^<]*)</title>", pic)
    assert titles == [
        "ECG H10: recorded", "RR H10: recorded, times not known", "RR Verity: recorded, times not known", "Motion H10: recorded, times not known",
        "Motion Verity: recorded, times not known", "PPG Verity: recorded, times not known", "PPG O2Ring: recorded, times not known",
        "SpO₂ O2Ring: recorded, times not known", "CPAP AirSense: recorded, times not known",
        "EEG Muse: recorded, times not known", "Glucose CGM: no data",
    ]  # fmt: skip
    ecg = pic.split("<title>")[1]
    assert ecg.count('fill="var(--sig)"') == 2, "the silence between two parts stays open"
    assert pic.count("stroke-dasharray") == 9 and ">23:00<" in pic and ">06:00<" in pic


def test_a_part_with_losses_is_recorded_and_not_a_hole():
    t = _timeline("floating")
    t["devices"][0]["streams"]["ecg"]["states"][6] = "degraded"
    pic = _js("[t, u].map(x => ANA.inputsHtml(n, x, 900, null))", n=NIGHTS["each input"], t=_timeline("floating"), u=t)
    assert pic[0] == pic[1]


def test_a_page_without_the_times_does_not_draw_a_whole_night():
    wait, lost, bad = _js("[null, false, {...t, writer_offset: {frame: 'absolute', offset_sec: null}}].map(x => ANA.inputsHtml(n, x, 360, null))",
                          n=NIGHTS["each input"], t=_timeline("floating"))  # fmt: skip
    assert "the page reads the times" in wait and "The times did not arrive" in lost and "no clock time" in bad
    for h in (wait, lost):
        assert 'fill="var(--sig)"' not in h and ">23:00<" not in h
    unread = _js("ANA.inputsHtml(n, null, 900, null)", n=NIGHTS["unread"])
    assert unread.count("not read yet</title>") == 8 and "no data</title>" not in unread


def test_a_selected_page_makes_the_other_lines_faint():
    look = "(c => ANA.inputsHtml(n, t, 900, ANA.readsOf(n, c)))(ANA.cardsOf(n)[0][0])"
    pic = _js(look, n=NIGHTS["each input"], t=_timeline("floating"))
    assert re.findall(r'<g opacity="([\d.]+)">', pic) == ["1"] + ["0.25"] * 10
    for name in ("no chest strap", "files that do not load"):
        assert _js("ANA.readsOf(n, ANA.cardsOf(n)[0][0])", n=NIGHTS[name]) == [], name


# ── the trends ──────────────────────────────────────────────────────────────────────────────────────────


def test_each_trend_has_the_chart_the_text_and_the_grade_of_the_monitor():
    html, chart, say, all_ = _js("[ANA.trendHtml(t), t.figures.map(MON.nTrChart), t.figures.map(f => MON.nTrSay(f)), MON.nTrHtml(t)]", t=TRENDS)  # fmt: skip
    panes = html.split('<section class="pane">')[1:]
    assert len(panes) == 4
    for f, h, c, s in zip(TRENDS["figures"], panes, chart, say):
        assert s in _text(h) and (c in h if c else "No week has a figure." in h)
        word = "rule of thumb" if f["evidence"] == "heuristic" else f["evidence"]
        assert f"ev-{f['evidence']}" in h and word in _text(h) and "from a <made-up> source" in _text(h)
        assert re.findall(r"<details>.*?</details>", h, re.S)[0] in all_
    assert "42.5 %" in _text(panes[0]) or "43 %" in _text(panes[0])
    assert "no figure" in panes[2] and "last 28 days</span>" not in panes[2]


def test_a_new_shape_of_the_trends_of_the_monitor_is_a_fault():
    for cut in ("'<section>'", "'<details>'"):
        plant = f"(h => {{ try {{ MON.nTrHtml = t => h(t).replaceAll({cut}, '<p>'); return ANA.trendHtml(t) }} catch (e) {{ return e.message }} }})(MON.nTrHtml)"
        assert "new shape" in _js(plant, t=TRENDS)


def test_the_limits_of_a_trend_come_from_the_box():
    got = _js("ANA.ruleText({minHours: 3, spanDays: 21, minNights: 7})")
    assert "shorter than 3 h" in got and "last 21 days with the 21 days before" in got and "needs 7 nights" in got


def test_a_change_of_a_cpap_setting_has_a_table_and_no_cause():
    quiet, moved = _js("[ANA.cpapHtml(a), ANA.cpapHtml(b)]", a=TRENDS, b=CHANGED)
    assert _text(quiet).startswith(_js("MON.nTrSettings(a)", a=TRENDS)) and "<table" not in quiet
    rows = [_text(r) for r in moved.split("<tbody>")[1].split("</tr>")[:-1]]
    assert len(rows) == 4 and "pressure &lt;b&gt;" in moved
    assert rows[1].endswith("4.5 /h6.5 /hchanged") and rows[0].endswith("no clear change")
    assert "not compared, only 3 nights after" in rows[2] and moved.count('class="evw"') == 4


# ── 31 nights in one result, and the tools ──────────────────────────────────────────────────────────────


def test_an_old_result_is_never_the_result_of_a_refused_run():
    no = {**RUN_OK, "outcome": "refused", "reason": "too few <nights>", "resultAt": "2031-03-01T01:02:03Z"}
    look = "[ok, no, {...no, resultAt: null}, {...no, outcome: 'error', reason: null}, {fault: 'status 404'}, {fault: 'status 500'}, undefined].map(ANA.runHtml)"
    got = [_text(h) for h in _js(look, ok=RUN_OK, no=no)]
    assert got[0].endswith("2031-03-14 09:10 UTC")
    assert "refused" in got[1] and "too few <nights>. The result on its page is from 2031-03-01 01:02 UTC." in got[1]
    assert "There is no result." in got[2] and "no reason is recorded" in got[3] and "refused" not in got[3]
    assert "no run is recorded" in got[4] and "no answer (status 500)" in got[5] and "reading" in got[6]


def test_each_stitched_result_has_its_tool_of_the_monitor():
    links = set(re.findall(r"stitched-31d\.html\?tool=(\w+)", _js("ANA.stitchHtml({})")))
    assert links == set(re.findall(r"stitch:'(\w+)'", MONITOR)) | {"pat_h10_o2ring", "pat_verity_o2ring"}


def test_a_classic_result_is_not_called_fused():
    names = dict(_js("ANA.STITCHED"))
    assert all(("fused" in name) == k.endswith("_fused") for k, name in names.items())
    assert names["3corner"].endswith("classic")


def test_a_tool_has_a_link_only_when_the_box_serves_it():
    root = Path(__file__).resolve().parents[2]
    built = (root / "tools" / "build-analysis.mjs").read_text(encoding="utf-8")
    served = set(re.findall(r"^ +'([^']+\.html)',$", built, re.M))
    sync = (root / "capture-host" / "deploy" / "sync-apps.sh").read_text(encoding="utf-8")
    served |= set(re.findall(r'"([^"]+\.html)"', sync))
    assert len(served) > 30
    tools = _js("ANA.TOOLS")
    # `sync-apps.sh` takes the apps from the provenance records, so its text names no app.
    assert {t[0] for t in tools if t[3] and t[3] not in served} == {"Integrator"}
    # The day that the box serves one of the others, the page owes it a link.
    assert not {t[0] + ".html" for t in tools if not t[3]} & served
    html = _js("ANA.toolsHtml()")
    assert html.count("<a ") == 3 and html.count("not on this box") == 4


# ── the started page ────────────────────────────────────────────────────────────────────────────────────

_ALL = "Object.fromEntries(Object.entries(ELS).map(([k, e]) => [k, e.innerHTML]))"


def test_the_started_page_draws_the_newest_night():
    got, calls, back, hidden = _page(f"[{_ALL}, CALLS, ELS.toSess.href, [ELS.first.hidden, ELS.night.hidden]]")
    assert got["cNight"] == NIGHT and got["cStart"] == "22:40" and hidden == [True, False]
    assert "not solid" in got["cSolid"] and back == f"workbench-sessions#/{NIGHT}/22:40"
    assert got["an"].count("data-card=") == 9 and got["fu"].count("data-card=") == 9 and "<svg" in got["inp"]
    assert got["tr"].count("<section") == 4 and "2031-03-14 09:10 UTC" in got["sti"] and got["listMsg"] == ""
    asked = [c for c in calls if "/api/" in c and "summary" not in c]
    assert sorted(asked) == sorted({*asked}) and len(asked) == 9
    assert "GET /api/nights?n=120&lists=0" in asked and f"GET /api/timeline?night={NIGHT}&buckets=240" in asked


def test_a_card_is_selected_and_cleared():
    look = "[ELS.say.innerHTML, ELS.inp.innerHTML.includes('0.25')]"
    pick = "click('[data-card]', {card: 'ECGDex'})"
    assert _page(look, pick)[1] is True and "reads ECG" in _page(look, pick)[0]
    assert _page(look, pick, pick) == ["Select an analyzer. The picture then shows the inputs that it reads.", False]


def test_an_open_that_fails_says_so():
    scripts = "MON.openNight = () => Promise.reject(new Error('made up'))"
    steps = (scripts, "click('[data-card]', {card: 'ECGDex'})", "click('[data-open]', {open: ''})")
    assert _page("[ELS.toast.textContent, ELS.toast.className]", *steps) == ["ECGDex did not open: made up", "err"]


def test_the_address_chooses_the_night():
    look = "[ELS.cNight.innerHTML, ELS.nightMsg.innerHTML]"
    assert _page(look, hash_="#/2031-03-13/22:40") == ["2031-03-13", ""]
    name, say = _page(look, hash_="#/1999-01-01<img>")
    assert name == NIGHT and "no night 1999-01-01&lt;img&gt;" in say
    assert _page(look, "location.hash = '#/2031-03-13/22:40'")[0] == "2031-03-13"


_SLOW = (
    "const f0 = fetch, held = []; let most = 0, now_ = 0;\n"
    "const fetch2 = async (u, o) => { if (!u.includes('timeline')) return f0(u, o); now_++; most = Math.max(most, now_);"
    " await new Promise(ok => setTimeout(ok, 120)); now_--; return f0(u, o); };\n"
)


def test_the_page_holds_one_request_for_the_times():
    """A build of the times takes the box seconds. The nights between two answers are not asked."""
    days = [f"2031-03-{d:02d}" for d in range(3, 15)]
    nights = {"nights": [_night(night=d, recording_start=d + "T22:40") for d in days], "pending": 0}
    steps = [f"location.hash = '#/{d}/22:40'" for d in reversed(days[:-1])]
    a = {"/api/summary": _state(), "/api/nights": nights, "/api/timeline": _timeline("floating"), "/api/trends": TRENDS}
    body = "; ".join(steps)
    asked, most = _run(
        f"const ANSWERS = {json.dumps(a)}, HASH = '';\n"
        + _DOM
        + _SLOW
        + _SCRIPTS.replace("await fetch(", "await fetch2(")
        + f"(async () => {{ await wait(60); {body}; await wait(500);"
        " console.log(JSON.stringify([CALLS.filter(c => c.includes('timeline')).map(c => c.match(/night=([\\d-]+)/)[1]), most])); process.exit(0); })();"
    )
    assert asked == [NIGHT, days[0]] and most == 1


def test_a_new_night_does_not_keep_the_times_of_the_last_night():
    nights = {"nights": [_night(night="2031-03-13"), _night()], "pending": 0}
    a = {"/api/summary": _state(), "/api/nights": nights, "/api/timeline": _timeline("floating"), "/api/trends": TRENDS}
    drawn = "drawn.push([ELS.cNight.innerHTML, ELS.inp.innerHTML.includes('>23:00<'), ELS.inp.innerHTML.includes('the page reads the times')])"
    assert _run(
        f"const ANSWERS = {json.dumps(a)}, HASH = '';\n"
        + _DOM
        + _SLOW
        + _SCRIPTS.replace("await fetch(", "await fetch2(")
        + f"(async () => {{ const drawn = []; await wait(400); {drawn}; location.hash = '#/2031-03-13/22:40'; {drawn};"
        f" await wait(400); {drawn}; console.log(JSON.stringify(drawn)); process.exit(0); }})();"
    ) == [[NIGHT, True, False], ["2031-03-13", False, True], ["2031-03-13", True, False]]


def test_the_address_of_the_trends_is_found_again_when_the_page_has_grown():
    look = "CALLS.filter(c => c === 'scroll trends').length"
    assert _page(look, hash_="#trends") == 2, "after the list and after the trends"
    assert _page(look) == 0
    for move in ("wheel", "touchstart", "keydown", "pointerdown"):
        again = (
            "const n0 = "
            + look
            + f"; fire('{move}', {{target: {{tagName: 'BODY', closest: () => null}}}}); document.hidden = true; fire('visibilitychange', {{}})"
        )
        again += "; const now0 = Date.now; Date.now = () => now0() + 9e5; document.hidden = false; fire('visibilitychange', {})"
        assert _page(f"[n0, {look}]", again, hash_="#trends") == [2, 2], move


def test_times_that_did_not_arrive_are_asked_again_but_not_after_an_absent_night():
    plant = "const st0 = setTimeout; globalThis.setTimeout = (f, ms) => st0(f, ms === 10000 ? 50 : ms);\n"
    look = "[CALLS.filter(c => c.includes('timeline')).length, ELS.inp.innerHTML.includes('did not arrive')]"
    n, lost = _page(look, "await wait(300)", plant=plant, api__timeline=[500, _timeline("floating")])
    assert n == 2 and not lost
    assert _page(look, "await wait(300)", plant=plant, api__timeline=404) == [1, True]


def test_a_fault_of_one_part_stays_in_that_part():
    got = _page(_ALL, api__trends=500, api__stitched__3corner__run=500)
    assert "The trends" in got["tr"] and "The trends" in got["cpap"] and "no answer (status 500)" in got["sti"]
    assert got["an"].count("data-card=") == 9
    assert "the daily job did not write them" in _page(_ALL, api__trends=404)["tr"]
    got = _page(_ALL, api__nights=500)
    assert "The list of nights" in got["listMsg"] and got["tr"].count("<section") == 4
    none, off = _page("[ELS.listMsg.innerHTML, ELS.night.hidden]", api__nights={"nights": [], "pending": 0})
    assert "No night is recorded yet" in none and off is True


def test_a_hidden_page_asks_nothing_and_a_pending_index_is_read_again():
    plant = "const st0 = setTimeout; globalThis.setTimeout = (f, ms) => st0(f, ms === 60000 ? 50 : ms);\n"
    look = "CALLS.filter(c => c.includes('/api/nights')).length"
    row = {"nights": [_night()], "pending": 1}
    assert _page(look, "await wait(200)", plant=plant, api__nights=[row, {**row, "pending": 0}]) == 2
    stop = "document.hidden = true; fire('visibilitychange', {})"
    mark = f"globalThis.before = {look}"
    assert _page(f"{look} - before", stop, mark, "await wait(200)", plant=plant, api__nights=row) == 0
    times = "CALLS.filter(c => c.includes('timeline')).length"
    assert _page(times, stop, "location.hash = '#/2031-03-13/22:40'") == 1


def test_a_verdict_that_did_not_arrive_is_asked_again():
    path = f"/captures/{NIGHT}/SOLID-VERDICT.json"
    plant = "const st0 = setTimeout; globalThis.setTimeout = (f, ms) => st0(f, ms === 60000 ? 50 : ms);\n"
    row = {"nights": [_night()], "pending": 1}
    look = f"[CALLS.filter(c => c.includes('{path}')).length, ELS.cSolid.innerHTML]"
    nights = [row, {**row, "pending": 0}]
    n, says = _page(look, "await wait(300)", plant=plant, api__nights=nights, **{path[1:]: [500, VERDICT]})
    assert n == 2 and "not solid" in says


def test_a_text_from_the_box_cannot_become_markup():
    bad = "<img src=x>"
    n = _night(night=NIGHT, recording_start=NIGHT + "T" + bad, recordings=[_rec(bad), _rec("2031-03-13")])
    run = {**RUN_OK, "outcome": "error", "reason": bad, "at": bad, "resultAt": bad}
    trends = copy.deepcopy(CHANGED)
    for f in trends["figures"]:
        f.update(label=bad, source=bad, unit=bad, leftOut={bad: 2})
        f["recent"]["reason"] = bad
    trends["cpap"]["changes"][0].update(date=bad, keys=[bad])
    trends["rules"] = dict.fromkeys(trends["rules"], bad)
    answers: dict[str, Any] = {"api__nights": {"nights": [n], "pending": 0}, "api__trends": trends}
    got = _page(_ALL, "click('[data-card]', {card: 'PAT'})", api__stitched__3corner__run=run, **answers)
    for k, h in got.items():
        assert "<img" not in h, k
    assert "&lt;img" in got["tr"] and "&lt;img" in got["cpap"] and "&lt;img" in got["sti"] and "&lt;img" in got["say"]
