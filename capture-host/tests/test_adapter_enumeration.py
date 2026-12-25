# tepna-capture — tests/test_adapter_enumeration.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""Tern batch 32, unit R2: radio enumeration and the reservation matcher.

- L1: a failed `list_adapters` returned [], the answer of a box with one radio. It is None now.
- L2: `parse_hciconfig` dropped a radio with no addressable BD address, so the report lost it too.
- L3: one failed enumeration left only the pinned row, and the roster read 1 radio where the box has 3.
- A4: `failover_target` matched a reservation by MAC or hci name; `_migrate_to_spare` by MAC alone.
"""

from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import adapter_hci as H  # noqa: E402
import capture  # noqa: E402
from test_capture_runners import _run  # noqa: E402

PIN = "AA:BB:CC:00:00:01"
OTHER = "AA:BB:CC:00:00:02"

_HCI_NO_ADDR = """hci0:\tType: Primary  Bus: USB
\tBD Address: AA:BB:CC:00:00:01  ACL MTU: 1021:8  SCO MTU: 64:1
\tUP RUNNING
hci1:\tType: Primary  Bus: USB
\tBD Address: 00:00:00:00:00:00  ACL MTU: 251:6  SCO MTU: 0:0
\tUP RUNNING
"""


# ── L2 ──────────────────────────────────────────────────────────────────────────────────────────
def test_a_radio_with_no_addressable_mac_is_listed_with_mac_None():
    assert capture.parse_hciconfig(_HCI_NO_ADDR) == [
        {"hci": "hci0", "mac": PIN, "up": True},
        {"hci": "hci1", "mac": None, "up": True},
    ]


def test_a_last_block_with_no_mac_is_listed_too():
    assert capture.parse_hciconfig("hci3:\tType: Primary\n\tDOWN\n") == [{"hci": "hci3", "mac": None, "up": False}]


def test_the_failover_set_still_drops_the_unaddressable_radio():
    adapters = capture.parse_hciconfig(_HCI_NO_ADDR)
    assert capture.failover_target(PIN, adapters) is None, "hci1 has no MAC to pin a reconnect to"


def _rig(monkeypatch, tmp_path, listed, responds=True):
    probed = []

    async def adapters():
        return listed

    async def probe(h):
        probed.append(h)
        return responds

    monkeypatch.setattr(capture, "list_adapters", adapters)
    monkeypatch.setattr(capture, "_adapter_responds", probe)
    capture.STATUS.pop("adapter_hci", None)
    return {"root": str(tmp_path)}, probed


def test_the_report_keeps_and_probes_a_radio_with_no_mac(tmp_path, monkeypatch):
    cfg, probed = _rig(monkeypatch, tmp_path, capture.parse_hciconfig(_HCI_NO_ADDR))
    rows = _run(capture._record_adapter_hci(cfg, "hci0", True, True, pinned_mac=PIN))
    assert [(r["hci"], r["mac"], r["pinned"], r["responds"]) for r in rows] == [
        ("hci0", PIN, True, True),
        ("hci1", "", False, True),
    ]
    assert probed == ["hci1"]
    assert capture.STATUS["adapter_hci"]["hci1"] == {
        "hci": "hci1",
        "pinned": False,
        "up": True,
        "responds": True,
        "bluez_lists": True,
    }


# ── L1 ──────────────────────────────────────────────────────────────────────────────────────────
def test_no_list_means_no_spare_and_nothing_probed():
    probed = []

    async def probe(h):
        probed.append(h)
        return True

    assert _run(capture._pick_live_spare(PIN, None, probe=probe)) is None
    assert probed == []


def test_the_pairing_panel_reports_a_failed_listing_not_an_empty_box(monkeypatch):
    async def none():
        return None

    monkeypatch.setattr(capture, "list_adapters", none)
    pairer = capture._build_cpap_pairer({"cpap": {"ble_stream": {}}}, "/nonexistent/config.yaml", _Ctl())
    out = _run(pairer._list_radios())
    assert out["ok"] is False and "radio list was not obtained" in out["error"]


class _Ctl:
    _busy = False


# ── L3 ──────────────────────────────────────────────────────────────────────────────────────────
def test_an_unenumerated_poll_writes_the_pinned_row_and_a_marker(tmp_path, monkeypatch, caplog):
    cfg, probed = _rig(monkeypatch, tmp_path, None)
    with caplog.at_level("WARNING"):
        rows = _run(capture._record_adapter_hci(cfg, "hci0", True, False, pinned_mac=PIN))
    t = rows[0]["probed_ms"]
    assert rows == [
        {
            "probed_ms": t,
            "hci": "hci0",
            "mac": PIN,
            "pinned": True,
            "up": True,
            "responds": False,
            "probe_ms": None,
            "bluez_lists": None,
        },
        {
            "probed_ms": t,
            "hci": "",
            "mac": "",
            "pinned": False,
            "up": None,
            "responds": None,
            "probe_ms": None,
            "bluez_lists": None,
        },
    ]
    assert probed == []
    assert list(capture.STATUS["adapter_hci"]) == [PIN], "the marker is no radio"
    assert any("recorded as unenumerated" in r.getMessage() for r in caplog.records)
    lines = (tmp_path / H.FILE_NAME).read_text().splitlines()
    assert lines[2].split(";")[1:] == ["", "", "0", "", "", "", ""]


def test_an_unresolved_pin_on_an_unenumerated_poll_is_not_called_absent(tmp_path, monkeypatch):
    """A pin that a failed listing did not show is not a pin that left the bus."""
    cfg, _ = _rig(monkeypatch, tmp_path, None)
    rows = _run(capture._record_adapter_hci(cfg, None, None, None, pinned_mac=PIN))
    assert [(r["hci"], r["mac"]) for r in rows] == [("", "")]


def test_an_unresolved_pin_on_an_enumerated_poll_is_still_called_absent(tmp_path, monkeypatch):
    cfg, _ = _rig(monkeypatch, tmp_path, [{"hci": "hci1", "mac": OTHER, "up": True}])
    rows = _run(capture._record_adapter_hci(cfg, None, None, None, pinned_mac=PIN))
    assert [(r["hci"], r["mac"], r["pinned"]) for r in rows] == [("hci1", OTHER, False), ("", PIN, True)]


def _row(t, hci, mac, responds=True, pinned=False):
    return {"probed_ms": t, "hci": hci, "mac": mac, "pinned": pinned, "up": True, "responds": responds, "probe_ms": 1}


def _marker(t):
    return {"probed_ms": t, "hci": "", "mac": "", "pinned": False, "up": None, "responds": None, "probe_ms": None}


def test_the_verdict_counts_markers_apart_from_radios():
    rows = [_row(1, "hci0", PIN, pinned=True), _row(1, "hci1", OTHER), _marker(2), _marker(3), _row(4, "hci0", PIN)]
    v = H.verdict_object(rows)
    assert v["status"] == "PASS"
    assert sorted(v["result"]["radios"]) == [PIN, OTHER]
    assert v["result"]["polls"] == 3 and v["result"]["unenumerated_polls"] == 2
    assert v["population"] == {"checked": 2, "eligible": 2, "excluded": 0}


def test_two_radios_with_no_mac_stay_two_radios():
    v = H.verdict_object(
        [_row(1, "hci1", ""), _row(1, "hci2", "", responds=False), _row(2, "hci2", "", responds=False)]
    )
    assert sorted(v["result"]["radios"]) == ["hci1", "hci2"]
    assert v["status"] == "FAIL"


def test_a_night_of_markers_only_names_the_missing_lists():
    v = H.verdict_object([_marker(1), _marker(2)])
    assert v["status"] == "NOT_RUN" and v["result"] is None
    assert v["reason"] == "2 poll(s) fall in the night's window, and none obtained a radio list"


def test_a_night_with_no_rows_keeps_its_reason():
    v = H.verdict_object([])
    assert v["status"] == "NOT_RUN" and "absent, or the watchdog did not run" in v["reason"]


# ── A4 ──────────────────────────────────────────────────────────────────────────────────────────
def test_the_reservation_matcher_reads_mac_or_hci_and_nothing_else():
    assert capture._reservation_holds(["hci1"], OTHER, "hci1") is True
    assert capture._reservation_holds([OTHER.lower()], OTHER, None) is True
    assert capture._reservation_holds(["hci1"], OTHER, "hci2") is False
    assert capture._reservation_holds(["hci1"], None, None) is False
    assert capture._reservation_holds([None, ""], "", "") is False
    assert capture._reservation_holds((), OTHER, "hci1") is False


def test_hci_of_reads_the_listing():
    listed = [{"hci": "hci0", "mac": PIN}, {"hci": "hci1", "mac": OTHER}]
    assert capture._hci_of(listed, OTHER.lower()) == "hci1"
    assert capture._hci_of(listed, None) is None
    assert capture._hci_of([{"hci": "hci2", "mac": None}], None) is None
    assert capture._hci_of(None, OTHER) is None


def _migrate(monkeypatch, reserved, spare_hci):
    events = []

    async def nap(_s):
        return None

    monkeypatch.setattr(capture.asyncio, "sleep", nap)
    monkeypatch.setattr(capture, "_set_active_adapter", lambda mac: None)
    monkeypatch.setattr(capture, "_failover_reserved", lambda cfg: tuple(reserved))
    monkeypatch.setattr(capture, "_radio_switch_event", events.append)
    _run(
        capture._migrate_to_spare(
            {"devices": []}, PIN, OTHER, cause="wedged", verdict={}, device_label="(x)", spare_hci=spare_hci
        )
    )
    return events[0]


def test_an_hci_reservation_is_a_preemption_in_the_migration_too(monkeypatch):
    ev = _migrate(monkeypatch, ["hci1"], "hci1")
    assert ev["preemption"] == {
        "adapter_mac": OTHER,
        "holder": "cpap.ble_stream",
        "reason": "no unreserved adapter was available",
    }


def test_an_unreserved_spare_is_no_preemption(monkeypatch):
    assert _migrate(monkeypatch, ["hci1"], "hci2")["preemption"] is None


def test_a_first_block_with_no_mac_is_listed_before_the_next_radio():
    """The block that closes when the next `hciN:` starts, as well as the last one."""
    text = "hci1:\tType: Primary\n\tBD Address: 00:00:00:00:00:00\n\tUP RUNNING\nhci0:\tType: Primary\n\tBD Address: AA:BB:CC:00:00:01\n"
    assert capture.parse_hciconfig(text) == [
        {"hci": "hci1", "mac": None, "up": True},
        {"hci": "hci0", "mac": PIN, "up": False},
    ]
