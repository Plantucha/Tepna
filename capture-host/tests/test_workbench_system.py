# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Michal Planicka
"""The System page of the workbench against the monitor.

Each control of the monitor has a place on the page. It asks first, and it sends the same request to the same address.
A refusal of the box stays a refusal until a person says yes a second time. A value that nobody measured never reads as
a zero or as a good state. The devices, addresses, names and figures are made up."""

from __future__ import annotations

import copy
import json
import re
from typing import Any

import pytest

import settings_schema
import workbench
from test_webmon_api import _mk, _serve
from test_workbench import MONITOR, _read, _state
from test_workbench_sessions import _DOM, _STUB, _run, _text

PAGE = "workbench-system"
_HTML = _read(PAGE + ".html")
_JS = _read(PAGE + ".js")
_RULES = workbench.system_script(MONITOR) + _read("workbench.js")
_SCRIPTS = _RULES + _JS
H10, RING, MUSE, SENSE = (f"AA:BB:CC:00:00:0{i}" for i in range(1, 5))

DEVICES: list[dict[str, Any]] = [
    {"name": "H10", "model": "H10", "address": H10, "streams": ["ecg", "acc", "hr"], "connected": True, "battery": 88,
     "worn": True, "rssi": -61, "clock_synced": "2031-03-15T06:00:00", "clock_skew_sec": 0.1, "clock_rate_windows": 6,
     "clock_rate_ppm": -21.0, "clock_rate_span_s": 7200, "device_time": "2031-03-15T09:12:39"},
    {"name": "Ring", "model": "O2Ring-S", "address": RING, "streams": ["spo2"], "connected": True, "battery": 71, "rssi": -66},
    {"name": "Muse", "model": "S-Athena", "address": MUSE, "streams": ["eeg"], "connected": False, "battery": None},
]  # fmt: skip
FULL = {
    "devices": [
        {**DEVICES[0], "vendor": "Polar"},
        {**DEVICES[1], "vendor": "Wellue", "ring_config": {"brightness": 1, "motor": 40}, "ring_serial": "EXAMPLE1"},
        {**DEVICES[2], "vendor": "Muse"},
    ]
}
FIELDS = [
    {"key": k, "value": v[4], "default": v[4], "is_default": True, "type": v[0].__name__, "min": v[1], "max": v[2],
     "needs_restart": v[3], "help": v[5]}
    for k, v in settings_schema.SETTINGS.items()
]  # fmt: skip
SETTINGS: dict[str, Any] = {
    "settings": FIELDS,
    "devices": [
        {"name": "H10", "address": H10, "vendor": "Polar", "streams": ["ecg", "acc"], "supported": ["ecg", "acc"],
         "bps_ref": {"ecg": [1000, 130], "acc": [2000, 50]}, "rate_options": {"ecg": [130], "acc": [25, 50, 100]},
         "rates": {"ecg": 130, "acc": 100}},
        {"name": "Ring", "address": RING, "vendor": "Wellue", "streams": ["spo2"], "supported": [], "rates": {"spo2": 1}},
        {"name": "Muse", "address": MUSE, "vendor": "Muse", "streams": [], "supported": ["eeg"],
         "muse_preset": "p1041", "muse_preset_options": {"p1041": "a made-up reason", "p21": "another one"}},
    ],
}  # fmt: skip
CLOCK = {
    "host_time": "2031-03-15T09:12:40", "available": True, "synchronized": True, "ntp_enabled": True,
    "server_active": "time.example", "poll_now_sec": 1024, "poll_max_sec": 2048, "timezone": "UTC", "offset_min": 0,
    "contract": {"synced": True, "tz_set": True}, "servers": ["time.example", "time2.example"], "can_write": True,
    "chrony": {"available": True, "tracking": {"reference": "PPS", "system_offset_s": 4e-7, "rms_offset_us": 1},
               "sources": [
                   {"name": "PPS", "mode": "refclock", "state": "selected", "stratum": 0, "reach": 255, "offset_s": 4e-7, "error_s": 1e-6},
                   {"name": "time2.example", "mode": "server", "state": "unreachable", "stratum": 2, "reach": 5, "offset_s": None, "error_s": None}]},
}  # fmt: skip
T = 1_930_000_000_000
BLE = {"devices": ["H10", "Muse"], "segments": [
    {"points": [{"axisMs": T - 7_200_000, "tMs": T, "rates": {"H10": {"rate": 2.0}, "Muse": {"rate": 14.0}}}]},
    {"points": [{"axisMs": T - 3_600_000, "tMs": T, "rates": {"H10": {"rate": None, "reason": "short"}, "Muse": {"rate": 9.0}}},
                {"axisMs": T, "tMs": T, "rates": {"H10": {"rate": None}, "Muse": {"rate": 12.0}}}]}]}  # fmt: skip
MEM = {"segments": [{"points": [{"axisMs": T - 3_600_000, "tMs": T, "rss_kb": 153_600, "uordblks_kb": 92_160},
                                {"axisMs": T, "tMs": T, "rss_kb": 204_800, "uordblks_kb": None}]}]}  # fmt: skip
RADIOS = {"ok": True, "radios": [
    {"hci": "hci0", "mac": "AA:BB:CC:00:00:01", "reserved": True, "configured": False, "usable": False, "up": True},
    {"hci": "hci1", "mac": "AA:BB:CC:00:00:02", "reserved": False, "configured": True, "usable": True, "up": True}]}  # fmt: skip
ANSWERS: dict[str, Any] = {
    "/api/summary": {**_state(devices=DEVICES), "host_time": "2031-03-15T09:12:40"},
    "/api/state": FULL,
    "/api/version": {"git": "a1b2c3d", "dirty": False, "started": 1_900_000_000},
    "/api/settings": SETTINGS,
    "/api/alerts": {"enabled": True, "configured": True, "hint": "ends in …xy", "emails": ["y…@example.org"], "emails_max": 5},
    "/api/clock": CLOCK,
    "/api/wifi": {"state": "down", "error": None, "ssid": None, "ip": None, "saved": {"ssid": "Home, example", "security": "wpa", "has_credential": True}},
    "/api/cpap/pair": [{"ok": True, "paired": True}, RADIOS],
    "/api/ble-rate": BLE,
    "/api/memory": MEM,
}  # fmt: skip

# The controls come out of the HTML that the page draws, so a field that the page does not draw is not sent.
_FORM = """
const SEEN = new Map();
const attr = (tag, n) => (new RegExp('[ ]' + n + '="([^"]*)"').exec(tag) || [])[1];
const unesc = s => (s || '').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
function parsed(id) {
  const h = ELS[id].innerHTML, had = SEEN.get(id);
  if (had && had.h === h) return had.list;
  const list = [...h.matchAll(/<(input|select|button|span|td)\\b([^>]*)>(?:((?:<option[^>]*>[^<]*<\\/option>)+))?/g)].map(m => {
    const e = {tag: m[1], type: attr(m[2], 'type') || '', className: attr(m[2], 'class') || '', checked: / checked/.test(m[2]), dataset: {}, innerHTML: '', disabled: / disabled/.test(m[2])};
    const o = [...(m[3] || '').matchAll(/<option([^>]*)>/g)].map(x => x[1]);
    e.value = unesc(m[1] === 'select' ? attr(o.find(x => / selected/.test(x)) || o[0] || '', 'value') : attr(m[2], 'value'));
    for (const d of m[2].matchAll(/ data-(\\w+)="([^"]*)"/g)) e.dataset[d[1]] = unesc(d[2]);
    e.classList = {contains: c => e.className.split(' ').includes(c)};
    return e;
  });
  SEEN.set(id, {h, list});
  return list;
}
const TESTS = {
  'input[data-stream]': e => e.tag === 'input' && e.dataset.stream !== undefined,
  'input[data-key]': e => e.tag === 'input' && e.dataset.key !== undefined,
  '.ratecarry, .ratesel': e => /ratecarry|ratesel/.test(e.className),
  '.presetsel': e => /presetsel/.test(e.className),
  '[data-mb]': e => e.dataset.mb !== undefined,
  '[data-pull]': e => e.dataset.pull !== undefined,
  '[data-verb]': e => e.dataset.verb !== undefined,
  '#lv button': e => e.dataset.cpap !== undefined,
};
const all = sel => { if (!TESTS[sel]) throw new Error('no such selector in the test: ' + sel); return Object.keys(ELS).flatMap(parsed).filter(TESTS[sel]); };
document.querySelectorAll = all;
document.querySelector = sel => {
  const m = /data-addr="([^"]*)"\\]\\[data-rate="([^"]*)"/.exec(sel);
  return all('.ratecarry, .ratesel').find(e => e.tag === 'select' && e.dataset.addr === m[1] && e.dataset.rate === m[2]) || null;
};
ELS.PAGE = Object.assign(el(), {innerHTML: PAGE_HTML});
ELS.every = Object.assign(el(), {value: '2048', options: ['2048', '900', '64'].map(value => ({value}))});
ELS.cpRate = Object.assign(el(), {value: '40'});
ELS.mins = Object.assign(el(), {value: '30'});
// As in a browser: the page hears of a close some time after it, when a second question can be open already.
ELS.ask = Object.assign(el(), {heard(){}, addEventListener(n, f){ this.heard = f; }, close(){ if (this.open) { this.open = false; setTimeout(() => this.heard(), 25); } }});
ELS.wfJoin = Object.assign(el(), {hidden: true});
location.h = HASH;
const button = (id, dataset) => { const b = all('[data-pull]').find(e => e.dataset.pull === (dataset || {}).pull) || {id, dataset: dataset || {}, disabled: false}; fire('click', {target: {closest: s => s === 'button' ? b : null}}); return b; };
const press = id => button(id);
const act = d => button('', d);
// `yes` is a person who read the question. `quick` is a second click that comes at once, and a browser drops it on a button that is off.
const yes = () => { ELS.askYes.disabled = false; press('askYes'); };
const quick = () => ELS.askYes.disabled || press('askYes');
let FOCUS = '';
ELS.askNo = Object.assign(el(), {focus(){ FOCUS = 'askNo'; }});
const no = () => press('askNo');
const posts = () => CALLS.filter(c => c.startsWith('POST') && !/"action":"(status|radios)"/.test(c));
const change = e => fire('change', {target: e});
const asked = () => ELS.ask.open ? ELS.askT.textContent + ' ' + ELS.askP.textContent : null;
const radioOf = () => { ELS.radio.value = ''; ELS.cpRadio.value = ''; };
"""
_ALL = "Object.fromEntries(Object.entries(ELS).filter(([k]) => k !== 'PAGE').map(([k, e]) => [k, e.innerHTML]))"


def _js(expr, **data):
    consts = "".join(f"const {k} = {json.dumps(v)};\n" for k, v in data.items())
    return _run(_STUB + _SCRIPTS + consts + f"console.log(JSON.stringify({expr}));")


def _page(look, *steps, hash_="", scripts=_SCRIPTS, pause=60, fast=30000, **answers):
    """Loads the page, runs each step with a pause after it, and gives the value of `look`.

    `fast` is the time in ms of the timer that the page sets for 30 s.
    """
    clock = f"const realTimer = setTimeout; globalThis.setTimeout = (f, t) => realTimer(f, t === 30000 ? {fast} : t);"
    given = {**copy.deepcopy(ANSWERS), **{"/" + k.replace("__", "/").replace("_", "-"): v for k, v in answers.items()}}
    dom = _DOM.replace("dataset.page = 'sessions'", "dataset.page = 'system'").replace(
        "  return {ok:true, status:200, json: async () => a};",
        "  if (a && a.__status) return {ok:false, status:a.__status, json: async () => a};\n"
        "  return {ok:true, status:200, json: async () => a};",
    )
    assert "__status" in dom and "'system'" in dom
    body = "".join(f"{s}; await wait({pause});" for s in steps)
    return _run(
        f"const HASH = {json.dumps(hash_)}, PAGE_HTML = {json.dumps(_HTML)}, ANSWERS = {json.dumps(given)};{clock}{dom}{_FORM}{scripts}"
        f";(async () => {{ await wait(120); {body} console.log(JSON.stringify({look})); process.exit(0); }})();"
    )


@pytest.fixture(scope="module")
def drawn():
    return _page(_ALL)


# ── the server parts ────────────────────────────────────────────────────────────────────────────────────


def test_the_page_has_its_own_address_and_each_page_links_to_it(tmp_path):
    app, *_ = _mk(tmp_path)

    async def go(c):
        out = {}
        for name in (PAGE, "workbench-controls.js", PAGE + ".js", "workbench", "workbench-archive"):
            r = await c.get("/" + name)
            out[name] = (r.status, r.headers["Content-Type"], r.headers["Cache-Control"], await r.text())
            assert (await c.get("/monitor/" + name)).status == 200
        return out

    got = _serve(app, go)
    assert all(v[0] == 200 and "no-cache" in v[2] for v in got.values())
    html = got[PAGE][3]
    assert 'data-page="system"' in html and "<title>Vigil · System</title>" in html
    assert re.findall(r'href="([\w./#-]+)"[^>]*aria-current="page"', html) == [PAGE]
    assert got["workbench-controls.js"][3] == workbench.system_script(MONITOR)
    assert "javascript" in got["workbench-controls.js"][1]
    for page in ("workbench", "workbench-archive"):
        assert f'href="{PAGE}" data-k="y"' in got[page][3] and "./#devices" not in got[page][3]


def test_the_script_holds_the_rules_of_the_settings():
    script = workbench.system_script(MONITOR)
    shared = workbench.shared_script(MONITOR)
    for name in set(workbench.SYSTEM_NAMES) - set(workbench.SHARED_NAMES):
        assert re.search(rf"return {{[^}}]*(?<![\w$]){re.escape(name)}(?![\w$])", script), name
        assert not re.search(rf"return {{[^}}]*(?<![\w$]){re.escape(name)}(?![\w$])", shared), name
    assert set(workbench.SHARED_NAMES) < set(workbench.SYSTEM_NAMES)


def test_each_id_of_the_script_is_in_the_page():
    ids = set(re.findall(r' id="(\w+)"', _HTML)) | {
        "mins",
        "dm",
    }  # the box draws `mins`, and `dm` starts the id of a device line
    used = set(re.findall(r"(?:\$|put|tell|work)\('(\w+)'", _JS)) | set(
        re.findall(r"'(\w+Read|heMsg|dMsg|setMsg)'", _JS)
    )
    assert len(used) > 50
    frame = set(re.findall(r' id="(\w+)"', _read("workbench.html")))
    assert used - ids - frame == set()


def test_the_page_draws_each_part(drawn):
    assert "NaN" not in json.dumps(drawn) and "undefined" not in json.dumps(drawn)
    t = {k: _text(v) for k, v in drawn.items()}
    assert "2 of 3 linked" in t["tiles"] and "not there: Muse" in t["tiles"]
    assert "-21 ppm" in t["df0"] and "no figure yet" in t["df1"] and "unknown" in t["df1"]
    assert "88 %" in t["ba"] and "Musenone" in t["ba"]
    assert "selected, refclock" in t["ck"] and "2 of 8" in t["ck"]
    assert "50 Hz, recommended" in t["ss"] and "no list yet" in t["ss"]
    assert "Stored: 1 address" in t["alStored"] and "y…@example.org" in t["alStored"]
    for field in FIELDS:
        assert f'data-key="{field["key"]}"' in drawn["bh"] + drawn["b2"], field["key"]
    assert len(FIELDS) == len(re.findall("data-key=", drawn["bh"] + drawn["b2"]))


def test_a_value_that_nobody_measured_is_not_a_zero():
    """The pair has the newest point with no rate for the strap. The first half hour had one."""
    drawn = _page(_ALL)
    assert "H10 no figure yet, Muse 12." in _text(drawn["boN"])
    assert "0" not in _text(drawn["df2"])
    empty = _page(_ALL, api__ble_rate={"devices": [], "segments": []}, api__memory={"segments": []}, api__wifi=500)
    assert "0 " not in _text(empty["boN"]) and "ok" not in _text(empty["wfState"]).lower()


READS = {"/api/settings": "setMsg", "/api/alerts": "alRead", "/api/clock": "ckRead", "/api/wifi": "wfRead",
         "/api/cpap/pair": "lvRead", "/api/ble-rate": "boRead", "/api/memory": "mmRead", "/api/version": "heMsg",
         "/api/state": "dMsg"}  # fmt: skip


@pytest.mark.parametrize("answer", [500, {}], ids=["an error", "an empty answer"])
@pytest.mark.parametrize("route", [r for r in READS if r != "/api/cpap/pair"])
def test_a_part_with_no_answer_does_not_stop_the_other_parts(route, answer):
    """The box gives no answer for one part. The page says so there, and it draws the rest."""
    got = _page(f"[{_ALL}, ELS.{READS[route]}.innerHTML]", **{_key(route): answer})
    assert "did not arrive" in _text(got[1]) and "asks again" in _text(got[1]), route
    assert "2 of 3" in _text(got[0]["tiles"]) and "undefined" not in json.dumps(got)
    state = {"/api/alerts": "alState", "/api/clock": "ckState", "/api/wifi": "wfState"}.get(route)
    if state:
        assert "no answer yet" in _text(got[0][state])
    others = [READS[r] for r in READS if r != route]
    assert not [o for o in others if "did not arrive" in _text(got[0].get(o, ""))]


def test_the_pairing_says_when_it_has_no_state():
    got = _page(_ALL, api__cpap__pair={"__status": 500, "error": "a made-up fault"})
    assert "did not arrive" in _text(got["lvRead"]) and "no answer yet" in _text(got["lvState"])
    got = _page(_ALL, api__cpap__pair={"__status": 501, "error": "not wired"})
    assert "no pairing" in _text(got["lvState"]) and "did not arrive" not in _text(got.get("lvRead", ""))
    got = _page(_ALL, api__cpap__pair=[{"ok": True, "paired": False}, {"ok": False, "error": "no list"}])
    assert "not paired" in _text(got["lvState"])
    assert got["radio"] == got["cpRadio"] == '<option value="">no list, the box picks</option>'


def test_an_old_answer_stays_and_the_page_says_so():
    """The second read of the network fails after a command. The first answer stays on the screen with a note."""
    wifi = ANSWERS["/api/wifi"]
    got = _page("[ELS.wfState.innerHTML, ELS.wfRead.innerHTML]", "act({wifi: 'forget'})", "yes()",
                api__wifi=[wifi, 500], api__wifi__forget={"ok": True, "forgot": True})  # fmt: skip
    assert "not in use" in _text(got[0]) and "its last answer" in _text(got[1])


# ── each control sends the request of the monitor ───────────────────────────────────────────────────────

_EMPTY: dict[str, Any] = {"settings": {}, "streams": {}, "rates": {}, "sdk_mode": {}, "muse_preset": {}}
_OK: dict[str, Any] = {"ok": True}
# The steps, the address, the bodies that the page sends, and the answers of the box.
CASES: list[tuple[str, list[str], str, Any, Any]] = [
    ("scan", ["ELS.radio.value = 'hci0'", "press('scan')", "yes()"], "/api/scan", [{"adapter": "hci0"}], [[]]),
    ("scan, each radio", ["ELS.radio.value = ''", "press('scan')", "yes()"], "/api/scan", [{}], [[]]),
    ("clock of one device", [f"act({{clock: '{H10}'}})", "yes()"], "/api/timesync", [{"address": H10}], _OK),
    ("clock of all", ["press('allClocks')", "yes()"], "/api/timesync/all", [{}], _OK),
    ("unbond", [f"act({{unbond: '{RING}'}})", "yes()"], "/api/unbond", [{"address": RING}], _OK),
    ("bond", [f"act({{bond: '{RING}'}})"], "/api/bond", [{"address": RING}], _OK),
    ("forget", [f"act({{forget: '{RING}'}})", "yes()"], "/api/forget", [{"address": RING}], _OK),
    ("buzz", [f"act({{buzz: '{RING}'}})"], "/api/ring/buzz", [{"address": RING}], _OK),
    ("download", ["act({pull: 'last'})", "yes()"], "/api/cpap/pull", [{"scope": "last"}], _OK),
    ("download a week", ["act({pull: 'week'})", "yes()"], "/api/cpap/pull", [{"scope": "week"}], _OK),
    ("download each night", ["act({pull: 'missing'})", "yes()"], "/api/cpap/pull", [{"scope": "missing"}], _OK),
    ("Wi-Fi scan", ["act({wifi: 'scan'})"], "/api/wifi/scan", [{}], {"ok": True, "networks": []}),
    ("Wi-Fi off", ["act({wifi: 'off'})", "yes()"], "/api/wifi/disconnect", [{}], _OK),
    ("Wi-Fi forget", ["act({wifi: 'forget'})", "yes()"], "/api/wifi/forget", [{}], {"ok": True, "forgot": True}),
    ("set the clock of the box", ["press('ckSet')", "yes()"], "/api/clock/sync", [None], _OK),
    ("alert test", ["act({alert: 'test'})"], "/api/alerts/test", [{}], _OK),
    ("alert clear", ["act({alert: 'clear'})", "yes()"], "/api/alerts", [{"webhook_url": "", "emails": [], "enabled": False}], _OK),
    ("mail add", ["document.getElementById('alMail').value = 'x@example.org'", "act({alert: 'add'})"], "/api/alerts", [{"email_add": "x@example.org"}], _OK),
    ("mail remove", ["act({mail: '0'})", "yes()"], "/api/alerts", [{"email_remove": {"index": 0, "hint": "y…@example.org"}}], _OK),
    ("new code", ["act({verb: 'deploy'})", "yes()"], "/api/daemon", [{"verb": "deploy"}], _OK),
    ("unit files", ["act({verb: 'reload'})", "yes()"], "/api/daemon", [{"verb": "reload"}], _OK),
    ("Bluetooth", ["act({verb: 'radio'})", "yes()"], "/api/daemon", [{"verb": "radio"}], _OK),
    ("radio again", ["act({verb: 'rebind'})", "yes()"], "/api/daemon", [{"verb": "rebind"}], _OK),
    ("restart", ["act({verb: 'restart'})", "yes()"], "/api/daemon", [{"verb": "restart"}], _OK),
    ("stop", ["ELS.mins.value = '45'", "act({verb: 'stop'})", "yes()"], "/api/daemon", [{"verb": "stop", "minutes": 45}], _OK),
    ("reboot", ["act({verb: 'reboot'})", "yes()"], "/api/daemon", [{"verb": "reboot"}], _OK),
    ("CPAP stream", ["ELS.cpRate.value = '25'", "act({cpap: 'stream'})"], "/api/cpap/stream", None, _OK),
    ("CPAP stop", ["act({cpap: 'stop'})", "yes()"], "/api/cpap/stream", [{"action": "stop"}], _OK),
]  # fmt: skip


def _key(path):
    return path.strip("/").replace("/", "__").replace("-", "_")


def _sent(lines, path):
    out = []
    for line in lines:
        _, url, *body = line.split(" ", 2)
        if url == path:
            out.append(json.loads(body[0]) if body and body[0] not in ("", "undefined") else None)
    return out


@pytest.mark.parametrize("case", CASES, ids=[c[0] for c in CASES])
def test_a_control_sends_the_request_of_the_monitor(case):
    _, steps, path, want, answer = case
    assert f"'{path}'" in MONITOR or f'"{path}"' in MONITOR
    got = _page("posts()", *steps, **{_key(path): answer} if path not in ANSWERS else {})
    sent = _sent(got, path)
    assert sent == want if want is not None else len(sent) == 1, sent
    assert len(got) == 1


ASKS = [c for c in CASES if "yes()" in c[1]]


@pytest.mark.parametrize("case", ASKS, ids=[c[0] for c in ASKS])
def test_a_control_that_asks_sends_nothing_after_a_no(case):
    got = _page("[posts(), TEXT]", *[*case[1][:-1], "var TEXT = asked()", "no()"])
    assert got[0] == [] and len(got[1]) > 15


def test_a_scan_shows_what_it_found():
    seen = [
        {"name": "Example strap", "address": "AA:BB:CC:10:00:01", "rssi": -58},
        {"name": "AA-BB-CC-00-00-10", "address": "AA:BB:CC:00:00:10"},
    ]
    got = _page("[ELS.found.innerHTML, ELS.scMsg.textContent]", "press('scan')", "yes()", api__scan=[seen])
    assert "Example strap" in _text(got[0]) and "00:10" not in _text(got[0]) and "1 device found" in got[1]
    got = _page(
        "ELS.scMsg.textContent", "press('scan')", "yes()", api__scan={"__status": 504, "error": "a made-up fault"}
    )
    assert "a made-up fault" in got


def test_the_live_line_never_shows_the_state_of_the_card(drawn):
    assert "files" not in _text(drawn.get("lvNow", "")) and _text(drawn["cpState"]) == "3 files"


def test_the_settings_send_only_their_own_part():
    streams = [
        "const s = all('input[data-stream]').find(e => e.dataset.stream === 'acc'); s.checked = false; change(s)"
    ]
    after = ["press('ssLater')"]
    got = _sent(_page("posts()", *streams, *after, api__settings=[SETTINGS, _OK, SETTINGS]), "/api/settings")
    assert len(got) == 1 and got[0]["settings"] == {} and got[0]["sdk_mode"] == {}
    assert got[0]["streams"] == {H10: ["ecg"], RING: ["spo2"], MUSE: []}
    assert got[0]["rates"][H10] == {"ecg": 130, "acc": 100} and got[0]["muse_preset"] == {MUSE: "p1041"}
    got = _sent(_page("posts()", "press('bhSave')", "yes()", api__settings=[SETTINGS, _OK, SETTINGS]), "/api/settings")
    want = {f["key"]: f["value"] for f in FIELDS}
    assert got == [{**_EMPTY, "settings": want}]


# ── a refusal stays a refusal until a second yes ────────────────────────────────────────────────────────

GUARDED = [("/api/timesync", f"act({{clock: '{H10}'}})"), ("/api/timesync/all", "press('allClocks')"),
           ("/api/daemon", "act({verb: 'restart'})"), ("/api/daemon", "act({verb: 'stop'})"), ("/api/daemon", "act({verb: 'reboot'})")]  # fmt: skip


@pytest.mark.parametrize("path,step", GUARDED)
def test_a_refusal_of_the_box_asks_a_second_time(path, step):
    refused = {
        "__status": 409,
        "ok": False,
        "worn": ["H10"],
        "error": "a sensor is on the body",
    }
    answers = {_key(path): [refused, _OK]}
    first = _sent(_page("posts()", step, "yes()", **answers), path)
    assert len(first) == 1 and "force" not in first[0]
    assert _sent(_page("posts()", step, "yes()", "no()", **answers), path) == first
    second = _sent(_page("posts()", step, "yes()", "yes()", **answers), path)
    assert second == [first[0], {**first[0], "force": True}]


@pytest.mark.parametrize("verb", ["restart", "stop", "reboot"])
def test_no_force_goes_against_a_download(verb):
    refused = {"__status": 409, "ok": False, "harvesting": True, "error": "Re-send with force:true if you mean it."}
    got = _page(
        "[posts().length, asked(), ELS.dmMsg.textContent]",
        f"act({{verb: '{verb}'}})",
        "yes()",
        "yes()",
        api__daemon=refused,
    )
    assert got[:2] == [1, None]
    assert got[2] == "The box refused, because a download from the CPAP card runs now. Try again after the download."


def test_a_double_click_answers_no_question():
    """The named button is off at first, and the focus is on Cancel. The second question holds it longer."""
    worn = {"__status": 409, "ok": False, "worn": ["H10"], "error": "worn"}
    step = "act({verb: 'restart'})"
    assert _page("[posts(), FOCUS]", step + "; quick()") == [[], "askNo"]
    assert _page("posts().length", step, "await wait(400); quick()", api__daemon=worn) == 1
    second = [step, "yes(); FOCUS = ''"]
    late = "quick(); await wait(500); quick()"
    assert _page("[posts().length, FOCUS]", *second, late, api__daemon=worn) == [1, "askNo"]
    assert _page("posts().length", *second, late, "await wait(600); quick()", api__daemon=worn) == 2


def test_the_question_after_new_code_waits_for_a_reader():
    """The person did not ask for this question, so a click that is on its way must not answer it."""
    step = ["act({verb: 'deploy'})", "yes(); FOCUS = ''", "quick(); await wait(500); quick()"]
    owes = {"ok": True, "restart_owed": True}
    assert _page("[posts().length, asked() !== null, FOCUS]", *step, api__daemon=owes) == [1, True, "askNo"]
    assert _page("posts().length", *step, "await wait(600); quick()", api__daemon=owes) == 2


def test_escape_is_a_no():
    got = _page("[posts(), asked()]", "act({verb: 'restart'})", "ELS.ask.close()")
    assert got == [[], None]


def test_another_refusal_gets_no_second_question():
    refused = {"__status": 500, "ok": False, "error": "the made-up reason"}
    got = _page(
        "[posts().length, asked(), ELS.dmMsg.textContent]",
        "act({verb: 'restart'})",
        "yes()",
        "yes()",
        api__daemon=refused,
    )
    assert got[0] == 1 and "the made-up reason" in got[2]


@pytest.mark.parametrize("minutes", ["", "0", "481", "x"])
def test_a_stop_needs_its_minutes(minutes):
    got = _page("[posts(), ELS.dmMsg.textContent]", f"ELS.mins.value = '{minutes}'", "act({verb: 'stop'})")
    assert got == [[], "Type 1 to 480 minutes."]


# ── the longer ways: pairing, network, clock, ring, unsaved edits, a restart ────────────────────────────

_VAL = "document.getElementById('{}').value = {!r}"


def test_the_pairing_sends_the_code_once_and_clears_it():
    status, radios = ANSWERS["/api/cpap/pair"]
    steps = ["act({cpap: 'find'})", _VAL.format("cpRadio", "hci1"), "act({cpap: 'start'})", _VAL.format("code", "12"),
             "act({cpap: 'confirm'})", "var SHORT = ELS.lvMsg.textContent", _VAL.format("code", "0123"), "act({cpap: 'confirm'})"]  # fmt: skip
    found = {"ok": True, "found": [{"addr": "AA:BB:CC:00:00:09", "name": "Example machine", "rssi": -50}]}
    got = _page("[posts(), SHORT, ELS.code.value, ELS.lvMsg.textContent]", *steps,
                api__cpap__pair=[status, radios, found, {"ok": True, "seconds_left": 60}, {"ok": True, "restart_required": True}, status, radios])  # fmt: skip
    assert _sent(got[0], "/api/cpap/pair") == [
        {"action": "scan"},
        {"action": "start", "ble_addr": "AA:BB:CC:00:00:09", "adapter": "hci1"},
        {"action": "passkey", "passkey": "0123"},
    ]
    assert "4 to 10 digits" in got[1] and got[2] == "" and "Restart the daemon" in got[3]
    got = _page("posts()", "act({cpap: 'cancel'})", "act({cpap: 'forget'})", "yes()")
    assert _sent(got, "/api/cpap/pair") == [{"action": "cancel"}, {"action": "forget"}]


NETS = {"ok": True, "networks": [
    {"ssid": "Home, example", "ssid_hex": "aa01", "security": "wpa", "signal": -50, "signal_dbm": -50},
    {"ssid": "Open example", "ssid_hex": "aa02", "security": "open", "signal": -70, "signal_dbm": -70}]}  # fmt: skip


@pytest.mark.parametrize(
    "pick,typed,key",
    [(0, "", {}), (0, "made up key", {"passphrase": "made up key"}), (1, "", {"passphrase": ""})],
    ids=["the key that the box holds", "a typed key", "an open network"],
)
def test_a_network_gets_only_the_key_that_a_person_typed(pick, typed, key):
    steps = ["act({wifi: 'scan'})", f"act({{join: '{pick}'}})", _VAL.format("wfPass", typed), "act({wifi: 'join'})"]
    got = _page(
        "[posts(), ELS.wfPass.value, asked()]",
        *steps,
        "var Q = asked()",
        "yes()",
        api__wifi__scan=NETS,
        api__wifi__connect=_OK,
    )
    net = NETS["networks"][pick]
    want = {"ssid": net["ssid"], "ssid_hex": net["ssid_hex"], "security": net["security"], "remember": True, **key}
    assert _sent(got[0], "/api/wifi/connect") == [want] and got[1] == ""
    assert _sent(_page("posts()", *steps, "no()", api__wifi__scan=NETS), "/api/wifi/connect") == []


def test_a_network_that_is_typed_by_hand_needs_a_name():
    got = _page(
        "[posts(), ELS.wfMsg.textContent]", "act({wifi: 'other'})", _VAL.format("wfName", " "), "act({wifi: 'join'})"
    )
    assert got == [[], "Type the name of the network."]


@pytest.mark.parametrize("zone,sent", [("UTC", []), ("Example/Zone", [{"timezone": "Example/Zone"}])])
def test_the_clock_save_sends_the_servers_and_only_a_new_zone(zone, sent):
    steps = [_VAL.format("ntp", "time.example"), _VAL.format("tz", zone), "press('ckSave')", "yes()"]
    got = _page("posts()", *steps, api__clock=[CLOCK, _OK, CLOCK], api__clock__tz=_OK)
    assert _sent(got, "/api/clock") == [{"servers": "time.example", "poll_max_sec": 2048}]
    assert _sent(got, "/api/clock/tz") == sent


def test_the_clock_gives_the_reason_of_the_box():
    """`clockcfg` puts its reason in `detail`."""
    no = {"ok": False, "detail": "a made-up reason"}
    steps = [_VAL.format("tz", "Example/Zone"), "press('ckSave')", "yes()"]
    assert "a made-up reason" in _page("ELS.ckMsg.textContent", *steps, api__clock=[CLOCK, no, CLOCK])
    text = _page("ELS.ckMsg.textContent", *steps, api__clock=[CLOCK, _OK, CLOCK], api__clock__tz=no)
    assert "The servers are saved, but not the zone: a made-up reason" in text
    assert "a made-up reason" in _page("ELS.ckMsg.textContent", "press('ckSet')", "yes()", api__clock__sync=no)


def test_the_alerts_send_an_address_only_when_a_person_typed_one():
    got = _page(
        "posts()",
        "ELS.alOn.checked = false",
        "act({alert: 'save'})",
        api__alerts=[ANSWERS["/api/alerts"], _OK, ANSWERS["/api/alerts"]],
    )
    assert _sent(got, "/api/alerts") == [{"enabled": False}]


def test_no_save_runs_before_the_page_knows_the_stored_state():
    """Without the answer the box for the alerts is empty, and a save would switch the alerts off."""
    look = "[ELS.alSave.disabled, ELS.ckSave.disabled]"
    assert _page(look, api__alerts=500, api__clock=500) == [True, True]
    assert _page(look, "act({alert: 'test'})", api__alerts=500, api__clock=500, api__alerts__test=_OK) == [True, True]
    assert _page(look) == [False, False]


def test_an_empty_number_box_sends_its_default_and_not_zero():
    edit = "const f = all('input[data-key]').find(e => e.type === 'number'); var K = f.dataset.key, D = +f.dataset.default; f.value = ''; change(f)"
    got = _page("[posts(), K, D]", edit, "press('bhSave')", "yes()", "1", api__settings=[SETTINGS, _OK, SETTINGS])
    sent = _sent(got[0], "/api/settings")[0]["settings"]
    assert sent.get(got[1]) != 0 and sent.get(got[1], got[2]) == got[2]


def test_a_warning_of_the_network_is_no_good_result():
    step = [
        "act({wifi: 'scan'})",
        "act({join: '0'})",
        "ELS.wfPass.value = 'made-up-key'",
        "act({wifi: 'join'})",
        "yes()",
    ]
    for warning, cls in (("the name does not resolve", "bad"), (None, "ok")):
        got = _page("[ELS.wfMsg.textContent, ELS.wfMsg.className]", *step,
                    api__wifi__scan=NETS, api__wifi__connect={"ok": True, "warning": warning})  # fmt: skip
        assert got[1].endswith(cls) and (warning or "connected") in got[0]


def test_no_download_starts_while_the_card_is_off():
    look = "all('[data-pull]').map(e => e.disabled)"
    for on in (True, False):
        state = {**ANSWERS["/api/summary"], "cpap": {"enabled": on, "state": "ok", "files": 3}}
        assert _page(look, "act({wifi: 'scan'})", api__summary=state, api__wifi__scan=NETS) == [not on] * 3


def test_an_unknown_state_is_never_good():
    ring = {"name": "Ring", "model": "O2Ring", "streams": ["spo2"], "address": RING, "battery": None, "connected": True}
    html = _js("SYS.powerHtml(null, [D])", D=ring)
    assert "the battery is not known" in _text(html)
    known = _js("SYS.powerHtml(null, [D])", D={**ring, "battery": 80})
    assert "the battery is not known" not in _text(known)
    health = "SYS.healthHtml(S, {main: [], more: []}, V, null, '')"
    state = ANSWERS["/api/state"]
    assert "no failed write seen" in _text(_js(health, S=state, V=ANSWERS["/api/version"]))
    empty = _text(_js(health, S={**state, "devices": []}, V=ANSWERS["/api/version"]))
    assert "no device" in empty and "no failed write seen" not in empty


def test_the_ring_gets_the_field_that_changed():
    step = "const m = all('input[data-key]').concat(Object.keys(ELS).flatMap(parsed)).find(e => e.dataset.field === 'motor'); m.value = '60'; change(m)"
    got = _page("posts()", step, api__ring__config=_OK)
    assert got == [
        "POST /api/ring/config " + json.dumps({"address": RING, "field": "motor", "value": 60}, separators=(",", ":"))
    ]


def test_an_edit_that_nobody_saved_stays_and_a_save_sends_it():
    edit = "const f = all('input[data-key]').find(e => e.type === 'number'); var K = f.dataset.key; f.value = '7'; change(f)"
    got = _page(
        "[posts(), K]",
        edit,
        "act({wifi: 'forget'})",
        "no()",
        "press('bhSave')",
        "yes()",
        api__settings=[SETTINGS, _OK, SETTINGS],
    )
    assert _sent(got[0], "/api/settings")[0]["settings"][got[1]] == 7


def test_an_edit_stays_when_the_settings_come_again():
    """A save of the streams reads the settings again, and the box now has another value for the same field."""
    other = {**SETTINGS, "settings": [{**f, "value": 11} if f["type"] == "int" else f for f in FIELDS]}
    edit = "const f = all('input[data-key]').find(e => e.type === 'number'); var K = f.dataset.key; f.value = '7'; change(f)"
    got = _page("[posts(), K, CALLS.filter(c => c === 'GET /api/settings').length]", edit, "press('ssLater')", "press('bhSave')", "yes()",
                api__settings=[SETTINGS, _OK, other, _OK, other])  # fmt: skip
    assert _sent(got[0], "/api/settings")[1]["settings"][got[1]] == 7 and got[2] >= 2


def test_a_read_that_a_command_needs_waits_for_its_turn():
    """The network changes while the page still reads another part. The page reads the network after that."""
    slow = "let HOLD = 0; const slow = async (u, o) => { if (HOLD && u.startsWith('/api/memory')) await wait(HOLD); return fetch(u, o); };\n"
    scripts = slow + _SCRIPTS.replace("await fetch(", "await slow(")
    reads = "CALLS.filter(c => c === 'GET /api/wifi').length"
    steps = ["HOLD = 400", "press('ssLater')", f"var N = {reads}", "act({wifi: 'forget'})", "yes()", "await wait(500)"]
    got = _page(f"[N, {reads}]", *steps, scripts=scripts, api__settings=[SETTINGS, _OK, SETTINGS],
                api__wifi__forget={"ok": True, "forgot": True})  # fmt: skip
    assert got[1] == got[0] + 1


def test_a_restart_is_done_only_when_the_daemon_has_a_new_start():
    old, new = ANSWERS["/api/version"], {**ANSWERS["/api/version"], "started": 1_900_000_500}
    steps = ["act({verb: 'restart'})", "yes()", "await wait(1300)"]
    same = _page("ELS.dmMsg.textContent", *steps, api__daemon=_OK, api__version=[old])
    assert "waits for the daemon" in same
    came = _page("ELS.dmMsg.textContent", *steps, api__daemon=_OK, api__version=[old, old, new])
    assert "It started again" in came


# The daemon of these tests: the first answers, then one failed answer, then the new ones.
_V = ANSWERS["/api/version"]
_NEW = {**_V, "started": _V["started"] + 9000}


def test_a_restart_with_no_known_old_start_claims_no_new_start():
    got = _page("ELS.dmMsg.textContent", "act({verb: 'restart'})", "yes()", "await wait(3300)",
                api__version=[500, 500, 500, _V, _V], api__daemon=_OK)  # fmt: skip
    assert "cannot say if the daemon started again" in got


def test_the_start_time_comes_before_the_command():
    """The first read failed. The page reads the old start time again before it sends the command."""
    got = _page("[ELS.dmMsg.textContent, CALLS.slice(CALLS.indexOf('GET /api/memory?hours=12') + 1, -1)]",
                "act({verb: 'restart'})", "yes()", "await wait(2300)", api__version=[500, _V, _V, _NEW], api__daemon=_OK)  # fmt: skip
    assert got[0] == "The daemon is back. It started again."
    calls = [c.split(" {")[0] for c in got[1]]
    assert calls.index("GET /api/version") < calls.index("POST /api/daemon")


_SAVED = {"ok": True, "changed": ["streams"], "restart_needed": True, "warnings": ["a made-up note"]}


def _due(*steps, **answers):
    got = _page("[(ELS.ssMsg || {}).textContent, (ELS.ssMsg || {}).className, ELS.tiles.innerHTML]", *steps, **answers)
    return got[0], got[1], "restart is due" in _text(got[2])


def test_a_save_says_that_a_restart_is_due_until_the_restart():
    given = {"api__settings": [SETTINGS, _SAVED, SETTINGS]}
    assert _due("press('ssLater')", **given)[2] is True
    assert _due("press('bhSave')", "yes()", **given)[2] is True
    assert _due("press('ssLater')", api__settings=[SETTINGS, {**_SAVED, "changed": []}, SETTINGS])[2] is False
    assert _due("press('ssLater')", api__settings=[SETTINGS, {**_SAVED, "restart_needed": False}, SETTINGS])[2] is False
    text, _, due = _due(
        "press('ssNow')", "yes()", "await wait(1300)", api__version=[_V, _V, _NEW], api__daemon=_OK, **given
    )
    assert "started again" in text and "a made-up note" in text and due is False


@pytest.mark.parametrize("box,answer,words", [
    ({"__status": 409, "ok": False, "worn": ["H10"]}, "no()", "the daemon did not restart"),
    ({"__status": 409, "ok": False, "harvesting": True}, "1", "a download from the CPAP card runs now"),
    ({"__status": 500, "ok": False, "error": "a made-up fault"}, "1", "a made-up fault"),
    ([None], "1", "The page got no answer"),
])  # fmt: skip
def test_a_save_without_its_restart_says_that_the_change_is_saved(box, answer, words):
    text, cls, due = _due(
        "press('ssNow')", "yes()", answer, api__settings=[SETTINGS, _SAVED, SETTINGS], api__daemon=box
    )
    assert text.startswith("Saved: streams.") and "a made-up note" in text and words in text
    assert "nothing changed" not in text.lower() and due is True and cls.endswith("bad")


def test_a_restart_by_someone_else_ends_the_restart_that_was_due():
    given = {"api__settings": [SETTINGS, _SAVED, SETTINGS], "api__version": [_V, _V, _NEW], "fast": 400}
    assert _due("press('ssLater')", **given)[2] is True
    assert _due("press('ssLater')", "await wait(900)", **given)[2] is False


def test_new_code_that_waits_for_a_restart_asks_for_it():
    got = _page(
        "[posts(), asked(), ELS.tiles.innerHTML]",
        "act({verb: 'deploy'})",
        "yes()",
        api__daemon={"ok": True, "restart_owed": True},
    )
    assert len(got[0]) == 1 and "New code is on the disk" in got[1] and "ON THE BODY NOW: H10" in got[1]


# ── the words of a result ───────────────────────────────────────────────────────────────────────────────


def test_a_question_names_who_wears_a_sensor_and_who_is_not_known():
    text = _js("SYS.bodyText(D)", D=DEVICES)
    assert "ON THE BODY NOW: H10." in text and "Not known: Ring." in text
    assert _js("SYS.bodyText([])") == " No sensor says that it is on the body."
    worn = {
        "worn": ["H10"],
        "cost": {
            "gaps_sec": {"H10": [11, 44]},
            "measured": "a made-up date",
            "device_clock_risk": "The date can be wrong",
        },
    }
    text = _js("SYS.wornText(R, 'Go on?')", R=worn)
    assert text == ("RECORDING ON THE BODY: H10. One measured press (a made-up date) gave these holes: H10 11 s + 44 s. "
                    "The date can be wrong. Go on?")  # fmt: skip


def test_a_download_names_what_it_did():
    assert _js("SYS.pullText(409, {ok: false, busy: ['H10']})") == [False, "Not now. These sensors record: H10."]
    assert _js("SYS.pullText(200, {ok: true, files: 1, bytes: 2097152, nights: 2, skipped: 3})") == [
        True, "1 file, 2.0 MB, 2 nights, 3 already on the box."]  # fmt: skip
    assert _js("SYS.pullText(500, {})") == [False, "The download failed."]


def test_each_setting_has_its_own_words_and_an_unknown_one_keeps_its_name():
    html = "".join(_js("SYS.behaviorHtml(F)", F=[*FIELDS, {**FIELDS[0], "key": "a_new_setting"}]))
    assert "a_new_setting" in _text(html)
    assert not [f["key"] for f in FIELDS if f["key"] in _text(html)]


def test_a_name_from_outside_is_text_and_not_markup():
    bad = '<img src=x onerror="y">'
    html = _js("[SYS.netsHtml(N), SYS.foundHtml(D), SYS.alertsStored(A), SYS.sourcesHtml(C), SYS.radioOpts(R, 'cpap')].join('')",
               R=[{"hci": bad, "mac": bad, "up": True}],
               N=[{**NETS["networks"][0], "ssid": bad}], D=[{"name": bad, "address": H10}],
               A={"enabled": True, "configured": True, "hint": bad, "emails": [bad]},
               C={"chrony": {"available": True, "sources": [{"name": bad, "mode": bad, "state": bad}]}})  # fmt: skip
    assert "<img" not in html and html.count("&lt;img") >= 6


def test_the_page_loads_one_part_at_a_time_and_nothing_when_hidden():
    look = "CALLS.filter(c => c.startsWith('GET') && !c.includes('summary') && !c.includes('battery')).map(c => c.split(' ')[1])"
    got = _page(look)
    assert got[0] == "/api/state" and len(got) == len(set(got))
    hidden = _page(
        "TIMERS",
        "document.hidden = true; fire('visibilitychange'); var TIMERS = CALLS.length",
        "TIMERS = CALLS.length - TIMERS",
    )
    assert hidden == 0


_GETS = "CALLS.slice(MARK).filter(c => c.startsWith('GET')).map(c => c.split(' ')[1])"


def test_the_fast_parts_come_again_and_the_slow_parts_do_not():
    got = _page(_GETS, "await wait(200); var MARK = CALLS.length", "await wait(700)", fast=300)
    assert {"/api/state", "/api/version", "/api/clock", "/api/wifi"} <= set(got)
    assert not {"/api/settings", "/api/alerts", "/api/storage"} & set(got)


def test_a_later_read_changes_no_field_that_a_person_fills_in():
    """The clock and the network come again each 30 s. The first read fills the fields, and no later one does."""
    first, typed = "[ELS.ntp.value, ELS.tz.value]", "ELS.ntp.value = 'made.example'; ELS.tz.value = 'Etc/UTC'"
    given = ANSWERS["/api/clock"]
    assert _page(first) == [" ".join(given["servers"]), given["timezone"]]
    later = {**given, "servers": ["other.example"], "timezone": "Etc/GMT+1"}
    look = f"[...{first}, {_GETS}.includes('/api/clock')]"
    got = _page(look, typed + "; var MARK = CALLS.length", "await wait(700)", api__clock=[given, later], fast=300)
    assert got == ["made.example", "Etc/UTC", True]


def test_a_hidden_page_stops_its_timer_and_a_shown_page_starts_it():
    hide = ["document.hidden = true; fire('visibilitychange'); var MARK = CALLS.length"]
    assert _page(_GETS, *hide, "await wait(700)", fast=300) == []
    show = "document.hidden = false; fire('visibilitychange'); await wait(700)"
    assert "/api/state" in _page(_GETS, *hide, show, fast=300)


if __name__ == "__main__":  # pragma: no cover
    print(json.dumps(_page(_ALL), indent=0, ensure_ascii=False))
