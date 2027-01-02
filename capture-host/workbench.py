# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Michal Planicka
"""The parts of the Vigil workbench that the box gives it: one short state, and the rules of the monitor.

ONE SOURCE FOR EACH VERDICT. The workbench draws the same facts as `monitor.html` in a new layout. A second
copy of a rule drifts from the first in silence, and the operator then has two pages that disagree about one
night. So the workbench holds no rule of its own: `shared_script` cuts the named functions out of
`monitor.html` at the time of the request, and `shared_style` does the same for the colors and the badge
discs. A name that is not there raises, and `test_workbench` holds each name.

THE SHORT STATE IS A PROJECTION. `summary` copies named fields of the `/api/state` body and computes nothing.
An absent field stays `null`."""

from __future__ import annotations

import json
import os
import re

# The blocks of `/api/state` that the opening page draws, in the order of that body.
STATE_KEYS = (
    "adapter",
    "adapter_present",
    "adapter_listed",
    "host_clock",
    "heartbeat_ms",
    "storage",
    "qc",
    "host",
    "alerts",
    "archive",
    "cpap",
    "cpap_live",
    "autopull",
    "radio_distress",
    "radio_distress_adapter",
    "radio_switches",
    "power",
    "loop",
    "gates",
    "tasks",
    "ble",
    "live_loss",
    "solid",
    "gatt",
)

# The fields that the shared rules read from one device row and from one stream row. `test_workbench` reads the
# rules and reds when one of them asks for a field that is not here.
DEVICE_FIELDS = (
    "name",
    "model",
    "streams",
    "connected",
    "battery",
    "battery_alert",
    "charging",
    "worn",
    "last_error",
    "last_sample",
    "clock_synced",
    "device_time",
    "clock_skew_sec",
    "clock_skew_floor_sec",
    "clock_skew_n",
    "clock_uncorrectable",
    "clock_rate_ppm",
    "clock_rate_windows",
    "clock_rate_span_s",
    "ring_rtc_offset_s",
    "ring_rtc_read",
    "ring_rtc_push",
    "flush_failures",
    "rows_lost",
    "fsync_max_ms",
    "retry",
    "address",
    "rssi",
    "charging_why",
)
STREAM_FIELDS = (
    "key",
    "label",
    "device",
    "active",
    "health",
    "healthWhy",
    "unit",
    "fs",
    "chans",
    "labels",
    "effFs",
)

# What the page takes from the monitor. The order is the order of the page's own script.
SHARED_NAMES = (
    "esc",
    "battClass",
    "clockStatus",
    "driftChip",
    "clkChip",
    "streamState",
    "writeFailChip",
    "retryChip",
    "_devTag",
    "deviceForStream",
    "NIGHT_COLS",
    "NIGHT_WHY_NOT",
    "NIGHT_DEVICES",
    "nDevFiles",
    "nHas",
    "N_WAITS",
    "nWaits",
    "nIsErr",
    "nNone",
    "nCls",
    "nUnworn",
    "nOneOf",
    "nLost",
    "NIGHT_SOLID",
    "N_SOLID_CLS",
    "N_SOLID_TXT",
    "nProbeCaptures",
    "nLoadSolid",
    "nSolidCls",
    "nSolidTxt",
    "nRepeat",
    "nMapLists",
    "nJoinLists",
    "nUnfoldRow",
    "renderAutopull",
    "adapterInfoText",
    "renderRadioDistress",
    "pwDur",
    "powerVerdict",
    "renderPower",
    "renderHostLoad",
    "bleBudgetPerHour",
    "renderBle",
    "renderLiveLoss",
    "renderSolidNight",
    "renderStoragePill",
    "cpapStatusLabel",
    "cpapFaultSentence",
    "STATE_STALE_MS",
    "linkedWhy",
    "renderSideStats",
    "agoUtc",
    "agoSecs",
    "renderBoxHealth",
    "TL_STATE",
    "battSpark",
    "battAsOf",
    "rowShareText",
    "holesText",
    "coverageText",
)

# What the Sessions page takes beside them: the cells, the drawer, the delay strips and the click that opens a
# night in an analyzer.
NIGHT_NAMES = (
    *SHARED_NAMES,
    "NIGHT_DERIVED",
    "NIGHT_APP",
    "NIGHT_INPUT",
    "NIGHT_RUN",
    "NIGHT_RUN_WAIT",
    "NIGHT_RUN_LATE",
    "NIGHT_GLYPH",
    "nMB",
    "nHrs",
    "nBase",
    "nSpan",
    "nWd",
    "nMonth",
    "nDur",
    "nPieces",
    "N_REASON",
    "nWhy",
    "nAtLeast",
    "nRowKey",
    "nSessions",
    "nRingPpgCell",
    "nDevCell",
    "nSolidCell",
    "nSolidBlock",
    "nDrawer",
    "nFullRow",
    "nodeFileList",
    "pickRecording",
    "nightShape",
    "PAT_OPTICAL",
    "NIGHT_AUX",
    "nightFiles",
    "openNight",
    "nTmStrip",
    "nJobSays",
    "renderProbeNight",
)

# What the Analysis page takes: the analyzers and the fused pages that a night opens, and the weekly trends.
ANALYSIS_NAMES = (
    *(n for n in NIGHT_NAMES if n not in ("nTmStrip", "nJobSays", "renderProbeNight", "nDrawer", "nSolidBlock")),
    "NIGHT_FUSED",
    "nFusDev",
    "NIGHT_SITES",
    "nFusHandover",
    "nFusSiteList",
    "nFusCell",
    "nTrFmt",
    "nTrSay",
    "nTrChart",
    "nTrSettings",
    "nTrHtml",
)

# What the Live Scope page takes: the kinds of a stream, the live rates, and the averaged beat and pulse.
SCOPE_NAMES = (
    *SHARED_NAMES,
    "battChip",
    "chargeChip",
    "rssiClass",
    "OV",
    "OV_WIN_S",
    "isPpgKey",
    "isAmbientChan",
    "isPulseKey",
    "isBeatKey",
    "isEegKey",
    "CH_COLORS",
    "chanColors",
    "streamKind",
    "ovClass",
    "tlForStream",
    "ovRates",
    "nowMs",
    "rateAgeMs",
    "rateIsStale",
    "isLaneStream",
    "laneRange",
    "RPRE_MS",
    "corr",
    "bandpassIIR",
    "detectRs",
    "analyzeBeats",
    "delineate",
    "renderTable",
    "PPRE_MS",
    "orientSign",
    "detectPulses",
    "analyzePulse",
    "delineatePulse",
    "renderPulseTable",
    "_stats",
    "analyzeOxi",
    "renderOxiTable",
)
# The rules of the scope read and write the variables of one chosen stream. Here each stream keeps its own, and the
# page gets the averaged beat as numbers, because it draws the beat itself.
_SCOPE_HOST = """
let TL = null, current = null, fs = 0, sig = [], bpm = null, beatAvg = null, SHAPE = null, oxiSpo2 = [], oxiPr = [];
const renderBeat = (b, f) => { SHAPE = {b, f}; }, renderPulse = renderBeat, renderOxiTrend = () => {};
function loadTimeline(tl){ TL = tl; }
function shapeOf(key, st){
  current = key; fs = st.fs; sig = st.sig; bpm = st.bpm ?? null; beatAvg = SHAPE = null;
  key === 'ecg' ? analyzeBeats() : analyzePulse();
  st.bpm = bpm;
  return SHAPE && {...SHAPE, fs, n: beatAvg.n, rows: $('#beatTable tbody').innerHTML};
}
function oxiOf(sp, pr){ current = 'spo2'; oxiSpo2 = sp; oxiPr = pr; analyzeOxi(); return $('#beatTable tbody').innerHTML; }
"""

# What the Evidence page takes: the answers of the timing table, and the line of the host clock against the network.
EVIDENCE_NAMES = (*SHARED_NAMES, "nTmAnswer", "nTmSay", "hostClockChip", "fmtS")
_EVIDENCE_HOST = """
let _clkChrony = null;
function loadChrony(c){ _clkChrony = c || null; }
"""
# What the Archive page takes: the form of the second copy, and the recordings that are still on a device. The page gives
# its own fields to these rules, so the form fills and sends the same request as the form of the monitor.
ARCHIVE_NAMES = (
    *SHARED_NAMES,
    "$v",
    "api",
    "stKind",
    "stSyncFields",
    "loadStorage",
    "renderSealStatus",
    "renderStorageStatus",
    "stBody",
    "saveStorage",
    "testStorage",
    "pullStored",
    "recPanelId",
    "polarAsk",
    "pullRec",
    "doPull",
    "nMB",
)
# The page reads the seal by itself, so `renderSealStatus` finds no field to write here and does nothing.
_ARCHIVE_HOST = """
let STORAGE = null;
const loadMem = () => {}, pollState = () => {};
function storageNow(){ return STORAGE; }
"""
# What the System page takes: the rules that fill a request, and the rules that read a rate, a time or a device. The page
# draws its own controls and asks its own questions. Each request keeps the address and the body of the monitor.
SYSTEM_NAMES = (
    *SHARED_NAMES,
    "knownDevice",
    "guessDevice",
    "PREF_RATE",
    "RATE_WHY",
    "STREAM_LABEL",
    "rateAdvice",
    "defaultRate",
    "selectedRate",
    "bpsFor",
    "mbNight",
    "renderRingRtc",
    "renderRingIdentity",
    "sigTitle",
    "deviceHealth",
    "chargeChip",
    "presenceChip",
    "witnessChip",
    "radioChip",
    "oxyLifeChip",
    "oxyRecChip",
    "oxyStormChip",
    "fmtEvery",
    "fmtOffset",
    "fmtS",
    "fmtSabs",
    "fmtUptime",
)
# The registry of each analyzer, from the root of the repository. Each grade of the Evidence page comes from here.
REGISTRIES = {
    "CPAPDex": "cpapdex-registry.js",
    "ECGDex": "ecgdex-registry.js",
    "EEGDex": "codegen/generated/eegdex-registry.js",
    "GlucoDex": "glucodex-registry.js",
    "HRVDex": "hrvdex-registry.js",
    "MotionDex": "motiondex-registry.js",
    "OxyDex": "oxydex-registry.js",
    "PpgDex": "ppgdex-registry.js",
    "PulseDex": "pulsedex-registry.js",
}

# The pages with an address of their own, and the name that each one puts on its body.
PAGES = {
    "workbench-scope": "scope",
    "workbench-sessions": "sessions",
    "workbench-analysis": "analysis",
    "workbench-evidence": "evidence",
    "workbench-archive": "archive",
    "workbench-system": "system",
}
# Each name that the server gives, below `/` and below `/monitor/`.
FILES = (
    "workbench",
    "workbench.css",
    "workbench.js",
    "workbench-shared.js",
    "workbench-nights.js",
    "workbench-live.js",
    "workbench-fused.js",
    "workbench-clocks.js",
    "workbench-storage.js",
    "workbench-controls.js",
    "workbench-registries.js",
    "workbench-note.js",
    "workbench-pages.css",
    *PAGES,
    *(f"{p}.js" for p in PAGES),
)
_SLOTS = ("head", "ctx", "body", "scripts")

_STYLE_BLOCKS = (r"^:root\{.*?^\}", r"^body\.light\{.*?^\}", r"^\.ev\{[^\n]*\}(?:\n\.ev-[a-z]+\{[^\n]*\})+")


def summary(state: dict, host_time: str) -> dict:
    """The short state. `host_time` is the local clock of the box, `YYYY-MM-DDTHH:MM:SS`, with no zone."""
    out = {k: state.get(k) for k in STATE_KEYS}
    out["host_time"] = host_time
    out["devices"] = [{k: d.get(k) for k in DEVICE_FIELDS} for d in state["devices"]]
    out["streams"] = [{k: s.get(k) for k in STREAM_FIELDS} for s in state["streams"]]
    return out


def _cut(html: str, name: str) -> str:
    """The text of one top-level function or constant. It ends at the first line that closes it: at
    column 0, or at the end of a line whose next line starts a new one."""
    n = re.escape(name)
    m = re.search(
        rf"^(?:async )?function {n}\((?:[^\n]*\}}$|.*?(?:^\}}$| \}}$(?=\n[^\s}}])))", html, re.M | re.S
    ) or re.search(rf"^const {n} *= *(?:[\[{{]$.*?^[\]}}];|.*?;[ \t]*(?://[^\n]*)?$)", html, re.M | re.S)
    if not m:
        raise LookupError(f"monitor.html has no top-level {name}")
    # The monitor keeps the reason for each rule beside it. The page does not send that text to a phone.
    return re.sub(r"(?m)^\s*//.*\n", "", m.group(0))


def shared_script(html: str, take: tuple[str, ...] = SHARED_NAMES, host: str = "") -> str:
    """`MON`: the rules of the monitor, in a scope of their own, over elements that are not on the page.

    The `render*` functions of the monitor write into elements by id. Here those elements are detached, so
    the page reads the class and the text that the monitor shows, and it draws them in its own layout.
    `host` is the code of a page that stands beside the rules, and each name that it declares is given too."""
    body = "\n".join(_cut(html, n) for n in take)
    ids = sorted(set(re.findall(r"\$\('#(\w+(?: tbody)?)'\)", body)))
    names = ", ".join((*take, *re.findall(r"(?m)^function (\w+)", host)))
    return (
        "/* Cut from monitor.html at the time of this request. Change a rule there. */\n"
        "const MON = (() => {\n"
        f"const els = Object.fromEntries({ids!r}.map(id => [id, document.createElement(id.split(' ')[1] || 'div')]));\n"
        "const $ = sel => els[sel.slice(1)] || null;\n"
        "let STREAMS = [], DEVICES = [], ADAPTER_MAC = '', STATE = null, NIGHTS = null;\n"
        "let NIGHTS_PENDING = 0, NIGHTS_AGE_S = null, NIGHTS_TAB = 'dev';\n"
        "let renderNights = () => {}, nToast = () => {};\n"
        f"{body}\n{host}"
        "function load(s){ STATE = s; STREAMS = s.streams || []; DEVICES = s.devices || []; ADAPTER_MAC = s.adapter || ''; }\n"
        "function loadNightRows(rows, redraw, pending, age){ NIGHTS = rows; renderNights = redraw; NIGHTS_PENDING = pending | 0; NIGHTS_AGE_S = age ?? null; }\n"
        "function onToast(fn){ nToast = fn; }\n"
        f"return {{els, load, loadNightRows, onToast, {names}}};\n"
        "})();\n"
    )


def nights_script(html: str) -> str:
    """`MON` with the rules of the Nights view. The Sessions page loads it in the place of `shared_script`."""
    return shared_script(html, NIGHT_NAMES)


def scope_script(html: str) -> str:
    """`MON` with the rules of the live scope. The Live Scope page loads it in the place of `shared_script`."""
    return shared_script(html, SCOPE_NAMES, _SCOPE_HOST)


def analysis_script(html: str) -> str:
    """`MON` with the rules of the fused tab and the trends. The Analysis page loads it."""
    return shared_script(html, ANALYSIS_NAMES)


def evidence_script(html: str) -> str:
    """`MON` with the answers of the timing table and the line of the host clock. The Evidence page loads it."""
    return shared_script(html, EVIDENCE_NAMES, _EVIDENCE_HOST)


def archive_script(html: str) -> str:
    """`MON` with the rules of the Storage view. The Archive page loads it in the place of `shared_script`."""
    return shared_script(html, ARCHIVE_NAMES, _ARCHIVE_HOST)


def system_script(html: str) -> str:
    """`MON` with the rules of the devices, the settings and the clock. The System page loads it."""
    return shared_script(html, SYSTEM_NAMES)


def _note_block(html: str, kind: str) -> str:
    """The lines between the two marks of one part of the night note: `style`, `markup` or `script`."""
    m = re.search(
        rf"^[^\n]*NIGHT NOTE: {kind} \(start\)[^\n]*\n(.*?)^[^\n]*NIGHT NOTE: {kind} \(end\)", html, re.M | re.S
    )
    if not m:
        raise LookupError(f"monitor.html has no {kind} of the night note")
    return m.group(1)


def note_script(html: str) -> str:
    """The "Add note" button of the monitor, for the bar at the top of each page.

    The box, the two requests and the words are those of the monitor. Here a link opens a new document, which
    would lose a text that is not saved. So the browser asks first, and the text goes into no store: it is private."""
    return (
        "/* Cut from monitor.html at the time of this request. Change the button there. */\n"
        "(() => {\n"
        "const $ = sel => document.querySelector(sel);\n"
        f"$('#noteSlot').innerHTML = {json.dumps(_note_block(html, 'markup'))};\n"
        f"{_note_block(html, 'script')}"
        "addEventListener('beforeunload', e => { if($('#noteText').value.trim()) e.preventDefault(); });\n"
        "$('#noteBtn').hidden = false;\n"
        "})();\n"
    )


def registries_script(root: str) -> str:
    """`REG`: the entries of each registry, as the registry has them. The page counts them, and this does not.

    A registry that is not there raises. A page with eight analyzers would show a total that looks complete."""
    out = []
    for name, file in REGISTRIES.items():
        with open(os.path.join(root, file), encoding="utf-8") as fh:
            m = re.search(r"^( *)var (\w+_REGISTRY) *= *(\{\n.*?^\1\});", fh.read(), re.M | re.S)
        if not m:
            raise LookupError(f"{file} has no registry")
        # The reasons beside the entries are for a person who edits the file.
        out.append(f"{name}: " + re.sub(r"(?m)^\s*(?://.*|/\*(?s:.*?)\*/[ \t]*)\n", "", m.group(3)))
    return "/* Cut from the registries at the time of this request. */\nconst REG = {\n" + ",\n".join(out) + "\n};\n"


def page(shell: str, part: str, name: str) -> str:
    """One page of the workbench: the frame of `workbench.html`, with the four slots of `part` in it.

    The frame has one source, so a new link or a new icon reaches each page."""
    for slot in _SLOTS:
        pat = rf"<!--{slot}-->.*?<!--/{slot}-->"
        new, old = re.search(pat, part, re.S), re.search(pat, shell, re.S)
        if not new or not old:
            raise LookupError(f"{name}: no slot {slot}")
        shell = shell[: old.start()] + new.group(0) + shell[old.end() :]
    link = f'href="{name}"'
    if link not in shell or ' aria-current="page"' not in shell:
        raise LookupError(f"{name}: no link in the navigation")
    shell = shell.replace(' aria-current="page"', "", 1).replace(link, link + ' aria-current="page"', 1)
    return shell.replace("<body>", f'<body data-page="{PAGES[name]}">', 1)


def shared_style(html: str) -> str:
    """The color tokens of both themes, the badge discs and the box of the night note, as `monitor.html` has them."""
    out = []
    for pat in _STYLE_BLOCKS:
        m = re.search(pat, html, re.M | re.S)
        if not m:
            raise LookupError(f"monitor.html has no style block {pat}")
        out.append(m.group(0))
    return "\n".join(out) + "\n" + _note_block(html, "style")
