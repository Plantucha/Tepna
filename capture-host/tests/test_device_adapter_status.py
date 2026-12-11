# tepna-capture — tests/test_device_adapter_status.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# PER-DEVICE-ADAPTER-PINNING-2026-08-26 §3.5 and §3.4 — the two surfaces a per-device pin owes.
#
# §3.5: STATUS carries `adapter_pinned` (which radio config asked for) and `adapter_effective` (which
# one the device is on). They diverge exactly under an override, so one field for both hides every
# failover. §3.4: a bond is per adapter, so a pinned device can hold no key on its pinned radio and
# the strap then keeps dropping discovery until a re-bond lands there. The daemon says so at startup.

import asyncio
import logging
import re

import bonding
import capture
from _srcscan import module_source

_PIN_MAC = "AC:A7:F1:29:9D:1D"  # the config-level pin
_DEV_PIN = "00:01:95:CC:53:02"  # the radio one device names for itself

_H10 = {"name": "H10", "vendor": "Polar", "address": "AA:BB:CC:DD:EE:01"}
_STRAP_PINNED = {"name": "H10-pinned", "vendor": "Polar", "address": "AA:BB:CC:DD:EE:02", "adapter": "sena"}
_RING_OXYII = {"name": "ring", "vendor": "Wellue", "address": "AA:BB:CC:DD:EE:03", "adapter": "sena"}
_RING_LEGACY = {**_RING_OXYII, "name": "ring-legacy", "protocol": "legacy"}
_BAND = {"name": "band", "vendor": "Muse", "address": "AA:BB:CC:DD:EE:04", "adapter": "sena"}


def _cfg(*devices):
    return {"adapter": _PIN_MAC, "adapters": {"sena": _DEV_PIN}, "devices": list(devices)}


def _run(coro):
    return asyncio.run(coro)


def test_a_device_with_no_key_reports_the_config_level_pin_as_asked():
    """An inheriting device is still pinned — by the config-level key. Reporting None here would read
    as "config pins nothing" on a box whose config pins one radio for everything."""
    assert capture.device_adapter_pinned(_H10, _cfg(_H10)) == _PIN_MAC


def test_a_device_key_names_the_radio_config_asked_for():
    assert capture.device_adapter_pinned(_STRAP_PINNED, _cfg(_STRAP_PINNED)) == _DEV_PIN


def test_an_unresolvable_spec_reports_no_pin_and_names_the_spec():
    """The two facts the monitor must tell apart: config named nothing, and config named a radio that
    no `adapters:` entry matches. Borrowing the global MAC here would claim a pin nobody wrote."""
    dev = {**_STRAP_PINNED, "adapter": "ub500"}
    assert capture.device_adapter_pinned(dev, _cfg(dev)) is None
    assert capture.device_adapter_pin_spec(dev, _cfg(dev)) == "ub500"


def test_a_sound_pin_and_an_absent_key_both_name_no_spec():
    assert capture.device_adapter_pin_spec(_STRAP_PINNED, _cfg(_STRAP_PINNED)) is None
    assert capture.device_adapter_pin_spec(_H10, _cfg(_H10)) is None


def test_a_non_string_spec_is_reported_as_text():
    """A YAML `adapter: 3` reaches here as an int. The surface still has to name what config wrote."""
    dev = {**_STRAP_PINNED, "adapter": 3}
    assert capture.device_adapter_pinned(dev, _cfg(dev)) is None
    assert capture.device_adapter_pin_spec(dev, _cfg(dev)) == "3"


def test_only_the_runners_that_bond_join_the_warning_population():
    """§3.4 — the O2Ring on the OxyII protocol streams unbonded and the Muse recorder bonds nowhere, so
    a bond question over either reads False every night and says nothing about a pin."""
    assert capture.device_bonds(_H10) is True
    assert capture.device_bonds(_RING_LEGACY) is True
    assert capture.device_bonds(_RING_OXYII) is False
    assert capture.device_bonds(_BAND) is False
    assert capture.device_bonds(None) is True  # an unknown vendor takes the Polar runner


def test_the_runner_dispatch_still_names_the_five_runners_this_predicate_mirrors():
    """`device_bonds` MIRRORS `main`'s dispatch, and a mirror drifts in silence. A sixth runner reds
    here, which forces the next author to ask whether it bonds."""
    src = module_source("capture.py")
    head = src.index('        v = dev.get("vendor")')
    block = src[head : src.index("        # Supervised:", head)]
    assert set(re.findall(r"\brun_\w+", block)) == {
        "run_muse_athena",
        "run_muse",
        "run_viatom",
        "run_oxyii",
        "run_polar",
    }, block
    assert block.count("runner = ") == 3, "the dispatch reshaped — re-read device_bonds against it"


def test_status_carries_both_adapter_facts_per_device(monkeypatch):
    monkeypatch.setattr(capture, "ADAPTER", _PIN_MAC)
    monkeypatch.setitem(capture.STATUS, "devices", {})
    capture.publish_device_adapters(_cfg(_H10, _STRAP_PINNED))
    devs = capture.STATUS["devices"]
    assert devs["H10"]["adapter_pinned"] == _PIN_MAC
    assert devs["H10"]["adapter_effective"] == _PIN_MAC
    assert devs["H10"]["adapter_pin_spec"] is None
    assert devs["H10-pinned"]["adapter_pinned"] == _DEV_PIN
    assert devs["H10-pinned"]["adapter_effective"] == _DEV_PIN


def test_a_nameless_device_publishes_nothing(monkeypatch):
    """STATUS is keyed by name, so a device without one would write under a null key nothing reads."""
    monkeypatch.setattr(capture, "ADAPTER", _PIN_MAC)
    monkeypatch.setitem(capture.STATUS, "devices", {})
    capture.publish_device_adapters({**_cfg(), "devices": [{"address": "AA:BB:CC:DD:EE:05"}]})
    assert capture.STATUS["devices"] == {}


def test_a_failover_republishes_the_effective_radio_for_every_device(monkeypatch):
    """The field written once at startup reads the pre-failover radio all night — the conflation §3.5
    names. This drives the real `_set_active_adapter`, the failover mechanism itself."""
    monkeypatch.setattr(capture, "ADAPTER", _PIN_MAC)
    monkeypatch.setattr(capture, "_CFG", _cfg(_H10, _STRAP_PINNED))
    monkeypatch.setitem(capture.STATUS, "devices", {})
    capture._set_active_adapter(_DEV_PIN)
    devs = capture.STATUS["devices"]
    assert devs["H10"]["adapter_effective"] == _DEV_PIN, "an inheriting device follows the failover"
    assert devs["H10"]["adapter_pinned"] == _PIN_MAC, "what config asked for does NOT move"
    assert devs["H10-pinned"]["adapter_effective"] == _DEV_PIN
    assert devs["H10-pinned"]["adapter_pinned"] == _DEV_PIN


def _bond_answer(monkeypatch, answer):
    async def fake(address, adapter_mac=None):
        _bond_answer.seen.append((address, adapter_mac))
        return answer

    _bond_answer.seen = []
    monkeypatch.setattr(bonding, "is_bonded", fake)
    return _bond_answer.seen


def test_the_startup_warning_names_a_pinned_device_with_no_bond_there(monkeypatch, caplog):
    seen = _bond_answer(monkeypatch, False)
    with caplog.at_level(logging.WARNING):
        named = _run(capture.warn_unbonded_pins(_cfg(_STRAP_PINNED)))
    assert named == ["H10-pinned"]
    assert seen == [("AA:BB:CC:DD:EE:02", _DEV_PIN)], "the bond is read on the PINNED radio, not the global"
    assert "pins adapter" in caplog.text and "re-bond" in caplog.text


def test_an_unreadable_bond_answer_warns_about_nothing(monkeypatch, caplog):
    """`is_bonded` returns None when bluetoothctl did not answer. Unreadable is absent, never
    "unbonded", so this tripwire can only under-warn."""
    _bond_answer(monkeypatch, None)
    with caplog.at_level(logging.WARNING):
        assert _run(capture.warn_unbonded_pins(_cfg(_STRAP_PINNED))) == []
    assert caplog.text == ""


def test_a_bonded_pin_is_silent(monkeypatch, caplog):
    _bond_answer(monkeypatch, True)
    with caplog.at_level(logging.WARNING):
        assert _run(capture.warn_unbonded_pins(_cfg(_STRAP_PINNED))) == []
    assert caplog.text == ""


def test_an_unpinned_device_a_ring_and_an_addressless_row_draw_no_warning(monkeypatch, caplog):
    """A global pin moves nothing, so it costs no re-bond. The ring and the band never bond."""
    seen = _bond_answer(monkeypatch, False)
    noaddr = {"name": "ghost", "vendor": "Polar", "adapter": "sena"}
    with caplog.at_level(logging.WARNING):
        named = _run(capture.warn_unbonded_pins(_cfg(_H10, _RING_OXYII, _BAND, noaddr)))
    assert named == []
    assert seen == [], "no bond read at all — the population is empty"
    assert caplog.text == ""


def test_the_warning_reads_the_module_config_when_the_caller_passes_none(monkeypatch):
    monkeypatch.setattr(capture, "_CFG", _cfg(_STRAP_PINNED))
    _bond_answer(monkeypatch, False)
    assert _run(capture.warn_unbonded_pins()) == ["H10-pinned"]


def test_webmon_forwards_both_adapter_facts():
    """The chain is STATUS -> webmon -> monitor.html, and the middle link drops a field in silence: a
    daemon can publish a key nothing forwards. Pin the forward itself."""
    src = module_source("webmon.py")
    for key in ("adapter_pinned", "adapter_effective", "adapter_pin_spec"):
        assert f'"{key}": st.get("{key}")' in src, key
