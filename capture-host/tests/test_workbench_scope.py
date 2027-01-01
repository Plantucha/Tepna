# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Michal Planicka
"""The Live Scope page of the workbench against the live views of the monitor.

The page has no rule of its own for a state, a rate or a figure of a beat. These tests give made-up samples to the
rules of the monitor and to the page, and compare the two. No signal of a person is in this file."""

from __future__ import annotations

import html as html_lib
import json
import os
import re
from typing import Any

import pytest

import workbench
from test_webmon_api import _mk, _serve
from test_workbench import MONITOR, _read, _state
from test_workbench_sessions import _DOM, _STUB, _run

PAGE = "workbench-scope"
_SCRIPTS = workbench.scope_script(MONITOR) + _read("workbench.js") + _read(PAGE + ".js")

# A made-up chest signal with a beat each 0.968 s, and a made-up pulse with the same period.
_SIGNAL = """
const P = 0.968, g = (x, m, s, a) => a * Math.exp(-((x - m) ** 2) / (2 * s * s));
const ecg = t => { const p = (t % P) / P; return 1100 * (g(p,.2,.022,.13) - g(p,.335,.007,.14) + g(p,.352,.011,1) - g(p,.372,.009,.25) + g(p,.6,.04,.26)); };
const ppg = t => { const p = (t % P) / P; return 9000 * (g(p,.3,.085,.85) + g(p,.58,.1,.38) + g(p,1.3,.085,.85)); };
const many = (f, fs, s, from = 0) => Array.from({length: Math.round(s * fs)}, (_, i) => f(from + i / fs));
"""


def _stream(key, **kw):
    base = {"key": key, "label": key.upper(), "unit": "", "fs": 0, "chans": 1, "labels": [key], "device": "Chest"}
    return {**base, "active": True, "health": "ok", "effFs": None, **kw}


def _dev(name, **kw):
    base = {"name": name, "address": name, "connected": True, "battery": 80, "worn": None, "rssi": -60}
    return {**base, "last_sample": "2031-03-14T23:31:08", **kw}


STREAMS: list[dict[str, Any]] = [
    _stream("ecg", label="ECG", unit="µV", fs=130, effFs=129.7),
    _stream("rr", label="RR", unit="ms"),
    _stream("acc_h10", label="ACC", unit="mg", fs=200, effFs=199.6, chans=3, labels=["X", "Y", "Z"]),
    _stream("ppg", label="PPG", unit="raw", fs=55, effFs=38.1, health="weak", chans=4, device="Arm",
            labels=["LED1", "LED2", "LED3", "ambient"]),
    _stream("gyro", label="GYRO", unit="dps", fs=52, chans=3, labels=["X", "Y", "Z"], device="Arm", active=False),
    _stream("spo2", label="SpO₂", unit="%", fs=1, device="Ring"),
    _stream("pr", label="Pulse rate", unit="bpm", fs=1, device="Ring"),
    _stream("cpap_flow", label="Flow", unit="L/s", fs=25, effFs=24.9, device="Mask"),
    _stream("eeg", label="EEG", unit="µV", fs=256, chans=4, labels=["A", "B", "C", "D"], device="Head", health="stall"),
]  # fmt: skip
DEVICES = [_dev("Chest", worn=True), _dev("Arm", rssi=-84), _dev("Ring"), _dev("Mask", rssi=None),
           _dev("Head", connected=False)]  # fmt: skip


def _live(**over):
    return _state(devices=DEVICES, streams=STREAMS, adapter="x", **over)


TIMELINE = {
    "t0": 1931294400,
    "t1": 1931294400 + 3060,
    "writer_offset": {"frame": "floating", "offset_sec": 0},
    "devices": [
        {
            "name": "Chest",
            "address": "Chest",
            "streams": {"ecg": {"states": ["captured"] * 6 + ["idle"] * 2, "coverage_pct": 75}},
        }
    ],
}


def _js(expr, **data):
    """The value of one expression over the scripts of the page, after the monitor got the made-up state."""
    consts = "".join(f"const {k} = {json.dumps(v)};\n" for k, v in {"S": _live(), **data}.items())
    return _run(_STUB + _SCRIPTS + _SIGNAL + consts + f"MON.load(S);\nconsole.log(JSON.stringify({expr}));")


_LIVE_DOM = (
    _DOM.replace(
        "const ELS = {}", "const ELS = new Proxy({}, {get: (o, k) => typeof k === 'string' ? (o[k] ||= el()) : o[k]})"
    )
    .replace("body.dataset.page = 'sessions'", "body.dataset.page = 'scope'")
    .replace("focus(){}", "focus(){}, querySelectorAll: () => [], setAttribute(){}, getContext: () => CTX")
    + """
const INK = [], CTX = new Proxy({measureText: t => ({width: 6 * t.length})}, {
  get: (o, k) => o[k] ?? ((...a) => INK.push([k, ...a])), set: (o, k, v) => { o[k] = v; return true }});
const matchMedia = () => ({matches: LESS_MOTION}), getComputedStyle = () => ({getPropertyValue: () => '#123456'});
body.classList.contains = () => false;
const requestAnimationFrame = f => setTimeout(() => f(performance.now()), 16), cancelAnimationFrame = clearTimeout;
const SSE = [];
class EventSource {
  constructor(url) { this.url = url; this.readyState = 1; this.on = {}; SSE.push(this); CALLS.push('OPEN ' + url); }
  addEventListener(n, f) { this.on[n] = f; }
  close() { this.readyState = 2; CALLS.push('CLOSE'); }
}
const last = () => SSE[SSE.length - 1];
const send = (stream, v, fs = 0) => last().onmessage({type: 'message', data: JSON.stringify({stream, v, fs})});
const snap = (stream, v, fs = 0) => last().on.snapshot({type: 'snapshot', data: JSON.stringify({stream, v, fs})});
const hide = h => { document.hidden = h; fire('visibilitychange', {}); };
"""
)


def _page(look, *steps, hash_="", plant="", less_motion=False, scripts=None, **answers):
    """The value of `look` on the started page, after `steps`. Each step gets 60 ms."""
    a = {"/api/summary": _live(), "/api/timeline": TIMELINE}
    a.update({"/" + k.replace("__", "/"): v for k, v in answers.items()})
    body = "".join(f"{s}; await wait(60);" for s in steps)
    return _run(
        f"const ANSWERS = {json.dumps(a)}, HASH = {json.dumps(hash_)}, LESS_MOTION = {json.dumps(less_motion)};\n"
        + _LIVE_DOM
        + plant
        + (scripts or _SCRIPTS)
        + _SIGNAL
        + f"(async () => {{ await wait(150); {body} console.log(JSON.stringify({look})); process.exit(0); }})();"
    )


def _text(html):
    return html_lib.unescape(re.sub(r"<[^>]+>", "", html))


# ── the server part ─────────────────────────────────────────────────────────────────────────────────────


def test_the_routes_serve_the_page_in_the_frame_of_the_overview(tmp_path):
    app, *_ = _mk(tmp_path)

    async def go(c):
        out = {}
        for name in (PAGE, PAGE + ".js", "workbench-live.js"):
            for path in (f"/{name}", f"/monitor/{name}"):
                r = await c.get(path)
                assert r.status == 200 and "no-cache" in r.headers["Cache-Control"], path
                out[path] = await r.text()
        return out

    got = _serve(app, go)
    page = got["/" + PAGE]
    assert page == got["/monitor/" + PAGE] and '<body data-page="scope">' in page
    assert page.count(' aria-current="page"') == 1 and f'href="{PAGE}" aria-current="page"' in page
    assert got["/workbench-live.js"] == workbench.scope_script(MONITOR) == got["/monitor/workbench-live.js"]
    for asked in re.findall(r'(?:src|href)="(workbench[\w.-]*\.(?:js|css))"', page):
        assert asked in workbench.FILES
    ids = re.findall(r'\bid="([^"]+)"', page)
    assert len(ids) == len(set(ids)) and {"banner", "pill", "theme", "footHost", "footClock"} <= set(ids)
    used = set(re.findall(r"(?:put|\$)\(\s*'(\w+)'", _read(PAGE + ".js")))
    assert used and used <= set(ids)


def test_the_parts_of_a_page_are_read_from_the_program_folder_as_utf8(tmp_path, monkeypatch):
    # The box can start the program in another folder and with another locale.
    app, *_ = _mk(tmp_path)
    monkeypatch.chdir(tmp_path)
    real, seen = open, []

    def spy(path, *a, **kw):
        if str(path).endswith(".html"):
            seen.append((os.path.basename(path), kw.get("encoding")))
        return real(path, *a, **kw)

    async def go(c):
        monkeypatch.setattr("builtins.open", spy)
        r = await c.get("/" + PAGE)
        monkeypatch.setattr("builtins.open", real)
        return r.status

    assert _serve(app, go) == 200
    assert ("workbench.html", "utf-8") in seen and (PAGE + ".html", "utf-8") in seen
    assert {e for _, e in seen} == {"utf-8"}


def test_the_page_asks_for_nothing_from_outside():
    for name in (PAGE + ".html", PAGE + ".js"):
        assert not re.search(r"https?://|@import|//cdn", _read(name)), name


def test_the_rules_of_the_scope_are_the_text_of_the_monitor():
    lines = set(MONITOR.splitlines())
    script = workbench.scope_script(MONITOR)
    for name in workbench.SCOPE_NAMES:
        cut = workbench._cut(MONITOR, name)
        assert all(ln in lines for ln in cut.splitlines()), name
        assert script.count(cut) == 1, name
    for name in ("bandpassIIR", "detectRs", "detectPulses", "loadTimeline", "shapeOf", "oxiOf"):
        assert script.count(f"function {name}(") == 1, name


def test_the_rules_get_each_field_that_they_read():
    """A field that the short state drops would read as absent, and a chip or a word would then be wrong."""
    text = "\n".join(workbench._cut(MONITOR, n) for n in workbench.SCOPE_NAMES) + _read(PAGE + ".js")
    assert set(re.findall(r"\bd\.(battery\w*|rssi|worn|connected|last_\w+)", text)) <= set(workbench.DEVICE_FIELDS)
    assert set(re.findall(r"\bs\.(\w+)(?![\w(])", _read(PAGE + ".js"))) <= {
        *workbench.STREAM_FIELDS,
        *("trust", "length", "host_time"),
    }


# ── the state and the value of a stream ─────────────────────────────────────────────────────────────────

_HEALTH = [None, "ok", "weak", "stall", "charging", "unworn", "idle", "nolink", "something new"]


@pytest.mark.parametrize("worn", [True, False, None])
def test_each_stream_has_the_state_of_the_monitor_and_no_number_without_trust(worn):
    streams = [_stream(f"spo2_{i}", health=h, device="Ring") for i, h in enumerate(_HEALTH)]
    streams.append(_stream("off", active=False, device="Ring"))
    state = _state(devices=[_dev("Ring", worn=worn)], streams=streams)
    got = _js(
        "T.streams.map(s => [MON.streamState(s, MON.deviceForStream(s.key)), SCOPE.valueOf(s, {last: 97}, 0),"
        " SCOPE.factsHtml(s, {last: 97}, 0, '')])".replace("T.streams", "(MON.load(T), T.streams)"),
        T=state,
    )
    assert {g[0]["trust"] for g in got} == ({False} if worn is False else {True, False})
    for theirs, value, facts in got:
        assert (value is not None) == bool(theirs["trust"]), theirs
        word = "off" if theirs["txt"] == "idle" else theirs["txt"]
        assert _text(facts).startswith("State" + word), theirs


def test_a_stream_without_trust_forgets_its_rate():
    got = _js("(x => [SCOPE.valueOf(S.streams[8], x, 0), x])({last: 5, rate: 60, rateAt: 1})")
    assert got == [None, {"last": None, "rate": None, "rateAt": None}]


def test_the_heart_rate_is_the_rate_of_the_monitor_and_says_when_it_is_old():
    got = _js(
        "(() => { const t = MON.nowMs(); SCOPE.take(MON.OV, {stream:'ecg', fs:130, v: many(ecg, 130, 7)}, true, t, true);"
        " MON.ovRates(); const s = S.streams[0], x = MON.OV.ecg;"
        " return [Math.round(x.rate), SCOPE.valueOf(s, x, x.rateAt), SCOPE.valueOf(s, x, x.rateAt + MON.OV_WIN_S * 1000 + 1)]; })()"
    )
    assert got == [62, ["62", "bpm", False], ["62", "bpm", True]]


@pytest.mark.parametrize(
    ("index", "last", "want"),
    [
        (5, 96, ["96", "%", False]),
        (7, -0.204, ["−0.20", "L/s", False]),
        (7, None, None),
        (2, [-3.6, None, 990], ["X −4 · Y none · Z 990", "mg", False]),
    ],
)
def test_the_value_of_a_stream(index, last, want):
    assert _js(f"SCOPE.valueOf(S.streams[{index}], {{last: L}}, 0)", L=last) == want


# ── the samples and their times ─────────────────────────────────────────────────────────────────────────


def test_steady_batches_make_one_line_with_the_set_rate():
    tr = _js("(tr => { for (let k = 1; k <= 20; k++) SCOPE.addLive(tr, Array(25).fill(k), 100, k * 250); return tr })(SCOPE.newTrace())")  # fmt: skip
    assert len(tr["t"]) == 500 and tr["brk"] == []
    steps = {round(b - a, 6) for a, b in zip(tr["t"], tr["t"][1:])}
    assert steps == {10} and tr["t"][-1] == 5000


def test_a_late_batch_leaves_a_hole_and_a_burst_closes_it():
    """Lost samples stay a hole. Samples that were only late come in a burst, and then there is no hole."""
    run = "(tr => {{ const b = (now, n) => SCOPE.addLive(tr, Array(n).fill(1), 100, now); {} return tr }})(SCOPE.newTrace())"
    lost = _js(run.format("b(1000, 100); b(4000, 100); b(5000, 100);"))
    assert lost["brk"] == [100] and len(lost["t"]) == 300
    assert lost["t"][100] - lost["t"][99] == pytest.approx(2010)
    late = _js(run.format("b(1000, 100); b(4000, 100); b(4010, 200);"))
    assert late["brk"] == [] and len(late["t"]) == 400
    assert max(b - a for a, b in zip(late["t"], late["t"][1:])) < 100
    both = _js(run.format("b(1000, 100); b(10000, 100); b(10010, 200);"))
    assert both["brk"] == [100] and both["t"][100] - both["t"][99] > 5000, "a burst that is too short closes no hole"
    for tr in (lost, late, both):
        assert tr["t"] == sorted(tr["t"]), "no sample goes back before an older one"


# The frames of ten minutes with a made-up clock: `gap(k)` is the time from message k to the next one.
_FRAMES = """
const frames = (key, n, fs, gap) => { const tr = SCOPE.newTrace(); let t = 1000, bad = 0, all = 0, holes = 0, was = 0;
  for (let k = 0; t < 601000; k++) { SCOPE.addLive(tr, Array(n).fill(k % 7), fs, t); holes += tr.brk.length > was; was = tr.brk.length;
    const next = t + gap(k); for (let q = t + 16; t > 3000 && q < next; q += 97) { all++; bad += draw(key, tr, q).hatch.length > 0; } t = next; }
  return [bad, all > 5000, holes]; };
"""


@pytest.mark.parametrize(
    ("key", "n", "fs", "gap"),
    [
        ("spo2", 1, 1, "1000 + [0, 200, -200, 130, -130][k % 5]"),
        ("spo2", 1, 1, "1050"),
        ("pr", 1, 1, "1000"),
        ("ecg", 73, 130, "1.05 * 73000 / 130"),
        ("cpap_flow", 50, 25, "2000"),
        ("acc_h10", 36, 200, "180 + [0, 90, -90][k % 3]"),
    ],
)
def test_a_signal_that_arrives_has_no_hole(key, n, fs, gap):
    """A message some ms after its time, and a device clock that runs slow, are no silence."""
    assert _draw(f"(() => {{ {_FRAMES} return frames('{key}', {n}, {fs}, k => {gap}) }})()") == [0, True, 0]


def test_the_samples_that_the_box_still_had_wait_for_the_first_message():
    tr = "(tr => { SCOPE.addOld(tr, [96, 95, 96], 1, 5000); return tr })(SCOPE.newTrace())"
    assert _draw(f"[6800, 7200].map(t => draw('spo2', {tr}, t).hatch.length)") == [0, 1]


def test_a_silence_of_a_slow_signal_is_still_a_hole():
    tr = "(tr => { [1000, 2000, 5500, 6500].forEach(t => SCOPE.addLive(tr, [96], 1, t)); return tr })(SCOPE.newTrace())"
    got = _draw(f"(tr => [tr.brk, draw('spo2', tr, 8400).hatch.length, draw('spo2', tr, 8600).hatch.length])({tr})")
    assert got == [[2], 1, 2], "the hole between, and then also the one at the end"


def test_an_event_stream_has_the_time_of_each_message():
    tr = _js("(tr => { [1000, 2000, 9000].forEach(t => SCOPE.addLive(tr, [t], 0, t)); SCOPE.addLive(tr, [1, 2], 0, 10000); return tr })(SCOPE.newTrace())")  # fmt: skip
    assert tr["t"] == [1000, 2000, 9000, 9500, 10000] and tr["brk"] == [2]


def test_old_samples_go_and_their_holes_with_them():
    tr = _js("(tr => { SCOPE.addLive(tr, Array(100).fill(1), 100, 1000); for (let k = 5; k < 30; k++) SCOPE.addLive(tr, Array(100).fill(1), 100, k * 1000); return tr })(SCOPE.newTrace())")  # fmt: skip
    assert tr["brk"] == [] and 1200 < len(tr["t"]) < 2200 and len(tr["t"]) == len(tr["v"])


def test_a_hole_is_not_a_zero_for_the_rate():
    buf, sig, drawn = _js(
        "(x => { SCOPE.take(x, {stream:'a', fs:100, v:[1, 2, null, 3, 4]}, false, 0, true); return [x.a.buf, x.a.sig, x.a.tr.v] })({})"
    )
    assert buf == sig == [3, 4] and drawn == [1, 2, None, 3, 4]


def test_a_new_connection_replaces_the_samples():
    got = _js(
        "(x => { const t = (v, old, ok = true) => SCOPE.take(x, {stream:'a', fs:10, v}, old, 1000, ok); t([1, 2], false); t([7, 8, 9], true);"
        " const a = [[...x.a.buf], [...x.a.tr.t], x.a.at]; t([5], true, false); return [...a, x.a.tr.t] })({})"
    )
    assert got == [[7, 8, 9], [800, 900, 1000], 1000, []], "a stream with no trust draws no old sample"


# ── the three shapes ────────────────────────────────────────────────────────────────────────────────────


def _shape(key, fs, f):
    return f"MON.shapeOf('{key}', {{fs: {fs}, sig: many({f}, {fs}, 7), bpm: null}})"


def test_the_figures_of_a_beat_are_the_rows_of_the_monitor():
    raw, rows, four, pic = _js(
        f"(a => [a.rows, SCOPE.rowsOf(a.rows), SCOPE.fourHtml(SCOPE.rowsOf(a.rows), SCOPE.FOUR.beat), SCOPE.beatSvg(a, 340)])({_shape('ecg', 130, 'ecg')})"
    )
    assert raw.count("<tr") == len(rows) and {r["grade"] for r in rows} >= {"measured", "emerging", "experimental"}
    by = {r["name"]: r for r in rows}
    assert abs(float(by["RR interval"]["v"].split()[0]) - 968) < 10
    assert by["QRS duration"]["norm"].startswith("<")
    assert by["RR interval"]["v"].split()[0] in four and "measured" in four and "emerging" in four
    assert "NaN" not in pic and f"PR {by['PR interval']['v'].split()[0]} ms" in pic


def test_the_figures_of_a_pulse_are_the_rows_of_the_monitor():
    rows, four, pic = _js(
        f"(a => [SCOPE.rowsOf(a.rows), SCOPE.fourHtml(SCOPE.rowsOf(a.rows), SCOPE.FOUR.pulse), SCOPE.pulseSvg(a, 340)])({_shape('ppg', 55, 'ppg')})"
    )
    assert len(rows) >= 4 and "62 <small>bpm" in four and "NaN" not in pic and ">foot<" in pic and ">peak<" in pic


def test_the_figures_of_the_oxygen_are_the_rows_of_the_monitor():
    rows, four = _js("(h => [SCOPE.rowsOf(h), SCOPE.fourHtml(SCOPE.rowsOf(h), SCOPE.FOUR.oxy)])(MON.oxiOf([96, 96, 89, 95], [60, 62, 64]))")  # fmt: skip
    assert "94.0 <small>%" in four and "89 <small>%" in four
    assert next(r for r in rows if r["name"].startswith("Time < 90%"))["v"].startswith("25")


def test_an_escaped_table_reads_the_same_as_a_plain_one():
    row = '<tr class=""><td>Time {0} 90%</td><td class="v">1 %</td><td class="norm">{0} 5</td><td class="ev-cell"><span class="ev ev-emerging"></span>emerging</td></tr>'
    plain, escaped = _js("[a, b].map(SCOPE.rowsOf)", a=row.format("<"), b=row.format("&lt;"))
    assert plain == escaped and plain[0]["name"] == "Time < 90%"
    html = _js("SCOPE.featHtml(SCOPE.rowsOf(b), '')", b=row.format("&lt;"))
    assert "&lt; 5" in html and "&amp;" not in html


def test_an_absent_figure_has_no_number_and_no_badge():
    row = '<tr class=""><td>PR interval</td><td class="v">—</td><td class="norm">120–200</td><td class="ev-cell"><span class="ev ev-emerging"></span>emerging</td></tr>'
    got = _js("[SCOPE.fourHtml(SCOPE.rowsOf(b), [['PR interval', 'PR']]), SCOPE.fourHtml(null, [['x', 'PR']])]", b=row)
    assert got[0] == got[1] and "none" in got[0] and "ev-" not in got[0]


def test_a_new_shape_of_the_table_of_the_monitor_is_a_fault():
    for expr in ("SCOPE.rowsOf('<tr><td>x</td></tr>')", "SCOPE.fourHtml([], [['no such', 'x']])"):
        word = _js(f"(() => {{ try {{ {expr}; return ''; }} catch (e) {{ return e.message; }} }})()")
        assert "of the monitor has a new shape" in word or "no figure with the name no such" in word


# ── the lanes, the strip and the drawing ────────────────────────────────────────────────────────────────


def test_the_lanes_hold_six_channels_and_the_selected_one():
    lanes = _js("[SCOPE.lanesOf(S.streams, ''), SCOPE.lanesOf(S.streams, 'gyro'), SCOPE.lanesOf([S.streams[5]], '')].map(l => l.map(s => s.key))")  # fmt: skip
    usual = ["ecg", "ppg", "acc_h10", "cpap_flow", "eeg"]
    assert lanes == [usual, [*usual, "gyro"], ["spo2"]]
    many = [_stream(f"ppg_{i}", fs=55) for i in range(9)]
    assert len(_js("SCOPE.lanesOf(m, '')", m=many)) == 6


def test_the_strip_of_the_night_has_the_state_words_of_the_monitor():
    got = _js(
        "(MON.loadTimeline(t), [SCOPE.nightOf(t, 'ecg', 80), SCOPE.nightOf(t, 'eeg', 80), SCOPE.nightOf(null, 'ecg', 80), SCOPE.spanOf(t),"
        " MON.coverageText(t.devices[0].streams.ecg)])",
        t=TIMELINE,
    )
    assert got[0]["svg"].count("<rect") == 2 and 'width="60.0"' in got[0]["svg"]
    assert _text(got[0]["say"]) == got[4] and got[1:3] == [None, None]
    assert re.fullmatch(r"\d\d:\d\d to \d\d:\d\d", got[3])


_INK = """
const INK = [], CTX = new Proxy({measureText: t => ({width: 6 * t.length})}, {
  get: (o, k) => o[k] ?? ((...a) => INK.push([k, ...a])), set: (o, k, v) => { o[k] = v; return true }});
// The lines of a signal, without the lines of a hatched part.
const lines = () => { let n = 0, off = false; for (const [k] of INK) { if (k === 'save') off = true; if (k === 'restore') off = false; n += k === 'lineTo' && !off; } return n; };
const draw = (key, tr, now = 6000) => { INK.length = 0;
  SCOPE.drawAll(CTX, 600, [S.streams.find(s => s.key === key)], {[key]: tr}, {now, win: 6, paused: false}, {});
  return {text: INK.filter(c => c[0] === 'fillText').map(c => c[1]), lines: lines(),
    hatch: INK.filter(c => c[0] === 'rect').map(c => [c[1], c[3]].map(Math.round))}; };
"""


def _draw(expr):
    return _js(f"(() => {{ {_INK} return {expr} }})()")


def test_a_hole_is_hatched_and_no_line_goes_across_it():
    whole, hole = _draw(
        "[{t: [3000, 4000, 5000, 5900], v: [1, 2, 1, 2], brk: []}, {t: [1000, 2000, 5000, 5900], v: [1, 2, 1, 2], brk: [2]}].map(tr => draw('ecg', tr))"
    )
    assert whole["hatch"] == [] and whole["lines"] == 3
    assert hole["lines"] == 2 and hole["hatch"] == [[202, 294]]


def test_a_lane_without_trust_is_faint():
    plant = "const alphas = []; const C2 = new Proxy(CTX, {set: (o, k, v) => { if (k === 'globalAlpha') alphas.push(v); o[k] = v; return true }});"
    look = (
        "['ecg', 'eeg'].map(k => { alphas.length = 0; SCOPE.drawAll(C2, 600, [S.streams.find(s => s.key === k)],"
        " {[k]: {t: [5000, 5500, 5900], v: [1, 2, 1], brk: []}}, {now: 6000, win: 6, paused: false}, {}); return [...alphas] })"
    )
    full, faint = _draw(f"(() => {{ {plant} return {look} }})()")
    assert min(faint) < 0.3 < min(full) and faint[-1] == full[-1] == 1


def test_an_absent_sample_breaks_the_line():
    assert _draw("draw('ecg', {t: [5000, 5300, 5600, 5900], v: [1, null, 2, 3], brk: []})")["lines"] == 1


def test_a_lane_with_no_sample_says_why():
    empty = "{t: [], v: [], brk: []}"
    got = _draw(f"['ecg', 'rr', 'gyro', 'eeg'].map(k => draw(k, {empty}))")
    words = [g["text"][0] for g in got]
    assert words[:3] == ["No samples in this window", "No event in this window", "This stream is off"]
    assert words[3].startswith("No figure: ") and all(len(g["hatch"]) == 1 and not g["lines"] for g in got)


def test_the_silence_at_the_end_of_a_lane_is_a_hole_only_for_a_set_rate():
    tr = "{t: [1000, 2000, 3000], v: [1, 2, 1], brk: [], span: 0}"
    a, b = _draw(f"[draw('ecg', {tr}), draw('rr', {tr})]")
    assert len(a["hatch"]) == 1 and b["hatch"] == []


# ── the started page ────────────────────────────────────────────────────────────────────────────────────

_NET = "CALLS.filter(c => /OPEN|CLOSE|timeline|summary/.test(c))"


def test_the_page_opens_one_connection_after_the_first_state():
    got = _page(f"[{_NET}, ELS.live.hidden, ELS.first.hidden, ELS.banner.innerHTML, ELS.linkMsg.innerHTML]")
    assert got[0][0] == "GET /api/summary" and len(got[0]) == 3, "no connection comes before the first state"
    assert sorted(got[0][1:]) == ["GET /api/timeline?buckets=240", "OPEN /api/stream/_all"] and got[1:] == [
        False,
        True,
        "",
        "",
    ]


def test_a_hidden_page_has_no_connection():
    look = "[CALLS.filter(c => /OPEN|CLOSE/.test(c)), SSE.filter(s => s.readyState !== 2).length]"
    assert _page(look, "hide(true)", "await wait(400)") == [["OPEN /api/stream/_all", "CLOSE"], 0]
    assert _page(look, "hide(true)", "hide(false)")[1] == 1
    assert _page(look, "fire('pagehide', {})")[1] == 0
    assert _page(look, "hide(true)", "fire('pageshow', {})", "await wait(200)") == [
        ["OPEN /api/stream/_all", "CLOSE"],
        0,
    ]


def test_a_closed_connection_says_so_and_opens_again():
    plant = "const st0 = setTimeout; globalThis.setTimeout = (f, ms) => st0(f, ms === 10000 ? 90 : ms);\n"
    look = "[ELS.linkMsg.innerHTML, SSE.length, SSE.filter(s => s.readyState !== 2).length]"
    fault = "last().readyState = 2; last().onerror()"
    said, n, still = _page(look, fault, plant=plant)
    assert "The signals stopped" in said and (n, still) == (1, 0)
    assert _page(look, fault, "await wait(100)", "last().onopen()", plant=plant) == ["", 2, 1]
    assert _page(look, "last().readyState = 0; last().onerror()", "await wait(200)", plant=plant)[1] == 1


def test_the_figures_come_from_the_messages():
    steps = ("snap('ecg', many(ecg, 130, 7), 130)", "send('spo2', [93]); send('pr', [61]); send('eeg', [[9, 9, 9, 9]], 256)",
             "await wait(1300)")  # fmt: skip
    tiles, table, four, last = _page("[ELS.tiles.innerHTML, Object.keys(ELS).filter(k => /^a\\d+v/.test(k)).map(k => ELS[k].innerHTML), ELS.b4.innerHTML, ELS.cLast.innerHTML]", *steps)  # fmt: skip
    assert "62 <small>bpm" in tiles and "93 <small>%" in tiles and "outside the usual range" in tiles
    assert table[0] == "62 bpm" and table[5:7] == ["93 %", "61 bpm"]
    assert all("none" in table[i] for i in (1, 4, 8)), "no message, off, and no trust give no number"
    assert "RR" in four and "measured" in four and re.fullmatch(r"\d\.\d s ago", last)


def test_a_snapshot_is_not_the_last_message():
    look, old = "ELS.cLast.innerHTML", "snap('ecg', many(ecg, 130, 7), 130)"
    assert _page(look, old, "await wait(700)") == "none yet"
    assert _page(look, old, "send('spo2', [96])", "await wait(700)").endswith("s ago")


def test_a_stream_without_trust_gives_no_oxygen_trend():
    look = "[ELS.oxy.innerHTML, ELS.o4.innerHTML]"
    steps = ("send('spo2', [93]); send('pr', [61])", "await wait(1300)")
    good = _page(look, *steps)
    assert "<svg" in good[0] and "93" in _text(good[1])
    streams = [{**s, "health": "stall"} if s["key"] in ("spo2", "pr") else s for s in STREAMS]
    got = _page(look, *steps, api__summary=_state(devices=DEVICES, streams=streams, adapter="x"))
    assert "<svg" not in got[0] and "93" not in _text(got[1])


def test_the_shape_forgets_its_rate_when_the_trust_goes():
    """The rate of a beat helps to find the next one. A stream without trust has none."""
    steps = ("snap('ecg', many(ecg, 130, 7), 130)", "await wait(1300)")
    assert _page("Math.round(MON.OV.ecg.bpm)", *steps) == 62, "the shape keeps its rate"
    streams = [{**s, "health": "stall"} if s["key"] == "ecg" else s for s in STREAMS]
    bad = _state(devices=DEVICES, streams=streams, adapter="x")
    steps = ("snap('ecg', many(ecg, 130, 7), 130)", "MON.OV.ecg.bpm = 62", "await wait(1300)")
    assert _page("MON.OV.ecg.bpm", *steps, api__summary=bad) is None


def test_the_pulse_shape_is_the_one_of_the_selected_channel():
    extra = _stream("ppg_2", label="PPG second", unit="raw", fs=55, chans=4, device="Ring", labels=["A", "B", "C", "D"])
    answers = {"api__summary": _state(devices=DEVICES, streams=[*STREAMS, extra], adapter="x")}
    look = "[MON.isPulseKey('ppg_2'), ELS.pulseT.innerHTML]"
    assert _page(look, "await wait(1300)", **answers) == [True, "Pulse shape, PPG"]
    assert _page(look, "await wait(1300)", hash_="#/ppg_2", **answers) == [True, "Pulse shape, PPG second"]


def test_the_channel_of_the_address_is_the_selected_one():
    look = '[ELS.fT.innerHTML, ELS.lab.innerHTML.match(/data-ch="(\\w+)" aria-pressed="true"/)?.[1], location.hash]'
    assert _page(look) == ["ECG, Chest", "ecg", ""]
    assert _page(look, hash_="#/gyro")[:2] == ["GYRO, Arm", "gyro"]
    assert _page(look, "click('[data-ch]', {ch: 'ppg'})") == ["PPG, Arm", "ppg", "#/ppg"]
    for bad in ("#/%", "#/nothing"):
        assert _page(look, hash_=bad)[:2] == ["ECG, Chest", "ecg"]


def test_a_pause_holds_the_picture_and_not_the_figures():
    steps = ("snap('ecg', many(ecg, 130, 7), 130)", "ELS.pause.onclick()", "send('spo2', [93])", "INK.length = 0",
             "await wait(700)")  # fmt: skip
    look = "[ELS.pause.textContent, ELS.cShow.innerHTML, INK.length, ELS.tiles.innerHTML.includes('93 <small>')]"
    assert _page(look, *steps) == ["Continue", "the moment of the pause", 0, True]
    assert _page(look, *steps[:2], "ELS.pause.onclick()")[:2] == ["Pause", "now"]


def test_a_reader_who_asked_for_less_motion_gets_a_still_picture():
    plant = "const st0 = setTimeout; globalThis.setTimeout = (f, ms) => st0(f, ms === 2500 ? 50 : ms);\n"
    look, some = "ELS.pause.textContent", "snap('ecg', many(ecg, 130, 7), 130)"
    assert _page(look, "await wait(200)", plant=plant, less_motion=True) != "Continue", "no samples, no picture"
    assert _page(look, "snap('ecg', [], 130)", "await wait(200)", plant=plant, less_motion=True) != "Continue"
    assert _page(look, some, "await wait(200)", plant=plant, less_motion=True) == "Continue"
    assert _page(look, some, "await wait(200)", plant=plant) != "Continue"


def test_the_strip_of_the_night_is_asked_one_time_in_a_minute():
    look = "[CALLS.filter(c => c.includes('timeline')).length, ELS.facts.innerHTML, ELS.allN.innerHTML]"
    n, facts, note = _page(look, "fire('resize', {})", "hide(true)", "hide(false)")
    assert n == 1 and "<rect" in facts and "“Recorded tonight” is the state" in note
    assert "no night yet" in _page(look, "await wait(600)", api__timeline=400)[1]
    assert "no answer" in _page(look, "await wait(600)", api__timeline=500)[1]


def test_a_slow_strip_of_the_night_holds_back_the_next_request():
    plant = (
        "let skip = 0, slow = true; const t0 = performance.now.bind(performance); performance.now = () => t0() + skip;\n"
        "const f0 = fetch; const held = []; const fetch2 = (u, o) => f0(u, o).then(r => u.includes('timeline') && slow "
        "? new Promise(ok => held.push(() => ok(r))) : r);\n"
    )
    scripts = _SCRIPTS.replace("await fetch(", "await fetch2(")
    assert scripts != _SCRIPTS
    look = "CALLS.filter(c => c.includes('timeline')).length"
    later = ("skip += 61000", "hide(true)", "hide(false)")
    assert _page(look, *later, plant=plant, scripts=scripts) == 1
    assert _page(look, "slow = false; held[0]()", *later, plant=plant, scripts=scripts) == 2


def test_an_empty_box_has_no_channel():
    got = _page(
        "[ELS.tiles.innerHTML, ELS.all.innerHTML, ELS.fT.innerHTML, ELS.facts.innerHTML]",
        api__summary=_state(devices=[], streams=[]),
    )
    assert "No channel is on" in got[0] and "The box has no stream." in got[1]
    assert got[2] == "No channel" and "The box has no stream." in got[3]


def test_a_text_from_the_box_cannot_become_markup():
    bad = "<img src=x onerror=1>"
    s = [
        _stream("ecg", label=bad, unit=bad, device=bad, fs=130, labels=[bad], healthWhy=bad),
        _stream("acc_h10", label=bad, unit=bad, device=bad, fs=200, chans=3, labels=[bad] * 3, healthWhy=bad),
        _stream("spo2", label=bad, unit=bad, device=bad),
    ]
    state = _state(devices=[_dev(bad, address=bad, last_sample=bad * 3)], streams=s, host_time=bad)
    tl = {**TIMELINE, "devices": [{**TIMELINE["devices"][0], "name": bad, "address": bad}]}
    steps = ("send('ecg', [1, 2], 130); send('acc_h10', [[1, 2, 3]], 200); send('spo2', [96])", "await wait(600)")
    look = "Object.values(ELS).map(e => e.innerHTML).join('')"
    html = _page(look, *steps, api__summary=state, api__timeline=tl)
    assert "&lt;img" in html and "<img" not in html


def test_each_figure_has_its_badge_with_the_word():
    page = _read(PAGE + ".html")
    assert 'id="am"' in page
    tiles, facts = _page(
        "[ELS.tiles.innerHTML, ELS.facts.innerHTML]", "send('spo2', [96]); send('pr', [61])", "await wait(600)"
    )
    for html, n in ((tiles, 2), (facts, 4)):
        assert html.count('class="ev ev-measured"') == html.count('class="evw">measured') == n
