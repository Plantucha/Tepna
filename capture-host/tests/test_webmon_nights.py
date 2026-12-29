# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""/api/nights and the monitor's Ledger / Capture pages (2026-09-20, owner request). The endpoint is
the index over the box's captures tree; the page turns each figure into a click that opens the
analyzer with that night's files loaded. The HTML contract is checked as text — the other monitor
tests' idiom — because the load runs in a browser against a same-origin app window."""

import os
import re
import time

import webmon
from tests._srcscan import split_segment, until_anchor
from tests.test_webmon_api import _mk, _serve

# One row each minute. Two rows an hour apart would be one hole with no recorded time.
ROWS = (
    "Phone timestamp;x\n"
    + "".join(f"2026-09-19T22:{m:02d}:00.000;1\n" for m in range(60))
    + "2026-09-19T23:00:00.000;1\n"
)


def _night(tmp_path, night="2026-09-19"):
    """⚠️ THE STAMP FOLLOWS THE FOLDER (2026-10-10). It was hard-coded `20260919220000` whatever `night`
    said — invisible under folder-keyed row identity, fatal under `(night band, recording start)`, where
    the STAMP decides the row: three folders all claiming one session collapsed into one row. The same
    latent bug was in `test_nights_index._night`; real captures cannot be in this state, because
    `writers.night_dir()` files a session under its own start date."""
    d = tmp_path / "captures" / night
    stamp = f"{night.replace('-', '')}220000"
    d.mkdir(parents=True)
    for s in ("ECG", "ACC"):
        (d / f"Polar_H10_02849638_{stamp}_{s}.txt").write_text(ROWS)
    (d / "Polar_VeritySense_0C301E3F_20260919220000_PPG.txt").write_text(ROWS)
    return d


def _fill(tmp_path):
    """The background job, two hours after the last write."""
    webmon._nights_rows.fill(str(tmp_path), time.time() + 7200)


def test_api_nights_reports_how_many_nights_wait_for_the_job(tmp_path):
    """The route computes nothing. Before the job ran, a closed night has no figure and `pending` counts it.
    After the job, the same request gives the stored figures."""
    d = _night(tmp_path)
    for f in d.iterdir():
        os.utime(f, (time.time() - 7200, time.time() - 7200))

    async def go(c):
        r = await c.get("/api/nights?n=5")
        return r.status, await r.json()

    app, *_ = _mk(tmp_path)
    status, j = _serve(app, go)
    assert status == 200 and (j["pending"], j["rows_age_s"]) == (1, None)
    assert j["nights"] == [{"night": "2026-09-19", "error": "not computed yet", "waits": "due"}]
    _fill(tmp_path)
    app, *_ = _mk(tmp_path)  # a fresh app: one aiohttp app serves on one loop
    status, j = _serve(app, go)
    (n,) = j["nights"]
    assert j["pending"] == 0 and 0 <= j["rows_age_s"] < 60
    assert n["ECGDex"]["pending"] is False and n["ECGDex"]["fragments"] == 1
    assert n["ECGDex"]["coverage"] == 1.0


def test_api_nights_indexes_the_box_root_and_names_its_columns(tmp_path):
    _night(tmp_path)
    _fill(tmp_path)
    app, *_ = _mk(tmp_path)

    async def go(c):
        r = await c.get("/api/nights?n=5")
        return r.status, await r.json()

    status, j = _serve(app, go)
    assert status == 200 and j["root"] == str(tmp_path)
    assert [n["night"] for n in j["nights"]] == ["2026-09-19"]
    n = j["nights"][0]
    assert n["ECGDex"]["hours"] == 1.0 and n["ECGDex"]["loadable"] is True and len(n["ECGDex"]["files"]) == 2
    assert n["OxyDex"] is None and n["3 corner hat"] is False and n["PAT"] is True
    assert j["columns"] == list(webmon._nights.COLUMNS)


def test_api_nights_clamps_n_and_survives_a_bad_value(tmp_path):
    for night in ("2026-09-17", "2026-09-18", "2026-09-19"):
        _night(tmp_path, night)
    app, *_ = _mk(tmp_path)

    async def go(c):
        a = await (await c.get("/api/nights?n=2")).json()
        b = await (await c.get("/api/nights?n=zero")).json()
        z = await (await c.get("/api/nights?n=0")).json()
        return [x["night"] for x in a["nights"]], len(b["nights"]), len(z["nights"])

    two, bad, zero = _serve(app, go)
    assert two == ["2026-09-18", "2026-09-19"] and bad == 3 and zero == 1


def test_api_nights_reports_an_indexing_failure_instead_of_a_bare_500(tmp_path, monkeypatch):
    app, *_ = _mk(tmp_path)

    def boom(root, n, now):
        raise RuntimeError("disk gone")

    monkeypatch.setattr(webmon._nights_rows, "listing", boom)

    async def go(c):
        r = await c.get("/api/nights")
        return r.status, await r.json()

    status, j = _serve(app, go)
    assert status == 500 and j["error"] == "RuntimeError: disk gone"


def test_api_trends_serves_the_file_of_the_fold_and_says_when_there_is_none(tmp_path):
    app, *_ = _mk(tmp_path)
    folds = tmp_path / "trio"

    async def go(c):
        absent = await c.get("/api/trends")
        a = (absent.status, await absent.json())
        folds.mkdir(exist_ok=True)
        (folds / "TRENDS.json").write_text('{"schema": "tepna.night-trends/1"}')
        there = await c.get("/api/trends")
        return a, (there.status, there.headers["Cache-Control"], await there.json())

    absent, there = _serve(app, go)
    assert absent == (404, {"error": "the daily fold has not written the trends yet"})
    assert there == (200, "no-cache, must-revalidate", {"schema": "tepna.night-trends/1"})


def test_the_timing_endpoint_serves_the_file_of_the_fold_or_says_there_is_none(tmp_path):
    app, *_ = _mk(tmp_path)

    async def go(c):
        absent = await c.get("/api/timing")
        a = (absent.status, await absent.json())
        (tmp_path / "timing").mkdir()
        (tmp_path / "timing" / "TIMING.json").write_text('{"schema": "tepna.timing/1"}')
        there = await c.get("/api/timing")
        return a, (there.status, there.headers["Cache-Control"], await there.json())

    absent, there = _serve(app, go)
    assert absent == (404, {"error": "the daily fold has not written the timing yet"})
    assert there == (200, "no-cache, must-revalidate", {"schema": "tepna.timing/1"})


def test_the_monitor_carries_ONE_nights_page_and_the_load_hook():
    """Ledger and Capture were two pages of the same rows (2026-09-20); the owner folded them into one
    (2026-09-21) once each cell carried fragments + coverage as well as size / span."""
    html = open(
        os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "monitor.html"), encoding="utf-8"
    ).read()
    for frag in (
        'data-view="nights"',
        'id="view-nights"',
        'id="nightsTable"',
        "fetch('/api/nights?n=",
        "function openNight(",
        "nights:'Nights'",
        "v==='nights'",
        "fragment",
        "v.coverage",
        "v.pending",
    ):
        assert frag in html, frag
    for gone in ('data-view="ledger"', 'data-view="capture"', "ledgerTable", "captureTable"):
        assert gone not in html, gone
    # while the server is still counting fragments the page asks again — and stops when nothing is pending
    assert "NIGHTS_PENDING>0 && VIEW==='nights'" in html
    # the load hands files to the app's OWN input and fires its change event — no bundle is changed
    assert "el.files = dt.files; el.dispatchEvent(new w.Event('change', {bubbles:true}))" in html
    # ECGDex routes by stream suffix; the Integrator opens OverDex, which reads node exports AND raw files
    assert '["_ECG.txt","#ecgInput"]' in html and 'Integrator:"OverDex.html"' in html and 'Integrator:"#files"' in html
    # every analyzer column the index publishes has an app to open
    import nights_index as ni

    for col in ni.COLUMNS:
        assert f"{col if ' ' in col else col}:" in html or f'"{col}":' in html, f"no app mapped for {col}"


def _page_src(root, page):
    """The authored source for a page at the repo root, falling back to the built page in place."""
    src = os.path.join(root, page[:-5] + ".src.html")
    return src if os.path.exists(src) else os.path.join(root, page)


def _skip_without_root_pages(root, apps, nodes):
    """Stand down when the repo root pages these assertions read are absent, e.g. in a mutation scratch.

    ⚠️ THE SCRATCH CANNOT STAGE THEM, AND NOT BY OVERSIGHT. The page names are read out of the monitor
    page JS tables AT RUNTIME and then joined against the repo root, so no literal naming any of them
    exists anywhere for mutation_diff.root_reads to find — the set is not knowable statically at all,
    because it depends on another file contents. Inside the scratch every existence check below is
    therefore False, the test failed, the mutmut run crashed after generation (mutants were generated
    but 0 tested), and mutate_diff REFUSED the whole gate at exit 2 — correctly, since a gate that
    cannot see must not report green. Any PR touching nights_index hits it.

    SKIPPING IS NOT WEAKENING, because the halves differ: the route-vs-clickable equalities need only
    the monitor page, which lives under capture-host and is in the scratch by construction, and those
    are the assertions that can kill a nights_index mutant, so they keep running. Only the per-page
    checks, whose subject is the real checkout authored pages, stand down.

    ⚠️ AND THE POPULATION IS THE NODES THE CALLER WALKS, never every entry in the table: the app table
    also lists GlucoDex and HRVDex, which have a page and no route, so a wider check reads nodes no
    click reaches — measured, a guard wider than the thing it guards.

    ⚠️ DO NOT NAME A ROOT FILE IN QUOTES ANYWHERE IN THIS FILE. root_reads matches quoted text by
    regex, comments included, so a filename written in quotes here becomes a phantom root read and reds
    the census equality pin — measured 2026-09-27, by a comment explaining this very mechanism."""
    import pytest

    missing = [node for node in nodes if not os.path.exists(_page_src(root, apps[node]))]
    if missing:
        pytest.skip(
            "the authored root pages are absent for %s (a mutation scratch cannot stage a name "
            "that exists only in the monitor page runtime tables); the equalities above still ran"
            % ", ".join(sorted(missing))
        )


def _monitor_js_table(html, name):
    """The `const NAME = {...};` literal from the monitor, as a Python dict (the values are JSON)."""
    import json
    import re

    m = re.search(r"const " + name + r" = (\{.*?\});\n", html, re.S)
    assert m, name
    # bare identifiers as keys → quoted; everything else in these tables is already JSON
    return json.loads(re.sub(r"(?<=[{,\s])([A-Za-z_]\w*)(?=:)", r'"\1"', m.group(1)))


def test_every_clickable_night_routes_to_an_input_the_app_actually_has():
    """The first deployed click (2026-09-20) sent OxyDex's four SpO₂ CSVs to `#ecgJsonInput` — the
    document's FIRST file input, which is its ECG-export sidecar loader — because OxyDex had no route
    and the monitor fell back to a positional guess; the files were silently dropped. Now every node a
    click can reach names its input, and each selector is checked against the app's OWN source so a
    renamed input reds here rather than at the click. The population is derived from the index and pinned
    as an EQUALITY: every NODES entry with a glob (a night can hold it) that is loadable — and nothing
    else, so a route for a figure-only column (HRVDex) cannot quietly come back."""
    import re

    import nights_index as ni

    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    html = open(os.path.join(here, "monitor.html"), encoding="utf-8").read()
    routes = _monitor_js_table(html, "NIGHT_INPUT")
    apps = _monitor_js_table(html, "NIGHT_APP")
    clickable = [c for c, (globs, _p) in ni.NODES.items() if globs and c not in ni.NOT_LOADABLE] + list(ni.DERIVED)
    assert set(routes) == set(clickable), (sorted(set(clickable) - set(routes)), sorted(set(routes) - set(clickable)))
    # the derived tools are a click again (their classifiers read box filenames since 2026-09-20 —
    # test_the_tool_classifiers_accept_box_filenames), so the ✓ cell carries the same data-night/data-node
    # the device cells do, and their routes are in the equality above like any other clickable column.
    # Since the Nights view (2026-10-11) the ✓ is a cell of the "Fused & derived" tab, built by nFusCell.
    fus = until_anchor(
        split_segment(html, "function nFusCell", 1, where="monitor.html"),
        "\nfunction ",
        where="monitor.html (the end of nFusCell)",
    )
    assert 'data-node="${esc(f.node)}"' in fus and "v===true" in fus
    # …and EVERY derived tool has a column on that tab: a tool the index publishes and the page never draws
    # would be a click nobody can make
    fused = until_anchor(
        split_segment(html, "const NIGHT_FUSED = [", 1, where="monitor.html"),
        "];",
        where="monitor.html (the end of the NIGHT_FUSED literal)",
    )
    drawn = set(re.findall(r"node:'([^']+)'", fused))
    assert set(ni.DERIVED) <= drawn, sorted(set(ni.DERIVED) - drawn)
    # the positional fallback is gone: a missing route or selector refuses instead of guessing
    assert "doc.querySelector('input[type=file]:not([webkitdirectory])')" not in html
    assert "has no input route for it" in html and "input is missing" in html
    root = os.path.dirname(here)
    _skip_without_root_pages(root, apps, routes)
    for node, route in routes.items():
        src = _page_src(root, apps[node])
        assert os.path.exists(src), (node, src)
        text = open(src, encoding="utf-8").read()
        tags = re.findall(r'<input\b[^>]*\btype="file"[^>]*>', text)
        ids = {m.group(1) for tag in tags for m in [re.search(r'\bid="([^"]+)"', tag)] if m}
        sels = [s for _suffix, s in route] if isinstance(route, list) else [route]
        for sel in sels:
            assert sel.startswith("#") and sel[1:] in ids, (node, sel, sorted(ids))


def test_a_cpap_night_present_in_both_trees_is_handed_over_once(tmp_path):
    """Both `cpap/` (SD card) and `cpap-ble/` (BLE pull) hold the same session; handing CPAPDex both
    doubled the night (14.3 h therapy for 7.2 h). The SD set wins when present, the BLE pull otherwise,
    and the hours figure reads from the tree the files came from."""
    import nights_index as ni

    root = tmp_path / "captures"
    (root / "2026-09-19").mkdir(parents=True)

    def edf(rel, records):
        p = root / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        hdr = bytearray(b" " * 256)
        hdr[236:244] = f"{records:<8d}".encode()
        hdr[244:252] = b"1       "
        p.write_bytes(bytes(hdr))

    edf("cpap-ble/DATALOG/20260919/20260919_230717_BRP.edf", 7200)
    only_ble = ni.night_entry(str(root), str(root / "2026-09-19"))["CPAPDex"]
    assert [f.split("/")[0] for f in only_ble["files"]] == ["cpap-ble"] and only_ble["hours"] == 2.0
    for kind, records in (("BRP", 3600), ("PLD", 3600), ("SA2", 3600)):
        edf(f"cpap/DATALOG/20260919/20260919_230652_{kind}.edf", records)
    both = ni.night_entry(str(root), str(root / "2026-09-19"))["CPAPDex"]
    assert {f.split("/")[0] for f in both["files"]} == {"cpap"} and len(both["files"]) == 3
    assert both["hours"] == 1.0, both  # the SD tree's BRP, not the BLE pull's
    assert both["bytes"] == 3 * 256
    # the Integrator's figure follows the same rule — it lists the raw input a fold would take, once
    integ = ni.night_entry(str(root), str(root / "2026-09-19"))["Integrator"]
    assert {f.split("/")[0] for f in integ["files"]} == {"cpap"}


def test_hrvdex_is_a_figure_never_a_click(tmp_path):
    """HRVDex ingests Welltory CSV or an ECGDex export; a raw Polar RR file handed to it is dropped
    silently (measured 2026-09-20). Its cell keeps the raw-input figure and `loadable: False`."""
    import nights_index as ni

    d = _night(tmp_path)
    (d / "Polar_H10_02849638_20260919220000_RR.txt").write_text(ROWS)
    e = ni.night_entry(str(tmp_path / "captures"), str(d))
    assert e["HRVDex"]["loadable"] is False and e["HRVDex"]["hours"] == 1.0
    assert e["ECGDex"]["loadable"] is True


BOX_NAMES = (
    "Polar_H10_02849638_20260919183658_ECG.txt",
    "Polar_H10_02849638_20260919183658_HR.txt",
    "Polar_VeritySense_0C301E3F_20260919183724_PPG.txt",
    "Wellue_O2Ring-S_S8AW2100_20260919002219_SPO2.csv",
)


def _classifier_regexes(path):
    """Every STAMP-capturing regex literal inside the tool's `function classify(...)` body — the ones
    that classify a file (they capture the YYYYMMDD stamp); a bare device test like /Polar_H10/ only
    picks a role after the match. Compiled by Python `re` (the literals there share syntax)."""
    import re

    text = open(path, encoding="utf-8").read()
    marker = "function classify("
    assert marker in text, (
        f"{path}: no `function classify(` declaration. This table indexes a page on that name, so a page "
        "that renames its classifier leaves the gate with no failure at all — which is how "
        "sigma-no-reference-analysis.js kept the phone-app layout for the month after its siblings were widened"
    )
    start = text.index(marker)
    body = text[start : text.index("\n  }\n", start)]
    out = []
    for m in re.finditer(r"/((?:\\/|[^/\n])+)/([a-z]*)", body):
        if "(" not in m.group(1):
            continue
        try:
            out.append(re.compile(m.group(1), re.I if "i" in m.group(2) else 0))
        except re.error:
            continue  # a JS-only construct Python cannot compile is not a classifier we can test; the assert below requires ≥1 survivor
    assert out, path
    return out


def test_the_tool_classifiers_accept_box_filenames():
    r"""Was the TRIPWIRE `…still_reject_box_filenames` (2026-09-20 morning): 0 of the 134 files in the box's
    09-19 night matched either tool's classifier, both written for the phone-app names, so the Ledger
    showed ✓ as on-disk eligibility and offered no click. It fired the same evening — the classifiers now
    take both layouts (`(\d{8})_?(\d{6})`, and the ring's box `_SPO2.csv` as the `o2` role) — and a
    tripwire that has fired becomes the regression guard: every box name a tool has a ROLE for must match
    one of its stamp-capturing regexes, read from the tool's own `classify` body so a rewrite cannot
    pass by editing this file. Names no regex of a tool matches (the hat has none for the ring's raw PPG; PAT has none for
    `_HR.txt` or the ring CSV) are asserted as still REJECTED, so the widening did not become a wildcard."""
    root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    wants = {
        "sensor-trio-power-analysis.js": {
            "Polar_H10_02849638_20260919183658_HR.txt": True,
            "Polar_VeritySense_0C301E3F_20260919183724_PPG.txt": True,
            "Wellue_O2Ring-S_S8AW2100_20260919002219_SPO2.csv": True,
            # the ring's raw PPG waveform: no regex — the hat reads the ring's PULSE from its CSV. (The hat's
            # H10 regex matches every _KIND.txt and keeps only HR AFTER the match, in JS; that filter is
            # not visible at this layer, so an _ECG.txt is not a usable negative here.)
            "Wellue_O2Ring-S_S8AW2100_20260919002219_PPG.txt": False,
        },
        "sensor-trio-night.js": {
            # the per-night landing page carries the hat's classifier VERBATIM; gated by the same table so
            # the copy cannot drift from sensor-trio-power-analysis.js (same positives, same negatives)
            "Polar_H10_02849638_20260919183658_HR.txt": True,
            "Polar_VeritySense_0C301E3F_20260919183724_PPG.txt": True,
            "Wellue_O2Ring-S_S8AW2100_20260919002219_SPO2.csv": True,
            # since 2026-09-26 the night page reads the ring's RAW pleth first (156 markers, then PPGDSP feet)
            "Wellue_O2Ring-S_S8AW2100_20260919002219_PPG.txt": True,
        },
        # joined the table 2026-10-20: the sigma-hat kept the phone-app layout for a month after its two
        # siblings were widened, and nothing failed, because no page outside this table is checked
        # (RESIDUE 2026-10-20-sigma-classifier-still-phone-only). The H10's raw ECG is its gold corner,
        # which is the one role the other trio pages have no regex for.
        "sigma-no-reference-analysis.js": {
            "Polar_H10_02849638_20260919183658_ECG.txt": True,
            "Polar_H10_02849638_20260919183658_HR.txt": True,
            "Polar_VeritySense_0C301E3F_20260919183724_PPG.txt": True,
            "Wellue_O2Ring-S_S8AW2100_20260919002219_SPO2.csv": True,
            # the hat reads the ring's PULSE from its CSV, so the ring's raw PPG has no regex here
            "Wellue_O2Ring-S_S8AW2100_20260919002219_PPG.txt": False,
            # and the widened o2 rule is not a wildcard over `.csv`
            "Polar_VeritySense_0C301E3F_20260919183724_PMDARRIVAL.csv": False,
        },
        "pat-feasibility.js": {
            "Polar_H10_02849638_20260919183658_ECG.txt": True,
            "Polar_VeritySense_0C301E3F_20260919183724_PPG.txt": True,
            # the ring's raw PPG is PAT's FINGER site since 2026-09-26 (role decided after the match, in JS)
            "Wellue_O2Ring-S_S8AW2100_20260919002219_PPG.txt": True,
            "Polar_H10_02849638_20260919183658_HR.txt": False,
            "Wellue_O2Ring-S_S8AW2100_20260919002219_SPO2.csv": False,
            # the corrected lag's anchor since 2026-09-27 (role decided after the match, in JS)
            "Polar_H10_02849638_20260919183658_PMDARRIVAL.csv": True,
            "Polar_VeritySense_0C301E3F_20260919183724_PMDARRIVAL.csv": True,
            # the validity sidecars `{base}RUNS.txt` (writers._RunSidecar), classified since 2026-10-28 so
            # each waveform leg can refuse the fiducials the box recorded as measuring nothing. The ring's
            # takes the FINGER role, as its waveform does — a sidecar paired to the other device's text
            # would mark the wrong spans invalid, which is worse than marking none.
            "Polar_H10_02849638_20260919183658_ECGRUNS.txt": True,
            "Polar_VeritySense_0C301E3F_20260919183724_PPGRUNS.txt": True,
            "Wellue_O2Ring-S_S8AW2100_20260919002219_PPGRUNS.txt": True,
            # and the waveform rules stay end-anchored: an ACC sidecar has no role on this page
            "Polar_H10_02849638_20260919183658_ACCRUNS.txt": False,
        },
    }
    for tool, table in wants.items():
        regexes = _classifier_regexes(os.path.join(root, tool))
        assert regexes, f"{tool}: no stamp-capturing regex found in classify() — the extractor lost the body"
        for name, want in table.items():
            hit = any(r.search(name) for r in regexes)
            assert hit == want, f"{tool} {'rejects' if want else 'accepts'} box name {name}"
    # and the phone-app names the classifiers were written for still match — both layouts, one rule each
    for tool, name in (
        ("sensor-trio-power-analysis.js", "Polar_H10_02849638_20260610_211538_HR.txt"),
        ("sensor-trio-power-analysis.js", "O2Ring S 2100_20260503210952.csv"),
        ("sensor-trio-night.js", "Polar_H10_02849638_20260610_211538_HR.txt"),
        ("sigma-no-reference-analysis.js", "Polar_Sense_0C301E3F_20260609_190208_PPG.txt"),
        ("sigma-no-reference-analysis.js", "O2Ring S 2100_20260503210952.csv"),
        ("pat-feasibility.js", "Polar_Sense_0C301E3F_20260609_190208_PPG.txt"),
    ):
        assert any(r.search(name) for r in _classifier_regexes(os.path.join(root, tool))), (tool, name)


def test_the_batch_tools_get_their_process_button_pressed_and_the_selector_is_real():
    """The six analyzers process on load; the two batch tools index the night and WAIT for their Process
    button (measured 2026-09-21 on the box after #2746: "1 nights indexed from 10 files", `#procBtn`
    enabled, status idle — the owner asked for "process it without other clicking"). openNight now waits
    for that button to enable and presses it; if it never enables the toast says the tool found no
    eligible night rather than "processing". NIGHT_RUN is pinned as an EQUALITY to the derived tools, and
    each selector must be an element id in the tool's own source."""
    import re

    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    html = open(os.path.join(here, "monitor.html"), encoding="utf-8").read()
    run = _monitor_js_table(html, "NIGHT_RUN")
    apps = _monitor_js_table(html, "NIGHT_APP")
    m = re.search(r"const NIGHT_DERIVED = \[(.*?)\];", html)
    assert m
    derived_keys = [k.strip().strip('"') for k in m.group(1).split(",")]
    # the Integrator column opens OverDex, whose Run & fuse waits for the files to be read. The clock page
    # runs when its files arrive and has no button, so a route for it would press nothing.
    assert "Clocks" in derived_keys
    assert set(run) == (set(derived_keys) - {"Clocks", "Event response", "Mask leak", "Breathing rate"}) | {
        "Integrator"
    }, (
        sorted(run),
        derived_keys,
    )
    assert "btn.click();" in html and "Process pressed" in html and "found no eligible night" in html
    root = os.path.dirname(here)
    _skip_without_root_pages(root, apps, run)
    for node, sel in run.items():
        src = os.path.join(root, apps[node])  # the analysis tools are authored/built in place at the root
        text = open(src, encoding="utf-8").read()
        assert sel.startswith("#") and f'id="{sel[1:]}"' in text, (node, sel)


def test_a_night_click_opens_the_app_under_a_fresh_url():
    """openNight must open the analyzer under a per-click query, or a browser can hand back a cached app from
    before a deploy (2026-09-26). Pinned on the window.open line itself."""
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    html = open(os.path.join(here, "monitor.html"), encoding="utf-8").read()
    assert "window.open('/'+NIGHT_APP[node]+'?v='+Date.now()+" in html
    assert "window.open('/'+NIGHT_APP[node], '_blank')" not in html


def test_the_two_fused_pat_columns_open_different_views():
    """The 3-hat fused and PAT fused columns both open PAT Classic vs Fused, and before 2026-11-11 they opened
    the SAME page, so two columns read as one (owner, 2026-11-11). Each entry now names its own `view`, the
    click hands it to `openNight`, and `openNight` puts it on the page's query string."""
    import re

    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    html = open(os.path.join(here, "monitor.html"), encoding="utf-8").read()
    fused = until_anchor(
        split_segment(html, "const NIGHT_FUSED = [", 1, where="monitor.html"),
        "];",
        where="monitor.html (the end of the NIGHT_FUSED literal)",
    )
    views = re.findall(r"view:'([^']+)'", fused)
    assert sorted(views) == ["hat", "pat"], views
    assert "f.dataset.view" in html, "the click drops the view"
    assert "async function openNight(key, node, view, dev)" in html
    assert "'&view='+view" in html


def test_the_pat_click_hands_over_the_arrival_sidecars():
    """PAT Feasibility's corrected lag has no anchor without the packet-arrival sidecars, and the monitor's click is
    the only way the page receives files on the box. Pinned on the PAT branch of nightFilesFor.

    The splice reads `ARR(n)` rather than `n.arrival` since 2026-10-05: when a RECORDING is chosen the
    sidecars come from that recording, not from the whole folder. Both PAT branches must still splice
    SOMETHING — a branch handing over no sidecar leaves the page on raw receive stamps, which is the
    defect #3150 fixed and the one this assertion exists to keep fixed."""
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    html = open(os.path.join(here, "monitor.html"), encoding="utf-8").read()
    for marker in ("if(node==='PAT')", "if(node==='PAT fused')"):
        start = html.index(marker)
        branch = html[start : html.index("\n  return", start) if "\n  return" in html[start:] else start + 900]
        assert "ARR(n)" in branch, f"{marker} no longer splices the arrival sidecars: {branch}"
    # and ARR must resolve the RECORDING first, else a two-night folder is handed over whole again
    arr = html[html.index("const ARR = ") :]
    arr = arr[: arr.index("\n")]
    assert "rec ?" in arr and "rec.arrival" in arr, arr


def test_the_click_hands_over_ONE_RECORDING_and_names_a_multi_recording_folder():
    """NIGHT-IS-THE-RECORDING §⑥. A calendar folder holds every session stamped that DATE — 2026-10-04 held
    a 00:26 session and a 22:00 one — so handing the folder over made each page re-group it, and
    `pat-three-corner` re-grouped it wrong (largest file per device, independently: a -14.94 h overlap).

    Three properties, each of which failed differently before: the click resolves a recording; a folder
    that holds more than one SAYS so instead of letting the page discover it; and a folder whose sessions
    all belong to other nights REFUSES rather than picking one, because choosing the earliest or the
    largest is the very independent-selection mistake being removed."""
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    html = open(os.path.join(here, "monitor.html"), encoding="utf-8").read()
    assert "function pickRecording(n){" in html
    pick = html[html.index("function pickRecording(n){") :]
    pick = pick[: pick.index("\n}")]
    assert "r.recording === n.night" in pick, "the folder's own night is the recording a click means"
    assert "ambiguous: true" in pick, "a folder with no recording of its own must be refusable"
    assert "rs.length < 2" in pick, "one recording needs no choosing"

    on = html[html.index("async function openNight(") :]
    on = on[: on.index("\nasync function ") if "\nasync function " in on[20:] else len(on)]
    assert "pickRecording(n)" in on, "openNight resolves the recording before building the file list"
    assert "pick.ambiguous" in on and "will not choose one for you" in on, (
        "an ambiguous folder is refused by name, not resolved by a heuristic"
    )
    assert "this folder also holds " in on, "a multi-recording folder is NAMED in the toast"
    assert "recordings_unassigned" in on and "carrying no session stamp" in on, (
        "∅ a file with no session stamp is handed over and SAID, never dropped silently"
    )
    assert "ownAll.indexOf(f) >= 0" in on, (
        "an unstamped file goes only to the node whose own list holds it — the CPAP EDFs reached OxyDex on 2026-10-18"
    )


def _extract_fn(html, name, until):
    """A named function's source, taken from the SHIPPED file, with a refusal when the shape moved —
    the `test_monitor_escaping` idiom ("extraction is testing nothing")."""
    start = html.index(f"function {name}(")
    end = html.index(until, start)
    src = html[start:end]
    assert "return" in src, f"{name} extracted no body — the shape moved and this test reads nothing"
    return src


def test_every_derived_tool_hands_over_files_rather_than_a_boolean(tmp_path):
    """THE 'PAT fused' PILL DID NOTHING WHEN CLICKED (owner, 2026-09-27) and the cause is a shape mismatch
    the fallback cannot see. `night_entry` writes a NODE as a record (`{files: [...]}`) and a DERIVED tool
    as `all(...)` — a BOOLEAN. `nightFilesFor`'s fallback is `n[node] ? n[node].files : []`, so a derived
    entry passes the `?` (it is `true`) and yields `true.files === undefined`; `openNight`'s first use is
    `if(!rels.length)`, which raised a TypeError BEFORE its first toast, inside an async call that was
    neither awaited nor caught — an unhandled rejection, console-only, no tab, no message.
    So the population is pinned as an EQUALITY over the derived tools and EXECUTED, not scanned: every
    derived tool must resolve to a non-empty file list on a night that meets its own requirements. A
    name-list assertion would have gone green the moment someone added the id to a map — all three maps
    (`NIGHT_APP`, `NIGHT_INPUT`, `NIGHT_RUN`) already carried it, which is exactly why the route looked
    complete. Only running the function finds a branch that is missing."""
    import json
    import re
    import shutil
    import subprocess

    import pytest

    import nights_index as ni

    node = shutil.which("node")
    if not node:  # pragma: no cover - ubuntu-latest always has node; a dev box might not
        pytest.skip("node is not installed")

    d = _night(tmp_path)  # H10 ECG + ACC, Verity PPG
    (d / "Polar_H10_02849638_20260919220000_HR.txt").write_text(ROWS)
    (d / "Wellue_O2Ring-S_77F1_20260919220000_PPG.txt").write_text(ROWS)
    (d / "Wellue_O2Ring-S_77F1_20260919220000_SPO2.csv").write_text(
        "Time,SpO2,PR\n22:00:00 19/09/2026,97,58\n23:00:00 19/09/2026,96,57\n"
    )
    (d / "Polar_H10_SN01_20260919220000_PMDARRIVAL.csv").write_text(
        "Phone timestamp;meas;last_sensor_ns\n2026-09-19T22:00:00.000;PPG;1\n"
    )
    (d / "Polar_H10_SN01_20260919220000_RR.txt").write_text(ROWS)
    root = str(tmp_path)
    card = tmp_path / "cpap" / "DATALOG" / "20260919"
    card.mkdir(parents=True)
    for f in ("20260919_220000_EVE.edf", "20260919_220000_PLD.edf", "20260919_220000_BRP.edf", "Tepna_CPAPCLOCK.json"):
        (card / f).write_text("{}")
    row = ni.night_entry(root, str(d))

    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    html = open(os.path.join(here, "monitor.html"), encoding="utf-8").read()
    m = re.search(r"const NIGHT_DERIVED = \[(.*?)\];", html)
    assert m, "NIGHT_DERIVED is gone — this test would have no population"
    derived = [k.strip().strip('"') for k in m.group(1).split(",")]
    assert set(derived) == set(ni.DERIVED), (sorted(derived), sorted(ni.DERIVED))
    assert len(derived) >= 3, derived  # anti-vacuity: an empty population satisfies everything below

    # The producer's shape is WHY the fallback is unsafe, so pin it here rather than in prose: if derived
    # entries ever become records, this reds and the branch requirement can be revisited deliberately.
    for k in derived:
        assert isinstance(row[k], bool), (k, type(row[k]).__name__)
        assert row[k] is True, (k, "the fixture night should meet every derived requirement")

    fn = _extract_fn(html, "nightFilesFor", "\nasync function openNight")
    prog = (
        fn + "\nconst n = " + json.dumps(row) + ";\nconst out = {};\n"
        "for (const k of " + json.dumps(derived) + ") {\n"
        "  try { const r = nightFilesFor(n, k); out[k] = Array.isArray(r) ? r.length : 'NOT-AN-ARRAY:' + typeof r; }\n"
        "  catch (e) { out[k] = 'THROWS:' + e.constructor.name + ': ' + e.message; }\n}\n"
        "console.log(JSON.stringify(out));"
    )
    r = subprocess.run([node, "-e", prog], capture_output=True, text=True, timeout=30)
    assert r.returncode == 0, r.stderr
    got = json.loads(r.stdout.strip())
    for k in derived:
        assert isinstance(got[k], int), (k, got[k], "a derived tool fell through to the boolean fallback")
        assert got[k] > 0, (k, got, "the click would toast 'nothing to load' for a night that IS eligible")

    # ANTI-VACUITY ON THE REQUIREMENT ITSELF: drop the ring's RAW pleth and 'PAT fused' must become
    # INELIGIBLE (no pill, so no click) while PAT and the hat stay eligible — the exact distinction
    # nights_index states, "a night with the ring's CSV but no raw pleth is PAT-eligible and NOT this".
    (d / "Wellue_O2Ring-S_77F1_20260919220000_PPG.txt").unlink()
    row2 = ni.night_entry(root, str(d))
    assert row2["PAT fused"] is False
    assert row2["PAT"] is True and row2["3 corner hat"] is True


def test_a_night_click_that_throws_says_so_instead_of_vanishing():
    """`openNight` toasts on all eight of its own failure arms, and a THROW bypassed every one of them: the
    handler called it bare, so the rejection went nowhere and the click looked dead. Executed rather than
    scanned — the delegation line is run with a rejecting `openNight`, and the toast must carry the reason.
    §∅ at the UI: a click that examined nothing has to say so."""
    import json
    import shutil
    import subprocess

    import pytest

    node = shutil.which("node")
    if not node:  # pragma: no cover - ubuntu-latest always has node; a dev box might not
        pytest.skip("node is not installed")

    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    html = open(os.path.join(here, "monitor.html"), encoding="utf-8").read()
    line = [ln for ln in html.split("\n") if "closest('[data-node]')" in ln]
    assert len(line) == 1, line  # the delegation must be one place, or this test reads the wrong one
    prog = (
        "let TOAST = null;\n"
        "const nToast = (m, bad) => { TOAST = { m, bad }; };\n"
        "const openNight = async () => { throw new Error('boom'); };\n"
        "const e = { target: { closest: (s) => (s === '[data-node]' ? { dataset: { night: '2026-09-19', node: 'PAT fused' } } : null) } };\n"
        + line[0].strip()
        + "\n"
        "setTimeout(() => console.log(JSON.stringify({ toast: TOAST })), 20);"
    )
    r = subprocess.run([node, "-e", prog], capture_output=True, text=True, timeout=30)
    assert r.returncode == 0, r.stderr
    got = json.loads(r.stdout.strip())["toast"]
    assert got is not None, "a throwing click produced NO toast — the rejection vanished"
    assert "boom" in got["m"], got  # the reason travels, not just a generic failure
    assert "PAT fused" in got["m"], got  # and which click it was
    assert got["bad"] is True, got  # rendered as an error, not as progress


def _monitor_derived_keys(html):
    """`NIGHT_DERIVED` from the shipped page, refusing rather than returning an empty population."""
    import re

    m = re.search(r"const NIGHT_DERIVED = \[(.*?)\];", html)
    assert m, "NIGHT_DERIVED is gone from monitor.html — any population derived from it would be empty"
    keys = [k.strip().strip('"') for k in m.group(1).split(",")]
    assert len(keys) >= 3, keys
    return keys


def _night_files_src(html, projected=True):
    """`nightFilesFor` and the helpers it projects, as executable source from the shipped file."""
    start = html.index("function nightFilesFor(")
    end = html.index("\nasync function openNight")
    src = html[start:end]
    assert "return" in src, "nightFilesFor extracted no body — extraction is testing nothing"
    if projected:
        assert "function nightFiles(" in src, "nightFiles() is gone — extraction is testing nothing"
    return src


def test_pat_fused_is_handed_the_arrival_sidecars_and_acc_the_pat_page_gets(tmp_path):
    """THE 'PAT fused' HANDOFF DROPPED THE ARRIVAL SIDECARS (owner-ordered audit, 2026-09-28). It passed only the
    three waveforms, so the page's worker could never build the arrival-floor axis and showed the RAW chest→ankle
    lag — 499 ms on 2026-09-26 against PAT Feasibility's corrected 342 ms for the same night, 156 ms of link
    buffering read as pulse arrival. EXECUTED on a night whose index carries both sidecars: 'PAT fused' must
    receive every input 'PAT' does."""
    import json
    import shutil
    import subprocess

    import pytest

    import nights_index as ni

    node = shutil.which("node")
    if not node:  # pragma: no cover - ubuntu-latest always has node; a dev box might not
        pytest.skip("node is not installed")
    d = _night(tmp_path)  # H10 ECG + ACC, Verity PPG
    (d / "Polar_VeritySense_0C301E3F_20260919220000_ACC.txt").write_text(ROWS)
    (d / "Wellue_O2Ring-S_77F1_20260919220000_PPG.txt").write_text(ROWS)
    for dev in ("Polar_H10_02849638", "Polar_VeritySense_0C301E3F"):
        (d / f"{dev}_20260919220000_PMDARRIVAL.csv").write_text(ROWS)
    row = ni.night_entry(str(tmp_path), str(d))
    assert len(row["arrival"]) == 2, row.get("arrival")  # anti-vacuity: the index must carry both sidecars

    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    html = open(os.path.join(here, "monitor.html"), encoding="utf-8").read()
    prog = (
        _night_files_src(html) + "\nconst n = " + json.dumps(row) + ";\n"
        "console.log(JSON.stringify({ fused: nightFilesFor(n, 'PAT fused'), pat: nightFilesFor(n, 'PAT') }));"
    )
    r = subprocess.run([node, "-e", prog], capture_output=True, text=True, timeout=30)
    assert r.returncode == 0, r.stderr
    got = json.loads(r.stdout.strip())
    fused = got["fused"]
    for want in ("PMDARRIVAL.csv", "_ACC.txt"):
        assert sum(f.endswith(want) for f in fused) == 2, (want, fused)
    assert sorted(fused) == sorted(got["pat"]), ("'PAT fused' and 'PAT' disagree about one night's inputs", got)
    assert any("O2Ring" in f and f.endswith("_PPG.txt") for f in fused), fused  # the ring's raw pleth still rides


def test_no_value_shape_reaching_nightfiles_yields_a_non_array_or_a_throw(tmp_path):
    """THE TRAP IS A TRUTHY VALUE OF THE WRONG SHAPE, NOT AN ABSENT ONE. Every lookup used to be
    `n.X ? n.X.files : []`, which guards absence and admits anything truthy: a DERIVED entry is a BOOLEAN,
    so `true.files` is `undefined` — `[...undefined]` THROWS inside a branch and `undefined` escapes the
    fallback as a non-array, which is how the 'PAT fused' pill came to do nothing at all (#3173).
    So the property is the CLASS, not the instance: no value of any shape may yield a non-array or a throw,
    and the refusal must name the node and the shape found rather than the generic "nothing to load"."""
    import json
    import shutil
    import subprocess

    import pytest

    node = shutil.which("node")
    if not node:  # pragma: no cover - ubuntu-latest always has node; a dev box might not
        pytest.skip("node is not installed")

    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    html = open(os.path.join(here, "monitor.html"), encoding="utf-8").read()
    src = _night_files_src(html)
    derived = _monitor_derived_keys(html)

    # Every shape a wrong index entry can take, against a NODE key and against a DERIVED key.
    shapes = {
        "boolean-true": True,
        "boolean-false": False,
        "string": "OxyDex",
        "number": 3,
        "object-without-files": {"pending": False, "coverage": 0.0},
        "files-not-an-array": {"files": "a.txt"},
        "files-of-non-strings": {"files": [1, 2, None]},
        "null": None,
        "array": ["a.txt"],
    }
    prog = (
        "const NIGHT_DERIVED = " + json.dumps(derived + ["Fabricated Tool"]) + ";\n" + src + "\n"
        "const SHAPES = " + json.dumps(shapes) + ";\n"
        "const out = {};\n"
        "for (const [name, v] of Object.entries(SHAPES)) {\n"
        "  for (const key of ['OxyDex', 'Fabricated Tool']) {\n"
        "    const n = { night: '2026-09-19', arrival: [] }; n[key] = v;\n"
        "    const tag = name + '|' + key;\n"
        "    try { const r = nightFiles(n, key); out[tag] = { isArr: Array.isArray(r.files), n: Array.isArray(r.files) ? r.files.length : null, reason: r.reason };\n"
        "           out[tag].forAlsoArray = Array.isArray(nightFilesFor(n, key)); }\n"
        "    catch (e) { out[tag] = { threw: e.constructor.name + ': ' + e.message }; }\n"
        "  }\n}\n"
        "console.log(JSON.stringify(out));"
    )
    r = subprocess.run([node, "-e", prog], capture_output=True, text=True, timeout=30)
    assert r.returncode == 0, r.stderr
    got = json.loads(r.stdout.strip())
    assert len(got) == len(shapes) * 2, got  # anti-vacuity: every shape x both keys was actually exercised
    for tag, res in got.items():
        assert "threw" not in res, (tag, res)
        assert res["isArr"] is True, (tag, res)
        assert res["forAlsoArray"] is True, (tag, res, "nightFilesFor must stay array-valued")
    # A WRONG SHAPE IS NAMED. The three Kestrel asked for, plus the two that are wrong one level in.
    for name in ("boolean-true", "string", "object-without-files", "files-not-an-array", "files-of-non-strings"):
        for key in ("OxyDex", "Fabricated Tool"):
            res = got[name + "|" + key]
            assert res["reason"], (name, key, "a wrong-shaped entry produced no reason")
            assert key in res["reason"], (name, key, res["reason"])
    # …and an ABSENT entry is not accused of having a wrong shape (§∅: a named reason, never a borrowed one)
    assert "has no OxyDex" in got["null|OxyDex"]["reason"], got["null|OxyDex"]
    # A derived tool that fell through names the MISSING BRANCH, which is the actual defect there
    assert "branch" in got["boolean-true|Fabricated Tool"]["reason"], got["boolean-true|Fabricated Tool"]
    # A derived key that HAS a branch never reads `n[key]` at all, so a bad shape there is irrelevant and
    # the honest reason is NONE — openNight's "nothing to load" is correct for a night with no inputs.
    assert got["boolean-true|OxyDex"]["reason"], got["boolean-true|OxyDex"]
    # `files-of-non-strings` is admitted as a LIST and filtered to empty rather than handing openNight a
    # number to fetch
    assert got["files-of-non-strings|OxyDex"]["n"] == 0, got["files-of-non-strings|OxyDex"]


def test_the_shape_guard_changed_no_answer_for_a_well_formed_night(tmp_path):
    """CONTROL, as an EQUIVALENCE rather than a re-assertion: `origin/main`'s `nightFilesFor` and this
    one must return the SAME list for every NODES column and every derived tool on a real night. The
    guard is meant to change what happens to WRONG shapes and nothing else, and the cheapest way to say
    that is to run both versions side by side."""
    import json
    import shutil
    import subprocess

    import pytest

    import nights_index as ni

    node = shutil.which("node")
    if not node:  # pragma: no cover - ubuntu-latest always has node; a dev box might not
        pytest.skip("node is not installed")
    git = shutil.which("git")
    if not git:  # pragma: no cover
        pytest.skip("git is not installed")

    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    root = os.path.dirname(here)
    old = subprocess.run(
        [git, "-C", root, "show", "origin/main:capture-host/monitor.html"], capture_output=True, text=True, timeout=30
    )
    if old.returncode != 0:  # pragma: no cover - a shallow clone or a detached mirror
        pytest.skip("origin/main:capture-host/monitor.html is not fetchable here")

    html = open(os.path.join(here, "monitor.html"), encoding="utf-8").read()
    # A tool that this change adds has no earlier answer to hold it against, so only the shared tools compare.
    before = _monitor_derived_keys(old.stdout)
    derived = [k for k in _monitor_derived_keys(html) if k in before]
    assert derived, (before, "no derived tool is in both versions, so nothing would compare")

    d = _night(tmp_path)
    (d / "Polar_H10_02849638_20260919220000_HR.txt").write_text(ROWS)
    (d / "Wellue_O2Ring-S_77F1_20260919220000_PPG.txt").write_text(ROWS)
    (d / "Wellue_O2Ring-S_77F1_20260919220000_SPO2.csv").write_text(
        "Time,SpO2,PR\n22:00:00 19/09/2026,97,58\n23:00:00 19/09/2026,96,57\n"
    )
    row = ni.night_entry(str(tmp_path), str(d))
    keys = [c for c in ni.NODES] + list(derived)

    def run(src, tag):
        prog = (
            "const NIGHT_DERIVED = " + json.dumps(derived) + ";\n" + src + "\n"
            "const n = " + json.dumps(row) + ";\nconst out = {};\n"
            "for (const k of "
            + json.dumps(keys)
            + ") { try { out[k] = nightFilesFor(n, k); } catch (e) { out[k] = 'THREW:' + e.message; } }\n"
            "console.log(JSON.stringify(out));"
        )
        r = subprocess.run([node, "-e", prog], capture_output=True, text=True, timeout=30)
        assert r.returncode == 0, (tag, r.stderr)
        return json.loads(r.stdout.strip())

    new_out = run(_night_files_src(html), "new")
    old_out = run(_night_files_src(old.stdout, projected=False), "origin/main")
    assert set(new_out) == set(keys) and len(keys) >= 8, (sorted(new_out), keys)  # anti-vacuity
    assert any(v for v in new_out.values()), "every column came back empty — the night fixture resolved nothing"
    # A handoff this branch changes ON PURPOSE is named here with its reason, and held to a SUPERSET of origin/main's
    # answer — nothing it used to hand over may be dropped. Every other key stays an exact equality. Once the change is
    # on origin/main the two sides agree and the entry is inert; it is not a standing exemption from the control.
    changed_on_purpose = {
        "PAT fused": "gets the two Polar devices' ACC + arrival sidecars, as 'PAT' does (owner-ordered audit, 2026-09-28)",
        "Breathing rate": "gets the ECG and the Verity pulse with their validity files, for the two new legs of the page",
    }
    for k in keys:
        if k in changed_on_purpose and new_out[k] != old_out[k]:
            assert isinstance(old_out[k], list) and set(old_out[k]) < set(new_out[k]), (
                k,
                changed_on_purpose[k],
                new_out[k],
                old_out[k],
            )
            continue
        assert new_out[k] == old_out[k], (k, new_out[k], old_out[k])


def test_the_nights_view_is_the_owner_approved_design():
    """The owner approved the Nights view as mocked (2026-10-11: "it's basically done … wire it up"). What
    made it the design is pinned here so a later edit has to change this test on purpose:
    two tabs; an overview strip whose FIRST row is the box's solid-night verdict; one column per device,
    Muse and CGM included; the Verity cell opening PPGDex (whose list carries the O2Ring PPG too); status
    as hue AND glyph; and a verdict that could not be read never shown as a verdict."""
    import re

    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    html = open(os.path.join(here, "monitor.html"), encoding="utf-8").read()
    assert 'data-ntab="dev"' in html and 'data-ntab="fus"' in html and 'id="nightsOverview"' in html
    devices = until_anchor(
        split_segment(html, "const NIGHT_DEVICES = [", 1, where="monitor.html"),
        "];",
        where="monitor.html (the end of the NIGHT_DEVICES literal)",
    )
    names = re.findall(r"name:'([^']+)'", devices)
    assert names == ["H10", "Verity", "O2Ring", "AirSense", "Muse", "CGM"], names
    verity = until_anchor(
        split_segment(devices, "name:'Verity'", 1, where="the NIGHT_DEVICES literal"),
        "\n",
        where="the NIGHT_DEVICES literal (the end of the Verity row)",
    )
    assert "name:'Verity'" in devices and "node:'PPGDex'" in verity
    # the solid row leads the strip, read from the night's own folder
    render = until_anchor(
        split_segment(html, "function renderNights(){", 1, where="monitor.html"),
        "\n}\n",
        where="monitor.html (the end of renderNights)",
    )
    assert render.index("Solid night") < render.index("for(const c of cols)")
    assert "'/SOLID-VERDICT.json'" in html
    # every status class has a glyph, and no two classes share one: hue is never the only signal
    glyph_table = until_anchor(
        split_segment(html, "const NIGHT_GLYPH = {", 1, where="monitor.html"),
        "};",
        where="monitor.html (the end of the NIGHT_GLYPH literal)",
    )
    glyphs = dict(re.findall(r"(\w+):'([^']+)'", glyph_table))
    assert (
        set(glyphs) == {"ok", "part", "low", "rec", "unk", "none", "probe", "unworn"} and len(set(glyphs.values())) == 8
    ), glyphs
    # a 404 is "not judged"; a folder this page cannot reach is "unavailable here" — never collapsed
    assert "r.status===404" in html and "'unavailable here'" in html and "'not judged'" in html
    # the CPAP's EDF carries no coverage: it reads RECORDED, never a coverage it was not measured to have
    assert "v.coverage==null) return v.hours || v.break_s>0 ? 'rec' : 'unk'" in html


def test_a_night_row_LISTS_EACH_RECORDING_with_its_own_start_and_end():
    """Owner ruling 2026-11-01: one row per night, each recording listed inside it with its own start and
    end. A recording the sleep band keeps out of the cells says so, and a date-keyed night prints nothing."""
    import json
    import shutil
    import subprocess

    import pytest

    node = shutil.which("node")
    if not node:  # pragma: no cover - ubuntu-latest always has node; a dev box might not
        pytest.skip("node is not installed")
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    html = open(os.path.join(here, "monitor.html"), encoding="utf-8").read()
    fn = _extract_fn(html, "nSessions", "\nfunction nRingPpgCell")
    rows = [
        {
            "night": "2026-10-09",
            "sessions": [
                {"start": "2026-10-09 21:25", "end": "2026-10-10 06:45", "daytime": False},
                {"start": "2026-10-10 09:18", "end": "2026-10-10 10:15", "daytime": False},
            ],
        },
        {
            "night": "2026-10-10",
            "sessions": [{"start": "2026-10-10 13:00", "end": "2026-10-10 13:30", "daytime": True}],
        },
        {"night": "2026-10-11"},
        {"night": "2026-10-12", "sessions": [{"start": "2026-10-12 22:00", "end": None, "daytime": False}]},
    ]
    prog = fn + "\nconst rows = " + json.dumps(rows) + ";\nconsole.log(JSON.stringify(rows.map(nSessions)));"
    r = subprocess.run([node, "-e", prog], capture_output=True, text=True, timeout=30)
    assert r.returncode == 0, r.stderr
    assert json.loads(r.stdout.strip()) == [
        " · 21:25–06:45, 09:18–10:15",
        " · 13:00–13:30 daytime",
        "",
        " · 22:00–?",
    ], r.stdout
    assert "bandN" not in html, "the per-band row count left with the second row"


def test_ONE_ROW_PER_NIGHT_gets_distinct_keys_and_lists_its_recordings(tmp_path):
    """⏪ THE OWNER'S 2026-11-01 RULING: ONE ROW PER NIGHT, its recordings listed inside it. The history
    below is why the key carries the start at all. A date-keyed night has none, and the key survives a
    future second row per band. Measured on the
    owner's screenshot night: the 10-09 ring at 21:25 with the after-midnight Polar sessions and a 09:18
    ring session both key to `2026-10-09`, so `/api/nights` returns two rows with
    `night: "2026-10-09"`. The page emitted two `id="nrow-2026-10-09"` and two identical `data-night`,
    and `openNight` resolved both with `NIGHTS.find(x=>x.night===night)` — the FIRST row of the band. A
    click on the 09:18 row opened the night's files and named them in the toast. The server has published
    the second half of the identity since #3385; only the page dropped it.

    ⏪ THE 13:00 SITTING USED TO BE A THIRD ROW IN THIS BAND. The owner's noon-to-noon ruling
    (2026-10-13) keys it to its own day, so the collision this test exists for is now two rows rather
    than three. Two is enough to collide, and the third row stays in the fixture: a key that mixed the
    two bands up would red here.

    EXECUTED, not scanned, and then scanned for the population: running `nRowKey` proves the three keys
    differ, while the scan proves no keyed site was left behind — a presence test for `nRowKey` would go
    green with one call site converted and five still keyed by the band."""
    import json
    import re
    import shutil
    import subprocess
    import time as _t

    import pytest

    import nights_index as ni

    node = shutil.which("node")
    if not node:  # pragma: no cover - ubuntu-latest always has node; a dev box might not
        pytest.skip("node is not installed")

    def put(day, name, body, end):
        """`end` ON BOTH RAILS. The span end is MEASURED from the last stamped row since the frame defect
        was removed, so a header-only CSV whose end was stated as an mtime alone stated it to nobody: each
        session reached only its own start and this band came back as three rows."""
        import datetime as _d

        d = tmp_path / "captures" / day
        d.mkdir(parents=True, exist_ok=True)
        iso = _d.datetime.strptime(end, "%Y%m%d%H%M%S").strftime("%Y-%m-%dT%H:%M:%S.000")
        body = body if body.endswith("\n") else body + "\n"
        (d / name).write_text(body + f"{iso};0\n")
        ep = _t.mktime(_t.strptime(end, "%Y%m%d%H%M%S"))
        os.utime(d / name, (ep, ep))

    put("2026-10-09", "Wellue_O2Ring-S_S8AW_20261009212500_SPO2.csv", "Time,SpO2,PR\n", "20261010031300")
    put("2026-10-10", "Polar_VeritySense_A1B2_20261010014700_PPG.txt", ROWS, "20261010074700")
    put("2026-10-10", "Polar_H10_0284_20261010015000_ECG.txt", ROWS, "20261010075000")
    put("2026-10-10", "Wellue_O2Ring-S_S8AW_20261010091800_SPO2.csv", "Time,SpO2,PR\n", "20261010094800")
    put("2026-10-10", "Polar_H10_0284_20261010130000_ECG.txt", ROWS, "20261010133000")
    rows = ni.index_nights(str(tmp_path), budget_s=None)
    assert sorted(r["night"] for r in rows) == ["2026-10-09", "2026-10-10"], (
        "the 10-09 key band is ONE row and the 13:00 sitting keys to its own day: " + str([r["night"] for r in rows])
    )

    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    html = open(os.path.join(here, "monitor.html"), encoding="utf-8").read()
    fn = _extract_fn(html, "nRowKey", "\nfunction nDevCell")
    prog = fn + "\nconst rows = " + json.dumps(rows) + ";\nconsole.log(JSON.stringify(rows.map(nRowKey)));"
    r = subprocess.run([node, "-e", prog], capture_output=True, text=True, timeout=30)
    assert r.returncode == 0, r.stderr
    keys = json.loads(r.stdout.strip())
    assert len(set(keys)) == 2, f"two rows, two keys: {keys}"
    assert sorted(k.split("@")[1] for k in keys) == ["13:00", "21:25"], keys
    assert sorted(k.split("@")[0] for k in keys) == ["2026-10-09", "2026-10-10"], keys

    # A ROW WITH NO RECORDING START (the CPAP trees carry no session stamp) keys by the band alone —
    # unique, because `_recordings` never emits a date-keyed row for a band that has recordings.
    r2 = subprocess.run(
        [node, "-e", fn + '\nconsole.log(nRowKey({night:"2026-10-09"}));'],
        capture_output=True,
        text=True,
        timeout=30,
    )
    assert r2.returncode == 0 and r2.stdout.strip() == "2026-10-09", (r2.stdout, r2.stderr)

    # THE POPULATION: every site that identifies a ROW carries the key, not the band.
    for attr in ("data-night", "data-go", "data-drawer"):
        # NON-GREEDY TO THE CLOSING `)}`: `[^)]*` stops inside `nRowKey(n)` and captured `nRowKey(n`,
        # so the assertion failed on its own regex rather than on the page.
        sites = re.findall(attr + r'="\$\{esc\((.*?)\)\}', html)
        assert sites, f"{attr} is gone from monitor.html — this assertion would read nothing"
        assert all(s in ("nRowKey(n)", "k") for s in sites), (attr, sites)
    # THREE sites since Tern batch 18 N-1: the row, its drawer, and the row an unindexed night gets
    # instead of the pair (that one has no drawer — there is no file list to open).
    assert re.findall(r'id="n(?:row|dr)-\$\{esc\(([^)]*)\)', html) == ["k", "k", "k"], "every row id keys by the pair"
    assert "NIGHTS.find(x=>nRowKey(x)===key)" in html, "openNight resolved the band's FIRST row"


def test_a_DAYTIME_row_wears_no_verdict_and_says_why():
    """∅ `SOLID-VERDICT.json` is the BAND's. A 13:00 sitting gets a row under its own day (the owner's
    noon-to-noon key, 2026-10-13) whose every cell is `None`, because the SLEEP band admits nothing from
    the afternoon. Painting a night's PASS on it would be a borrowed reason and showing it bare would
    publish our grouping as the capture's absence. The row says which it is, and the gap's own hours are
    in the text a reader sees."""
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    html = open(os.path.join(here, "monitor.html"), encoding="utf-8").read()
    cell = _extract_fn(html, "nSolidCell", "\nfunction nSolidBlock")
    assert cell.index("if(n.daytime)") < cell.index("nSolidCls(n.night)"), (
        "the daytime branch must come BEFORE the band's verdict is read, or the row wears it"
    )
    assert "daytime, not judged" in cell and "[10:00, 18:00)" in cell
    block = _extract_fn(html, "nSolidBlock", "\n// The drawer")
    assert "n.daytime" in block and "[10:00, 18:00)" in block, "the drawer says it too, not just the cell"
    assert "' · daytime, outside the band'" in html, "and the row header names it"


def test_a_night_WITHOUT_THE_VERITY_still_opens_the_rings_PPG():
    """The Verity cell is the only door into PPGDex, and the ring's `_PPG.txt` is filed under PPGDex. On
    2026-10-29 the Sense stayed off all night, so the cell read "not recorded" and hid the pleth the ring
    did record. EXECUTED: the shipped `nDevCell` runs on three synthetic nights."""
    import json
    import shutil
    import subprocess

    import pytest

    node = shutil.which("node")
    if not node:  # pragma: no cover - ubuntu-latest always has node; a dev box might not
        pytest.skip("node is not installed")
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    html = open(os.path.join(here, "monitor.html"), encoding="utf-8").read()
    src = "\n".join(
        [
            "const esc = s => String(s);",
            "const NIGHT_GLYPH = {ok:'✓', part:'◐', low:'✕', rec:'●', unk:'?', none:'–', probe:'◔'};",
            "const NIGHT_WHY_NOT = {};",
            "const nHrs = h => String(h);",
            "const nSpan = n => 8;",
            _extract_fn(html, "nDevFiles", "\nfunction nHas"),
            _extract_fn(html, "nHas", "\n/* The device's state"),
            _extract_fn(html, "nIsErr", "\nfunction nCls"),
            _extract_fn(html, "nCls", "\nfunction nLost"),
            _extract_fn(html, "nLost", "\n/* ── ROW IDENTITY"),
            _extract_fn(html, "nRowKey", "\n/* ── THE RING'S PPG"),
            _extract_fn(html, "nRingPpgCell", "\nfunction nDevCell"),
            _extract_fn(html, "nDevCell", "\nfunction nFusCell"),
            "const NIGHT_COLS = ['PPGDex','OxyDex'];",
            "const verity = {k:'verity', name:'Verity', node:'PPGDex', match:/Polar_VeritySense_/};",
            "const NIGHT_DEVICES = [verity];",
        ]
    )
    ring = "2026-10-29/Wellue_O2Ring-S_SN01_20261029213810_PPG.txt"
    sense = "2026-10-29/Polar_VeritySense_SN02_20261029213900_PPG.txt"
    nights = {
        "ring_only": {"night": "2026-10-29", "PPGDex": {"files": [ring], "loadable": True, "hours": 6.6}},
        "ring_not_loadable": {"night": "2026-10-29", "PPGDex": {"files": [ring], "loadable": False}},
        "nothing": {"night": "2026-10-29", "OxyDex": {"files": [], "loadable": True}},
        "both": {
            "night": "2026-10-29",
            "PPGDex": {"files": [ring, sense], "loadable": True, "hours": 6.5, "coverage": 1},
        },
    }
    prog = (
        src
        + "\nconst N = "
        + json.dumps(nights)
        + ";\nconsole.log(JSON.stringify(Object.fromEntries(Object.entries(N).map(([k,n])=>[k, nDevCell(n, verity)]))));"
    )
    r = subprocess.run([node, "-e", prog], capture_output=True, text=True, timeout=30)
    assert r.returncode == 0, r.stderr
    out = json.loads(r.stdout.strip())
    assert 'data-node="PPGDex"' in out["ring_only"] and "O2Ring PPG" in out["ring_only"], out["ring_only"]
    assert "<button" in out["ring_only"], "the ring's PPG is a click, not a label"
    assert "the Verity recorded nothing" in out["ring_only"], "the cell still says the Verity is absent"
    assert "6.6" not in out["ring_only"], "no hours borrowed from the PPGDex record onto the Verity column"
    for k in ("ring_not_loadable", "nothing"):
        assert "<button" not in out[k] and "not recorded" in out[k], (k, out[k])
    assert "O2Ring PPG" not in out["both"] and 'data-node="PPGDex"' in out["both"], "a Verity night is unchanged"


def _open_night_run(html, rels, reason="", fail=()):
    """Run the shipped `openNight` in node with a stubbed window, fetch and analyzer page; return the toasts.

    `fail` names the relative paths whose fetch answers 404, so a PARTIAL hand-over can be measured and
    not only a total one (Tern batch 18, H-1 and H-3)."""
    import json
    import shutil
    import subprocess

    import pytest

    node = shutil.which("node")
    if not node:  # pragma: no cover - ubuntu-latest always has node; a dev box might not
        pytest.skip("node is not installed")
    start = html.index("async function openNight(")
    end = html.index("\nfunction nightsClick(")
    src = html[start:end]
    assert "btn.click()" in src, "openNight extracted no success arm — the run would test nothing"
    prog = (
        "const TOASTS = []; let CLICKED = 0;\n"
        "const nToast = (m, bad) => TOASTS.push({ m, bad: !!bad });\n"
        "const NIGHTS = [{ night: '2026-09-19', key: 'K' }];\n"
        "const nRowKey = (x) => x.key;\n"
        "const pickRecording = () => ({ ambiguous: false, rec: null, others: [] });\n"
        "const nightFiles = () => ({ files: " + json.dumps(rels) + ", reason: " + json.dumps(reason) + " });\n"
        "const nBase = (r) => r.split('/').pop();\n"
        "const nMB = (b) => b + ' B';\n"
        "const NIGHT_APP = { hat: 'hat.html' }, NIGHT_INPUT = { hat: '#fileInput' }, NIGHT_RUN = { hat: '#procBtn' };\n"
        "const NIGHT_RUN_WAIT = {}, NIGHT_RUN_LATE = {};\n"
        "const FAIL = " + json.dumps(list(fail)) + ";\n"
        "globalThis.fetch = async (u) => FAIL.some((f) => u.indexOf(f) >= 0)\n"
        "  ? ({ ok: false, status: 404 })\n"
        "  : ({ ok: true, blob: async () => new Blob(['x']) });\n"
        "const input = { files: null, dispatchEvent() {} };\n"
        "const btn = { disabled: false, click() { CLICKED++; } };\n"
        "const doc = { readyState: 'complete', querySelector: (s) => (s === '#procBtn' ? btn : input) };\n"
        "class DT { constructor() { const a = []; this.files = a; this.items = { add: (f) => a.push(f) }; } }\n"
        "const w = { document: doc, DataTransfer: DT, Event: class { constructor(t) { this.type = t; } } };\n"
        "const window = { open: () => w };\n"
        + src
        + "\nopenNight('K', 'hat').then(() => console.log(JSON.stringify({ TOASTS, CLICKED })),"
        " (e) => console.log(JSON.stringify({ TOASTS, CLICKED, threw: String(e) })));\n"
    )
    r = subprocess.run([node, "-e", prog], capture_output=True, text=True, timeout=60)
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout.strip())


def test_a_night_click_reaches_the_run_press():
    """THE CLICK NEVER PRESSED RUN (2026-11-03). #3473 renamed `openNight`'s parameter `night` to `key` and
    left two `night` reads behind. The success arm threw "night is not defined" after the files reached the
    page and before the Run press, so every analyzer open stopped one step short. Executed end to end."""
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    html = open(os.path.join(here, "monitor.html"), encoding="utf-8").read()
    got = _open_night_run(html, ["2026-09-19/a_ECG.txt", "2026-09-19/b_PPG.txt"])
    assert "threw" not in got, got
    assert got["CLICKED"] == 1, got  # the monitor pressed Run for the user
    last = got["TOASTS"][-1]
    assert "Process pressed" in last["m"] and "2026-09-19" in last["m"] and not last["bad"], got


def test_a_night_with_nothing_to_load_says_so():
    """The empty arm read the same stale `night`, so a night with no inputs threw instead of toasting."""
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    html = open(os.path.join(here, "monitor.html"), encoding="utf-8").read()
    got = _open_night_run(html, [])
    assert "threw" not in got, got
    assert got["CLICKED"] == 0, got
    assert got["TOASTS"] == [{"m": "nothing to load for hat on 2026-09-19", "bad": True}], got


def test_a_cell_with_no_worn_second_reads_not_worn_instead_of_loss():
    """MEASURED on the capture box 2026-11-07: an unworn Verity on a desk read "25 frag · 92 % lost".
    `nUnworn` is run on the shipped source; `nCls` must ask it before it grades coverage."""
    import json
    import shutil
    import subprocess

    import pytest

    node = shutil.which("node")
    if not node:  # pragma: no cover - ubuntu-latest always has node; a dev box might not
        pytest.skip("node is not installed")
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    html = open(os.path.join(here, "monitor.html"), encoding="utf-8").read()
    fn = _extract_fn(html, "nUnworn", "\nfunction nLost")
    cases = [
        {"wear": None},
        {"wear": {"worn_s": 0, "worn_held_s": 0, "unworn_held_s": 0, "unworn_s": 600, "unknown_s": 0}},
        {"wear": {"worn_s": 5, "worn_held_s": 0, "unworn_held_s": 0, "unworn_s": 600, "unknown_s": 0}},
        {"wear": {"worn_s": 0, "worn_held_s": 0, "unworn_held_s": 0, "unworn_s": 0, "unknown_s": 600}},
    ]
    prog = fn + "\nconsole.log(JSON.stringify(" + json.dumps(cases) + ".map(nUnworn)));"
    r = subprocess.run([node, "-e", prog], capture_output=True, text=True, timeout=30)
    assert r.returncode == 0, r.stderr
    assert json.loads(r.stdout) == [False, True, False, False], "only a stream with no worn second and a not-worn one"
    cls = _extract_fn(html, "nCls", "\nfunction nUnworn")
    assert cls.index("if(nUnworn(v)) return \x27unworn\x27;") < cls.index("v.coverage>=0.95"), "asked before the grade"
    assert "unworn:" in html.split("const NIGHT_GLYPH = ", 1)[1].split(";", 1)[0], "the cell has a glyph"


def test_a_cell_whose_wear_is_mostly_unknown_keeps_its_loss_grade():
    """Hunt X2-2, 2026-11-08: an 8 h span with worn 0, not worn 600 s and unknown 28 200 s read "not worn".
    Unknown time is lost time, not desk time, so the not-worn reading needs unknown at or under 5 %."""
    import json
    import shutil
    import subprocess

    import pytest

    node = shutil.which("node")
    if not node:  # pragma: no cover - ubuntu-latest always has node; a dev box might not
        pytest.skip("node is not installed")
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    html = open(os.path.join(here, "monitor.html"), encoding="utf-8").read()
    fn = _extract_fn(html, "nUnworn", "\nfunction nLost")
    cases = [
        {"wear": {"worn_s": 0, "worn_held_s": 0, "unworn_held_s": 0, "unworn_s": 600, "unknown_s": 28200}},
        {"wear": {"worn_s": 0, "worn_held_s": 0, "unworn_held_s": 0, "unworn_s": 950, "unknown_s": 50}},
        {"wear": {"worn_s": 0, "worn_held_s": 0, "unworn_held_s": 0, "unworn_s": 949, "unknown_s": 51}},
        {"wear": {"worn_s": 0, "worn_held_s": 0, "unworn_held_s": 0, "unworn_s": 600, "unknown_s": None}},
        {"wear": {"worn_s": 0, "worn_held_s": 0, "unworn_held_s": 0, "unworn_s": 600}},
        {"wear": {"worn_s": 0, "worn_held_s": 0, "unworn_held_s": 30, "unworn_s": 950, "unknown_s": 20}},
        {"wear": {"worn_s": 0, "worn_held_s": 0, "unworn_held_s": 31, "unworn_s": 949, "unknown_s": 20}},
        {"wear": {"worn_s": 0, "worn_held_s": 1, "unworn_held_s": 0, "unworn_s": 950, "unknown_s": 0}},
        {"wear": {"worn_s": 0, "worn_held_s": 0, "unworn_held_s": None, "unworn_s": 950, "unknown_s": 0}},
        {"wear": dict.fromkeys(("worn_s", "unworn_s", "worn_held_s", "unworn_held_s", "unknown_s"))},
    ]
    prog = fn + "\nconsole.log(JSON.stringify(" + json.dumps(cases) + ".map(nUnworn)));"
    r = subprocess.run([node, "-e", prog], capture_output=True, text=True, timeout=30)
    assert r.returncode == 0, r.stderr
    assert json.loads(r.stdout) == [False, True, False, False, False, True, False, False, False, False], (
        "mostly unknown, exactly 5 %, just over 5 %, unknown null, unknown absent, then the inferred time: "
        "5 % with the unknown, over 5 % with it, one inferred worn second, not-worn inferred null, a clock seam"
    )


def _node_or_skip():
    """The node binary, or a skip — the idiom every JS-executing test in this file uses."""
    import shutil

    import pytest

    node = shutil.which("node")
    if not node:  # pragma: no cover - ubuntu-latest always has node; a dev box might not
        pytest.skip("node is not installed")
    return node


_NDEV = (
    "const NIGHT_DEVICES = ["
    "{k:'h10', name:'H10', node:'ECGDex', match:/Polar_H10_/},"
    "{k:'verity', name:'Verity', node:'PPGDex', match:/Polar_VeritySense_/},"
    "{k:'ring', name:'O2Ring', node:'OxyDex', match:/Wellue_O2Ring/}];"
)


def test_a_per_device_chip_opens_its_own_devices_files_only():
    """KESTREL'S VIGIL AUDIT OF NIGHT 2026-11-04: the drawer's PPGDex chip under the Verity opened PPGDex
    with the ring's `_PPG.txt` beside the Verity's. A chip is per (device, analyzer) and its label names
    that one device's suffixes, so its hand-over carries that one device's files.

    Three loadable nodes glob more than one device — PPGDex, PulseDex and MotionDex — so three chips could
    promise one device and open another. Run on the shipped `nightFiles`.

    The device CELL is the other promise and keeps the whole node list, so the UNSCOPED call is the control
    here and must answer exactly as before. The next-morning fragment is the control for the night's own
    boundary: 04:49 bands to the previous evening under the owner's noon-to-noon ruling, so it stays."""
    import json
    import subprocess

    node = _node_or_skip()
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    html = open(os.path.join(here, "monitor.html"), encoding="utf-8").read()
    src = _extract_fn(html, "nodeFileList", "\nasync function openNight")
    assert "x.k === dev" in src, "nightFiles resolves no device key — this test would read nothing"
    d = "2026-11-04/"
    v_ppg = d + "Polar_VeritySense_SN02_20261104220000_PPG.txt"
    v_ppi = d + "Polar_VeritySense_SN02_20261104220000_PPI.txt"
    v_frag = d + "Polar_VeritySense_SN02_20261105044900_PPG.txt"
    r_ppg = d + "Wellue_O2Ring-S_SN01_20261104213810_PPG.txt"
    r_p2w = d + "Wellue_O2Ring-S_SN01_20261104213810_PPG2W.txt"
    muse = d + "Muse_S-Athena_TEST0001_20261104220000_RAW.txt"
    night = {
        "night": "2026-11-04",
        "PPGDex": {"files": [v_ppg, v_ppi, v_frag, r_ppg, r_p2w, muse], "loadable": True},
    }
    cases = [["verity"], ["ring"], ["h10"], ["nosuch"], [None]]
    prog = (
        "const NIGHT_DERIVED = ['3 corner hat','PAT','PAT fused'];\n"
        + _NDEV
        + "\n"
        + src
        + "\nconst n = "
        + json.dumps(night)
        + ";\nconsole.log(JSON.stringify("
        + json.dumps(cases)
        + ".map(([dev]) => nightFiles(n, 'PPGDex', null, dev || undefined)).concat(nightFiles(n, '3 corner hat'))));"
    )
    r = subprocess.run([node, "-e", prog], capture_output=True, text=True, timeout=30)
    assert r.returncode == 0, r.stderr
    verity, ring, h10, nosuch, cell, hat = json.loads(r.stdout)
    assert verity["files"] == [v_ppg, v_ppi, v_frag], verity
    assert verity["reason"] is None, verity
    assert ring["files"] == [r_ppg, r_p2w], ring
    assert h10["files"] == [] and "H10" in h10["reason"], h10
    assert nosuch["files"] == [] and "nosuch" in nosuch["reason"], nosuch
    # CONTROL: the cell's node-wide click is untouched, and it is the only reading that spans devices
    assert cell["files"] == [v_ppg, v_ppi, v_frag, r_ppg, r_p2w, muse], cell
    # THE HEADBAND NOW REACHES THE HAT (owner, 2026-11-28: "I don't see 4 corner hat surfaced").
    # This leg pinned the opposite until today, and the pin was correct for the code: the arm stripped
    # `Muse_` and `sensor-trio-night.js` read `no-muse-file` on every night of the archive. The page has
    # classified the frame file as the forehead corner since #5867, so the hat's corner count is now the
    # night's and not the arm's. The device chips above are the control: their scoping is untouched.
    assert hat["files"] == [v_ppg, v_ppi, v_frag, r_ppg, r_p2w, muse], hat
    assert "f.dataset.dev" in html, "the click drops the device the chip carried"


def test_every_drawer_chip_carries_the_device_it_sits_under():
    """The scope above is reachable only if the rendered chip HANDS OVER its device, so render the drawer
    on the shipped `nDrawer` and read the markup. A chip that is not a click carries no device, because it
    opens nothing. Both halves are asserted per device block, so a chip leaking into the wrong block reds."""
    import json
    import re
    import subprocess

    node = _node_or_skip()
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    html = open(os.path.join(here, "monitor.html"), encoding="utf-8").read()
    d = "2026-11-04/"
    v_ppg = d + "Polar_VeritySense_SN02_20261104220000_PPG.txt"
    r_ppg = d + "Wellue_O2Ring-S_SN01_20261104213810_PPG.txt"
    r_csv = d + "Wellue_O2Ring-S_SN01_20261104213810_SPO2.csv"
    night = {
        "night": "2026-11-04",
        "PPGDex": {"files": [v_ppg, r_ppg], "loadable": True, "bytes": 10, "coverage": 1, "hours": 7},
        "OxyDex": {"files": [r_csv], "loadable": True, "bytes": 10, "coverage": 1, "hours": 7},
        "HRVDex": {"files": [v_ppg], "loadable": False, "bytes": 10},
    }
    src = "\n".join(
        [
            "const esc = s => String(s);",
            "const NIGHTS_TAB = 'dev', NIGHT_FUSED = [];",
            "const NIGHT_COLS = ['PPGDex','OxyDex','HRVDex','Integrator'];",
            "const NIGHT_WHY_NOT = {HRVDex:'reaches it through ECGDex'};",
            "const nSolidBlock = () => '';",
            "const nMB = b => b + ' B', nHrs = h => String(h), nLost = () => 'none lost';",
            "const nRowKey = n => n.night, nBase = f => f.split('/').pop();",
            _extract_fn(html, "nNone", "\nfunction nCls"),
            _extract_fn(html, "nDevFiles", "\nfunction nHas"),
            _extract_fn(html, "nHas", "\n/* The device's state"),
            _NDEV,
            _extract_fn(html, "nDur", "\nfunction nLost"),
            _extract_fn(html, "nDrawer", "\nfunction renderNights"),
        ]
    )
    prog = src + "\nconsole.log(JSON.stringify(nDrawer(" + json.dumps(night) + ")));"
    r = subprocess.run([node, "-e", prog], capture_output=True, text=True, timeout=30)
    assert r.returncode == 0, r.stderr
    out = json.loads(r.stdout)
    blocks = {}
    for name in ("H10", "Verity", "O2Ring"):
        m = re.search(r"<b>" + name + r"\b.*?(?=<div><b>|$)", out, re.S)
        assert m, (name, out)
        blocks[name] = m.group(0)
    assert "not recorded this night" in blocks["H10"], blocks["H10"]
    for name, key, nodes in (("Verity", "verity", {"PPGDex"}), ("O2Ring", "ring", {"PPGDex", "OxyDex"})):
        chips = re.findall(r'<button[^>]*class="nchip"[^>]*data-node="([^"]+)"[^>]*data-dev="([^"]+)"', blocks[name])
        assert {n for n, _ in chips} == nodes, (name, chips)
        assert {k for _, k in chips} == {key}, (name, chips, "a chip opened another device's files")
        assert len(re.findall(r"<button[^>]*class=\"nchip\"", blocks[name])) == len(chips), (
            name,
            "a chip has no device",
        )
    assert 'class="nchip static"' in blocks["Verity"], "the HRVDex chip is shown, not offered"
    assert re.search(r'class="nchip static"[^>]*data-dev', blocks["Verity"]) is None, "a label carries no device"


def test_a_coverage_figure_over_ONE_of_several_primary_files_says_which_on_BOTH_surfaces():
    """Tern N-4 / Kestrel #10940. `coverage` is the largest primary file's OWN first-to-last span, and
    the overview called it "how much of the night". A night of three sessions therefore read 100 % while
    two of its three files were never measured.

    `nights_index` now publishes `primaries`, and the two surfaces that print the coverage sub-line
    annotate it. EXECUTED on the shipped `nDevCell` and `nDrawer`: a source scan cannot tell a string
    that is built from one that reaches the markup a reader sees.

    One primary file carries NO annotation -- "1 of 1 files" would sit on every ordinary night and state
    nothing -- and an absent count carries none either, because it is an absence and not a 1."""
    import json
    import subprocess

    node = _node_or_skip()
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    html = open(os.path.join(here, "monitor.html"), encoding="utf-8").read()
    v_ppg = "2026-11-04/Polar_VeritySense_SN02_20261104220000_PPG.txt"

    def _rec(primaries):
        r = {
            "files": [v_ppg],
            "loadable": True,
            "bytes": 10,
            "hours": 7,
            "coverage": 1.0,
            "fragments": 1,
            "gaps_s": 0.0,
            "span_s": 3600.0,
        }
        if primaries is not None:
            r["primaries"] = primaries
        return r

    nights = {k: {"night": "2026-11-04", "PPGDex": _rec(n)} for k, n in (("three", 3), ("one", 1), ("absent", None))}
    # `nOneOf` rides the `nCls` extraction, which ends at `nLost`. Refuse if it moved out of that span:
    # the test would then run against an undefined name, or worse, a silently stubbed one.
    cls_block = _extract_fn(html, "nCls", "\nfunction nLost")
    assert "function nOneOf(" in cls_block, "nOneOf left the extracted span -- this test reads nothing"
    src = "\n".join(
        [
            "const esc = s => String(s);",
            "const NIGHT_GLYPH = {ok:'\u2713', part:'\u25d0', low:'\u2715', rec:'\u25cf', unk:'?', none:'\u2013', probe:'\u25d4'};",
            "const NIGHT_WHY_NOT = {}, NIGHTS_TAB = 'dev', NIGHT_FUSED = [];",
            "const NIGHT_COLS = ['PPGDex'];",
            "const nHrs = h => String(h), nSpan = n => 8, nMB = b => b + ' B';",
            "const nSolidBlock = () => '', nBase = f => f.split('/').pop();",
            _extract_fn(html, "nDevFiles", "\nfunction nHas"),
            _extract_fn(html, "nHas", "\n/* The device's state"),
            # `nDevCell` and `nCls` both call `nIsErr` (the unindexed-night guard), so it travels too.
            _extract_fn(html, "nIsErr", "\nfunction nCls"),
            cls_block,
            _extract_fn(html, "nLost", "\n/* \u2500\u2500 ROW IDENTITY"),
            _extract_fn(html, "nRowKey", "\n/* \u2500\u2500 THE RING'S PPG"),
            _extract_fn(html, "nRingPpgCell", "\nfunction nDevCell"),
            _extract_fn(html, "nDevCell", "\nfunction nFusCell"),
            _NDEV,
            _extract_fn(html, "nDrawer", "\nfunction renderNights"),
        ]
    )
    prog = (
        src
        + "\nconst N = "
        + json.dumps(nights)
        + ";\nconst V = NIGHT_DEVICES.find(d => d.k === 'verity');"
        + "\nconsole.log(JSON.stringify(Object.fromEntries("
        + "Object.entries(N).map(([k, n]) => [k, [nDevCell(n, V), nDrawer(n)]]))));"
    )
    r = subprocess.run([node, "-e", prog], capture_output=True, text=True, timeout=30)
    assert r.returncode == 0, r.stderr
    out = json.loads(r.stdout)
    for i, surface in enumerate(("the night cell", "the drawer")):
        assert "1 fragment" in out["three"][i] or "1 frag" in out["three"][i], (surface, out["three"][i])
        assert "1 of 3 files" in out["three"][i], (surface, "the count does not reach the reader", out["three"][i])
        for k in ("one", "absent"):
            assert "1 of" not in out[k][i], (surface, k, "an unqualified figure wears an annotation", out[k][i])


def test_the_pieces_of_a_device_and_the_time_between_them_reach_both_texts():
    """Kestrel #30320, Tern #30325 and #30327. It EXECUTES the shipped functions: the texts, the grade and the
    refusals. The `1 of N files` text stays for the files of a second device alone."""
    import json
    import subprocess

    node = _node_or_skip()
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    html = open(os.path.join(here, "monitor.html"), encoding="utf-8").read()
    src = "const nHas = () => true, nIsErr = () => false;\n" + _extract_fn(html, "nCls", "\nfunction nLost")
    cells = [
        {"pieces": 3, "between_s": 240.0, "break_s": 0.0, "primaries": 3, "coverage": 0.97},
        {"pieces": 2, "between_s": 59.4, "break_s": 0.0, "primaries": 2, "coverage": 0.7},
        {"pieces": 2, "between_s": 59.5, "break_s": 0.0, "primaries": 3, "coverage": 0.1},
        {"pieces": 3, "between_s": 240.0, "break_s": 10200.0, "primaries": 3, "coverage": 0.99},
        {"pieces": 2, "between_s": 0.0, "break_s": 7200.0, "primaries": 2, "coverage": 0.1},
        {"pieces": 1, "between_s": None, "break_s": 3600.0, "primaries": 1, "coverage": None, "hours": 0.0},
        {"pieces": 1, "between_s": None, "break_s": 0.0, "primaries": 1, "coverage": 1.0},
        {"pieces": 3, "between_s": None, "break_s": None, "primaries": 3, "coverage": None, "hours": 1.5},
        {"primaries": 3, "coverage": None},
        {"pieces": 2, "between_s": None, "break_s": None, "primaries": 2, "coverage": None, "hours": None},
    ]
    for c, why in ((cells[7], "piece-unread"), (cells[8], "pieces-overlap"), (cells[9], "no-readable-time")):
        c["reason"] = why
    prog = (
        f"{src}\nconsole.log(JSON.stringify({json.dumps(cells)}.map(v => "
        "[nPieces(v), nOneOf(v), nCls({X: v}, {node: 'X'}), nWhy(v, 0), nAtLeast(v)])"
        ".concat([[nPieces(null), nOneOf(null), '', nWhy(null, 1), nAtLeast(null)]])));"
    )
    r = subprocess.run([node, "-e", prog], capture_output=True, text=True, timeout=30)
    assert r.returncode == 0, r.stderr
    assert json.loads(r.stdout) == [
        ["3 pieces · 4 min between them", "", "ok", "", ""],
        ["2 pieces · 59 s between them", "", "part", "", ""],
        ["2 pieces · 1 min between them", " · 2 of 3 files", "low", "", ""],
        ["3 pieces · 4 min between them · a break of 2 h 50 min", "", "rec", "", ""],
        ["2 pieces · a break of 2 h", "", "rec", "", ""],
        ["one piece · a break of 1 h", "", "rec", "", ""],
        ["one piece", "", "ok", "", ""],
        ["3 pieces", "", "rec", "a piece has no readable time", "at least "],
        ["", " · 1 of 3 files", "unk", "pieces overlap", ""],
        ["2 pieces", "", "unk", "no readable time", ""],
        ["", "", "", "", ""],
    ]
    for fn, end in (("nDevCell", "\nfunction nFusCell"), ("nDrawer", "\nfunction renderNights")):
        body = _extract_fn(html, fn, end)
        assert "nPieces(v)" in body and "nWhy(v" in body and "nAtLeast(v)" in body, (fn, "a text is not used here")


def test_no_nights_text_calls_the_coverage_figure_the_NIGHTS():
    """Tern L-2. The figure is ONE file's own first-to-last span, and three reader-facing texts named the
    night as its denominator: the overview sentence, the glyph legend and the drawer's device facts.

    A reader cannot audit a ratio whose denominator the page misnames, and the misnaming is the whole
    defect, so each site is pinned by the CLAUSE that carries the claim rather than by its wording. The
    three old clauses are named one at a time, so a revert of any one of them reds on its own site."""
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    html = open(os.path.join(here, "monitor.html"), encoding="utf-8").read()
    for gone, site in (
        ("how much of the night that device covered", "the overview sentence"),
        ("95 % covered", "the glyph legend"),
        ("' % covered'", "the drawer's device facts"),
    ):
        assert gone not in html, (site, gone, "names the night as the denominator of a file's own share")
    for here_is, site in (
        ("how much of its OWN recorded span", "the overview sentence"),
        ("95 % of its span", "the glyph legend"),
        ("' % of its span'", "the drawer's device facts"),
        ("never of the night", "the nights hint"),
    ):
        assert here_is in html, (site, here_is, "states whose span the share is of")


def test_a_device_column_on_the_fused_tab_reads_not_recorded_without_its_file():
    """The fused tab can draw a DEVICE cell (`dev:`). A night with no file of that device reads "not
    recorded", the grey dash, never a red square; a night with one opens the node. The mechanism stays, so it
    is rendered here on the shipped functions with a stand-in column. The Muse column itself left the fused
    tab (owner, 2026-11-29: "EEGrecord probably should be on devices page only not on fused"): the headband
    reaches the fused pages as their fourth corner, and stays a device column on the Devices tab."""
    import json
    import re
    import subprocess

    node = _node_or_skip()
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    html = open(os.path.join(here, "monitor.html"), encoding="utf-8").read()
    fused = until_anchor(
        split_segment(html, "const NIGHT_FUSED = [", 1, where="monitor.html"),
        "];",
        where="monitor.html (the end of the NIGHT_FUSED literal)",
    )
    assert "node:'3 corner hat'" in fused, "the column table moved — this test reads nothing"
    assert "dev:'muse'" not in fused and "node:'EEGDex'" not in fused, "the Muse column is back on the fused tab"
    assert "k:'muse'" in html, "the Muse column left the Devices tab too"
    # the derived tools keep the three-device needs: a night without a Muse file stays as it was
    assert all("muse" not in x for x in re.findall(r"needs:\[([^\]]*)\]", fused)), fused
    d = "2026-11-24/"
    muse = d + "Muse_S_TEST0001_20261124213000_RAW.txt"
    with_muse = {
        "night": "2026-11-24",
        "EEGDex": {"files": [muse], "loadable": True, "bytes": 10, "coverage": 1, "hours": 7},
    }
    without = {"night": "2026-11-23"}
    src = "\n".join(
        [
            "const esc = s => String(s);",
            "let NIGHTS_TAB = 'fus';",
            "const NIGHT_GLYPH = {ok:'✓', part:'◐', low:'✕', rec:'●', unk:'?', none:'–', probe:'◔', unworn:'○'};",
            "const NIGHT_WHY_NOT = {}, NIGHT_COLS = ['EEGDex'];",
            "const nSolidBlock = () => '', nSpan = () => 7, nUnworn = () => false;",
            "const nMB = b => b + ' B', nHrs = h => String(h), nLost = () => 'none lost';",
            "const nRowKey = n => n.night, nBase = f => f.split('/').pop();",
            "const NIGHT_DEVICES = [{k:'muse', name:'Muse', node:'EEGDex', match:/Muse/i}];",
            "const NIGHT_FUSED = [{name:'Muse', sub:'', node:'EEGDex', dev:'muse'}];",
            "const nFusDev = f => NIGHT_DEVICES.find(d=>d.k===f.dev);",
            _extract_fn(html, "nDevFiles", "\nfunction nHas"),
            _extract_fn(html, "nHas", "\n/* The device's state"),
            _extract_fn(html, "nIsErr", "\nfunction nCls"),
            _extract_fn(html, "nCls", "\n/* NOT WORN"),
            _extract_fn(html, "nDevCell", "\nfunction nFusCell"),
            _extract_fn(html, "nFusCell", "\n/* ── SOLID NIGHT"),
            _extract_fn(html, "nDur", "\nfunction nLost"),
            _extract_fn(html, "nDrawer", "\nfunction renderNights"),
        ]
    )
    prog = (
        src
        + "\nconst f = NIGHT_FUSED[0];\nconsole.log(JSON.stringify("
        + json.dumps([with_muse, without])
        + ".map(n => [nFusCell(n, f), nDrawer(n), nCls(n, nFusDev(f))])));"
    )
    r = subprocess.run([node, "-e", prog], capture_output=True, text=True, timeout=30)
    assert r.returncode == 0, r.stderr
    (cell_m, drawer_m, cls_m), (cell_n, drawer_n, cls_n) = json.loads(r.stdout)
    assert cls_n == "none" and "not recorded" in cell_n and 'class="ng none"' in cell_n, cell_n
    assert "data-node" not in cell_n and "not recorded this night" in drawer_n, (cell_n, drawer_n)
    assert cls_m == "ok" and 'data-node="EEGDex"' in cell_m, cell_m
    assert 'data-node="EEGDex"' in drawer_m and 'data-dev="muse"' in drawer_m, drawer_m


# ── THE FOURTH CORNER ───────────────────────────────────────────────────────────────────────────────
# Owner, 2026-11-28, on a screenshot of the fused tab: "I don't see 4 corner hat surfaced, or any other
# like 4x pat". Both pages solve four sites and have since #5867. `nightFiles` handed them three, so the
# panel read `no-muse-file` on every night the archive holds. One test per remedy item of board #9594.
_HAT_ARMS = ("3 corner hat", "PAT", "PAT fused")


def _hat_night(muse=True, sidecars=True):
    """One four-corner night as the index publishes it, with the headband and its sidecars optional."""
    d = "2026-11-25/"
    n = {
        "night": "2026-11-25",
        "ECGDex": {"files": [d + "Polar_H10_SN03_20261125220000_ECG.txt"], "loadable": True},
        "PPGDex": {
            "files": [
                d + "Polar_VeritySense_SN02_20261125220000_PPG.txt",
                d + "Wellue_O2Ring-S_SN01_20261125220000_PPG.txt",
            ],
            "loadable": True,
        },
        "OxyDex": {"files": [d + "Wellue_O2Ring-S_SN01_20261125220000_SPO2.csv"], "loadable": True},
        "MotionDex": {"files": [d + "Polar_H10_SN03_20261125220000_ACC.txt"], "loadable": True},
        "arrival": [d + "Polar_H10_SN03_20261125220000_PMDARRIVAL.csv"],
        "sidecars": [],
    }
    if muse:
        n["PPGDex"]["files"].append(d + "Muse_S-Athena_TEST0001_20261125220000_RAW.txt")
    if sidecars:
        n["sidecars"] = [
            d + "Polar_VeritySense_SN02_20261125220000_PPGRUNS.txt",
            d + "Polar_VeritySense_SN02_20261125220000_PPGSEAMS.txt",
        ]
        if muse:
            n["sidecars"] += [
                d + "Muse_S-Athena_TEST0001_20261125220000_RAWRUNS.txt",
                d + "Muse_S-Athena_TEST0001_20261125220000_RAWSEAMS.txt",
            ]
    return n


def _run_arms(nights):
    """`nightFiles` over the shipped source, for every derived arm, on each given night."""
    import json
    import subprocess

    node = _node_or_skip()
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    html = open(os.path.join(here, "monitor.html"), encoding="utf-8").read()
    src = _extract_fn(html, "nodeFileList", "\nasync function openNight")
    assert "PAT_OPTICAL" in src, "the optical pattern is gone — this test would read nothing"
    assert "nFusSiteList" in src, "the site list is gone — this test would read nothing"
    prog = (
        "const NIGHT_DERIVED = ['3 corner hat','PAT','PAT fused'];\n"
        + _NDEV
        + "\n"
        + src
        + "\nconst NS = "
        + json.dumps(nights)
        + ";\nconst ARMS = "
        + json.dumps(_HAT_ARMS)
        + ";\nconsole.log(JSON.stringify(NS.map(n => {\n"
        "  const o = { files: {}, sites: {} };\n"
        "  for (const a of ARMS) {\n"
        "    o.files[a] = nightFiles(n, a).files;\n"
        "    o.sites[a] = nFusSiteList(n, { node: a }).map(s => s.k);\n"
        "  }\n"
        "  return o;\n"
        "})));"
    )
    r = subprocess.run([node, "-e", prog], capture_output=True, text=True, timeout=30)
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


def test_every_derived_arm_hands_over_the_headband_frame_file_when_the_night_has_one():
    """REMEDY 1 of board #9594. The hat stripped `Muse_`, and PAT kept only the two `_PPG.txt` devices.
    The headband writes NO `_PPG.txt` at all — `pat-feasibility.js:105` and `sensor-trio-night.js:150`
    both read its optics out of `Muse_*_RAW.txt` — so a suffix filter excluded it by a shape it cannot
    have. Every arm must now carry it."""
    got = _run_arms([_hat_night()])[0]
    for arm in _HAT_ARMS:
        frame = [f for f in got["files"][arm] if f.endswith("_RAW.txt")]
        assert frame == ["2026-11-25/Muse_S-Athena_TEST0001_20261125220000_RAW.txt"], (arm, got["files"][arm])


def test_the_validity_sidecars_reach_every_derived_arm():
    """REMEDY 1, second half: "Check that the RUNS and SEAMS companions reach the page too." Both pages
    resolve a companion NAME against the set they were handed, so a sidecar the monitor keeps back is a
    sidecar the page reports as absent (CLAUDE.md §∅ — validity travels out of band)."""
    got = _run_arms([_hat_night()])[0]
    for arm in _HAT_ARMS:
        side = sorted(f for f in got["files"][arm] if f.endswith(("RUNS.txt", "SEAMS.txt")))
        assert side == [
            "2026-11-25/Muse_S-Athena_TEST0001_20261125220000_RAWRUNS.txt",
            "2026-11-25/Muse_S-Athena_TEST0001_20261125220000_RAWSEAMS.txt",
            "2026-11-25/Polar_VeritySense_SN02_20261125220000_PPGRUNS.txt",
            "2026-11-25/Polar_VeritySense_SN02_20261125220000_PPGSEAMS.txt",
        ], (arm, got["files"][arm])


def test_a_night_with_no_headband_hands_over_exactly_what_it_did_before():
    """REMEDY 2 and 3, the CONTROL: "A night without one reads three, exactly as today." A night with no
    Muse file must keep its green cell and its three corners. Asserted as the absence of any Muse path
    and as the three-site count, so a future looser pattern cannot pass this by renaming a file."""
    got = _run_arms([_hat_night(muse=False)])[0]
    for arm in _HAT_ARMS:
        assert not [f for f in got["files"][arm] if "Muse" in f], (arm, got["files"][arm])
        assert got["sites"][arm] == ["chest", "ankle", "finger"], (arm, got["sites"][arm])


def test_the_cell_counts_the_sites_the_arm_will_hand_over_and_never_a_sidecar():
    """REMEDY 2: "Name the cell by the corners it will solve." The count is read from the arm's own file
    set, so the cell and the hand-over cannot disagree — the static `3-corner hat` label is what the
    owner read on a four-corner night. A sidecar never names a site: the ring leaves a `_SPO2RUNS.csv`
    on a night whose raw pleth never recorded, and counting it would promise a corner the page cannot
    solve."""
    four, three = _run_arms([_hat_night(), _hat_night(muse=False)])
    for arm in _HAT_ARMS:
        assert four["sites"][arm] == ["chest", "ankle", "finger", "forehead"], (arm, four["sites"][arm])
        assert len(three["sites"][arm]) == 3, (arm, three["sites"][arm])
    ring_runs_only = _hat_night(muse=False, sidecars=False)
    ring_runs_only["OxyDex"] = {"files": [], "loadable": True}
    ring_runs_only["PPGDex"]["files"] = [f for f in ring_runs_only["PPGDex"]["files"] if "O2Ring" not in f]
    ring_runs_only["sidecars"] = ["2026-11-25/Wellue_O2Ring-S_SN01_20261125220000_SPO2RUNS.csv"]
    got = _run_arms([ring_runs_only])[0]
    for arm in _HAT_ARMS:
        assert "finger" not in got["sites"][arm], (arm, got["sites"][arm])


def test_the_headband_is_an_extra_corner_and_never_a_requirement():
    """REMEDY 3: "Do not add a `muse` entry to `needs`." The three derived columns keep their three-device
    `needs`, so a night without a Muse file keeps the green cell it has today. Read off the shipped
    column table rather than a copy of it."""
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    html = open(os.path.join(here, "monitor.html"), encoding="utf-8").read()
    start = html.index("const NIGHT_FUSED = [")
    table = html[start : html.index("];", start)]
    assert "node:'3 corner hat'" in table, "the column table moved — this test reads nothing"
    # The rule is about `needs`: no derived tool may REQUIRE the headband, so a night without one keeps
    # its green cell. The headband is the extra corner, never a fourth requirement.
    needs = re.findall(r"needs:\[([^\]]*)\]", table)
    assert needs, table
    for one in needs:
        assert "muse" not in one, one
    for noun in ("sites:'corners'", "sites:'sites'"):
        assert noun in table, (noun, table)


def test_the_hat_column_no_longer_promises_three_corners_in_its_own_name():
    """REMEDY 2, the label the owner actually read. A column header is one string for every night, so it
    cannot carry a per-night count — but it must not CONTRADICT one either. `3-corner hat` over a cell
    reading four corners is the contradiction."""
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    html = open(os.path.join(here, "monitor.html"), encoding="utf-8").read()
    start = html.index("const NIGHT_FUSED = [")
    table = html[start : html.index("];", start)]
    assert "3-corner hat" not in table and "3-hat fused" not in table, table
    assert "name:'Corner hat'" in table and "name:'Hat fused'" in table, table


def test_ecg_ppg_and_motion_clicks_carry_their_own_streams_validity_sidecars(tmp_path):
    """Nights click -> ECGDex/PPGDex/MotionDex handed the ingest list alone, so the app counted unmeasured
    minutes as covered (2026-11-22: ECGDex 99.9 % while `_ECGRUNS` said 31 min unmeasured). EXECUTED over the
    index's own row: each node gets the RUNS/SEAMS companion of ITS streams, no other stream's, and the
    per-device chip keeps only its device's companions."""
    import json
    import shutil
    import subprocess

    import pytest

    import nights_index as ni

    node = shutil.which("node")
    if not node:  # pragma: no cover
        pytest.skip("node is not installed")
    d = _night(tmp_path)  # H10 ECG + ACC, Verity PPG
    (d / "Polar_VeritySense_0C301E3F_20260919220000_ACC.txt").write_text(ROWS)
    names = [
        "Polar_H10_02849638_20260919220000_ECGRUNS.txt",
        "Polar_H10_02849638_20260919220000_ECGSEAMS.txt",
        "Polar_VeritySense_0C301E3F_20260919220000_PPGRUNS.txt",
        "Polar_VeritySense_0C301E3F_20260919220000_ACCRUNS.txt",
        "Polar_H10_02849638_20260919220000_ACCRUNS.txt",
        "Wellue_O2Ring-S_S8AW2100_20260919220000_SPO2RUNS.csv",
    ]
    (d / "Wellue_O2Ring-S_S8AW2100_20260919220000_SPO2.csv").write_text("Time,SpO2,PR\n")
    for nm in names:
        (d / nm).write_text("at_rel_ms;n\n")
    row = ni.night_entry(str(tmp_path), str(d))
    assert len(row["sidecars"]) == len(names), row["sidecars"]  # anti-vacuity

    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    html = open(os.path.join(here, "monitor.html"), encoding="utf-8").read()
    prog = (
        "const NIGHT_DERIVED = ['3 corner hat','PAT','PAT fused'];\n"
        + _NDEV
        + "\n"
        + _extract_fn(html, "nodeFileList", "\nasync function openNight")
        + "\nconst nightFilesFor = (n, k) => nightFiles(n, k).files;\nconst n = "
        + json.dumps(row)
        + ";\n"
        "console.log(JSON.stringify({ e: nightFilesFor(n,'ECGDex'), p: nightFilesFor(n,'PPGDex'),"
        " m: nightFilesFor(n,'MotionDex'), o: nightFilesFor(n,'OxyDex') }));"
    )
    r = subprocess.run([node, "-e", prog], capture_output=True, text=True, timeout=30)
    assert r.returncode == 0, r.stderr
    got = json.loads(r.stdout.strip())

    def side(k):
        return sorted(os.path.basename(f) for f in got[k] if f.endswith(("RUNS.txt", "SEAMS.txt")))

    assert side("e") == sorted(n for n in names if "_ECG" in n or "H10_02849638_20260919220000_ACC" in n)
    assert side("p") == ["Polar_VeritySense_0C301E3F_20260919220000_PPGRUNS.txt"]
    assert side("m") == sorted(n for n in names if "_ACC" in n)
    # OxyDex joined the list on 2026-12-02: `Spo2CsvWriter` now leaves a `_SPO2RUNS.csv` beside the
    # ring's stream under the clock-gap rule, so the node reads its own absence spans. It gets that
    # file and no other stream's.
    assert [os.path.basename(f) for f in got["o"] if "RUNS" in f or "SEAMS" in f] == [
        "Wellue_O2Ring-S_S8AW2100_20260919220000_SPO2RUNS.csv"
    ], got["o"]


# ── Tern batch 18 (board #10989): the hand-over, and the cell that names it ───────────────────────


def _b18_html():
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    return open(os.path.join(here, "monitor.html"), encoding="utf-8").read()


_B18_RELS = [
    "2026-09-19/Polar_H10_SN03_20260919220000_ECG.txt",
    "2026-09-19/Polar_VeritySense_SN02_20260919220000_PPG.txt",
    "2026-09-19/Polar_VeritySense_SN02_20260919220000_PPGRUNS.txt",
]


def test_one_file_that_does_not_arrive_still_hands_over_the_rest():
    """Tern batch 18 H-1. `Promise.all` rejects on the FIRST 404, so a night whose index listed one
    companion the folder no longer holds handed over NOTHING at all — the three-corner page then read as
    a night that never recorded. `allSettled` hands over what arrived, and the Run press still happens."""
    got = _open_night_run(_b18_html(), _B18_RELS, fail=["_PPGRUNS.txt"])
    assert got["CLICKED"] == 1, got
    loaded = [t["m"] for t in got["TOASTS"] if "loaded from" in t["m"]]
    assert loaded and "2 files" in loaded[0], got["TOASTS"]


def test_a_partial_hand_over_names_every_file_that_did_not_arrive():
    """Tern batch 18 H-3. The reason showed only when NOTHING loaded, so a night that lost one file of
    three loaded the two and said nothing about the third. CLAUDE.md §∅: a partial hand-over states its
    own coverage, in the one place the user looks, and never reads as a whole one."""
    got = _open_night_run(_b18_html(), _B18_RELS, fail=["_PPGRUNS.txt"])
    warned = [t["m"] for t in got["TOASTS"] if t["bad"]]
    assert warned, got["TOASTS"]
    assert any("_PPGRUNS.txt" in m and "did not arrive" in m for m in warned), warned
    loaded = [t["m"] for t in got["TOASTS"] if "loaded from" in t["m"]]
    assert "_PPGRUNS.txt" in loaded[0], loaded


def test_a_night_whose_every_file_is_gone_refuses_and_names_them_all():
    """The CONTROL on the other side of H-1: a total failure still refuses, and it now names EVERY file
    rather than the first rejection alone."""
    got = _open_night_run(_b18_html(), _B18_RELS, fail=["2026-09-19/"])
    assert got["CLICKED"] == 0, got
    bad = [t["m"] for t in got["TOASTS"] if t["bad"]]
    assert bad and "could not fetch" in bad[-1], got["TOASTS"]
    for rel in _B18_RELS:
        assert rel in bad[-1], (rel, bad[-1])


def test_a_night_whose_files_all_arrive_says_nothing_about_absence():
    """The CONTROL that the new wording stays silent when it has nothing to report: no warning toast, and
    no 'did not arrive' clause on the message that reports what loaded."""
    got = _open_night_run(_b18_html(), _B18_RELS)
    assert got["CLICKED"] == 1, got
    assert [t["m"] for t in got["TOASTS"] if t["bad"]] == [], got["TOASTS"]
    assert not any("did not arrive" in t["m"] for t in got["TOASTS"]), got["TOASTS"]


def _b18_two_recording_night(named_only=True):
    """A CALENDAR FOLDER holding two recordings: the one it is named for, and another night's session."""
    d = "2026-11-25/"
    chest = d + "Polar_H10_SN03_20261125220000_ECG.txt"
    ankle = d + "Polar_VeritySense_SN02_20261124213000_PPG.txt"
    ring = d + "Wellue_O2Ring-S_SN01_20261124213000_PPG.txt"
    mine = "2026-11-25" if named_only else "2026-11-23"
    return {
        "night": "2026-11-25",
        "3 corner hat": True,
        "ECGDex": {"files": [chest], "loadable": True},
        "PPGDex": {"files": [ankle, ring], "loadable": True},
        "OxyDex": {"files": [], "loadable": True},
        "arrival": [],
        "sidecars": [],
        "recordings": [
            {
                "recording": mine,
                "files": {"ECGDex": [chest], "PPGDex": [], "OxyDex": []},
                "arrival": [],
                "sidecars": [],
            },
            {
                "recording": "2026-11-24",
                "files": {"ECGDex": [], "PPGDex": [ankle, ring], "OxyDex": []},
                "arrival": [],
                "sidecars": [],
            },
        ],
    }


def test_the_cell_counts_the_recordings_corners_and_never_the_whole_folder():
    """Tern batch 18 H-2. A calendar folder holds every session stamped that DATE, and the click hands over
    ONE recording (`pickRecording`). The cell read the folder, so a folder holding two sessions promised
    the corners of both — the same independent-selection mistake NIGHT-IS-THE-RECORDING removed from the
    hand-over itself. Measured against the folder-wide read, which answers three corners here."""
    got = _run_arms([_b18_two_recording_night()])[0]
    for arm in _HAT_ARMS:
        assert got["sites"][arm] == ["chest"], (arm, got["sites"][arm])


def test_a_folder_that_holds_no_recording_of_its_own_counts_no_corner():
    """H-2, the other arm: `pickRecording` refuses to choose between two unnamed recordings, so the click
    REFUSES. A count there would name corners for a hand-over that never happens (CLAUDE.md §∅ — absence
    is not a number)."""
    got = _run_arms([_b18_two_recording_night(named_only=False)])[0]
    for arm in _HAT_ARMS:
        assert got["sites"][arm] == [], (arm, got["sites"][arm])


def _b18_fus_cell(nights, col):
    """`nFusCell` over the shipped source, for one column of the fused tab."""
    import json
    import subprocess

    node = _node_or_skip()
    html = _b18_html()
    src = "\n".join(
        [
            "const esc = s => String(s);",
            "const nRowKey = n => n.night;",
            "const nMB = b => b + ' B';",
            "const NIGHT_DERIVED = ['3 corner hat','PAT','PAT fused'];",
            _NDEV,
            _extract_fn(html, "nodeFileList", "\nasync function openNight"),
            _extract_fn(html, "nFusCell", "\n/* ── SOLID NIGHT"),
        ]
    )
    assert "nFusHandover(n, f)" in src, "the cell no longer reads the hand-over — this test reads nothing"
    prog = (
        src
        + "\nconst F = "
        + json.dumps(col)
        + ";\nconsole.log(JSON.stringify("
        + json.dumps(nights)
        + ".map(n => nFusCell(n, F))));"
    )
    r = subprocess.run([node, "-e", prog], capture_output=True, text=True, timeout=30)
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


_B18_COL = {"name": "3 corner hat", "node": "3 corner hat", "sites": "corners"}


def test_the_cell_says_whether_the_validity_sidecars_come_with_the_hand_over():
    """Tern batch 18 H-4. A night with no `…RUNS`/`…SEAMS` companion drew exactly like a night with them,
    and the sidecar IS the out-of-band validity both derived pages read (CLAUDE.md §∅). The count of SITES
    stays sidecar-free: the ring leaves a `_SPO2RUNS.csv` on a night whose raw pleth never recorded."""
    with_side, without = _b18_fus_cell(
        [dict(_hat_night(), **{"3 corner hat": True}), dict(_hat_night(sidecars=False), **{"3 corner hat": True})],
        _B18_COL,
    )
    assert "4 corners" in with_side and "4 corners" in without, (with_side, without)
    assert "4 validity sidecars" in with_side, with_side
    assert "no validity sidecar" in without, without
    assert with_side != without, "a night with sidecars still draws the same as one without"


# ── Tern batch 18 unit 2 (board #10989): the Nights page cells ────────────────────────────────────


def _n18_html():
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    return open(os.path.join(here, "monitor.html"), encoding="utf-8").read()


def _n18_slice(html, first, until):
    """The shipped source from `function <first>(` up to `function <until>(`, comments and all."""
    start = html.index(f"function {first}(")
    end = html.index(f"function {until}(", start)
    src = html[start:end]
    assert "return" in src, f"{first} extracted no body — the shape moved and this test reads nothing"
    return src


_N18_CONST = (
    "const esc = s => String(s).replace(/[&<>\"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','\"':'&quot;',\"'\":'&#39;'}[c]));\n"
    "const NIGHT_COLS = ['ECGDex','OxyDex','PPGDex','PulseDex','CPAPDex','MotionDex','GlucoDex','HRVDex','EEGDex','Integrator'];\n"
    "const NIGHT_GLYPH = {ok:'✓', part:'◐', low:'✕', rec:'●', unk:'?', none:'–', probe:'◔', unworn:'○'};\n"
    "const NIGHT_WHY_NOT = {};\n" + _NDEV + "\n"
)
# The page's small helpers, stubbed ONLY where the extracted slice does not already ship them: a second
# declaration of one is a SyntaxError, and a stub that shadows the real one would test the stub.
_N18_STUBS = {
    "nMB": "const nMB = (b) => b + ' B';",
    "nHrs": "const nHrs = (h) => (h ? h + ' h' : '—');",
    "nSpan": "const nSpan = () => 8;",
    "nLost": "const nLost = () => '0 % lost';",
}


def _n18_node(html, body, *, cells=False):
    """Run `body` against the shipped Nights helpers in node, and return its one JSON line."""
    import json
    import subprocess

    node = _node_or_skip()
    src = _n18_slice(html, "nDevFiles", "nRowKey") + _n18_slice(html, "nRowKey", "nSessions")
    assert "nIsErr" in src, "the error-row predicate is gone — this test would read nothing"
    if cells:
        src += _n18_slice(html, "nRingPpgCell", "nDrawer")
        assert "nFusCell" in src and "nDevCell" in src, "the cell builders moved — this test reads nothing"
    stubs = "".join(v + "\n" for k, v in _N18_STUBS.items() if f"function {k}(" not in src and f"const {k} " not in src)
    prog = _N18_CONST + stubs + src + "\n" + body
    out = subprocess.run([node, "-e", prog], capture_output=True, text=True, timeout=60)
    assert out.returncode == 0, out.stderr[-2000:]
    return json.loads(out.stdout.strip().splitlines()[-1])


_N18_ERR = {"night": "2026-11-25", "error": "KeyError: 'gaps_s'"}
_N18_EMPTY = {"night": "2026-11-26", "ECGDex": {"files": [], "loadable": True}}


def test_an_unindexed_night_grades_unknown_and_not_recorded_nothing():
    """N-1. `nights_index._night_row` keeps a night that raised and writes `error` in place of every node
    key, so the page can show it as unindexed. `nCls` read `!v` and returned `none`, which is the page's
    word for "this device recorded nothing this night" — a claim about the disk, from a read that failed.
    The CONTROL is the night below it: a real, readable night whose device holds no file still grades
    `none`, because there the absence IS measured."""
    import json

    body = (
        "const E = " + json.dumps(_N18_ERR) + ", Z = " + json.dumps(_N18_EMPTY) + ";\n"
        "console.log(JSON.stringify({ err: NIGHT_DEVICES.map(d => nCls(E, d)), empty: NIGHT_DEVICES.map(d => nCls(Z, d)),"
        " isErr: [nIsErr(E), nIsErr(Z), nIsErr({night:'x', error:''})] }));"
    )
    got = _n18_node(_n18_html(), body)
    assert got["err"] == ["unk", "unk", "unk"], got
    assert got["empty"] == ["none", "none", "none"], got
    assert got["isErr"] == [True, False, False], got


def test_the_cell_of_an_unindexed_night_names_the_failure_rather_than_a_figure():
    """N-1, second half: no cell of that row may read as a measurement, and `nDevCell` must stay TOTAL —
    an error row carries no node record, so every figure in it would read a field of `undefined`."""
    import json

    body = (
        "const E = " + json.dumps(_N18_ERR) + ";\nconsole.log(JSON.stringify({ cell: nDevCell(E, NIGHT_DEVICES[0]) }));"
    )
    got = _n18_node(_n18_html(), body, cells=True)
    assert "not indexed" in got["cell"] and "KeyError" in got["cell"], got
    assert "recorded nothing" not in got["cell"] and "data-night" not in got["cell"], got
    assert "width:" not in got["cell"], got


def test_a_stream_with_a_clock_seam_names_it_in_its_cell_and_shows_no_figure():
    """Tern NI-2 (#27555). The server gives no hours and no coverage for a clock that went back, with the
    reason. "not measured yet" would say that a later count gives them, and it stays for a cell without one."""
    import json

    v = {"files": ["2026-11-07/Polar_H10_TEST_20261107180000_ECG.txt"], "bytes": 10, "loadable": True}
    v |= {"hours": None, "coverage": None, "fragments": None, "pending": False, "wear": None, "primaries": 3}
    seam = {"night": "2026-11-07", "ECGDex": {**v, "reason": "clock-seam"}}
    none = {"night": "2026-11-07", "ECGDex": {**v, "reason": None}}
    body = (
        f"const A = {json.dumps(seam)}, B = {json.dumps(none)}, d = NIGHT_DEVICES.find(x => x.node === 'ECGDex');\n"
        "console.log(JSON.stringify([nCls(A, d), nDevCell(A, d), nDevCell(B, d)]));"
    )
    cls, a, b = _n18_node(_n18_html(), body, cells=True)
    assert cls == "unk" and "clock seam · 1 of 3 files" in a and "not measured yet" not in a, a
    assert "not measured yet" in b and "clock seam" not in b, b


def test_the_row_of_an_unindexed_night_prints_the_error_and_offers_no_click():
    """N-1, third half — the row itself, checked as text (this file's idiom for the HTML contract). The
    row must name the failure, and must not build the cell line at all: a click would fetch files from a
    night the box could not read."""
    html = _n18_html()
    ren = until_anchor(
        split_segment(html, "const row = (n, i) => {", 1, where="monitor.html"),
        "let h = `<thead>",
        where="monitor.html (the end of the row builder)",
    )
    branch, _, rest = ren.partition("const sub = nWd(n.night)")
    assert "nIsErr(n)" in branch and "esc(n.error)" in branch, branch
    assert "not indexed" in branch and "colspan" in branch, branch
    assert "data-night" not in branch and "ndrawer" not in branch, branch
    assert "cols.map(" in rest, "the normal row stopped drawing its cells — this test reads nothing"


def test_a_stream_with_no_measurement_draws_no_bar():
    """N-3. The bar is the device cells' coverage language, and three cells that hold NO measurement drew
    it at 100 %: the ring's PPG door, the Integrator's record cell, and the `inputs on disk` cell. A
    stream nobody measured read as a stream that covered the whole night. The CONTROL is `nDevCell` on a
    measured night, which must still draw its own bar at the coverage it was given."""
    d = "2026-11-25/"
    ring = {
        "night": "2026-11-25",
        "PPGDex": {"files": [d + "Wellue_O2Ring-S_SN01_20261125220000_PPG.txt"], "loadable": True},
    }
    rec = {
        "night": "2026-11-25",
        "Integrator": {"files": [d + "a.txt", d + "b.txt"], "bytes": 2048, "loadable": True},
    }
    measured = {
        "night": "2026-11-25",
        "ECGDex": {
            "files": [d + "Polar_H10_SN03_20261125220000_ECG.txt"],
            "loadable": True,
            "hours": 7.6,
            "coverage": 0.97,
            "fragments": 1,
        },
    }
    import json

    body = (
        "const R = " + json.dumps(ring) + ", C = " + json.dumps(rec) + ", M = " + json.dumps(measured) + ";\n"
        "const F = {k:'int', name:'Integrator', node:'Integrator', rec:true};\n"
        "console.log(JSON.stringify({ ring: nRingPpgCell(R), rec: nFusCell(C, F), off: nFusCell(R, F),"
        " measured: nDevCell(M, NIGHT_DEVICES[0]) }));"
    )
    got = _n18_node(_n18_html(), body, cells=True)
    assert got["ring"] and "O2Ring PPG" in got["ring"] and "width:" not in got["ring"], got["ring"]
    assert "open" in got["rec"] and "width:" not in got["rec"], got["rec"]
    assert "width:" not in got["off"], got["off"]
    assert 'style="width:97%"' in got["measured"], got["measured"]


def _n18_probe(body):
    """Run the shipped capture-tree probe and `nLoadSolid` in node, with a scripted `fetch`."""
    import json
    import subprocess

    node = _node_or_skip()
    html = _n18_html()
    start = html.index("const NIGHT_SOLID = {}")
    src = html[start : html.index("function nSolidCls(", start)]
    assert "nProbeCaptures" in src and "nLoadSolid" in src, "the probe moved — this test reads nothing"
    prog = (
        "const NIGHT_COLS = ['ECGDex','OxyDex'];\nlet RENDERS = 0;\nfunction renderNights(){ RENDERS++; }\n"
        "let NIGHTS = [{night:'2026-11-25', ECGDex:{files:['2026-11-25/a.txt']}}];\n"
        "const NO_FILES = [{night:'2026-11-26', ECGDex:{files:[]}}];\n" + src + "\n" + body
    )
    out = subprocess.run([node, "--input-type=module", "-e", prog], capture_output=True, text=True, timeout=60)
    assert out.returncode == 0, out.stderr[-2000:]
    return json.loads(out.stdout.strip().splitlines()[-1])


def test_one_failed_probe_does_not_decide_the_whole_session():
    """N-4. The probe cached `false` for the session, so ONE failed HEAD — a blip while Caddy restarted —
    hid every night's verdict behind "unavailable here" until the page was reloaded. Only a REACHED tree
    is a durable answer; a failure leaves the cache unset, and the next render asks again."""
    body = (
        "let n = 0;\nglobalThis.fetch = async () => { n++; if(n === 1) throw new Error('network'); return { ok: true, status: 200 }; };\n"
        "const first = await nProbeCaptures(NIGHTS);\nconst second = await nProbeCaptures(NIGHTS);\n"
        "const third = await nProbeCaptures(NIGHTS);\nconsole.log(JSON.stringify({ first, second, third, calls: n }));"
    )
    got = _n18_probe(body)
    assert got["first"] is False, got
    assert got["second"] is True and got["third"] is True, got
    assert got["calls"] == 2, got  # the success is cached; only the failure was retried


def test_a_404_on_the_probed_file_is_not_an_unreachable_tree():
    """N-4, second fault. The probe asks for ONE file the index listed. A 404 means that file moved or
    the index is stale, and the origin ANSWERED — which is exactly what the probe set out to learn. The
    page read it as "this page cannot reach /captures at all" and hid 90 nights' verdicts."""
    body = (
        "let n = 0;\nglobalThis.fetch = async () => { n++; return { ok: false, status: 404 }; };\n"
        "const reach = await nProbeCaptures(NIGHTS);\nconsole.log(JSON.stringify({ reach, calls: n }));"
    )
    got = _n18_probe(body)
    assert got["reach"] is True and got["calls"] == 1, got


def test_no_file_to_probe_with_is_not_an_unreachable_tree():
    """N-4, third fault (§∅). A first render whose rows list no file at all gave the same `false` as a
    dead origin, so nights the page had not probed read "unavailable here". The probe returns `null`, and
    `nLoadSolid` puts those nights back to un-probed rather than printing a claim it never measured."""
    body = (
        "let n = 0;\nglobalThis.fetch = async () => { n++; return { ok: true, status: 200 }; };\n"
        "NIGHTS = NO_FILES;\n"
        "const reach = await nProbeCaptures(NIGHTS);\n"
        "await nLoadSolid(['2026-11-26']);\n"
        "console.log(JSON.stringify({ reach, calls: n, states: Object.keys(NIGHT_SOLID), renders: RENDERS }));"
    )
    got = _n18_probe(body)
    assert got["reach"] is None and got["calls"] == 0, got
    assert got["states"] == [], got  # un-probed, not 'unreachable': the next render asks again
    # A draw calls `nLoadSolid` again. With no file in any row, as after a deploy, a draw here made a loop
    # without end and froze the tab (found in a browser on 2026-12-26).
    assert got["renders"] == 0, got


def test_a_reachable_tree_still_reads_every_nights_verdict():
    """N-4, the CONTROL: the ordinary path must be unchanged — one probe, then one verdict fetch per
    night, and the verdict that arrives is the one the cell shows."""
    body = (
        "const seen = [];\nglobalThis.fetch = async (u, o) => { seen.push(((o||{}).method||'GET')+' '+u);\n"
        "  return u.indexOf('SOLID-VERDICT') >= 0 ? { ok: true, status: 200, json: async () => ({ status: 'PASS' }) } : { ok: true, status: 200 }; };\n"
        "await nLoadSolid(['2026-11-25']);\n"
        "console.log(JSON.stringify({ seen, state: NIGHT_SOLID['2026-11-25'], renders: RENDERS }));"
    )
    got = _n18_probe(body)
    assert got["state"] == {"state": "ok", "v": {"status": "PASS"}}, got
    assert [s.split(" ")[0] for s in got["seen"]] == ["HEAD", "GET"], got["seen"]
    assert got["renders"] == 1, got


def test_the_clocks_click_hands_over_the_packet_logs_and_the_boxs_clock_log(tmp_path):
    """EXECUTED over the index's own row. The host clock log starts with the daemon, so no recording owns it:
    a click that passes a recording must still carry the night's clock logs, and no signal file. The column
    needs one packet log, and a night without one says which input it has not got."""
    import json
    import shutil
    import subprocess

    import pytest

    import nights_index as ni

    node = shutil.which("node")
    if not node:  # pragma: no cover - ubuntu-latest always has node; a dev box might not
        pytest.skip("node is not installed")
    d = _night(tmp_path)
    (d / "Tepna_20260919160000_CLOCK.csv").write_text("Phone timestamp;trust\n")
    assert ni.night_entry(str(tmp_path), str(d))["Clocks"] is False
    (d / "Polar_H10_SN01_20260919220000_PMDARRIVAL.csv").write_text(
        "Phone timestamp;meas;last_sensor_ns\n2026-09-19T22:00:00.000;PPG;1\n"
    )
    row = ni.night_entry(str(tmp_path), str(d))
    assert row["Clocks"] is True
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    html = open(os.path.join(here, "monitor.html"), encoding="utf-8").read()
    prog = (
        "const NIGHT_DERIVED = ['3 corner hat','PAT','PAT fused','Clocks'];\n"
        + _NDEV
        + "\n"
        + _extract_fn(html, "nodeFileList", "\nasync function openNight")
        + "\nconst n = "
        + json.dumps(row)
        + ";\nconst bare = {night: n.night, Clocks: true};\n"
        + "console.log(JSON.stringify([nightFiles(n, 'Clocks').files, nightFiles(n, 'Clocks', n.recordings[0]).files,"
        + " nightFiles(bare, 'Clocks').files]));\n"
    )
    out = subprocess.run([node, "-e", prog], capture_output=True, text=True, timeout=60)
    assert out.returncode == 0, out.stderr
    whole, one, none = json.loads(out.stdout)
    want = ["Polar_H10_SN01_20260919220000_PMDARRIVAL.csv", "Tepna_20260919160000_CLOCK.csv"]
    assert [os.path.basename(f) for f in whole] == want
    assert one == whole
    assert none == []
    cell = html[html.index("function nFusCell") :]
    assert "if(f.need) return" in cell[: cell.index("\nfunction ")]
    assert "node:'Clocks', need:'packet arrival log'" in html


def test_the_event_response_click_hands_over_the_beats_the_events_and_the_clock_and_no_flow(tmp_path):
    """EXECUTED over the index's own row. The card's tree is keyed by date and its clock file has no session
    stamp, so a click that passes a recording must still carry both. A flow file is the large one, and the page
    does not read it."""
    import json
    import shutil
    import subprocess

    import pytest

    import nights_index as ni

    node = shutil.which("node")
    if not node:  # pragma: no cover - ubuntu-latest always has node; a dev box might not
        pytest.skip("node is not installed")
    d = _night(tmp_path)
    root = d.parent
    (d / "Polar_H10_SN01_20260919220000_RR.txt").write_text(ROWS)
    card = root / "cpap" / "DATALOG" / "20260919"
    card.mkdir(parents=True)
    for f in ("20260919_220000_EVE.edf", "20260919_220000_BRP.edf", "Tepna_CPAPCLOCK.json"):
        (card / f).write_text("{}")
    row = ni.night_entry(str(root), str(d))
    assert row["Event response"] is True, row["CPAPDex"]
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    html = open(os.path.join(here, "monitor.html"), encoding="utf-8").read()
    prog = (
        "const NIGHT_DERIVED = ['3 corner hat','PAT','PAT fused','Clocks','Event response'];\n"
        + _NDEV
        + "\n"
        + _extract_fn(html, "nodeFileList", "\nasync function openNight")
        + "\nconst n = "
        + json.dumps(row)
        + ";\nconst bare = {night: n.night, 'Event response': true};\n"
        + "console.log(JSON.stringify([nightFiles(n, 'Event response').files,"
        + " nightFiles(n, 'Event response', n.recordings[0]).files, nightFiles(bare, 'Event response').files]));\n"
    )
    out = subprocess.run([node, "-e", prog], capture_output=True, text=True, timeout=60)
    assert out.returncode == 0, out.stderr
    whole, one, none = json.loads(out.stdout)
    want = ["20260919_220000_EVE.edf", "Polar_H10_SN01_20260919220000_RR.txt", "Tepna_CPAPCLOCK.json"]
    assert sorted(os.path.basename(f) for f in whole) == want, whole
    assert sorted(one) == sorted(whole), one
    assert none == []
    assert "node:'Event response', need:'H10 beats with CPAP events and clock'" in html


def test_the_mask_leak_click_hands_over_the_ring_the_leak_and_the_clock_and_no_flow(tmp_path):
    """EXECUTED over the index's own row. The card's tree is keyed by date and its clock file has no session
    stamp, so a click that passes a recording must still carry both. A flow file is the large one, and the page
    does not read it."""
    import json
    import shutil
    import subprocess

    import pytest

    import nights_index as ni

    node = shutil.which("node")
    if not node:  # pragma: no cover - ubuntu-latest always has node; a dev box might not
        pytest.skip("node is not installed")
    d = _night(tmp_path)
    root = d.parent
    (d / "Wellue_O2Ring-S_SN02_20260919220000_SPO2.csv").write_text(ROWS)
    card = root / "cpap" / "DATALOG" / "20260919"
    card.mkdir(parents=True)
    for f in ("20260919_220000_PLD.edf", "20260919_220000_BRP.edf", "Tepna_CPAPCLOCK.json"):
        (card / f).write_text("{}")
    row = ni.night_entry(str(root), str(d))
    assert row["Mask leak"] is True, row["CPAPDex"]
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    html = open(os.path.join(here, "monitor.html"), encoding="utf-8").read()
    prog = (
        "const NIGHT_DERIVED = ['3 corner hat','PAT','PAT fused','Clocks','Event response','Mask leak'];\n"
        + _NDEV
        + "\n"
        + _extract_fn(html, "nodeFileList", "\nasync function openNight")
        + "\nconst n = "
        + json.dumps(row)
        + ";\nconst bare = {night: n.night, 'Mask leak': true};\n"
        + "console.log(JSON.stringify([nightFiles(n, 'Mask leak').files,"
        + " nightFiles(n, 'Mask leak', n.recordings[0]).files, nightFiles(bare, 'Mask leak').files]));\n"
    )
    out = subprocess.run([node, "-e", prog], capture_output=True, text=True, timeout=60)
    assert out.returncode == 0, out.stderr
    whole, one, none = json.loads(out.stdout)
    want = ["20260919_220000_PLD.edf", "Tepna_CPAPCLOCK.json", "Wellue_O2Ring-S_SN02_20260919220000_SPO2.csv"]
    assert sorted(os.path.basename(f) for f in whole) == want, whole
    assert sorted(one) == sorted(whole), one
    assert none == []
    assert "node:'Mask leak', need:'ring SpO₂ with CPAP leak and clock'" in html


def test_the_breathing_rate_click_hands_over_three_signals_their_validity_the_flow_and_the_clock(tmp_path):
    """EXECUTED over the index's own row. The blank spans of each signal travel with it, because a blank that
    arrives alone reads as a chest at rest or as a heart with no beat. The same click carries no leak file and no file of another device."""
    import json
    import shutil
    import subprocess

    import pytest

    import nights_index as ni

    node = shutil.which("node")
    if not node:  # pragma: no cover - ubuntu-latest always has node; a dev box might not
        pytest.skip("node is not installed")
    d = tmp_path / "captures" / "2026-09-19"
    d.mkdir(parents=True)
    (d / "Polar_H10_SN01_20260919220000_ECG.txt").write_text(ROWS)
    root = d.parent
    for tag in ("ACCRUNS", "ACCSEAMS", "ECGRUNS", "ECGSEAMS"):
        (d / f"Polar_H10_SN01_20260919220000_{tag}.txt").write_text("# stream\n")
    for tag in ("PPGRUNS", "PPGSEAMS", "ACCRUNS"):
        (d / f"Polar_VeritySense_SN03_20260919220000_{tag}.txt").write_text("# stream\n")
    (d / "Polar_VeritySense_SN03_20260919220000_PPG.txt").write_text(ROWS)
    (d / "Polar_H10_SN01_20260919220000_ACC.txt").write_text(ROWS)
    (d / "Polar_VeritySense_SN03_20260919220000_ACC.txt").write_text(ROWS)
    card = root / "cpap" / "DATALOG" / "20260919"
    card.mkdir(parents=True)
    for f in ("20260919_220000_PLD.edf", "20260919_220000_BRP.edf", "Tepna_CPAPCLOCK.json"):
        (card / f).write_text("{}")
    row = ni.night_entry(str(root), str(d))
    assert row["Breathing rate"] is True, row["CPAPDex"]
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    html = open(os.path.join(here, "monitor.html"), encoding="utf-8").read()
    prog = (
        "const NIGHT_DERIVED = ['3 corner hat','PAT','PAT fused','Clocks','Event response','Breathing rate'];\n"
        + _NDEV
        + "\n"
        + _extract_fn(html, "nodeFileList", "\nasync function openNight")
        + "\nconst n = "
        + json.dumps(row)
        + ";\nconst bare = {night: n.night, 'Breathing rate': true};\n"
        + "console.log(JSON.stringify([nightFiles(n, 'Breathing rate').files,"
        + " nightFiles(n, 'Breathing rate', n.recordings[0]).files, nightFiles(bare, 'Breathing rate').files]));\n"
    )
    out = subprocess.run([node, "-e", prog], capture_output=True, text=True, timeout=60)
    assert out.returncode == 0, out.stderr
    whole, one, none = json.loads(out.stdout)
    want = [
        "20260919_220000_BRP.edf",
        "Polar_H10_SN01_20260919220000_ACC.txt",
        "Polar_H10_SN01_20260919220000_ACCRUNS.txt",
        "Polar_H10_SN01_20260919220000_ACCSEAMS.txt",
        "Polar_H10_SN01_20260919220000_ECG.txt",
        "Polar_H10_SN01_20260919220000_ECGRUNS.txt",
        "Polar_H10_SN01_20260919220000_ECGSEAMS.txt",
        "Polar_VeritySense_SN03_20260919220000_PPG.txt",
        "Polar_VeritySense_SN03_20260919220000_PPGRUNS.txt",
        "Polar_VeritySense_SN03_20260919220000_PPGSEAMS.txt",
        "Tepna_CPAPCLOCK.json",
    ]
    assert sorted(os.path.basename(f) for f in whole) == want, whole
    assert sorted(one) == sorted(whole), one
    assert none == []
    assert "node:'Breathing rate', need:'H10 chest motion, H10 ECG or Verity pulse with CPAP flow and clock'" in html
