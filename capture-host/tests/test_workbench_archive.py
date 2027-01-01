# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Michal Planicka
"""The Archive page of the workbench against the monitor and against `/api/archive-nights`.

The page sends the requests of the monitor's Storage view, each one after its question. A state that nobody could read
stays "not known", and never reads as a good copy or as a seal that holds. The nights, sizes, names and paths are made
up."""

from __future__ import annotations

import copy
import json
import re
from typing import Any

import pytest

import storage_targets
import workbench
from test_webmon_api import _mk, _serve
from test_workbench import MONITOR, _read, _state
from test_workbench_sessions import _DOM, _STUB, _run, _text

PAGE = "workbench-archive"
_RULES = workbench.archive_script(MONITOR) + _read("workbench.js")
_SCRIPTS = _RULES + _read(PAGE + ".js")
_ALL = "Object.fromEntries(Object.entries(ELS).map(([k, e]) => [k, e.innerHTML]))"


def _night(night, **kw):
    return {"night": night, "writing": False, "files": 22, "bytes": 400_000_000,
            "copy": {"state": "copied", "at": "2031-03-14T09:02:11+00:00"},
            "seal": {"state": "verified", "kind": None}, **kw}  # fmt: skip


NO_COPY = {"state": "none", "at": None}
LIST: dict[str, Any] = {
    "schema": "tepna.archive-nights/1", "copy_on": True, "seal_on": True, "seals_read": True,
    "seal_check_at": "2031-03-14T14:30:00+00:00",
    "nights": [
        _night("2031-03-14", writing=True, copy=NO_COPY, seal=None),
        _night("2031-03-13", bytes=800_000_000, copy={"state": "changed", "at": "2031-03-14T09:02:11+00:00"}),
        _night("2031-03-12", copy=NO_COPY, seal=None),
        _night("2031-03-10"),
    ],
}  # fmt: skip
SEAL: dict[str, Any] = {
    "armed": True, "box_id": "example-box", "key_id": 2, "fingerprint": "EXAM PLE0", "outbox": "/example/outbox",
    "card_in_outbox": [], "consent": "yes", "consent_error": None,
    "nights": {"2031-03-13": {"status": "PASS", "revision": 3},
               "2031-03-12": {"status": "FAIL", "reason": "a made-up reason"}},
}  # fmt: skip
DEVICES = [
    {"name": "Ring", "vendor": "Wellue", "address": "R1"},
    {"name": "Strap", "vendor": "Polar", "address": "P:1"},
    {"name": "Arm", "vendor": "Polar", "address": "P:2"},
    {"name": "Head", "vendor": "Muse", "address": "M1"},
]
STORE: dict[str, Any] = {
    "enabled": True, "schedule": {"mode": "after_settle"}, "protocols": storage_targets.describe(),
    "target": {"protocol": "rsync", "host": "storage.example", "user": "vigil", "share": "/nights",
               "identity": "/example/key", "verify": True},
    "ready": {"ready": False, "reason": "no <b>answer"},
}  # fmt: skip
DISK = {"free_gb": 61.0, "total_gb": 117.0, "free_pct": 52, "low": False, "keep_nights": 30, "retention_held": []}


def _js(expr, **data):
    consts = "".join(f"const {k} = {json.dumps(v)};\n" for k, v in data.items())
    return _run(_STUB + _SCRIPTS + consts + f"console.log(JSON.stringify({expr}));")


def _page(look, *steps, hash_="", plant="", scripts=_SCRIPTS, **answers):
    """The value of `look` on the started page, after `steps`. Each step gets 60 ms for its answers."""
    a = {
        "/api/summary": _state(storage=DISK),
        "/api/state": {"seal": SEAL, "devices": DEVICES},
        "/api/storage": STORE,
        "/api/archive-nights": LIST,
        **{"/" + k.replace("__", "/").replace("_", "-"): v for k, v in answers.items()},
    }
    body = "".join(f"{s}; await wait(60);" for s in steps)
    return _run(
        f"const ANSWERS = {json.dumps(a)}, HASH = {json.dumps(hash_)};\n"
        + _DOM.replace("dataset.page = 'sessions'", "dataset.page = 'archive'")
        + "ELS.stProto = Object.assign(el(), {options: []}); ELS.form = Object.assign(el(), {hidden: true});\n"
        + "const press = id => ELS[id].onclick(), yes = () => ELS.askYes.onclick();\n"
        + "const posts = () => CALLS.filter(c => c.startsWith('POST') || c.startsWith('open'));\n"
        + plant
        + scripts
        + f"(async () => {{ await wait(200); {body} process.stdout.write(JSON.stringify({look}), () => process.exit(0)); }})();"
    )


# ── the server part ─────────────────────────────────────────────────────────────────────────────────────


def test_the_routes_serve_the_page_in_the_frame_of_the_overview(tmp_path):
    app, *_ = _mk(tmp_path)

    async def go(c):
        out = {}
        for p in (PAGE, PAGE + ".js", "workbench-storage.js", "workbench"):
            r = await c.get("/" + p)
            out[p] = (r.status, r.headers["Content-Type"], r.headers["Cache-Control"], await r.text())
        return out

    got = _serve(app, go)
    assert all(v[0] == 200 and "no-cache" in v[2] for v in got.values())
    html = got[PAGE][3]
    assert '<body data-page="archive">' in html and "<title>Vigil · Archive</title>" in html
    assert re.findall(r'href="([^"]*)" aria-current="page"', html) == [PAGE]
    assert got["workbench-storage.js"][3] == workbench.archive_script(MONITOR)
    assert "javascript" in got["workbench-storage.js"][1]
    assert f'href="{PAGE}" data-k="r"' in got["workbench"][3] and "./#storage" not in got["workbench"][3]


def test_the_script_holds_the_rules_of_the_storage_view():
    script = workbench.archive_script(MONITOR)
    shared = workbench.shared_script(MONITOR)
    for name in (*(set(workbench.ARCHIVE_NAMES) - set(workbench.SHARED_NAMES)), "storageNow"):
        assert re.search(rf"return {{[^}}]*(?<![\w$]){re.escape(name)}(?![\w$])", script), name
        assert not re.search(rf"return {{[^}}]*(?<![\w$]){re.escape(name)}(?![\w$])", shared), name
    assert set(workbench.SHARED_NAMES) < set(workbench.ARCHIVE_NAMES)
    assert "let STORAGE = null;" in script and "let STORAGE = null;" not in shared


def test_the_form_has_each_field_that_the_rules_of_the_monitor_name():
    html = _read(PAGE + ".html")
    ids = set(re.findall(r' id="(\w+)"', html))
    cut = "\n".join(workbench._cut(MONITOR, n) for n in workbench.ARCHIVE_NAMES[len(workbench.SHARED_NAMES) :])
    used = set(re.findall(r"\$\('#(\w+)'\)", cut)) | set(re.findall(r"(?:\$v|show)\('(\w+)'", cut))
    assert len(used) > 25
    # The page draws the disk and the seal itself.
    assert used - ids == {"stDisk", "stSeal"}
    listed = re.search(r"const FORM =\s*'([^']+)'", _read(PAGE + ".js"))
    assert listed and set(listed[1].split()) == used & ids
    assert "password" not in " ".join(re.findall(r"<input[^>]*>", html)) and "placeholder" not in html


# ── one night ───────────────────────────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    "night, on, want",
    [
        ({}, True, ["ok", "confirmed"]),
        ({"copy": None}, False, ["none", "the second copy is off"]),
        ({}, False, ["none", "the second copy is off"]),
        ({"copy": NO_COPY}, True, ["part", "not confirmed"]),
        (
            {"copy": {"state": "changed"}},
            True,
            ["part", "not confirmed: the files or the target changed after the copy"],
        ),
        ({"copy": {"state": "unknown"}}, True, ["unk", "not known: the box could not read its mark"]),
        ({"copy": {"state": "a new word"}}, True, ["unk", "not known: the box could not read its mark"]),
        ({"copy": NO_COPY, "writing": True}, True, ["rec", "waits: the night is not closed yet"]),
        ({"copy": {"state": "changed"}, "writing": True}, True, ["rec", "waits: the night is not closed yet"]),
        ({"copy": {"state": "unknown"}, "writing": True}, True, ["unk", "not known: the box could not read its mark"]),
    ],
)
def test_only_a_confirmed_copy_reads_as_confirmed(night, on, want):
    assert _js("ARCH.copyOf(N, L)", N=_night("2031-03-12", **night), L={**LIST, "copy_on": on}) == want


_JOB = {"nights": {"2031-03-12": {"status": "FAIL", "reason": "why <b>"}}}


@pytest.mark.parametrize(
    "state, top, job, want",
    [
        ({"state": "verified"}, {}, None, ["ok", "sealed"]),
        ({"state": "refused", "kind": "x<y"}, {}, None, ["low", "broken seal: x&lt;y"]),
        ({"state": "refused", "kind": None}, {}, None, ["low", "broken seal"]),
        ({"state": "not-checked"}, {}, None, ["rec", "sealed, not checked yet"]),
        ({"state": "unreadable"}, {}, None, ["unk", "sealed, but the check gave no verdict (unreadable)"]),
        ({"state": "unverifiable"}, {}, None, ["unk", "sealed, but the check gave no verdict (unverifiable)"]),
        (None, {"seal_on": False}, _JOB, ["none", "the seal is off"]),
        (None, {"seals_read": False}, _JOB, ["unk", "not known: the folder of the seals did not open"]),
        (None, {}, None, ["none", "no seal"]),
        (None, {}, _JOB, ["low", "no seal: why &lt;b>"]),
        (None, {}, {"nights": {"2031-03-12": {"status": "UNKNOWN"}}}, ["unk", "no seal"]),
        (None, {}, {"nights": {"2031-03-12": {"status": "NOT_APPLICABLE", "reason": "r"}}}, ["none", "no seal: r"]),
        (
            None,
            {},
            {"nights": {"2031-03-12": {"status": "UNKNOWN", "held_until": "2031-03-14T10:20:30+02:00"}}},
            ["rec", "waits until 2031-03-14 10:20 +02:00"],
        ),
    ],
)
def test_only_a_refused_seal_is_broken_and_only_a_verified_one_is_good(state, top, job, want):
    got = _js("ARCH.sealOf(N, L, J)", N=_night("2031-03-12", seal=state), L={**LIST, **top}, J=job)
    assert [got[0], got[1].replace("&gt;", ">")] == want


def test_an_open_night_waits_for_its_seal():
    n = _night("2031-03-12", writing=True, seal=None)
    assert _js("ARCH.sealOf(N, L, J)", N=n, L=LIST, J=_JOB) == ["rec", "waits: the night is not closed yet"]


@pytest.mark.parametrize(
    "iso, want",
    [
        ("2031-03-14T14:30:05+00:00", "2031-03-14 14:30 UTC"),
        ("2031-03-14T14:30:05.123456Z", "2031-03-14 14:30 UTC"),
        ("2031-03-14T14:30:05-05:00", "2031-03-14 14:30 -05:00"),
        ("2031-03-14T14:30", "2031-03-14 14:30"),
        ("<b>", "&lt;b&gt;"),
        (None, ""),
    ],
)
def test_a_time_stays_as_the_box_wrote_it(iso, want):
    assert _js("ARCH.when(T)", T=iso) == want


def test_a_day_before_goes_over_a_month_and_a_leap_day():
    assert _js(
        "[ARCH.dayBefore('2031-03-01', 1), ARCH.dayBefore('2032-03-01', 1), ARCH.dayBefore('2031-01-01', 30)]"
    ) == [
        "2031-02-28",
        "2032-02-29",
        "2030-12-02",
    ]


# ── the tiles ───────────────────────────────────────────────────────────────────────────────────────────


def _tiles(listing, storage=DISK, seal=SEAL, l="L"):
    html = _js(f"ARCH.tilesHtml(S, {l}, J)", S={"storage": storage}, L=listing, J=seal)
    found = re.findall(r'<div class="tile">(.*?)<div><b>(.*?)</b><small>(.*?)</small>', html)
    assert len(found) == 4
    return [((re.search(r"seal (\w+)", m) or ["", ""])[1], _text(b).strip(), _text(s).strip()) for m, b, s in found]


def test_the_tiles_count_the_closed_nights():
    got = _tiles(LIST)
    assert got[0][1].endswith("61 GB free") and got[0][2] == "of 117 GB on this box"
    assert got[1] == ("part", "1 of 3", "closed nights with a confirmed second copy")
    assert got[2] == ("part", "2 sealed", "1 waits: the box did not close that night yet · 1 closed night has no seal")
    assert got[3] == ("ok", "0 broken seals", "last check 2031-03-14 14:30 UTC")


def test_the_tiles_say_what_nobody_knows():
    two = [_night("2031-03-13", copy={"state": "unknown"}, seal={"state": "unreadable"}), _night("2031-03-12")]
    got = _tiles({**LIST, "nights": two})
    assert got[1] == ("unk", "1 of 2", "closed nights with a confirmed second copy, 1 not known")
    assert got[2] == ("ok", "2 sealed", "each night has a seal")
    assert got[3] == ("unk", "0 broken seals", "last check 2031-03-14 14:30 UTC · 1 with no verdict")
    # With no check, a count of 0 broken seals would be a claim that nobody made.
    for at, say in (("2031-03-14T14:30:00+00:00", "last check 2031-03-14 14:30 UTC"), (None, "no check has run yet")):
        bare = {**LIST, "nights": [_night("2031-03-13", seal=None)], "seal_check_at": at}
        assert _tiles(bare)[3] == ("none", "No seal to check", say)
    dark = [_night("2031-03-13", seal={"state": "not-checked"})]
    assert _tiles({**LIST, "nights": dark, "seal_check_at": None})[3] == (
        "unk",
        "Not checked",
        "no check has run yet · 1 with no verdict",
    )
    bad = [_night("2031-03-13", seal={"state": "refused"}), _night("2031-03-12")]
    assert _tiles({**LIST, "nights": bad})[3][:2] == ("low", "1 broken seal")
    assert _tiles({**LIST, "nights": two[1:]})[1][:2] == ("ok", "1 of 1")
    shut = _tiles({**LIST, "seals_read": False, "nights": [_night("2031-03-13", seal=None)]})
    assert [x[:2] for x in shut[2:]] == [("unk", "Not known")] * 2
    off = _tiles({**LIST, "copy_on": False, "seal_on": False})
    assert [x[:2] for x in off[1:]] == [("none", "Off"), ("none", "Off"), ("none", "No check")]
    assert _tiles({**LIST, "nights": []})[1][:2] == ("none", "0 of 0")
    assert _tiles(LIST, storage=None)[0][1:] == ("No answer", "the size of the disk is not known")
    assert [x[:2] for x in _tiles(LIST, l="null")[1:]] == [("unk", "Not available yet")] * 3
    assert [x[:2] for x in _tiles(LIST, l="undefined")[1:]] == [("unk", "…")] * 3


# ── the strip, the facts and the table ──────────────────────────────────────────────────────────────────


def test_the_strip_has_31_days_and_a_day_with_no_folder_is_no_button():
    html = _js("ARCH.stripHtml(L, J, '2031-03-13')", L=LIST, J=SEAL)
    cols = re.findall(r"<button[^>]*>.*?</button>", html)
    assert len(cols) == 31 and len(re.findall(r" disabled ", html)) == 27
    assert "2031-02-12: not on the box" in cols[0] and 'data-night="2031-03-14"' in cols[-1]
    assert re.findall(r'data-night="([\d-]+)" aria-pressed="true"', html) == ["2031-03-13"]
    assert re.findall(r"height:(\d+)px", html) == ["30", "30", "60", "30"]
    assert re.findall(r'<span class="(\w+)">(.)</span>', cols[-3]) == [("ok", "✓"), ("part", "◐"), ("low", "✕")]
    assert "Second copy: not confirmed. Seal: no seal: a made-up reason." in cols[-3]


def test_a_size_that_nobody_knows_is_not_zero():
    n = _night("2031-03-14", bytes=None, files=None)
    top = {**LIST, "nights": [n]}
    assert "?" in _js("ARCH.stripHtml(L, null, '')", L=top) and "size not known" in _js(
        "ARCH.stripHtml(L, null, '')", L=top
    )
    facts = _facts(_js("ARCH.nightHtml(L.nights[0], L, null)", L=top))
    assert (facts["Size"], facts["Files"]) == ("not known", "not known")
    assert "not known" in _js("ARCH.tableHtml(L, null)", L=top) and "0 kB" not in _js("ARCH.tableHtml(L, null)", L=top)
    pic, key, _, notes = _js("ARCH.diskHtml(G, L, 800)", G=DISK, L=top)
    assert "in use 56 GB" in _text(key) and "nights" not in _text(key) and "is not known" in notes


def _facts(html):
    return {
        _text(a).strip(): re.sub(r"\s+", " ", _text(b)).strip()
        for a, b in re.findall(r"<tr><td>(.*?)</td><td>(.*?)</td></tr>", html)
    }


def test_the_facts_of_a_night():
    got = _facts(_js("ARCH.nightHtml(L.nights[1], L, J)", L=LIST, J=SEAL))
    assert "800 MB" in got["Size"] and "measured" in got["Size"] and got["Files"] == "22"
    assert got["Second copy"].endswith("copied 2031-03-14 09:02 UTC") and got["Seal revision"] == "3"
    assert got["Same bytes"] == "the check found the same bytes, 2031-03-14 14:30 UTC"
    got = _facts(_js("ARCH.nightHtml(L.nights[3], L, J)", L=LIST, J=SEAL))
    assert got["Seal revision"] == "not known"
    got = _facts(_js("ARCH.nightHtml(L.nights[0], L, J)", L=LIST, J=SEAL))
    assert (got["On this box"], got["Seal revision"], got["Same bytes"]) == (
        "yes, and it is still open",
        "none",
        "no seal to check",
    )
    for state, want in (
        ("refused", "no: the check refused the seal"),
        ("unreadable", "no verdict"),
        ("not-checked", "no verdict"),
    ):
        n = _night("2031-03-13", seal={"state": state})
        assert _facts(_js("ARCH.nightHtml(N, L, J)", N=n, L=LIST, J=SEAL))["Same bytes"] == want


# ── the disk and the seal job ───────────────────────────────────────────────────────────────────────────


def test_the_disk_shows_its_parts_and_each_night_that_stays():
    gib = {**LIST, "nights": [_night("2031-03-13", bytes=6 * 1024**3), _night("2031-03-12", bytes=7 * 1024**3)]}
    pic, key, msg, notes = _js("ARCH.diskHtml(G, L, 1170)", G=DISK, L=gib)
    assert [float(x) for x in re.findall(r'width="([\d.]+)" height="40"', pic)] == [128, 428, 608]
    assert re.sub(r"\s+", "", _text(key)) == "measurednights13GBmeasuredallelse43GBmeasuredfree61GB"
    assert msg == "" and notes == "Vigil keeps the newest 30 nights."
    held = {**DISK, "retention_held": ["a"], "retention_held_reason": "<i>why", "keep_nights": 0,
            "uncovered": [{"name": "x<y", "files": 1, "bytes": 2_000_000}]}  # fmt: skip
    _, _, msg, notes = _js("ARCH.diskHtml(G, L, 800)", G=held, L=gib)
    assert "1 night stays on the box longer than planned" in msg and "&lt;i" in msg and "<i>" not in msg
    assert notes.startswith("Vigil deletes no night. 1 folder beside the nights has no second copy: x&lt;y (1 file, ")
    two = _js("ARCH.diskHtml(G, L, 800)", G={**held, "retention_held": ["a", "b"]}, L=gib)[2]
    assert "2 nights stay on the box" in two and "They have no confirmed" in two
    # More bytes in the nights than the disk has in use: the two readings are from two moments.
    assert "in use 1.0 GB" in _text(_js("ARCH.diskHtml(G, L, 800)", G={**DISK, "free_gb": 116.0}, L=gib)[1])
    assert "no size of its disk" in _js("ARCH.diskHtml(null, L, 800)", L=gib)[0]


def test_the_seal_job_says_each_state():
    word, msg, facts = _js("ARCH.sealHtml(J, L)", J=SEAL, L=LIST)
    got = _facts(facts)
    assert _text(word).strip() == "on" and msg == ""
    assert got["Card key"] == "number 2" and got["Consent"] == "yes" and got["Folder of the seals"] == "/example/outbox"
    assert got["Last seal"] == "2031-03-13" and got["Check each day"] == "2 of 2 hold the same bytes"

    def head(seal, listing=LIST):
        w, m, f = _js("ARCH.sealHtml(J, L)", J=seal, L=listing)
        k = re.search(r'class="st (\w+)"', w)
        return k and k[1], _text(w).strip(), _text(m), _facts(f)

    assert head(None)[:2] == ("unk", "not ready yet")
    assert head(None, {**LIST, "seal_on": False})[:2] == ("none", "off")
    low = head({"armed": False, "error": "no <key"})
    assert low[:2] == ("low", "not armed") and "no &lt;key" in _js(
        "ARCH.sealHtml(J, L)[1]", J={"armed": False, "error": "no <key"}, L=LIST
    )
    bad = head({**SEAL, "consent_error": "a bad word", "card_in_outbox": ["card.html"]})
    assert bad[0] == "low" and "makes no seal until the consent is corrected" in bad[2] and "card.html" in bad[2]
    assert bad[3]["Consent"] == "not readable" and head({**SEAL, "consent": None})[3]["Consent"] == "not asked"
    assert head(SEAL, {**LIST, "seals_read": False})[3]["Check each day"] == "the folder of the seals did not open"
    assert head(SEAL, {**LIST, "seal_check_at": None})[3]["Check each day"] == "no check has run yet"
    none = head(SEAL, {**LIST, "nights": [_night("2031-03-12", seal=None)]})[3]
    assert none["Last seal"] == "no night has a seal yet"
    for at in ("2031-03-14T14:30:00+00:00", None):
        bare = {**LIST, "nights": [_night("2031-03-12", seal=None)], "seal_check_at": at}
        assert '<td>Check each day</td><td><span class="st none">no seal to check</span>' in _js(
            "ARCH.sealHtml(J, L)[2]", J=SEAL, L=bare
        )
    assert head(SEAL, None)[3]["Last seal"] == "not available yet"
    for state, k in (("refused", "low"), ("unreadable", "unk"), ("verified", "ok")):
        f = _js("ARCH.sealHtml(J, L)[2]", J=SEAL, L={**LIST, "nights": [_night("2031-03-12", seal={"state": state})]})
        assert f'<span class="st {k}">{int(k == "ok")} of 1 hold' in f


# ── the page ────────────────────────────────────────────────────────────────────────────────────────────


def test_the_page_reads_each_route_one_time_and_sends_nothing_by_itself():
    calls = _page("[CALLS, posts()]", "await wait(400)")
    assert [c for c in calls[0] if "summary" not in c] == [
        "GET /api/archive-nights",
        "GET /api/state",
        "GET /api/storage",
    ]
    assert calls[1] == []


def test_a_target_that_is_away_does_not_delay_the_nights():
    plant = (
        "const f1 = fetch; const away = async (u, o) => "
        "{ if (u.startsWith('/api/storage')) { CALLS.push('asked'); await wait(60000); } return f1(u, o); };\n"
    )
    look = "[CALLS.includes('asked'), ELS.nights.hidden, ELS.tiles.innerHTML.includes('1 of 3'), ELS.rc.innerHTML.includes('Strap'), ELS.form.hidden]"
    got = _page(look, plant=plant, scripts=re.sub(r"\bfetch\(", "away(", _SCRIPTS))
    assert got == [True, False, True, True, True]


def test_the_head_of_each_card_says_its_state():
    look = "[ELS.dState.innerHTML, ELS.cpState.innerHTML]"
    done = '<span class="st ok">done</span>'
    for disk, want in (
        ({}, ""),
        ({"retention_held": ["a"]}, '<span class="st part">nights are held</span>'),
        ({"retention_held": ["a"], "low": True}, '<span class="st part">low</span>'),
    ):
        assert _page(look, api__summary=_state(storage={**DISK, **disk})) == [want, done]
    bad = {"last": "2031-03-12", "failed": {"2031-03-13": "no route"}}
    got = _page("[ELS.cpState.innerHTML, ELS.cpWhy.innerHTML]", api__summary=_state(storage=DISK, archive=bad))
    assert re.search(r'class="st (\w+)"', got[0])[1] != "ok" and "not copied: 2031-03-13" in got[1]


def test_a_new_width_of_the_window_draws_the_disk_again():
    look = "ELS.dk.innerHTML.match(/viewBox=.0 0 (\\d+)/)[1]"
    assert _page(look) == "882"
    assert _page(look, "ELS.dk.clientWidth = 518; fire('resize', {})") == "500"


def test_the_legend_names_each_mark():
    want = [["ok", "confirmed"], ["part", "not confirmed"], ["rec", "waits"], ["unk", "not known"], ["low", "fault"],
            ["none", "none"]]  # fmt: skip
    assert _page(r"[...ELS.lg.innerHTML.matchAll(/class=.st (\w+).>([^<]+)</g)].map(m => [m[1], m[2]])") == want


def test_the_form_opens_with_the_target_of_the_box():
    look = "[ELS.form.hidden, ELS.stHost.value, ELS.stPort.value, ELS.stMsg.innerHTML, ELS.pn.textContent, ELS.stMountWrap.style.display, ELS.stIdentWrap.style.display]"
    got = _page(look)
    assert got[:3] == [False, "storage.example", 22] and "no &lt;b>answer" in got[3].replace("&gt;", ">")
    assert got[4:] == ["Vigil copies over SSH. It needs a key file.", "none", ""]
    got = _page(look, "ELS.stProto.value = 'nfs'; ELS.stProto.onchange(); fire('change', {target: ELS.stProto})",
                plant="ELS.stProto.id = 'stProto';\n")  # fmt: skip
    assert got[2] == 2049 and got[4].startswith("A shared disk.") and got[5:] == ["", "none"]


def test_each_protocol_of_the_box_has_its_sentence():
    assert set(_js("ARCH.NOTE")) == set(storage_targets.PROTOCOLS)


_TARGET = {"protocol": "rsync", "verify": True, "host": "storage.example", "port": 22, "share": "/nights",
           "user": "vigil", "identity": "/example/key"}  # fmt: skip


def test_a_save_asks_first_and_then_sends_the_request_of_the_monitor():
    ask = "[ELS.askT.textContent, ELS.ask.open, posts().length]"
    assert _page(ask, "press('save')") == ["Save this target?", True, 0]
    assert _page(ask, "press('save')", "press('askNo')") == ["Save this target?", False, 0]
    saved = {**STORE, "ok": True, "ready": {"ready": True}, "mount_unit": {"unit": "a unit", "steps": ["one <b>"]}}
    got = _page("[posts(), ELS.stMsg.innerHTML, ELS.stUnit.textContent, ELS.stUnitCard.style.display, ELS.sealShowCard.disabled, CALLS.filter(c => c.includes('archive-nights')).length, ELS.ask.open]",
                "press('save')", "yes()", api__storage=[STORE, saved])  # fmt: skip
    head, body = got[0][0].split(" {", 1)
    assert head == "POST /api/storage" and len(got[0]) == 1
    assert json.loads("{" + body) == {"enabled": True, "target": _TARGET, "schedule": {"mode": "after_settle"}}
    assert got[1:] == ['<span class="ok">saved</span>', "a unit", "", False, 2, False]


def test_a_test_of_the_connection_saves_nothing():
    got = _page("[posts(), ELS.stMsg.innerHTML]", "press('test')", api__storage__test={"ok": False, "detail": "no <i>"})
    head, body = got[0][0].split(" {", 1)
    assert len(got[0]) == 1 and head == "POST /api/storage/test" and json.loads("{" + body) == {"target": _TARGET}
    assert 'class="bad"' in got[1] and "<i>" not in got[1]


def test_the_recovery_card_opens_only_after_the_click_and_the_question():
    assert _page("[posts(), ELS.ask.open]", "press('sealShowCard')") == [[], True]
    assert _page("posts()", "press('sealShowCard')", "press('askNo')") == []
    assert _page("posts()", "press('sealShowCard')", "yes()") == ["open /api/seal/card"]
    assert "seal/card" not in _read(PAGE + ".html")


def test_a_new_card_key_needs_a_yes_and_says_its_number():
    assert _page("posts()", "press('sealRotate')") == []
    got = _page("[posts(), ELS.slSays.innerHTML, ELS.sf.innerHTML]", "press('sealRotate')", "yes()",
                api__seal__rotate={"ok": True, "keyId": 3})  # fmt: skip
    assert got[0] == ["POST /api/seal/rotate {}"] and "key number 3" in got[1] and "number 3" in got[2]
    got = _page("[ELS.slSays.innerHTML, ELS.sf.innerHTML]", "press('sealRotate')", "yes()",
                api__seal__rotate={"ok": False, "error": "no <b>"})  # fmt: skip
    assert "made no new key: no &lt;b" in got[0] and "number 2" in got[1]


def test_the_card_buttons_need_an_armed_seal_also_after_the_next_answer():
    look = "[ELS.sealShowCard.disabled, ELS.sealRotate.disabled]"
    assert _page(look) == [False, False]
    for seal in (None, {"armed": False}):
        assert _page(look, api__state={"seal": seal, "devices": []}) == [True, True]


_REC = {"ok": True, "complete": True, "listing": {}, "recordings": [
    {"path": "/A/1", "start_local": "2031-03-13 22:00", "kind": "ACC", "files": [1], "total_bytes": 2048}]}  # fmt: skip


def test_the_page_asks_a_device_only_after_a_click_and_one_at_a_time():
    html = _page("[posts(), ELS.rc.innerHTML, ELS.askDev.disabled]")
    assert html[0] == [] and html[2] is False
    assert all(n in html[1] for n in ("Ring", "Strap", "Arm")) and "Head" not in html[1]
    got = _page("[posts(), ELS['rec-P1'].innerHTML, ELS['rec-P2'].innerHTML]", "press('askDev')", "yes()",
                api__polar__recordings=[_REC, {**_REC, "recordings": []}])  # fmt: skip
    assert got[0] == ['POST /api/polar/recordings {"address":"P:1"}', 'POST /api/polar/recordings {"address":"P:2"}']
    assert "2031-03-13 22:00" in got[1] and "doPull(" in got[1] and "no onboard recordings" in got[2]
    assert _page("ELS.askDev.disabled", api__state={"devices": DEVICES[:1]}) is True
    assert "No device here keeps" in _page("ELS.rc.innerHTML", api__state={"devices": []})


def test_the_lists_of_the_devices_stay_after_a_save():
    late = "press('save')", "yes()"
    look = "[ELS.rc.innerHTML, CALLS.filter(c => c === 'GET /api/state').length]"
    assert _page(look, "ELS.rc.innerHTML = 'the lists'", *late) == ["the lists", 2]
    other = [{"devices": DEVICES, "seal": SEAL}, {"devices": DEVICES[:2], "seal": SEAL}]
    got = _page(look, "ELS.rc.innerHTML = 'the lists'", *late, api__state=other)
    assert "Strap" in got[0] and "Arm" not in got[0]


def test_a_download_asks_first_and_names_its_device():
    pull = "window.doPull('P:1', '/A/1', BTN)"
    plant = "const BTN = el();\n"
    done = {"ok": True, "manifest": {"files": [{"ok": True}], "total_bytes": 2048}}
    assert _page("[ELS.askT.textContent, posts()]", pull, plant=plant) == ["Download from the Strap?", []]
    got = _page("[posts(), BTN.textContent]", pull, "yes()", plant=plant, api__polar__pull=done)
    assert got == [['POST /api/polar/pull {"address":"P:1","session":"/A/1"}'], "✓ 1 files · 2.0 KB"]
    ring = "fire('click', {target: {closest: s => s === '[data-ring]' ? BTN : null}})"
    plant = "const BTN = Object.assign(el(), {dataset: {ring: 'Ring'}});\n"
    assert _page("[ELS.askT.textContent, posts()]", ring, plant=plant) == ["Download from the Ring?", []]
    got = _page(
        "[posts(), BTN.textContent]", ring, "yes()", plant=plant, api__pull={"ok": True, "new_files": ["a.dat"]}
    )
    assert got == [['POST /api/pull {"which":"latest"}'], "✓ a.dat"]


def test_a_device_on_a_body_needs_the_second_yes_of_the_monitor():
    worn = {"ok": False, "worn": ["Strap"]}
    for answer, n in (("false", 2), ("true", 4)):
        plant = f"const SAID = []; const confirm = t => (SAID.push(t), {answer});\n"
        got = _page("[posts(), SAID[0]]", "press('askDev')", "yes()", "await wait(60)", plant=plant,
                    api__polar__recordings=[worn, worn, _REC] if answer == "false" else [worn, _REC, worn, _REC])  # fmt: skip
        assert len(got[0]) == n and "leaves a gap in the recording" in got[1]
        assert sum('"force":true' in p for p in got[0]) == n - 2


def test_the_address_chooses_the_night():
    look = "[ELS.nName.innerHTML, ELS.toSe.href, ELS.nightMsg.innerHTML]"
    assert _page(look) == ["2031-03-14", "workbench-sessions#/2031-03-14", ""]
    assert _page(look, hash_="#/2031-03-12") == ["2031-03-12", "workbench-sessions#/2031-03-12", ""]
    got = _page(look, "click('[data-night]', {night: '2031-03-13'})")
    assert got[0] == "2031-03-13"
    got = _page(look, hash_="#/2030-01-01")
    assert got[0] == "2031-03-14" and "has no night 2030-01-01" in got[2]


def test_a_box_with_no_route_says_not_available_yet_and_keeps_the_rest():
    got = _page("[ELS.listMsg.innerHTML, ELS.nights.hidden, ELS.all.hidden, ELS.tiles.innerHTML, ELS.form.hidden, ELS.cNight.innerHTML, ELS.dk.innerHTML]",
                api__archive_nights=404)  # fmt: skip
    assert "not available yet" in got[0] and got[1:3] == [True, True] and got[3].count("Not available yet") == 3
    assert got[4] is False and got[5] == "not known" and "in use" in got[6]


_FAST = "const sT = setTimeout; setTimeout = (f, ms) => sT(f, ms === 10000 ? 100 : ms);\n"


def test_an_absent_answer_gets_a_second_question_and_a_missing_route_does_not():
    n = "CALLS.filter(c => c.includes('archive-nights')).length"
    assert _page(
        f"[{n}, ELS.listMsg.innerHTML, ELS.nights.hidden]",
        "await wait(300)",
        plant=_FAST,
        api__archive_nights=[500, LIST],
    ) == [2, "", False]
    assert _page(n, "await wait(300)", plant=_FAST, api__archive_nights=404) == 1
    first = _page("ELS.listMsg.innerHTML", api__archive_nights=500)
    assert "could not read its folders (status 500)" in first
    assert "earlier answer" not in first
    for bad in ({}, {"nights": None}):
        got = _page(f"[{n}, ELS.listMsg.innerHTML, ELS.nights.hidden]", "await wait(300)", plant=_FAST,
                    api__archive_nights=[bad, LIST])  # fmt: skip
        assert got == [2, "", False]
        assert "has no list of nights" in _page("ELS.listMsg.innerHTML", api__archive_nights=bad)
    got = _page("[ELS.form.hidden, ELS.cpMsg.innerHTML]", api__storage={"error": "x"})
    assert got[0] is True and "did not arrive" in got[1]
    got = _page(
        "[ELS.form.hidden, ELS.cpMsg.innerHTML]", "await wait(300)", plant=_FAST, api__storage=[{"error": "x"}, STORE]
    )
    assert got == [False, ""]
    assert "did not arrive" in _page("ELS.rc.innerHTML", api__state=500)


def test_a_hidden_page_does_not_ask_again_and_a_late_return_does():
    n = "CALLS.filter(c => c.includes('archive-nights')).length"
    back = "document.hidden = true; fire('visibilitychange', {}); document.hidden = false; fire('visibilitychange', {})"
    assert (
        _page(
            n,
            "document.hidden = true; fire('visibilitychange', {})",
            "await wait(300)",
            plant=_FAST.replace("100", "300"),
            api__archive_nights=500,
        )
        == 1
    )
    assert _page(n, back) == 1
    # A page that opens in the background asks one time.
    opens = _FAST + "document.hidden = true;\n"
    assert _page(n, "await wait(300)", plant=opens, api__archive_nights=500) == 1
    late = "const d0 = Date.now; Date.now = () => d0() + 400000; " + back
    assert _page(f"[{n}, CALLS.filter(c => c === 'GET /api/storage').length]", late) == [2, 1]
    # A failed second reading keeps the nights, and the message says that they are old.
    got = _page("[ELS.nights.hidden, ELS.listMsg.innerHTML]", late, api__archive_nights=[LIST, 500])
    assert got[0] is False and "The nights below are from an earlier answer." in got[1]


def test_the_page_has_one_open_request_and_a_save_meanwhile_gets_a_new_reading():
    plant = (
        "const f1 = fetch; let open_ = 0, most = 0;\n"
        "const slow = async (u, o) => { if (u.includes('summary') || (o && o.method)) return f1(u, o);"
        " most = Math.max(most, ++open_); await wait(300); open_--; return f1(u, o); };\n"
    )
    scripts = _SCRIPTS.replace("await fetch(", "await slow(")
    look = "[most, CALLS.filter(c => c.includes('archive-nights')).length, posts().length]"
    assert _page(look, "await wait(1000)", plant=plant, scripts=scripts) == [1, 1, 0]
    # A save during a second reading: the answer of the nights can still name the old target.
    late = "const d0 = Date.now; Date.now = () => d0() + 400000; fire('visibilitychange', {}); Date.now = d0"
    saves = "await wait(1000)", late, "press('save')", "yes()", "await wait(1600)"
    assert _page(look, *saves, plant=plant, scripts=scripts) == [1, 3, 1]


def test_the_largest_night_is_a_known_size_or_not_known():
    a, b = _night("2031-03-14", bytes=None), _night("2031-03-13", bytes=300_000_000)
    look = "ELS.sk.innerHTML"
    some = _page(look, api__archive_nights={**LIST, "nights": [a, b, _night("2031-03-12", bytes=200_000_000)]})
    assert "largest night 300 MB" in _text(some)
    none = _page(look, api__archive_nights={**LIST, "nights": [a]})
    assert "Size: not known." in none and "largest" not in none


def test_a_box_with_no_night_says_so():
    got = _page("[ELS.listMsg.innerHTML, ELS.nights.hidden]", api__archive_nights={**LIST, "nights": []})
    assert "No night is on the box yet" in got[0] and got[1] is True


def test_a_text_from_the_box_cannot_become_markup():
    bad = "<img src=x>"
    top = copy.deepcopy(LIST)
    top["seal_check_at"] = bad
    top["nights"][1]["seal"] = {"state": "refused", "kind": bad}
    top["nights"][3]["seal"] = {"state": bad, "kind": bad}
    top["nights"][3]["copy"]["at"] = bad
    seal = {**SEAL, **dict.fromkeys(("box_id", "key_id", "fingerprint", "outbox", "consent", "consent_error"), bad),
            "card_in_outbox": [bad], "nights": {"2031-03-12": {"status": "FAIL", "reason": bad}}}  # fmt: skip
    disk = {
        **DISK,
        "retention_held": [bad],
        "retention_held_reason": bad,
        "uncovered": [{"name": bad, "files": 1, "bytes": 1}],
    }
    dev = [{"name": bad, "vendor": v, "address": "A1"} for v in ("Polar", "Wellue")]
    for night in ("#/2031-03-13", "#/2031-03-12", "#/2031-03-10", "#/<img src=x>"):
        got = _page(
            _ALL,
            hash_=night,
            api__archive_nights=top,
            api__state={"seal": seal, "devices": dev},
            api__summary=_state(storage=disk),
        )
        for k, h in got.items():
            assert "<img" not in h, k
        for k in ("nt", "mg", "sf", "slMsg", "rc", "dMsg", "dn"):
            assert "&lt;img" in got[k], k
