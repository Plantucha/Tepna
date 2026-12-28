# tepna-capture — tests/test_monitor_night_note.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""The note button of `monitor.html`, run as shipped: the marked script block goes to node with a small
page and a `fetch` that the test answers. All notes and nights here are made up."""

import json
import re
import shutil
import subprocess

import pytest
from tests.test_monitor_device_cards import MON

_PAGE = """
const els = {};
let focused = null;
const mk = id => ({id, textContent:'', value:'', hidden:id === '#noteBox', disabled:false, on:{}, attrs:{},
  addEventListener(k, f){ this.on[k] = f; }, setAttribute(k, v){ this.attrs[k] = v; }, focus(){ focused = id; }});
const $ = id => (els[id] = els[id] || mk(id));
let now = 1000000;
Date.now = () => now;
const sent = [];
let answer = async () => { throw new Error('no answer set'); };
const fetch = (url, opt) => { sent.push({url, method: opt.method || 'GET', body: opt.body ? JSON.parse(opt.body) : null});
  return answer(opt); };
const say = (status, obj) => async () => ({ok: status === 200, status, json: async () => obj});
const PLACE = {ok:true, night:'2031-03-04', at:'2031-03-05T02:14:09'};
const press = id => $(id).on.click({});
const type = t => { $('#noteText').value = t; $('#noteText').on.input(); };
const see = () => ({open: !$('#noteBox').hidden, when: $('#noteWhen').textContent, say: $('#noteSay').textContent,
  text: $('#noteText').value, canSave: !$('#noteSave').disabled && !$('#noteSave').hidden, form: !$('#noteForm').hidden,
  expanded: $('#noteBtn').attrs['aria-expanded'], focused, sent});
"""


def _source():
    with open(MON, encoding="utf-8") as fh:
        return fh.read()


def _block(kind):
    m = re.search(rf"NIGHT NOTE: {kind} \(start\)(.*?)NIGHT NOTE: {kind} \(end\)", _source(), re.S)
    assert m, f"the {kind} block of the night note is gone from monitor.html"
    return m.group(1)


def _run(steps):
    node = shutil.which("node")
    if node is None:
        pytest.skip("node is not installed — the page script cannot run here")
    script = _block("script")
    script = script[script.index("\n") : script.rindex("\n")]
    prog = f"{_PAGE}\n{script}\n(async () => {{ {steps}\n console.log(JSON.stringify(see())); }})();"
    r = subprocess.run([node, "-e", prog], capture_output=True, text=True, timeout=60)
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


_OPEN = "answer = say(200, PLACE); await press('#noteBtn');"


def test_the_box_shows_the_night_and_the_time_before_the_save():
    got = _run(_OPEN)
    assert got["open"] and got["expanded"] == "true" and got["focused"] == "#noteText"
    assert got["when"] == "Night of 2031-03-04 · 02:14"
    assert got["canSave"] is False, "an empty note cannot be saved"
    assert got["say"] == "", "an empty box has no text from an earlier press"
    assert got["sent"] == [{"url": "/api/night-note", "method": "GET", "body": None}]


def test_the_save_sends_the_age_of_the_press_and_says_saved_after_the_answer():
    got = _run(
        _OPEN
        + """type('woke up'); now += 42000; let go; answer = () => new Promise(r => { go = r; });
        const s = press('#noteSave'); if($('#noteSay').textContent !== 'Saving …') throw new Error('early');
        press('#noteClose'); if($('#noteBox').hidden) throw new Error('closed during the save');
        await press('#noteSave'); go(await say(200, {...PLACE, count:1})()); await s;"""
    )
    assert got["sent"][1:] == [
        {"url": "/api/night-note", "method": "POST", "body": {"text": "woke up", "age_ms": 42000}}
    ], "one save, one request"
    assert got["say"] == "Saved" and got["focused"] == "#noteClose"
    assert got["text"] == "" and got["form"] is False and got["canSave"] is False


def test_a_clock_that_steps_back_sends_no_negative_age():
    got = _run(_OPEN + "type('x'); now -= 5000; await press('#noteSave');")
    assert got["sent"][1]["body"]["age_ms"] == 0


@pytest.mark.parametrize(
    "answer,why",
    [
        ("say(500, {ok:false, error:'the note is not saved: ENOSPC'})", "ENOSPC"),
        ("say(502, null)", "HTTP 502"),
        ("say(200, {ok:true})", "no night in the answer"),
        ("async () => { throw new Error('x'); }", "no answer from the box"),
    ],
)
def test_a_save_that_fails_keeps_the_text(answer, why):
    got = _run(_OPEN + f"type('woke up'); answer = {answer}; await press('#noteSave');")
    assert why in got["say"] and "Saved" not in got["say"]
    assert got["text"] == "woke up" and got["canSave"] and got["form"]


@pytest.mark.parametrize("answer", ["say(200, {ok:true})", "say(503, {error:'x'})", "async () => { throw 1; }"])
def test_no_night_from_the_box_means_no_save(answer):
    got = _run(f"answer = {answer}; await press('#noteBtn'); type('woke up'); await press('#noteSave');")
    assert "cannot name the night" in got["when"]
    assert got["canSave"] is False and len(got["sent"]) == 1


def test_escape_closes_the_box_gives_the_focus_back_and_keeps_the_text():
    got = _run(
        _OPEN + "type('woke up'); $('#noteBox').on.keydown({key:'a'}); $('#noteBox').on.keydown({key:'Escape'});"
    )
    assert (got["open"], got["focused"], got["text"], got["expanded"]) == (False, "#noteBtn", "woke up", "false")


def test_a_text_that_had_no_night_can_be_saved_after_a_new_press():
    got = _run(
        "answer = say(503, null); await press('#noteBtn'); type('woke up'); press('#noteClose');"
        + _OPEN
        + "if($('#noteText').value !== 'woke up') throw new Error('lost');"
        + "if(!$('#noteSay').textContent.includes('earlier press')) throw new Error('silent'); await press('#noteSave');"
    )
    assert got["sent"][-1]["body"]["text"] == "woke up" and got["say"] == "Saved"


def test_an_answer_to_an_earlier_press_changes_nothing():
    got = _run(
        """let first; answer = () => new Promise(r => { first = r; }); const a = press('#noteBtn');
        press('#noteClose'); answer = say(200, PLACE); await press('#noteBtn');
        first(await say(200, {...PLACE, night:'1999-01-01'})()); await a;"""
    )
    assert got["when"] == "Night of 2031-03-04 · 02:14"


def test_a_press_on_an_open_box_keeps_the_text_and_the_time():
    got = _run(_OPEN + "type('mask'); now += 7000; await press('#noteBtn'); await press('#noteSave');")
    assert got["sent"][1]["body"] == {"text": "mask", "age_ms": 7000}


def test_a_quick_word_fills_the_text_or_follows_it():
    word = "$('#noteWords').on.click({target:{closest: () => ({textContent:'%s'})}});"
    got = _run(
        _OPEN + word % "woke up" + word % "mask off" + "$('#noteWords').on.click({target:{closest: () => null}});"
    )
    assert got["text"] == "woke up, mask off" and got["canSave"]


def test_the_markup_has_each_part_that_the_script_uses():
    src, markup = _source(), _block("markup")
    assert re.search(r'topbar-actions">.*?id="noteBtn".*?id="themeBtn"', src, re.S), "Add note is left of Theme"
    for part in set(re.findall(r"\$\('#(note\w+)'\)", _block("script"))) - {"noteBtn"}:
        assert f'id="{part}"' in markup, part
    assert "second copy in a private folder" in markup
    assert "min-height:44px" in _block("style")
    assert 'spellcheck="false"' in markup
    assert not re.search(r"console\.|localStorage|sessionStorage|innerHTML|\bprompt\(|\balert\(", _block("script"))
