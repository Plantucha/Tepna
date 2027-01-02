# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Michal Planicka
"""The "Add note" button in the top bar of the workbench pages.

The button is cut out of `monitor.html`, so these tests run the script as the server gives it, with the small
page of `test_monitor_night_note`. All notes and nights here are made up."""

import json
import re
import shutil
import subprocess

import pytest
from test_webmon_api import _mk, _serve
from tests.test_monitor_night_note import _OPEN, _PAGE

import workbench
from test_workbench import MONITOR, _read

_DOC = """
const document = {querySelector: sel => $(sel)};
const leave = [];
globalThis.addEventListener = (k, f) => { if(k === 'beforeunload') leave.push(f); };
$('#noteBtn').hidden = true;
const asks = () => { let n = 0; for(const f of leave) f({preventDefault(){ n++; }}); return n; };
"""


def _run(look, steps="", html=MONITOR):
    node = shutil.which("node")
    if node is None:  # pragma: no cover - CI always has node; a dev box might not
        pytest.skip("node is not installed")
    prog = f"{_PAGE}{_DOC}{workbench.note_script(html)}(async () => {{ {steps}\nconsole.log(JSON.stringify({look})); }})();"
    r = subprocess.run([node, "-e", prog], capture_output=True, text=True, timeout=60)
    assert r.returncode == 0, r.stderr[-2000:]
    return json.loads(r.stdout)


def test_a_note_goes_to_the_address_of_the_monitor_with_its_body():
    got = _run("see()", _OPEN + "now += 42000; $('#noteWords').on.click({target: {closest: () => ({textContent: 'woke up'})}});"
               "await press('#noteSave');")  # fmt: skip
    assert got["sent"] == [
        {"url": "/api/night-note", "method": "GET", "body": None},
        {"url": "/api/night-note", "method": "POST", "body": {"text": "woke up", "age_ms": 42000}},
    ]
    assert got["say"] == "Saved" and got["when"] == "Night of 2031-03-04 · 02:14" and got["text"] == ""


def test_a_refused_note_stays_in_the_field():
    got = _run("see()", _OPEN + "type('mask off'); answer = say(500, {ok: false, error: 'a made-up fault'});"
               "await press('#noteSave');")  # fmt: skip
    assert got["text"] == "mask off" and "a made-up fault" in got["say"] and got["canSave"]


def test_the_browser_asks_before_it_leaves_a_text_that_is_not_saved():
    steps = _OPEN + "const a = asks(); type('  '); const b = asks(); type('out of bed'); const c = asks();"
    steps += (
        "press('#noteClose'); const d = asks(); await press('#noteBtn'); await press('#noteSave'); const e = asks();"
    )
    assert _run("[a, b, c, d, e]", steps) == [0, 0, 1, 1, 0]


def test_the_button_shows_only_when_its_script_runs():
    assert re.search(r'<button id="noteBtn"[^>]* hidden>Add note</button>', _read("workbench.html"))
    assert _run("$('#noteBtn').hidden") is False


def test_each_element_of_the_script_is_on_the_page():
    script = workbench.note_script(MONITOR)
    asked = set(re.findall(r"\$\('#(\w+)'\)", script))
    given = set(
        re.findall(
            r'\bid="(\w+)"', _read("workbench.html") + json.loads(re.search(r"innerHTML = (\".*\");", script)[1])
        )
    )
    assert {"noteBtn", "noteBox", "noteText", "noteSave"} <= asked <= given


def test_each_page_has_the_button_the_place_and_the_script(tmp_path):
    app, *_ = _mk(tmp_path)

    async def go(c):
        out = {}
        for name in ("workbench", *workbench.PAGES, "workbench-note.js"):
            r = await c.get(f"/{name}")
            assert r.status == 200, name
            out[name] = await r.text()
            assert await (await c.get(f"/monitor/{name}")).text() == out[name]
        return out

    got = _serve(app, go)
    assert got.pop("workbench-note.js") == workbench.note_script(MONITOR)
    assert len(got) == 7
    for name, html in got.items():
        for part in ('id="noteBtn"', 'id="noteSlot"', '<script src="workbench-note.js"></script>'):
            assert html.count(part) == 1, (name, part)


@pytest.mark.parametrize("kind", ["style", "markup", "script"])
def test_a_monitor_without_a_part_of_the_note_raises(kind):
    html = MONITOR.replace(f"NIGHT NOTE: {kind} (end)", "")
    with pytest.raises(LookupError, match=f"^monitor.html has no {kind} of the night note$"):
        (workbench.shared_style if kind == "style" else workbench.note_script)(html)


def test_the_script_has_the_words_of_the_monitor_and_nothing_around_them():
    page = "".join(
        f"x\n/* NIGHT NOTE: {k} (start) */ why\nthe {k}\n/* NIGHT NOTE: {k} (end) */\n" for k in ("markup", "script")
    )
    lines = workbench.note_script(page).split("\n")
    assert lines == [
        "/* Cut from monitor.html at the time of this request. Change the button there. */",
        "(() => {",
        "const $ = sel => document.querySelector(sel);",
        "$('#noteSlot').innerHTML = \"the markup\\n\";",
        "the script",
        "addEventListener('beforeunload', e => { if($('#noteText').value.trim()) e.preventDefault(); });",
        "$('#noteBtn').hidden = false;",
        "})();",
        "",
    ]
