# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Michal Planicka
"""The Sessions page of the workbench against the Nights view of the monitor.

The page has no rule of its own for a state, an hour, a part or a file list. These tests give one reply of the box to
the monitor's rules and to the page, and compare the two. All nights, devices and values are made up."""

from __future__ import annotations

import html as html_lib
import json
import re
import shutil
import subprocess
from typing import Any

import pytest

import workbench
from test_webmon_api import _mk, _serve
from test_workbench import MONITOR, _read, _state, _timeline

PAGE = "workbench-sessions"
NIGHT = "2031-03-14"
P = f"captures/{NIGHT}/"
H10, VER, RING = P + "Polar_H10_x_", P + "Polar_VeritySense_x_", P + "Wellue_O2Ring-S_x_"


def _node(files, hours: Any = 8.0, cov: Any = 0.98, **kw):
    lost = {
        "gaps_s": 576,
        "span_s": 28800,
        "pieces": 1,
        "between_s": 0,
        "break_s": 0,
        "fragments": 3,
        "bytes": 9_000_000,
    }
    return {"files": files, "loadable": True, "hours": hours, "coverage": cov, **lost, **kw}  # fmt: skip


def _row(**kw):
    return {
        "night": NIGHT,
        "recording_start": NIGHT + "T22:40",
        "sessions": [{"start": NIGHT + "T22:40", "end": "2031-03-15T06:40"}],
        "arrival": [],
        "sidecars": [H10 + "ECGRUNS.txt"],
        "ECGDex": _node([H10 + "ECG.txt"]),
        "PulseDex": _node([H10 + "RR.txt", VER + "PPI.txt"]),
        "PPGDex": _node([VER + "PPG.txt", RING + "PPG.txt"], 5.0, 0.7, pieces=2, between_s=140, primaries=3),
        "OxyDex": _node([RING + "SPO2.csv"], 2.0, 0.3),
        "CPAPDex": _node(["cpap/20310314/x_BRP.edf"], 7.0, None, gaps_s=None, span_s=None, fragments=None, pieces=None),
        **kw,
    }


_WEAR = {"worn_s": 0, "worn_held_s": 0, "unworn_s": 9000, "unknown_s": 0, "unworn_held_s": 0}
ROWS = {
    "usual": _row(),
    "clock went back": _row(ECGDex=_node([H10 + "ECG.txt"], None, None, reason="clock-seam", fragments=None)),
    "a break": _row(ECGDex=_node([H10 + "ECG.txt"], pieces=2, break_s=4000)),
    "not worn": _row(ECGDex=_node([H10 + "ECG.txt"], wear=_WEAR)),
    "no row count": _row(ECGDex=_node([H10 + "ECG.txt"], 8.0, None, fragments=None, pieces=None)),
    "an unread piece": _row(ECGDex=_node([H10 + "ECG.txt"], 3.0, None, reason="piece-unread", fragments=None)),
    "ring PPG only": _row(PulseDex=None, PPGDex=_node([RING + "PPG.txt"])),
    "recording": _row(waits="recording", ECGDex=_node([H10 + "ECG.txt"], None, None, pending=True)),
    "open": _row(waits="open", ECGDex=_node([H10 + "ECG.txt"], None, None, pending=True)),
    "due": {"night": NIGHT, "error": "not computed yet", "waits": "due", "sessions": []},
    "unread": {"night": NIGHT, "error": "no access", "sessions": []},
}

_STUB = """
const document = {createElement: () => ({className:'', textContent:'', innerHTML:'', style:{}, hidden:false})};
"""
# A document that keeps each element by its name, and each listener, so a test can press a key or click.
_DOM = """
const ELS = {}, ON = {}, CALLS = [], FILES = [];
const el = () => ({className:'', textContent:'', innerHTML:'', style:{}, dataset:{}, hidden:false, clientWidth:900, value:'',
  offsetLeft:0, open:false, classList:{toggle(){}, contains(){return false}}, showModal(){this.open=true}, close(){this.open=false},
  scrollIntoView(){CALLS.push('scroll ' + Object.keys(ELS).find(k => ELS[k] === this))}, focus(){}});
const body = el(); body.dataset.page = 'sessions';
const on = (n, f) => (ON[n] ||= []).push(f);
const document = {createElement: el, getElementById: id => ELS[id] ||= el(), body, hidden: false,
  addEventListener: on, querySelectorAll: () => []};
const addEventListener = on;
const localStorage = {getItem: () => null, setItem(){}};
const location = {h: HASH, get hash(){return this.h}, set hash(v){this.h = v; for (const f of ON.hashchange) f()}};
const window = {open: u => (CALLS.push('open ' + u.split('?')[0]), {})};
const fire = (n, e) => { for (const f of ON[n] || []) f(e) };
const key = k => fire('keydown', {key: k, target: {tagName: 'BODY'}, preventDefault(){}});
const click = (sel, data) => fire('click', {target: {closest: s => s === sel ? {dataset: data} : null}, preventDefault(){}});
// In ten parts: a busy machine that stops the program for a moment then loses one part, and a timer that the page set
// after the stop still ends first.
const wait = async ms => { for (let i = 0; i < 10; i++) await new Promise(r => setTimeout(r, ms / 10)); };
const fetch = async (url, opt) => {
  const path = url.split('?')[0];
  CALLS.push((opt && opt.method || 'GET') + ' ' + url + (opt && opt.body ? ' ' + opt.body : ''));
  if (path.startsWith('/captures/') && !path.endsWith('.json')) { if (!(opt && opt.method)) FILES.push(decodeURIComponent(path.slice(10))); return {ok:true, status:200, blob: async () => new Blob(['x'])}; }
  let a = ANSWERS[path];
  if (Array.isArray(a)) a = a.length > 1 ? a.shift() : a[0];
  if (a === undefined) { if (path.endsWith('.json')) return {ok:false, status:404, json: async () => ({})}; throw new Error('refused'); }
  if (typeof a === 'number') return {ok:false, status:a, json: async () => ({})};
  return {ok:true, status:200, json: async () => a};
};
"""


def _run(prog):
    node = shutil.which("node")
    if not node:  # pragma: no cover - CI always has node; a dev box might not
        pytest.skip("node is not installed")
    # Over standard input: the two scripts are longer than one argument of a command may be.
    r = subprocess.run([node, "-"], input=prog, capture_output=True, encoding="utf-8", timeout=30)
    assert r.returncode == 0, r.stderr[-2000:]
    return json.loads(r.stdout)


_SCRIPTS = workbench.nights_script(MONITOR) + _read("workbench.js") + _read(PAGE + ".js")


def _js(expr, **data):
    """The value of one JavaScript expression over the scripts of the page and `data`. The page does not start."""
    consts = "".join(f"const {k} = {json.dumps(v)};\n" for k, v in data.items())
    return _run(_STUB + _SCRIPTS + consts + f"console.log(JSON.stringify({expr}));")


def _page(look, *steps, hash_="", plant="", **answers):
    """The value of `look` on the started page, after `steps`. Each step gets 60 ms for its answers."""
    a = {
        "/api/summary": _state(),
        "/api/nights": {"nights": [_row(night="2031-03-13"), _row()], "pending": 0},
        "/api/timeline": _timeline("floating"),
        "/api/timing": TIMING,
        "/api/probe-night": {"night": NIGHT, "on": False, "marker_on": None, "journal_armed": False, "source": None},
        f"/captures/{NIGHT}/SOLID-VERDICT.json": VERDICT,
        **{"/" + k.replace("__", "/").replace("_", "-"): v for k, v in answers.items()},
    }
    body = "".join(f"{s}; await wait(60);" for s in steps)
    return _run(
        f"const ANSWERS = {json.dumps(a)}, HASH = {json.dumps(hash_)};\n"
        + _DOM
        + plant
        + _SCRIPTS
        + f"(async () => {{ await wait(200); {body} console.log(JSON.stringify({look})); process.exit(0); }})();"
    )


VERDICT = {
    "status": "FAIL",
    "result": {
        "devices": {
            "Polar H10 00AABBCC": {"status": "PASS", "reasons": []},
            "Ring": {"status": "FAIL", "reasons": ["a", "b", "c", "d", "e", "f", "g <b>"]},
        }
    },
}
TIMING = {
    "hours": [18, 34],
    "binSeconds": 300,
    "lanes": [
        {"dev": "h", "name": "Chest strap: the delay", "unit": "ms", "low": False, "steps": [10, 20, 30, 40]},
        {"dev": "s", "name": "Chest strap: the signal", "unit": "dBm", "low": True, "steps": [-60, -70, -80, -90]},
    ],
    "rows": [{"night": NIGHT, "lanes": {"h": [[23.0, 5], [24.5, 55]], "s": [[23.0, -50], [24.5, -95]]}}],
}


def _text(html):
    return html_lib.unescape(re.sub(r"<[^>]+>", "", html))


# ── the server part ─────────────────────────────────────────────────────────────────────────────────────


def test_the_routes_serve_the_page_in_the_frame_of_the_overview(tmp_path):
    app, *_ = _mk(tmp_path)

    async def go(c):
        out = {}
        for name in workbench.FILES:
            for path in (f"/{name}", f"/monitor/{name}"):
                r = await c.get(path)
                assert r.status == 200 and "no-cache" in r.headers["Cache-Control"], path
                out[path] = (await r.text(), r.headers["Content-Type"])
        return out

    got = _serve(app, go)
    assert all(got[f"/{n}"] == got[f"/monitor/{n}"] for n in workbench.FILES)
    page, kind = got["/" + PAGE]
    assert kind.startswith("text/html") and '<body data-page="sessions">' in page
    assert page.count(' aria-current="page"') == 1 and f'href="{PAGE}" aria-current="page"' in page
    assert got["/workbench-nights.js"][0] == workbench.nights_script(MONITOR)
    for asked in re.findall(r'(?:src|href)="(workbench[\w.-]*\.(?:js|css))"', page):
        assert asked in workbench.FILES
    ids = re.findall(r'\bid="([^"]+)"', page)
    assert len(ids) == len(set(ids)) and {"banner", "pill", "theme", "footHost", "footClock"} <= set(ids)
    used = set(re.findall(r"(?:put|\$|ask|fail)\((?:my, )?'(\w+)'", _read(PAGE + ".js")))
    assert used and used <= set(ids)


def test_a_page_without_a_slot_or_a_link_is_named():
    shell, part = _read("workbench.html"), _read(PAGE + ".html")
    with pytest.raises(LookupError, match="no slot ctx"):
        workbench.page(shell, part.replace("<!--/ctx-->", ""), PAGE)
    with pytest.raises(LookupError, match="no slot body"):
        workbench.page(shell.replace("<!--body-->", ""), part, PAGE)
    with pytest.raises(LookupError, match="no link"):
        workbench.page(shell.replace(f'href="{PAGE}"', 'href="x"'), part, PAGE)
    with pytest.raises(LookupError, match="no link"):
        workbench.page(shell.replace(' aria-current="page"', ""), part, PAGE)


def test_the_frame_marks_its_own_link_only():
    """A page can hold the same link, the same mark and the text `<body>`. The frame leaves them as they are."""
    own = f'<a href="{PAGE}"></a><i aria-current="page"></i><body>'
    part = f"<!--head-->h<!--/head--><!--ctx-->c<!--/ctx--><!--body-->{own}<!--/body--><!--scripts-->s<!--/scripts-->"
    nav = '<a href="x"{}></a>' + f'<a href="{PAGE}"' + "{}></a>"
    slots = "<!--ctx--><!--/ctx--><!--body--><!--/body--><!--scripts--><!--/scripts-->"
    mark = ' aria-current="page"'
    got = workbench.page("<!--head--><!--/head--><body>" + nav.format(mark, "") + slots, part, PAGE)
    head, rest = part.split("<!--ctx-->")
    assert got == head + '<body data-page="sessions">' + nav.format("", mark) + "<!--ctx-->" + rest


def test_only_the_sessions_page_loads_the_rules_of_the_nights():
    for name in ("nDrawer", "openNight"):
        assert f"function {name}(" in workbench.nights_script(MONITOR)
        assert f"function {name}(" not in workbench.shared_script(MONITOR)


def test_the_page_asks_for_nothing_from_outside():
    for name in (PAGE + ".html", PAGE + ".js", "workbench-pages.css"):
        assert not re.search(r"https?://|@import|//cdn", _read(name)), name


def test_the_rules_of_the_nights_are_the_text_of_the_monitor():
    lines = set(MONITOR.splitlines())
    for name in workbench.NIGHT_NAMES:
        assert all(ln in lines for ln in workbench._cut(MONITOR, name).splitlines()), name


# ── the same facts as the Nights view ───────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("name", ROWS)
def test_each_cell_has_the_state_the_hours_and_the_text_of_the_monitor(name):
    got = _js("MON.NIGHT_DEVICES.map(d => [MON.nDevCell(n, d), SESS.cell(n, d)])", n=ROWS[name])
    assert len(got) == 6
    for theirs, ours in got:
        m = re.search(r'<i class="ng (\w+)">([^<]*)</i>([^<]*)<', theirs)
        sub = re.search(r'class="sub[^"]*">([^<]*)<', theirs)
        assert m and sub and [ours["k"], ours["glyph"], ours["hours"]] == list(m.groups())
        assert re.sub(r" fragments?\b", " frag", ours["sub"]) == sub.group(1)


def test_the_table_has_the_figures_of_the_drawer():
    drawer, table = _js("[MON.nDrawer(n), SESS.factsHtml(n)]", n=ROWS["usual"])
    rows = [[_text(c) for c in re.findall(r"<td[^>]*>(.*?)</td>", r)] for r in table.split("</tr>")[:-1]]
    verity = next(r for r in rows if r[0] == "Verity")
    assert verity[2:] == ["5.0 h", "70.0 %", "2.0 %", "2 (3 fragments)", "2 min", "2 (figures: 2 of 3)", "9 MB"]
    said = _text(drawer.split("<b>Verity")[1].split("<b>O2Ring")[0])
    for word in ("5.0 h", "9 MB", "70 % of its span", "2 pieces", "2 min between them", "3 fragments", "2 of 3 files"):
        assert word in said, word
    cpap = next(r for r in rows if r[0] == "AirSense")
    assert cpap[3:7] == ["unknown"] * 4, "an unmeasured figure is not zero"
    assert next(r for r in rows if r[0] == "CGM")[2:] == ["none"] * 7


def test_the_figures_of_an_unread_night_are_unknown_and_never_none():
    for name in ("due", "unread"):
        cards, table = _js("[SESS.cardsHtml(n), SESS.factsHtml(n)]", n=ROWS[name])
        assert cards.count("no figure yet") == 6 and ">none<" not in cards and "Not recorded" not in cards
        assert table.count("unknown") == 42 and "none<" not in table


def test_a_card_gives_the_reason_and_draws_a_ring_only_for_a_grade():
    html = _js("Object.fromEntries(Object.entries(r).map(([k, n]) => [k, SESS.cardsHtml(n).split('<h3>')[1]]))", r=ROWS)
    assert "Few rows lost" in html["usual"] and 'stroke-dasharray="147.8 150.8"' in html["usual"]
    assert "Recorded, no grade" in html["a break"] and "a break of" in html["a break"]
    assert "The box has no row count for this file." in html["no row count"]
    assert "at least" in html["an unread piece"] and "Recording now" in html["recording"]
    assert "Not worn" in html["not worn"]
    for name in set(ROWS) - {"usual", "ring PPG only"}:
        assert 'stroke-width="1.5"' in html[name], name
    for name, h in html.items():
        assert ("measured" in _text(h.split("</svg>")[1].split("</p>")[0])) == ('class="big"' in h), name


def test_the_ring_ppg_does_not_count_as_a_verity():
    n = ROWS["ring PPG only"]
    cards, table, line = _js("[SESS.cardsHtml(n), SESS.factsHtml(n), SESS.tableHtml([n], '', '', new Set())]", n=n)
    card = cards.split("<h3>")[2]
    assert "No Verity, the ring has a PPG" in card and "PPGDex opens" in card and 'class="big"' not in card
    assert [_text(c) for c in re.findall(r"<td[^>]*>(.*?)</td>", table.split("</tr>")[1])][2:] == ["none"] * 7
    assert "O2Ring PPG" in line


# ── the verdict of the night ────────────────────────────────────────────────────────────────────────────


def test_the_verdict_has_each_device_and_all_reasons():
    seal, why = _js("(MON.NIGHT_SOLID[n.night] = {state:'ok', v}, SESS.solidHtml(n))", n=_row(), v=VERDICT)
    assert "Not solid" in seal and "Ring failed" in seal
    assert why.count("<p>") == 7 and "g &lt;b&gt;" in why and ">Polar H10</b>" in why


@pytest.mark.parametrize(
    ("state", "word"),
    [
        ("{state:'none'}", "not judged"),
        ("{state:'unreachable'}", "unknown"),
        ("{state:'bad'}", "unknown"),
        ("{state:'ok', v:{status:'PASS', result:{}}}", "solid"),
        ("{state:'ok', v:{status:'UNKNOWN'}}", "unknown"),
        ("{state:'ok', v:{status:'NOT_APPLICABLE'}}", "probe night"),
    ],
)
def test_the_word_of_each_verdict(state, word):
    got = _js(
        f"(MON.NIGHT_SOLID[n.night] = {state}, [SESS.solid(n)[1], MON.nSolidCls(n.night), SESS.solid(n)[0]])", n=_row()
    )
    assert got[0] == word and got[1] == got[2]


def test_a_daytime_row_takes_no_verdict_and_is_not_counted():
    day = _row(daytime=True, recording_start=NIGHT + "T13:05")
    expr = (
        "(MON.NIGHT_SOLID[n.night] = {state:'ok', v}, [SESS.solid(d)[1], SESS.solidHtml(d)[1], SESS.sumHtml([n, d])])"
    )
    word, why, counts = _js(expr, n=_row(), d=day, v=VERDICT)
    assert word == "not judged" and "13:05" in why
    assert re.findall(r'class="big">([^<]+)<', counts) == ["0", "1", "0", "0", "0"]


def test_the_counts_wait_for_the_last_verdict():
    html = _js(
        "(MON.NIGHT_SOLID[n.night] = {state:'ok', v}, SESS.sumHtml([n, {...n, night:'2031-03-13'}]))",
        n=_row(),
        v=VERDICT,
    )
    assert re.findall(r'class="big">([^<]+)<', html) == ["…"] * 5


# ── the strips of the delay ─────────────────────────────────────────────────────────────────────────────


def test_a_delay_strip_has_the_steps_and_the_worst_place_of_the_monitor():
    pic, steps = _js("SESS.delayHtml(t, n, 800)", t=TIMING, n=NIGHT)
    assert pic.count("<path") == 4 and 'class="l0"' in pic and 'class="l4"' in pic
    assert "55 ms at 00:30" in pic and "−95 dBm at 00:30" in pic and "Chest strap delay" in pic
    first = [_text(c) for c in re.findall(r"<td[^>]*>(.*?)</td>", steps.split("</tr>")[0])]
    assert first == ["Chest strap delay", "under 10 ms", "10–20", "20–30", "30–40", "40 ms or more"]
    assert "above −60 dBm" in steps and "−60 to −70" in steps


def test_a_night_without_a_strip_has_no_picture():
    empty = {**TIMING, "rows": [{"night": NIGHT, "lanes": {"h": [], "s": []}}]}
    assert _js("[SESS.delayHtml(t, 'x', 800), SESS.delayHtml(e, n, 800)]", t=TIMING, e=empty, n=NIGHT) == [None, None]


# ── the table and the address ───────────────────────────────────────────────────────────────────────────


def _many():
    days = [f"2031-{m:02d}-{d:02d}" for m in (3, 2) for d in range(28, 0, -1)]
    return [_row(night=d, recording_start=d + "T22:40") for d in days]


def test_older_months_are_folded_and_a_search_finds_a_folded_night():
    look = "[q => SESS.tableHtml(r, '', q, new Set()), SESS.tableHtml(r, '', '', new Set(['2031-02']))]"
    closed, found, none, opened = _js(f"(([f, o]) => [f(''), f('2031-02-03'), f('zzz'), o])({look})", r=_many())
    assert closed.count('class="mono" href=') == 31 and 'aria-expanded="false"' in closed and "25 nights" in closed
    assert found.count('class="mono" href=') == 1 and 'href="#/2031-02-03/22:40"' in found
    assert "No night agrees" in none
    assert opened.count('class="mono" href=') == 56 and 'aria-expanded="true"' in opened


def test_a_row_that_was_not_read_says_why_and_claims_no_device():
    due, unread = _js("[a, b].map(n => SESS.tableHtml([n], '', '', new Set()))", a=ROWS["due"], b=ROWS["unread"])
    assert "fills this row by itself" in due and "not indexed: no access" in unread
    assert all(">none</span></td>" not in h.split("colspan")[1] for h in (due, unread))


def test_the_address_names_one_row():
    rows = [
        _row(daytime=True, recording_start=NIGHT + "T13:05"),
        _row(),
        {"night": "2031-03-13", "error": "x", "sessions": []},
    ]
    got = _js(
        "[...r.map(n => SESS.keyOf(SESS.hashOf(MON.nRowKey(n)))), ...['', day, 'zz', '2031-03-13'].map(k => {"
        " const f = SESS.find(r, k); return [r.indexOf(f.n), f.missing]; }), SESS.keyOf('#all')]",
        r=rows,
        day=NIGHT,
    )
    assert got[:3] == [f"{NIGHT}@13:05", f"{NIGHT}@22:40", "2031-03-13"]
    assert got[3:] == [[0, ""], [1, ""], [0, "zz"], [2, ""], ""]


# ── the started page ────────────────────────────────────────────────────────────────────────────────────


def test_the_started_page_draws_the_newest_night():
    got = _page(
        "{name: ELS.nName.innerHTML, solid: ELS.nSolid.innerHTML, hidden: ELS.nights.hidden, first: ELS.first.hidden,"
        " mg: ELS.mg.innerHTML, tl: ELS.tl.innerHTML, dl: ELS.dl.innerHTML, rc: ELS.rc.innerHTML, err: ELS.listMsg.innerHTML,"
        " banner: ELS.banner.innerHTML, calls: CALLS}"
    )
    assert got["name"] == NIGHT and "not solid · Ring failed" in got["solid"] and not got["hidden"] and got["first"]
    assert got["mg"].count('aria-pressed="true"') == 1 and got["mg"].index("2031-03-13") < got["mg"].index(NIGHT)
    assert "<svg" in got["tl"] and "<svg" in got["dl"] and "on charge" in got["rc"]
    assert got["err"] == "" and got["banner"] == ""
    asked = [c for c in got["calls"] if "/api/" in c]
    assert "GET /api/nights?n=120&lists=0" in asked and f"GET /api/timeline?night={NIGHT}&buckets=240" in asked
    assert len([c for c in asked if "/api/nights" in c]) == len([c for c in asked if "/api/timing" in c]) == 1


def test_a_key_moves_to_the_older_night_and_the_address_follows():
    look = "[location.hash, ELS.nName.innerHTML, ELS.old.disabled, ELS.new.disabled, ELS.rc.innerHTML]"
    got = _page(look, "key('[')")
    assert got[:4] == ["#/2031-03-13/22:40", "2031-03-13", True, False] and "newest night" in got[4]
    assert _page(look, "key('[')", "key('[')", "key(']')")[:2] == [f"#/{NIGHT}/22:40", NIGHT]


def test_an_unknown_address_shows_the_newest_night_and_says_so():
    name, say = _page("[ELS.nName.innerHTML, ELS.nightMsg.innerHTML]", hash_="#/1999-01-01<img>")
    assert name == NIGHT and "no night 1999-01-01&lt;img&gt;" in say


@pytest.mark.parametrize("bad", ["#/%", "#/%E0%A4%A", "#/2031-03-14%"])
def test_a_damaged_address_is_an_unknown_night(bad):
    name, say, fault = _page("[ELS.nName.innerHTML, ELS.nightMsg.innerHTML, ELS.listMsg.innerHTML]", hash_=bad)
    assert name == NIGHT and f"no night {bad[2:]}" in say and fault == ""


def test_the_title_counts_the_nights_and_names_the_daytime_rows():
    day = _row(daytime=True, recording_start=NIGHT + "T13:05")
    got = _js("[[n, n, d], [n], [n, d, d]].map(SESS.titleOf)", n=_row(), d=day)
    assert got == [
        "Last 2 nights and 1 daytime recording",
        "Last 1 night",
        "Last 1 night and 2 daytime recordings",
    ]


_TL = "CALLS.filter(c => c.includes('/api/timeline')).map(c => c.match(/night=([\\d-]+)/)[1])"


def test_fast_steps_ask_for_the_last_night_only():
    days = [f"2031-03-{d:02d}" for d in range(3, 15)]
    nights = {"nights": [_row(night=d, recording_start=d + "T22:40") for d in days], "pending": 0}
    fast = "for (let i = 0; i < 10; i++) key('[')"
    look = f"[ELS.nName.innerHTML, {_TL}, CALLS.filter(c => c.includes('/api/probe-night')).length]"
    assert _page(look, fast, "await wait(500)", api__nights=nights) == ["2031-03-04", [NIGHT, "2031-03-04"], 2]
    assert _page(look, fast, api__nights=nights)[1] == [NIGHT], "a rest comes before the question"


def test_a_reload_of_the_same_night_keeps_the_strip_until_the_new_answer():
    plant = (
        "const st0 = setTimeout; globalThis.setTimeout = (f, ms) => st0(f, ms === 60000 ? 50 : ms); const SEEN = [];\n"
        "const g0 = document.getElementById; document.getElementById = id => { const e = g0(id);"
        " if (id === 'tl' && !e.w) { e.w = 1; let v = ''; Object.defineProperty(e, 'innerHTML', {get: () => v, set: x => { v = x; SEEN.push(/skel/.test(x)); }}); } return e; };\n"
    )
    row = {"nights": [_row()], "pending": 1}
    asked, seen = _page(f"[{_TL}.length, SEEN]", plant=plant, api__nights=[row, {**row, "pending": 0}])
    assert asked == 2 and seen.count(True) == 1 and seen[0]


def test_the_question_of_a_probe_night_stays_with_its_night():
    """The Back key changes the night under an open question. The question closes, and a late click marks its own night."""
    look = "[ELS.ask.open, ELS.askT.textContent, CALLS.filter(c => c.startsWith('POST')), ELS.nName.innerHTML]"
    move = "location.hash = '#/2031-03-13/22:40'"
    got = _page(look, "ELS.pnAsk.onclick()", move)
    assert got == [False, f"Mark {NIGHT} as a probe night?", [], "2031-03-13"]
    got = _page(look, "ELS.pnAsk.onclick()", move, "ELS.askYes.onclick()")
    assert got[2] == [f'POST /api/probe-night {{"on":true,"night":"{NIGHT}"}}']


def test_the_mark_of_a_probe_night_needs_a_second_click_and_names_the_night():
    look = "[ELS.ask.open, CALLS.filter(c => c.startsWith('POST'))]"
    assert _page(look, "ELS.pnAsk.onclick()") == [True, []]
    assert _page(look, "ELS.pnAsk.onclick()", "ELS.askNo.onclick()") == [False, []]
    sent = _page(look, "ELS.pnAsk.onclick()", "ELS.askYes.onclick()")
    assert sent == [False, [f'POST /api/probe-night {{"on":true,"night":"{NIGHT}"}}']]


def test_a_refused_mark_says_that_nothing_changed():
    answers = {
        "api__probe_night": [
            {"night": NIGHT, "on": False, "marker_on": None, "journal_armed": False},
            {"ok": False, "error": "no <b>"},
        ]
    }
    got = _page("ELS.toast.textContent", "ELS.pnAsk.onclick()", "ELS.askYes.onclick()", **answers)
    assert got == f"The mark of {NIGHT} did not change: no <b>"


def test_a_daytime_row_has_no_mark():
    day = _row(daytime=True, recording_start=NIGHT + "T13:05")
    assert _page("ELS.probe.hidden", api__nights={"nights": [day], "pending": 0}) is True
    assert _page("ELS.probe.hidden") is False


@pytest.mark.parametrize(
    ("node", "dev"), [("ECGDex", ""), ("PPGDex", ""), ("PPGDex", "verity"), ("PPGDex", "ring"), ("PulseDex", "h10")]
)
def test_a_click_gives_the_analyzer_the_files_of_the_monitor(node, dev):
    data = json.dumps({"open": f"{NIGHT}@22:40", "node": node, "dev": dev})
    look = f"[FILES, CALLS.find(c => c.startsWith('open ')), MON.nightFiles(MON.nUnfoldRow({json.dumps(_row())}), '{node}', null, '{dev}').files]"
    got, page, want = _page(look, f"click('[data-open]', {data})")
    assert want and got == want and page.startswith("open /") and node.lower() in page.lower()


def test_each_button_of_the_drawer_has_a_button_here():
    drawer, one, apps = _js("[MON.nDrawer(n), SESS.oneHtml(n), SESS.appsHtml(n)]", n=_row())
    theirs = set(re.findall(r'data-night="([^"]+)" data-node="(\w+)" data-dev="(\w+)"', drawer))
    assert theirs and theirs == set(re.findall(r'data-open="([^"]+)" data-node="(\w+)" data-dev="(\w+)"', one))
    assert {x[1] for x in theirs} == set(re.findall(r'data-node="(\w+)"', apps))
    assert "needs Muse · EEG" in apps


# ── faults and waits ────────────────────────────────────────────────────────────────────────────────────


def test_an_empty_box_and_a_fault_are_different():
    look = "[ELS.listMsg.innerHTML, (ELS.nights || {hidden: true}).hidden, ELS.first.hidden]"
    empty = _page(look, api__nights={"nights": [], "pending": 0})
    assert "No night is recorded yet" in empty[0] and empty[1:] == [True, True]
    fault = _page(look, api__nights=500)
    assert "No night" not in fault[0] and "status 500" in fault[0] and fault[2] is True
    said = _page(look, api__nights={"error": "index <b>"})
    assert "index &lt;b&gt;" in said[0]


def test_a_pending_list_is_asked_again_after_a_minute():
    plant = "const st0 = setTimeout; const T = []; globalThis.setTimeout = (f, ms) => { T.push(ms); return st0(f, ms === 60000 ? 50 : ms); };\n"
    row = {"nights": [_row()], "pending": 1}
    look = "[CALLS.filter(c => c.includes('/api/nights')).length, T.includes(60000)]"
    assert _page(look, plant=plant, api__nights=[row, {**row, "pending": 0}]) == [2, True]
    assert _page(look, plant=plant) == [1, False]


def test_no_strip_file_is_a_wait_and_another_fault_is_a_fault():
    assert "the daily job did not write them" in _page("ELS.dl.innerHTML", api__timing=404)
    assert "status 500" in _page("ELS.dl.innerHTML", api__timing=500)
    other = {**TIMING, "rows": [{**TIMING["rows"][0], "night": "2031-01-01"}]}
    assert "This night has no strips" in _page("ELS.dl.innerHTML", api__timing=other)


def test_one_strip_is_asked_at_a_time_and_a_late_answer_is_dropped():
    """The strip of the first night comes after the step to the next one. It does not draw there, and the page asks
    for the next night only then."""
    plant = (
        "const f1 = fetch; let held; globalThis.fetch = undefined;\n"
        "const slow = async (u, o) => { if (u.startsWith('/api/timeline?night=2031-03-14')) await new Promise(r => held = r); return f1(u, o); };\n"
    )
    scripts = _SCRIPTS.replace("await fetch(", "await slow(")
    assert scripts.count("slow(") > 3
    other = _timeline("floating")
    other["devices"][0]["name"] = "strip of 13"
    a = {
        "/api/summary": _state(),
        "/api/nights": {"nights": [_row(night="2031-03-13"), _row()], "pending": 0},
        "/api/timeline": other,
        "/api/timing": 404,
        "/api/probe-night": {"error": "x"},
    }
    got = _run(
        f"const ANSWERS = {json.dumps(a)}, HASH = '';\n" + _DOM + plant + scripts
        + "(async () => { await wait(200); key('['); await wait(500); const n = CALLS.filter(c => c.includes('timeline')).length, before = ELS.tl.innerHTML;"
        " held(); await wait(100);"
        " console.log(JSON.stringify([n, before, ELS.tl.innerHTML, CALLS.filter(c => c.includes('timeline'))])); process.exit(0); })();"
    )  # fmt: skip
    assert got[0] == 0 and "skel" in got[1], "the first request is still open, so no other one starts"
    assert "strip of 13" in got[2] and [c.split("night=")[1][:10] for c in got[3]] == [NIGHT, "2031-03-13"]


def test_a_text_from_the_box_cannot_become_markup():
    bad = "<img src=x onerror=1>"
    n = _row(night=NIGHT, error=bad, sessions=[{"start": "2031-03-14T" + bad, "end": None}], recording_start=bad * 2)
    good = _row(ECGDex=_node([H10 + "ECG.txt", f'{P}Polar_H10_"{bad}.txt']))
    v = {"status": bad, "result": {"devices": {bad: {"status": bad, "reasons": [bad]}}}}
    expr = (
        "(MON.NIGHT_SOLID[n.night] = {state:'ok', v}, [n, g].flatMap(x => [SESS.matrixHtml([x], ''), SESS.cardsHtml(x), SESS.factsHtml(x),"
        " ...SESS.solidHtml(x), SESS.appsHtml(x), SESS.oneHtml(x), SESS.tableHtml([x], '', '', new Set())]).join(''))"
    )
    html = _js(expr, n=n, g=good, v=v)
    assert "&lt;img" in html and "<img" not in html


def test_the_note_of_the_signal_line_gives_the_scale_that_is_drawn():
    assert "−100 to −40 dBm" in _read(PAGE + ".html")
    assert re.search(r"LO\s*=\s*-100,\s*HI\s*=\s*-40", MONITOR) and re.search(r"-100\b", _read("workbench.js"))


def test_each_figure_has_its_badge_with_the_word():
    css = _read("workbench-pages.css")
    assert re.search(r"\.evw\{display:inline", css)
    page = _read(PAGE + ".html")
    assert 'id="m1"' in page and 'id="m2"' in page
    assert "measured" in _js("SESS.barKey([n])", n=_row()) and _js("SESS.barKey([n])", n=ROWS["due"]) == "Hours: none"
