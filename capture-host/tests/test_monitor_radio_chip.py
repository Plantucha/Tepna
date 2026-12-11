# tepna-capture — tests/test_monitor_radio_chip.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""The per-device radio chip (`radioChip`) — the last link of the adapter publication (§3.5).

The chain is STATUS -> webmon `_remembered()` -> monitor.html, and every link drops a field in its own
silence: the daemon can publish a key nothing forwards, and webmon can forward a field nothing draws.
The item asks the monitor to render the EFFECTIVE radio, and the sidebar already states the process
pin, so this chip draws only where the sidebar misleads.

⚠️ These run the SHIPPED function under `node`, which the capture box does not install, so they SKIP
there and CI is their verdict. A skip is not a pass: `_render` skips loudly rather than returning an
empty result that would let every assertion below succeed over nothing.
"""

import json
import os
import shutil
import subprocess
import sys
import tempfile

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from test_monitor_device_cards import _extract  # noqa: E402

_PIN_MAC = "AC:A7:F1:29:9D:1D"  # the page's process-wide pin, as the sidebar renders it
_DEV_PIN = "00:01:95:CC:53:02"

CASES = {
    # The ordinary box: one radio, no per-device key. The sidebar says it, so the card stays quiet.
    "quiet": {"adapter_pinned": _PIN_MAC, "adapter_effective": _PIN_MAC},
    # A per-device pin: the sidebar's radio is NOT this device's radio, so the card must say which is.
    "perdevice": {"adapter_pinned": _DEV_PIN, "adapter_effective": _DEV_PIN},
    # A failover override: config asked for one radio and the device runs on another.
    "override": {"adapter_pinned": _PIN_MAC, "adapter_effective": _DEV_PIN},
    # Config named a radio and no `adapters:` entry matches it — a typo, not an inherit.
    "unresolved": {"adapter_pinned": None, "adapter_effective": _PIN_MAC, "adapter_pin_spec": "ub500"},
    # A daemon older than the publication, and a device the surface never reached.
    "absent": {"connected": True},
    "xss": {"adapter_pin_spec": "<img src=x>", "adapter_effective": "<b>x</b>"},
}


def _render():
    node = shutil.which("node")
    if node is None:
        pytest.skip("node is not installed — the browser-lane extraction cannot run here")
    prog = (
        "const CASES = " + json.dumps(CASES) + ";\n"
        # The page global the chip reads when no override arrives — the shipped call passes none.
        "let ADAPTER_MAC = " + json.dumps(_PIN_MAC) + ";\n"
        "const esc = s => String(s).replace(/[&<>\"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;',"
        "'\"':'&quot;',\"'\":'&#39;'}[c]));\n" + _extract("radioChip") + "\n"
        "const out = {};\n"
        "for (const k in CASES) out[k] = radioChip(CASES[k]);\n"
        # An explicit override must beat the global, which is what makes the chip testable alone.
        "out.__override = radioChip(CASES.quiet, 'FF:FF:FF:FF:FF:FF');\n"
        "console.log(JSON.stringify(out));\n"
    )
    with tempfile.NamedTemporaryFile("w", suffix=".js", delete=False) as fh:
        fh.write(prog)
        path = fh.name
    try:
        r = subprocess.run([node, path], capture_output=True, text=True, timeout=30)
    finally:
        os.unlink(path)
    assert r.returncode == 0, r.stderr[:2000]
    return json.loads(r.stdout)


def test_a_device_on_the_sidebars_radio_draws_nothing():
    """A chip on every card teaches an operator to stop seeing it, and the sidebar already names this
    radio. Absence here is the signal that nothing is overridden."""
    out = _render()
    assert out["quiet"] == ""
    assert out["absent"] == ""


def test_a_per_device_pin_names_the_radio_the_device_is_actually_on():
    out = _render()
    assert "radio 53:02" in out["perdevice"], out["perdevice"]
    assert "warn" not in out["perdevice"], "a pin obeyed is not a warning"
    assert _DEV_PIN in out["perdevice"], "the title carries the whole MAC"


def test_an_override_warns_and_names_BOTH_facts():
    """One number for both facts hides every override, which is the defect §3.5 names."""
    out = _render()
    assert "warn" in out["override"]
    assert _DEV_PIN in out["override"] and _PIN_MAC in out["override"]
    assert "config asked for" in out["override"]


def test_an_unresolvable_spec_reads_as_a_typo_not_an_inherit():
    """The two readings call for opposite repairs: fix `adapters:`, or leave the inherit alone."""
    out = _render()
    assert "radio unresolved" in out["unresolved"]
    assert "ub500" in out["unresolved"]
    assert "warn" in out["unresolved"]


def test_values_are_escaped():
    """Both fields are strings the daemon composes from config text, and this chip must not be the one
    place that trusts them — every sibling chip escapes."""
    out = _render()
    assert "<img" not in out["xss"] and "<b>" not in out["xss"]


def test_an_explicit_page_pin_beats_the_global():
    """The override exists so this chip is testable without the page around it. A device that is quiet
    against the real pin must speak when the page sits on another radio."""
    out = _render()
    assert out["__override"] != "", "the argument was ignored — the chip read the global instead"
    assert _PIN_MAC in out["__override"]
