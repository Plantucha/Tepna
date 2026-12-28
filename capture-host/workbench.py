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
)
STREAM_FIELDS = ("key", "label", "device", "active", "health", "healthWhy")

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

_STYLE_BLOCKS = (r"^:root\{.*?^\}", r"^body\.light\{.*?^\}", r"^\.ev\{[^\n]*\}(?:\n\.ev-[a-z]+\{[^\n]*\})+")


def summary(state: dict, host_time: str) -> dict:
    """The short state. `host_time` is the local clock of the box, `YYYY-MM-DDTHH:MM:SS`, with no zone."""
    out = {k: state.get(k) for k in STATE_KEYS}
    out["host_time"] = host_time
    out["devices"] = [{k: d.get(k) for k in DEVICE_FIELDS} for d in state["devices"]]
    out["streams"] = [{k: s.get(k) for k in STREAM_FIELDS} for s in state["streams"]]
    return out


def _cut(html: str, name: str) -> str:
    """The text of one top-level function or constant. It ends at the first line that closes it at column 0."""
    n = re.escape(name)
    m = re.search(rf"^(?:async )?function {n}\((?:[^\n]*\}}$|.*?^\}}$)", html, re.M | re.S) or re.search(
        rf"^const {n} = (?:[\[{{]$.*?^[\]}}];|[^\n]*)", html, re.M | re.S
    )
    if not m:
        raise LookupError(f"monitor.html has no top-level {name}")
    # The monitor keeps the reason for each rule beside it. The page does not send that text to a phone.
    return re.sub(r"(?m)^\s*//.*\n", "", m.group(0))


def shared_script(html: str) -> str:
    """`MON`: the rules of the monitor, in a scope of their own, over elements that are not on the page.

    The `render*` functions of the monitor write into elements by id. Here those elements are detached, so
    the page reads the class and the text that the monitor shows, and it draws them in its own layout."""
    body = "\n".join(_cut(html, n) for n in SHARED_NAMES)
    ids = sorted(set(re.findall(r"\$\('#(\w+)'\)", body)))
    names = ", ".join(SHARED_NAMES)
    return (
        "/* Cut from monitor.html at the time of this request. Change a rule there. */\n"
        "const MON = (() => {\n"
        f"const els = Object.fromEntries({ids!r}.map(id => [id, document.createElement('div')]));\n"
        "const $ = sel => els[sel.slice(1)] || null;\n"
        "let STREAMS = [], DEVICES = [], ADAPTER_MAC = '', STATE = null, NIGHTS = null;\n"
        "let renderNights = () => {};\n"
        f"{body}\n"
        "function load(s){ STATE = s; STREAMS = s.streams || []; DEVICES = s.devices || []; ADAPTER_MAC = s.adapter || ''; }\n"
        "function loadNightRows(rows, redraw){ NIGHTS = rows; renderNights = redraw; }\n"
        f"return {{els, load, loadNightRows, {names}}};\n"
        "})();\n"
    )


def shared_style(html: str) -> str:
    """The color tokens of both themes and the badge discs, as `monitor.html` has them."""
    out = []
    for pat in _STYLE_BLOCKS:
        m = re.search(pat, html, re.M | re.S)
        if not m:
            raise LookupError(f"monitor.html has no style block {pat}")
        out.append(m.group(0))
    return "\n".join(out) + "\n"
