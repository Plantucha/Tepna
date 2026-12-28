# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""The file lists of a night travel apart from its row (migration step 1, 2026-12-26).

The proof is one equality over made-up nights: the old reply = the new rows + the new file lists. It runs
two times. In Python, `split_lists` of the old row must equal `night_lists`. In node, the page's own
functions must join the two replies into the old row, and must draw the same cells from the lean row."""

import functools
import json
import os
import shutil
import subprocess

import pytest

import nights_index as N
import solid_night_inputs as S
import webmon
from tests.test_webmon_api import _mk, _serve


def _stream(path, start, n=40):
    path.parent.mkdir(parents=True, exist_ok=True)
    day, clock = start.split("T")
    h, m = int(clock[:2]), int(clock[3:5])
    path.write_text("Phone timestamp;x\n" + "".join(f"{day}T{h:02d}:{m:02d}:{s:02d}.000;1\n" for s in range(n)))


def _tree(tmp_path):
    """Four nights, each with a shape that has broken this index before.

    09-19: the H10 two times in the evening, the Verity after midnight in the next folder, sidecars, an
           arrival log, the ring, a host clock log and a CPAP card.
    09-20: a second recording in the morning after a doff gap, and a headband.
    09-22: no folder of its own; its one session starts after midnight.
    09-24: CPAP files alone, so no session start at all."""
    cap = tmp_path / "captures"

    def polar(folder, dev, stamp, kinds):
        iso = f"{stamp[:4]}-{stamp[4:6]}-{stamp[6:8]}T{stamp[8:10]}:{stamp[10:12]}"
        for k in kinds:
            _stream(cap / folder / f"Polar_{dev}_{stamp}_{k}", iso)

    polar("2026-09-19", "H10_00000001", "20260919220000", ["ECG.txt", "ACC.txt", "RR.txt", "ECGRUNS.txt"])
    polar("2026-09-19", "H10_00000001", "20260919223000", ["ECG.txt", "ACC.txt", "ECGRUNS.txt", "PMDARRIVAL.csv"])
    polar("2026-09-20", "VeritySense_00000002", "20260920011500", ["PPG.txt", "PPI.txt", "PPGSEAMS.txt"])
    _stream(cap / "2026-09-19" / "Wellue_O2Ring-S_0003_20260919221000_PPG.txt", "2026-09-19T22:10")
    ring = cap / "2026-09-19" / "Wellue_O2Ring-S_0003_20260919221000_SPO2.csv"
    ring.write_text("Time,SpO2\n" + "".join(f"22:10:{s:02d} 19/09/2026,97\n" for s in range(40)))
    (cap / "2026-09-19" / "Tepna_HOST_20260919120000_CLOCK.csv").write_text("a\n1\n")
    polar("2026-09-21", "H10_00000001", "20260921093000", ["ECG.txt"])
    polar("2026-09-20", "H10_00000001", "20260920230000", ["ECG.txt", "ACC.txt"])
    _stream(cap / "2026-09-20" / "Muse_0004_20260920231000_RAW.txt", "2026-09-20T23:10")
    (cap / "2026-09-20" / "Polar_H10_00000001_20260920233000_ECG.txt").write_text("")  # 0 bytes: in no cell
    # The sidecar and the arrival log of that empty session hold bytes, and they open no session.
    for kind in ("ECGRUNS.txt", "PMDARRIVAL.csv"):
        (cap / "2026-09-20" / f"Polar_H10_00000001_20260920233000_{kind}").write_text("a\n1\n")
    polar("2026-09-23", "H10_00000001", "20260923003000", ["ECG.txt"])
    for tree, day in (("cpap", "20260919"), ("cpap", "20260924")):
        for kind in ("BRP", "EVE", "PLD"):
            f = cap / tree / "DATALOG" / day / f"{day}_230000_{kind}.edf"
            f.parent.mkdir(parents=True, exist_ok=True)
            f.write_bytes(b"0" * 300)
    return tmp_path


NIGHTS = ["2026-09-19", "2026-09-20", "2026-09-22", "2026-09-24"]


def _json(x):
    return json.loads(json.dumps(x))


def test_the_old_row_is_the_row_without_lists_plus_the_lists_of_that_night(tmp_path):
    rows = N.index_nights(str(_tree(tmp_path)))
    assert [r["night"] for r in rows] == NIGHTS
    for row in rows:
        rest, lists = N.split_lists(row)
        assert lists == N.night_lists(str(tmp_path), row["night"]), row["night"]
        # nothing is lost and nothing is new: the two halves hold each field of the row one time
        cells = {n: {**rest[n], "files": files} for n, files in lists["nodes"].items()}
        assert {**rest, **cells, **{k: v for k, v in lists.items() if k != "nodes"}} == row
        assert "files" not in json.dumps(rest)


def test_the_made_up_nights_hold_what_the_equality_is_about(tmp_path):
    """An equality over empty lists proves nothing, so the lists themselves are stated here."""
    root = str(_tree(tmp_path))
    first = N.night_lists(root, "2026-09-19")
    base = [os.path.basename(f) for f in first["nodes"]["PPGDex"]]
    assert "Polar_VeritySense_00000002_20260920011500_PPG.txt" in base, "the file after midnight is this night's"
    assert len([f for f in first["nodes"]["ECGDex"] if f.endswith("_ECG.txt")]) == 2
    assert first["arrival"] and first["sidecars"] and first["host_clock"] and first["recordings_unassigned"]
    second = N.night_lists(root, "2026-09-20")
    assert "20260920233000" not in json.dumps(second), "a session with an empty stream is in no list"
    assert any("20260921093000" in f for f in second["nodes"]["ECGDex"])
    assert not any("20260920011500" in f for f in json.dumps(second).split('"')), "that one is the night before"
    assert [r["recording"] for r in N.night_lists(root, "2026-09-22")["recordings"]] == ["2026-09-22"]
    assert set(N.night_lists(root, "2026-09-24")["nodes"]) == {"CPAPDex", "Integrator"}


def test_the_kinds_name_one_real_path_and_count_the_rest():
    got = N._kinds(
        [
            "2026-09-19/Polar_H10_00000001_20260919220000_ECG.txt",
            "2026-09-19/Polar_H10_00000001_20260919220000_RR.txt",
            "2026-09-20/Polar_H10_00000001_20260920013000_ECG.txt",
            "2026-09-19/Polar_H9_00000001_20260919220000_ECG.txt",
        ]
    )
    assert got == [
        ["2026-09-19/Polar_H10_00000001_20260919220000_ECG.txt", 2],
        ["2026-09-19/Polar_H10_00000001_20260919220000_RR.txt", 1],
        ["2026-09-19/Polar_H9_00000001_20260919220000_ECG.txt", 1],  # the digit of a model is no serial number
    ]


def test_a_night_that_was_not_indexed_keeps_its_error_and_gains_no_kinds():
    bad = {"night": "2026-09-19", "error": "OSError: x"}
    assert N.split_lists(bad) == (bad, None) and N.lean_row(bad) == bad


def test_a_folder_that_cannot_be_read_gives_no_empty_list(tmp_path, monkeypatch):
    folder = str(_tree(tmp_path) / "captures" / "2026-09-19")

    def refuse(path):
        if path == folder:  # the folder of the night itself, not any other path
            raise PermissionError(13, "no", path)

    monkeypatch.setattr(N, "_open_folder", refuse)
    with pytest.raises(PermissionError):
        N.night_lists(str(tmp_path), "2026-09-19")


def test_a_morning_file_of_the_phone_app_is_in_the_night_before_and_in_no_other(tmp_path):
    """The phone app writes `YYYYMMDD_HHMMSS`. The band of a folder does not read that stamp, so the band lets
    the file into the night of its own folder. The session starts keep it out: 08:30 is the night before."""
    root = str(_tree(tmp_path))
    name = "Polar_H10_00000001_20260920_083000_ECG.txt"
    _stream(tmp_path / "captures" / "2026-09-20" / name, "2026-09-20T08:30")
    rows = {r["night"]: r for r in N.index_nights(root)}
    for night, holds in (("2026-09-19", True), ("2026-09-20", False)):
        lists = N.night_lists(root, night)
        assert any(f.endswith(name) for f in rows[night]["ECGDex"]["files"]) is holds, night
        assert any(f.endswith(name) for f in lists["nodes"]["ECGDex"]) is holds, night
        assert lists == N.split_lists(rows[night])[1]


def test_a_scope_that_refuses_gives_the_files_of_this_folder_alone(tmp_path, monkeypatch):
    """`recording_scope` refuses a night that needs more folders than its bound. The row then holds the files
    of its own folder, and the lists of that night must hold the same ones."""
    root = str(_tree(tmp_path))
    monkeypatch.setattr(S, "recording_scope", functools.partial(S.recording_scope, max_dirs=1))
    lists = N.night_lists(root, "2026-09-19")
    assert lists == N.split_lists(N.index_nights(root)[0])[1]
    assert lists["arrival"] and lists["sidecars"] and lists["host_clock"]
    assert {f.split("/")[0] for k in ("arrival", "sidecars", "host_clock") for f in lists[k]} == {"2026-09-19"}


def test_the_lists_of_a_night_open_no_stream(tmp_path, monkeypatch):
    _tree(tmp_path)

    def read(*a, **k):
        raise AssertionError("a stream was read")

    for name in ("stream_stats", "span_hours", "edf_hours", "cached_row_end", "worn_seconds", "_tail_stamp"):
        monkeypatch.setattr(N, name, read)
    assert N.night_lists(str(tmp_path), "2026-09-19")["nodes"]["ECGDex"]


# ── the two routes ──────────────────────────────────────────────────────────────────────────────────


def _replies(tmp_path):
    app, *_ = _mk(_tree(tmp_path))

    async def go(c):
        old = await (await c.get("/api/nights?n=9")).json()
        lean = await (await c.get("/api/nights?n=9&lists=0")).json()
        lists = [await (await c.get(f"/api/night-files?night={n}")).json() for n in NIGHTS]
        return old, lean, lists

    return _serve(app, go)


def test_the_server_leaves_the_lists_out_only_when_the_page_asks(tmp_path):
    old, lean, lists = _replies(tmp_path)
    assert [x["night"] for x in lists] == NIGHTS
    assert all("kinds" not in r and r["recordings"] is not None for r in old["nights"])
    assert lean["nights"] == _json([N.lean_row(r) for r in old["nights"]])
    assert all("recordings" not in r and "arrival" not in r for r in lean["nights"])
    assert {k: v for k, v in lean.items() if k != "nights"} == {k: v for k, v in old.items() if k != "nights"}


def test_the_file_route_refuses_a_text_that_is_no_date_and_names_a_failure(tmp_path, monkeypatch):
    app, *_ = _mk(_tree(tmp_path))

    def boom(root, night):
        raise PermissionError(13, "no", night)

    async def go(c):
        refused = [
            (await c.get("/api/night-files" + q)).status
            for q in ("", "?night=", "?night=../../etc", "?night=2026-02-30", "?night=2026-09-19/..")
        ]
        monkeypatch.setattr(webmon._nights, "night_lists", boom)
        r = await c.get("/api/night-files?night=2026-09-19")
        return refused, r.status, (await r.json())["error"]

    refused, status, error = _serve(app, go)
    assert refused == [400] * 5
    assert status == 500 and error.startswith("PermissionError")


# ── the page ────────────────────────────────────────────────────────────────────────────────────────


def _html():
    here = os.path.dirname(os.path.abspath(webmon.__file__))
    with open(os.path.join(here, "monitor.html"), encoding="utf-8") as fh:
        return fh.read()


def _cut(html, start, end):
    a = html.index(start)
    return html[a : html.index(end, a)]


def _node(prog):
    node = shutil.which("node")
    if not node:  # pragma: no cover - ubuntu-latest always has node; a dev box might not
        pytest.skip("node is not installed")
    r = subprocess.run([node, "-e", prog], capture_output=True, text=True, timeout=60)
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


def _join_src(html):
    return _cut(html, "const nRepeat =", "let nightsPoll=null;")


def _draw_src(html):
    """Each rule and each cell of the Nights view, from the shipped page: the column list to the cells, the
    drawer, and the functions that choose files."""
    return (
        _cut(html, "const NIGHT_COLS", "let NIGHTS = null")
        + _cut(html, "const nBase", "function nToast(")
        + _cut(html, "const NIGHT_DEVICES = [", "/* ── SOLID NIGHT:")
        + _cut(html, "function nSolidBlock(n){", "/* ── TRENDS ACROSS THE NIGHTS.")
        + _cut(html, "function nodeFileList(", "async function openNight(")
    )


def test_the_page_joins_the_two_replies_into_the_old_row(tmp_path):
    old, lean, lists = _replies(tmp_path)
    got = _node(
        _join_src(_html())
        + f"const lean={json.dumps(lean['nights'])}, lists={json.dumps(lists)};"
        + "console.log(JSON.stringify(lean.map((n,i)=>nJoinLists(n, lists[i].lists))))"
    )
    assert got == old["nights"]


def test_each_cell_and_drawer_reads_the_same_from_the_lean_row(tmp_path):
    old, lean, _lists = _replies(tmp_path)
    html = _html()
    got = _node(
        "const esc=String, nHrs=String, nMB=String, NIGHT_SOLID={}; const nSolidTxt=()=>['a','b'];"
        + _draw_src(html)
        + _join_src(html)
        + "const draw = n => ['dev','fus'].map(t=>{ NIGHTS_TAB=t; return nDrawer(n); })"
        + ".concat(NIGHT_DEVICES.map(d=>nDevCell(n,d)), NIGHT_FUSED.map(f=>nFusCell(n,f)));"
        + f"const old={json.dumps(old['nights'])}, lean={json.dumps(lean['nights'])}.map(nUnfoldRow);"
        + "console.log(JSON.stringify([old.map(draw), lean.map(draw), old.every(n=>nUnfoldRow(n)===n)]))"
    )
    assert got[0] == got[1]
    assert got[2], "a row with whole lists passes through as it is"
    text = json.dumps(got[0], ensure_ascii=False)
    assert "3 corners" in text and "validity sidecar" in text, "the drawn cells hold no corner count to compare"


def _click(tmp_path, reply):
    """Run the shipped `openNight` on a lean row of the first night. `reply` is the JavaScript value that the
    file route answers with. Returns the calls in their order, the toasts and the names that were loaded."""
    _old, lean, _lists = _replies(tmp_path)
    html = _html()
    return _node(
        "const CALLS=[], TOASTS=[], LOADED=[]; const nToast=(m,bad)=>TOASTS.push([m,!!bad]);"
        + "const nMB=String; const nRowKey=n=>n.night;"
        + "const input={ set files(l){ LOADED.push(...l.map(f=>f.name)); }, dispatchEvent(){} };"
        + "const doc={ readyState:'complete', querySelector:()=>input };"
        + "class DT{ constructor(){ const a=[]; this.files=a; this.items={add:f=>a.push(f)}; } }"
        + "const w={ document:doc, DataTransfer:DT, Event:class{} };"
        + "const window={ open:()=>{ CALLS.push('open'); return w; } };"
        + "const NIGHT_APP={ECGDex:'x.html'}, NIGHT_INPUT={ECGDex:'#f'}, NIGHT_RUN={}, NIGHT_RUN_WAIT={}, NIGHT_RUN_LATE={};"
        + _cut(html, "const NIGHT_COLS", "const NIGHT_APP")
        + _cut(html, "const nBase", "\n")
        + "\n"
        + _cut(html, "const NIGHT_DEVICES = [", "/* ── SOLID NIGHT:").replace(
            "function nRowKey(", "function unusedKey("
        )
        + _cut(html, "function nodeFileList(", "function nightsClick(")
        + _join_src(html)
        + f"const REPLY={reply};"
        + "globalThis.fetch=async u=>{ if(u.startsWith('/api/night-files')){ CALLS.push(u); return {json:async()=>REPLY}; }"
        + " CALLS.push('load'); return {ok:true, blob:async()=>new Blob(['x'])}; };"
        + f"const NIGHTS={json.dumps(lean['nights'])}.map(nUnfoldRow);"
        + "openNight('2026-09-19','ECGDex').then(()=>console.log(JSON.stringify({CALLS,TOASTS,LOADED})));"
    )


def test_a_click_opens_the_window_first_and_loads_the_nights_own_files(tmp_path):
    lists = N.night_lists(str(_tree(tmp_path / "a")), "2026-09-19")
    got = _click(tmp_path / "b", json.dumps({"night": "2026-09-19", "lists": lists}))
    assert got["CALLS"][:2] == ["open", "/api/night-files?night=2026-09-19"]
    names = [os.path.basename(f) for f in lists["nodes"]["ECGDex"]]
    assert len(set(got["LOADED"])) == len(got["LOADED"]) and set(names) <= set(got["LOADED"])
    assert sum("ECG.txt" in f for f in got["LOADED"]) == 2, "both sessions, and not one path two times"


@pytest.mark.parametrize(
    "reply, says",
    [
        ("{error:'PermissionError: no'}", "was not read: PermissionError: no"),
        (
            "{lists:{nodes:{},arrival:[],sidecars:[],host_clock:[],recordings:[],recordings_unassigned:[]}}",
            "changed since this page read them",
        ),
    ],
)
def test_a_click_whose_lists_do_not_arrive_loads_nothing_and_says_why(tmp_path, reply, says):
    got = _click(tmp_path, reply)
    assert got["LOADED"] == [] and "load" not in got["CALLS"]
    assert says in got["TOASTS"][-1][0] and got["TOASTS"][-1][1] is True


def test_the_page_asks_for_the_lean_rows_and_unfolds_each_one(tmp_path):
    """The shipped `loadNights` gets the lean reply. A row that it keeps folded has no list to draw from."""
    old, lean, _lists = _replies(tmp_path)
    html = _html()
    got = _node(
        "let NIGHTS=null, NIGHTS_PENDING=0, NIGHTS_ERR=null, NIGHTS_REASK=false; const VIEW='nights', ASKED=[];"
        + "const renderNights=()=>{}, nToast=m=>{ throw new Error(m); };"
        + f"globalThis.fetch=async u=>{{ ASKED.push(u); return {{json:async()=>({json.dumps(lean)})}}; }};"
        + _join_src(html)
        + _cut(html, "let nightsPoll=null;", "// THE LOAD.")
        + "loadNights().then(()=>console.log(JSON.stringify({ASKED, NIGHTS})));"
    )
    assert got["ASKED"] == ["/api/nights?n=120&lists=0"]
    assert [set(n) - {"kinds"} for n in got["NIGHTS"]] == [set(n) for n in old["nights"]]
    for drawn, whole in zip(got["NIGHTS"], old["nights"], strict=True):
        assert len(drawn["arrival"]) == len(whole["arrival"])
        for node in N.NODES:
            assert (drawn[node] is None) == (whole[node] is None)
            assert whole[node] is None or len(drawn[node]["files"]) == len(whole[node]["files"])
