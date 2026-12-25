# tepna-capture — tests/test_adapter_pin.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# Pinning every BLE connection to the CONFIGURED adapter MAC. Regression for 2026-07-18: a controller
# power-cycle RE-ENUMERATED the hci indices (hci0 <-> hci2), so the BlueZ default became the onboard
# radio that cannot hear our sensors — every connect hung, PMD never started, and nothing in the log
# named the cause. capture.adapter_kw() resolves MAC -> hciN fresh so the pin survives re-enumeration.

import asyncio

import capture
import link_rssi
from _srcscan import module_source


def _run(coro):
    return asyncio.run(coro)


def test_parse_hci_dev_maps_both_controllers():
    out = "Devices:\n\thci2\tAA:BB:CC:DD:E0:1F\n\thci0\tAA:BB:CC:DD:E0:56\n"
    assert link_rssi.parse_hci_dev(out) == {"AA:BB:CC:DD:E0:1F": "hci2", "AA:BB:CC:DD:E0:56": "hci0"}


def test_adapter_kw_is_empty_when_unconfigured(monkeypatch):
    monkeypatch.setattr(capture, "ADAPTER", None)
    assert _run(capture.adapter_kw()) == {}  # falls back to the BlueZ default, never fails hard


def test_adapter_kw_pins_the_configured_mac(monkeypatch):
    monkeypatch.setattr(capture, "ADAPTER", "AA:BB:CC:DD:E0:1F")

    async def fake(mac, refresh=False):
        return "hci2"

    monkeypatch.setattr(link_rssi, "resolve_hci", fake)
    # bluez={"adapter": ...} — the bare `adapter` kwarg bleak deprecated is SWALLOWED once the shim goes,
    # which would drop the pin silently. See tests/test_no_deprecated_apis.py.
    assert _run(capture.adapter_kw()) == {"bluez": {"adapter": "hci2"}}
    assert _run(capture.adapter_hci()) == "hci2"  # bare name, for the PS-FTP path


def test_adapter_kw_follows_reenumeration(monkeypatch):
    """The whole point: the SAME configured MAC must resolve to whatever index it now holds."""
    monkeypatch.setattr(capture, "ADAPTER", "AA:BB:CC:DD:E0:1F")
    seq = iter(["hci0", "hci2"])  # before / after the power-cycle swap

    async def fake(mac, refresh=False):
        return next(seq)

    monkeypatch.setattr(link_rssi, "resolve_hci", fake)
    assert _run(capture.adapter_kw()) == {"bluez": {"adapter": "hci0"}}
    assert _run(capture.adapter_kw()) == {"bluez": {"adapter": "hci2"}}


def test_adapter_kw_degrades_when_adapter_missing(monkeypatch):
    """Configured adapter unplugged → fall back to the default rather than stopping capture."""
    monkeypatch.setattr(capture, "ADAPTER", "AA:BB:CC:DD:E0:1F")

    async def fake(mac, refresh=False):
        return None

    monkeypatch.setattr(link_rssi, "resolve_hci", fake)
    assert _run(capture.adapter_kw()) == {}


def test_resolve_hci_refresh_drops_a_stale_cache_entry(monkeypatch):
    """A cached index for an adapter that has vanished must not keep being served."""
    link_rssi._HCI_CACHE["AA:BB:CC:DD:EE:FF"] = "hci9"

    async def fake_run(cmd, timeout=4.0):
        return "Devices:\n\thci0\tAA:BB:CC:DD:E0:56\n"  # the cached MAC is gone

    monkeypatch.setattr(link_rssi, "_run", fake_run)
    # sysfs is read FIRST and answers for the host's own controllers on an older kernel: stubbed empty so
    # the `hcitool dev` text above is the only source (Tern batch 30, row adapter_pin-1).
    monkeypatch.setattr(link_rssi, "sysfs_hci", lambda *a, **k: {})
    assert _run(link_rssi.resolve_hci("AA:BB:CC:DD:EE:FF", refresh=True)) is None
    assert "AA:BB:CC:DD:EE:FF" not in link_rssi._HCI_CACHE


# ══ A CONTROLLER WITH NO PUBLIC ADDRESS (2026-07-26) ══════════════════════════════════════════
# An LE-only controller is entitled to have no PUBLIC address. A Raytac MDBT50Q running Zephyr's USB
# HCI reports 00:00:00:00:00:00 to both sysfs and `hcitool dev`, while BlueZ has given it the
# static-random identity AA:BB:CC:DD:E0:42 — the address it bonds with, the one bluetoothctl prints,
# and the one an operator would naturally put in `adapter:`.
#
# Without a source that knows it, resolve_hci returned None, capture logged "configured adapter not
# found — falling back to the BlueZ default", and dropped the pin. On the box that day the BlueZ
# default WAS that same untested controller, so the pin would have failed OPEN onto a different radio
# while the log claimed a fallback. That is worse than no pin at all.


def test_dbus_hci_maps_a_controller_that_has_only_a_static_random_identity(monkeypatch):
    calls = []

    async def fake_run(argv):
        calls.append(argv)
        idx = argv[3].rsplit("/", 1)[1]
        return {"hci0": 's "AA:BB:CC:DD:E0:1F"', "hci1": 's "AA:BB:CC:DD:E0:38"', "hci2": 's "AA:BB:CC:DD:E0:42"'}.get(
            idx, ""
        )

    monkeypatch.setattr(link_rssi, "_run", fake_run)
    monkeypatch.setattr(link_rssi.os, "listdir", lambda _p: ["hci0", "hci1", "hci2"])
    got = asyncio.run(link_rssi.dbus_hci())
    assert got == {"AA:BB:CC:DD:E0:1F": "hci0", "AA:BB:CC:DD:E0:38": "hci1", "AA:BB:CC:DD:E0:42": "hci2"}


def test_dbus_hci_drops_an_all_zero_address(monkeypatch):
    """A zero address is the absence of an identity, not an identity. Mapping it would let any
    unconfigured controller answer to '00:00:00:00:00:00'."""

    async def fake_run(_argv):
        return 's "00:00:00:00:00:00"'

    monkeypatch.setattr(link_rssi, "_run", fake_run)
    monkeypatch.setattr(link_rssi.os, "listdir", lambda _p: ["hci2"])
    assert asyncio.run(link_rssi.dbus_hci()) == {}


def test_dbus_hci_is_empty_when_busctl_is_absent(monkeypatch):
    """No busctl / BlueZ down must degrade to {}, never raise — the caller keeps hcitool's answer."""

    async def fake_run(_argv):
        return None

    monkeypatch.setattr(link_rssi, "_run", fake_run)
    monkeypatch.setattr(link_rssi.os, "listdir", lambda _p: ["hci0"])
    assert asyncio.run(link_rssi.dbus_hci()) == {}


def test_resolve_hci_falls_through_to_dbus_for_an_addressless_controller(monkeypatch):
    """THE regression. hcitool sees hci2 as all-zero; only BlueZ knows it is AA:BB:CC:DD:E0:42."""
    link_rssi._HCI_CACHE.clear()
    monkeypatch.setattr(link_rssi, "sysfs_hci", lambda *a, **k: {})

    async def fake_run(argv):
        if argv[0] == "hcitool":
            return "Devices:\n\thci2\t00:00:00:00:00:00\n\thci0\tAA:BB:CC:DD:E0:1F\n"
        return 's "AA:BB:CC:DD:E0:42"' if argv[3].endswith("hci2") else 's "AA:BB:CC:DD:E0:1F"'

    monkeypatch.setattr(link_rssi, "_run", fake_run)
    monkeypatch.setattr(link_rssi.os, "listdir", lambda _p: ["hci0", "hci2"])
    assert asyncio.run(link_rssi.resolve_hci("AA:BB:CC:DD:E0:42", refresh=True)) == "hci2"


def test_resolve_hci_does_not_pay_for_dbus_when_hcitool_already_answered(monkeypatch):
    """The common case must stay one subprocess: D-Bus is only consulted when the key is missing."""
    link_rssi._HCI_CACHE.clear()
    monkeypatch.setattr(link_rssi, "sysfs_hci", lambda *a, **k: {})
    seen = []

    async def fake_run(argv):
        seen.append(argv[0])
        return "Devices:\n\thci0\tAA:BB:CC:DD:E0:1F\n" if argv[0] == "hcitool" else 's "X"'

    monkeypatch.setattr(link_rssi, "_run", fake_run)
    assert asyncio.run(link_rssi.resolve_hci("AA:BB:CC:DD:E0:1F", refresh=True)) == "hci0"
    assert "busctl" not in seen, "D-Bus must not be consulted when hcitool already resolved the pin"


def test_a_device_without_its_own_adapter_inherits_the_global():
    """INHERITANCE, ASSERTED BY NAME — residue `2026-09-06-per-device-inheritance-inferred`.

    `PER-DEVICE-ADAPTER-PINNING` ticked "Tests cover: inheritance, explicit pin, pin to an absent MAC",
    but inheritance was only ever INFERRED: `test_the_partition_is_total_and_disjoint` needs it to hold
    for every device to be owned, so it is sound about the OUTCOME and silent about the MECHANISM. This
    names the mechanism, so a reader learns the rule from a test instead of from `instance_devices`.

    The rule (capture.py `instance_devices`): a device with no `adapter:` key takes the config's global
    `adapter:`; a device with one resolves it through the `adapters:` map.

    DISCRIMINATING, not just present: the pinned device must land on the OTHER instance. Asserting only
    that the inheriting device is owned would also pass if every device fell to the global."""
    mac_a = "AA:BB:CC:DD:E0:24"
    mac_b = "AA:BB:CC:DD:E0:1F"
    cfg = {
        "adapter": mac_a,
        "adapters": {"sena": mac_a, "ub500": mac_b},
        "devices": [{"name": "Inherits"}, {"name": "Pinned", "adapter": "ub500"}],
    }
    assert [d["name"] for d in capture.instance_devices(cfg, "sena")] == ["Inherits"]
    assert [d["name"] for d in capture.instance_devices(cfg, "ub500")] == ["Pinned"]
    assert capture.unowned_devices(cfg) == []


def test_an_inherited_global_written_as_a_NAME_inherits_like_a_MAC():
    """THE TWO GLOBAL FORMS ARE INTERCHANGEABLE — residue
    `2026-09-06-inherited-global-adapter-not-map-resolved`, fixed.

    This test previously asserted the OPPOSITE, and said so: a device's own `adapter:` resolved
    through the `adapters:` map while the INHERITED global was taken raw, so `adapter: sena` inherited
    NOTHING and every device relying on inheritance went unowned. It failed loudly (`unowned_devices`
    reports them, logged at startup), which is why it was pinned as behaviour rather than fixed on the
    spot — and flipping this assertion is exactly what the row said a fix would look like.

    `resolve_adapter_name`'s docstring is the promise being kept: names exist "so the config and the
    systemd unit read the same way". A raw global was the one position where they did not.

    TWO adapter-less devices, because one cannot show a PARTITION — a bug returning only the first
    inheriting device would pass a single-device fixture."""
    mac = "AA:BB:CC:DD:E0:24"
    by_name = {"adapter": "sena", "adapters": {"sena": mac}, "devices": [{"name": "d1"}, {"name": "d2"}]}
    by_mac = {"adapter": mac, "adapters": {"sena": mac}, "devices": [{"name": "d1"}, {"name": "d2"}]}
    assert [d["name"] for d in capture.instance_devices(by_name, "sena")] == ["d1", "d2"]
    assert capture.unowned_devices(by_name) == []
    # …and the MAC form is unchanged — the two are now identical in behaviour.
    assert capture.instance_devices(by_name, "sena") == capture.instance_devices(by_mac, "sena")
    assert capture.unowned_devices(by_mac) == []


def test_an_unknown_global_name_still_inherits_NOTHING():
    """The paired opposite, and the reason the fix is not simply "pass the global through". A typo'd
    global must NOT become "the default controller": `resolve_adapter_name` returns None for a name
    that is neither in the map nor a MAC, and that honesty is preserved. Without this, the fix could
    have been written as a fallback that silently adopts any string."""
    cfg = {"adapter": "senna", "adapters": {"sena": "AA:BB:CC:DD:E0:24"}, "devices": [{"name": "d1"}]}
    assert capture.instance_devices(cfg, "sena") == []
    assert capture.unowned_devices(cfg) == ["d1"]


def test_the_real_vigil_shape_is_unaffected_by_the_fix():
    """vigil's actual config: a MAC global and NO `adapters:` map at all. The fix must not disturb it —
    the map lookup misses and `_looks_like_mac` passes the MAC straight through."""
    sena = "AA:BB:CC:DD:E0:24"
    cfg = {
        "adapter": sena,
        "devices": [{"name": "O2Ring-S"}, {"name": "COOSPO-808S"}, {"name": "Polar Sense"}, {"name": "Polar H10"}],
    }
    assert len(capture.instance_devices(cfg, sena)) == 4
    assert capture.unowned_devices(cfg, [sena]) == []


# ── CPAP wedge escalation gate (residue 2026-09-04-cpap-wedge-failover-masks-escalation) ──────────
_SENA = "AA:BB:CC:DD:E0:24"  # vigil hci1, USB 1-5 — carries the four wearables
_INTEL = "AA:BB:CC:DD:E0:33"  # vigil hci2, USB 1-9 — the CPAP BLE stream's pinned adapter


def _real_shape_cfg():
    """vigil's ACTUAL config shape, read 2026-09-06: NO `adapters:` map and NO per-device `adapter:`
    pin. All four wearables inherit the top-level `adapter:`, and the CPAP is not in `devices:` at all
    — its pin lives under `cpap.ble_stream.adapter`. Built as a fixture because a synthetic
    `devices:`-entry shape never exercises this path, and the row exists precisely because a rung that
    was armed in configuration turned out unreachable in practice."""
    return {
        "adapter": _SENA,
        "devices": [{"name": "O2Ring-S"}, {"name": "COOSPO-808S"}, {"name": "Polar Sense"}, {"name": "Polar H10"}],
        "cpap": {"ble_stream": {"adapter": _INTEL}},
        "watchdog": {"enabled": True, "usb_path": "1-2"},
    }


def test_gate_escalates_when_the_pinned_adapter_serves_nothing_live_real_shape():
    """On the box the CPAP's adapter has NOTHING else declared on it, so the gate is satisfied by
    configuration. Asserted against the real shape, not a synthetic one."""
    cfg = _real_shape_cfg()
    streaming_wearables = {d["name"]: {"connected": True, "worn": True} for d in cfg["devices"]}
    g = capture.cpap_escalation_gate(cfg, _INTEL, streaming_wearables, "1-9")
    assert g["escalate"] is True, g["reason"]
    # DISCRIMINATING: the wearables are all live, on the OTHER adapter. A gate that looked at every
    # device instead of that adapter's would refuse here — which is today's global predicate.
    assert "1-9" in g["reason"]


def test_gate_refuses_when_another_device_on_that_adapter_is_live():
    """The whole point of gating: this rung can power-cycle and re-enumerate a radio, so it must not
    run while that radio is serving someone."""
    cfg = _real_shape_cfg()
    cfg["devices"].append({"name": "OnIntel", "adapter": _INTEL})
    cfg["adapters"] = {"intel": _INTEL}
    g = capture.cpap_escalation_gate(cfg, _INTEL, {"OnIntel": {"connected": True, "worn": True}}, "1-9")
    assert g["escalate"] is False
    assert "OnIntel" in g["reason"]


def test_a_charging_device_does_not_block_the_gate():
    """`connected` is not `producing` — a sensor on its charger reports connected=True while producing
    nothing. Shares `device_is_streaming` with classify_adapter_health so the two cannot disagree."""
    cfg = _real_shape_cfg()
    cfg["devices"].append({"name": "OnIntel", "adapter": _INTEL})
    cfg["adapters"] = {"intel": _INTEL}
    g = capture.cpap_escalation_gate(cfg, _INTEL, {"OnIntel": {"connected": True, "charging": True}}, "1-9")
    assert g["escalate"] is True, g["reason"]


def test_gate_refuses_the_rung_when_no_usb_path_is_derivable():
    """THE PLANT THAT MATTERS. An internal controller has no USB bus-port, and an hci index can
    re-enumerate after a rebind. Either way the derivation returns None, and the gate must REFUSE —
    never fall back to `watchdog.usb_path`, which is one static value for the whole box and on vigil
    named `1-2` (the UB500) while the watchdog watched the Sena. That fallback is how a wrong-radio
    rebind would re-enter."""
    cfg = _real_shape_cfg()
    g = capture.cpap_escalation_gate(cfg, _INTEL, {}, None)
    assert g["escalate"] is False
    assert "refusing L3" in g["reason"]
    # and it must NOT have reached for the configured static path
    assert "1-2" not in g["reason"]


def test_gate_refuses_when_no_cpap_adapter_is_pinned():
    """No pin, nothing to escalate on — and it says so rather than defaulting to the global adapter,
    which is the wearables' radio."""
    cfg = _real_shape_cfg()
    cfg["cpap"]["ble_stream"].pop("adapter")
    g = capture.cpap_escalation_gate(cfg, None, {}, "1-9")
    assert g["escalate"] is False and "nothing to escalate" in g["reason"]


def test_adapter_usb_id_derives_from_sysfs_and_returns_none_when_absent(tmp_path):
    """The bus-port comes from the ADAPTER's own sysfs walk, so it cannot name a different radio.
    Built against a fake tree rather than this host's real bus, so the test says the same thing on
    any machine."""
    root = tmp_path / "bt"
    devdir = tmp_path / "usb" / "3-7"
    devdir.mkdir(parents=True)
    (devdir / "idVendor").write_text("0a12\n")
    (root / "hci9").mkdir(parents=True)
    (root / "hci9" / "device").symlink_to(devdir)
    assert capture.adapter_usb_id("hci9", sysfs_root=str(root)) == "3-7"
    assert capture.adapter_usb_id("hci404", sysfs_root=str(root)) is None


# ── ONE RESOLVER, NOT TWO (PER-DEVICE-ADAPTER-PINNING-2026-08-26 §5, item 1) ─────────────────────
#
# The wearable path and the CPAP path each grew a MAC->hciN resolver, and the two DISAGREED about an
# `hciN` name: the CPAP path passed it through, the wearable path handed it to `resolve_hci` (which
# keys on BD_ADDR), got None, and degraded to the BlueZ default while logging "not found". These
# tests pin the merge: both wrappers delegate, the answer no longer depends on which path asks, and
# the one surviving asymmetry — who inherits the global `adapter:` — is asserted rather than implied.

_PIN_MAC = "AA:BB:CC:DD:E0:1F"


def _spy_resolver(monkeypatch):
    """Replace `capture.resolve_adapter` and return the list of calls it saw."""
    seen = []

    async def spy(spec, *, fallback=None, label="configured adapter"):
        seen.append({"spec": spec, "fallback": fallback, "label": label})
        return "hciSPY"

    monkeypatch.setattr(capture, "resolve_adapter", spy)
    return seen


def test_both_adapter_paths_DELEGATE_to_the_one_resolver(monkeypatch):
    """Assert the CALL LIST, not the return value: a wrapper that re-implements the rules would still
    return the right hciN here, and that is exactly the duplication this item removes."""
    monkeypatch.setattr(capture, "ADAPTER", _PIN_MAC)
    seen = _spy_resolver(monkeypatch)

    assert _run(capture.adapter_hci()) == "hciSPY"
    assert _run(capture._resolve_cpap_adapter("hci1")) == "hciSPY"

    assert seen == [
        {"spec": None, "fallback": _PIN_MAC, "label": "configured adapter"},
        {"spec": "hci1", "fallback": None, "label": "CPAP adapter"},
    ], "both paths must reach `resolve_adapter`, and each must carry its own fallback and label"


def test_the_wearable_path_inherits_the_global_pin_and_the_cpap_path_does_not(monkeypatch):
    """The one asymmetry that survives the merge. The CPAP carries its own config key, so inheriting
    the wearable pin would move the CPAP onto a radio nobody asked it to use."""
    monkeypatch.setattr(capture, "ADAPTER", _PIN_MAC)

    async def fake(mac, refresh=False):
        assert mac == _PIN_MAC, "only the wearable path may reach resolve_hci with the global pin"
        return "hci2"

    monkeypatch.setattr(link_rssi, "resolve_hci", fake)
    assert _run(capture.adapter_hci()) == "hci2"
    assert _run(capture._resolve_cpap_adapter(None)) is None


def test_a_bare_hci_NAME_passes_through_on_BOTH_paths(monkeypatch):
    """The disagreement this item removes. `resolve_hci` keys on BD_ADDR, so it must never see a name."""

    async def never(mac, refresh=False):
        raise AssertionError(f"resolve_hci must not be asked about the name {mac!r}")

    monkeypatch.setattr(link_rssi, "resolve_hci", never)
    monkeypatch.setattr(capture, "ADAPTER", None)

    assert _run(capture.adapter_hci("hci1")) == "hci1"
    assert _run(capture._resolve_cpap_adapter("hci1")) == "hci1"
    monkeypatch.setattr(capture, "ADAPTER", "hci3")
    assert _run(capture.adapter_hci()) == "hci3", "an hciN global is honoured, not reported absent"


def test_a_mac_resolves_IDENTICALLY_on_both_paths(monkeypatch):
    """An existing MAC-valued config keeps its behaviour, which is the byte-identical half of §5."""
    asked = []

    async def fake(mac, refresh=False):
        asked.append((mac, refresh))
        return "hci2"

    monkeypatch.setattr(link_rssi, "resolve_hci", fake)
    monkeypatch.setattr(capture, "ADAPTER", None)

    assert _run(capture.adapter_hci(_PIN_MAC)) == "hci2"
    assert _run(capture._resolve_cpap_adapter(_PIN_MAC)) == "hci2"
    assert asked == [(_PIN_MAC, True), (_PIN_MAC, True)], "never cached — hci indices re-enumerate"


def test_an_absent_mac_degrades_loudly_and_NAMES_the_asking_path(monkeypatch, caplog):
    """The pin is a preference, so an absent radio degrades. The label is what lets a reader tell the
    CPAP's own pin from the wearable one in a journal that carries both."""

    async def gone(mac, refresh=False):
        return None

    monkeypatch.setattr(link_rssi, "resolve_hci", gone)
    monkeypatch.setattr(capture, "ADAPTER", None)

    with caplog.at_level("WARNING"):
        assert _run(capture.adapter_hci(_PIN_MAC)) is None
        assert _run(capture._resolve_cpap_adapter(_PIN_MAC)) is None

    said = [r.getMessage() for r in caplog.records]
    assert any(m.startswith(f"configured adapter {_PIN_MAC} not found") for m in said), said
    assert any(m.startswith(f"CPAP adapter {_PIN_MAC} not found") for m in said), said


def test_an_unconfigured_resolver_answers_none_without_asking_anything(monkeypatch):
    """None means "let BlueZ choose", and it costs no subprocess."""

    async def never(mac, refresh=False):
        raise AssertionError("resolve_hci must not be called with nothing configured")

    monkeypatch.setattr(link_rssi, "resolve_hci", never)
    assert _run(capture.resolve_adapter(None)) is None
    assert _run(capture.resolve_adapter(None, fallback=None)) is None


# ── ONE DEVICE, ONE RADIO (PER-DEVICE-ADAPTER-PINNING-2026-08-26 §5, items 1 and 2) ──────────────────
#
# Per-device `adapter:` was PARSED before this block, and only inside `instance_devices` — the
# per-adapter partition machinery the owner withdrew on 2026-11-29. So the key existed in the config
# reference and reached no connect: every bonding and connect site in every device task read the
# process-wide `ADAPTER`, and a device pinned to the Sena bonded on the UB500 with nothing naming it.
# `device_adapter(dev)` is the one answer now, and the nine sites all ask it.
#
# BYTE-IDENTICAL for a config that pins nothing per device: an unpinned device resolves to exactly
# `ADAPTER`, and both connect helpers default their new argument to None, which `adapter_kw` maps to
# the same pin. The last test here is the gate over the sites, so the brief's "gate-asserted, not
# asserted in prose" holds against a later edit that reaches for the global again.

_DEV_PIN = "AA:BB:CC:DD:E0:24"


def test_a_device_with_no_adapter_key_inherits_the_process_pin(monkeypatch):
    """Item 1's inheritance, on the CONNECT path rather than the partition. An absent key, an absent
    device block and a device dict of None all read the same pin."""
    monkeypatch.setattr(capture, "ADAPTER", _PIN_MAC)
    monkeypatch.setattr(capture, "_CFG", {"adapter": _PIN_MAC, "adapters": {"sena": _DEV_PIN}})
    assert capture.device_adapter({"name": "h10", "address": "H10"}) == _PIN_MAC
    assert capture.device_adapter({}) == _PIN_MAC
    assert capture.device_adapter(None) == _PIN_MAC


def test_a_failover_repoint_moves_every_inheriting_device(monkeypatch):
    """WHY the inheritance reads the live global and never `cfg["adapter"]`: `_set_active_adapter` is
    the failover itself, and a device that inherits has to follow it onto the spare. A resolver keyed on
    the config would hold every unpinned device on a radio the process had already abandoned."""
    monkeypatch.setattr(capture, "ADAPTER", _PIN_MAC)
    monkeypatch.setattr(capture, "_CFG", {"adapter": _PIN_MAC})
    dev = {"name": "verity", "address": "VERITY-01"}
    assert capture.device_adapter(dev) == _PIN_MAC
    capture._set_active_adapter(_DEV_PIN)
    assert capture.device_adapter(dev) == _DEV_PIN


def test_a_per_device_pin_wins_over_the_process_pin(monkeypatch):
    """Item 1's explicit pin. A MAC passes through `resolve_adapter_name`, and a NAME resolves through
    the `adapters:` map, so the config and the systemd unit read the same way here too."""
    monkeypatch.setattr(capture, "ADAPTER", _PIN_MAC)
    monkeypatch.setattr(capture, "_CFG", {"adapter": _PIN_MAC, "adapters": {"sena": _DEV_PIN}})
    assert capture.device_adapter({"name": "h10", "adapter": _DEV_PIN}) == _DEV_PIN
    assert capture.device_adapter({"name": "h10", "adapter": "sena"}) == _DEV_PIN


def test_an_explicit_cfg_argument_beats_the_module_global(monkeypatch):
    """The function stays PURE for a caller that holds its own config — `main()` sets `_CFG`, and a test
    or a tool must not have to."""
    monkeypatch.setattr(capture, "ADAPTER", _PIN_MAC)
    monkeypatch.setattr(capture, "_CFG", {"adapters": {"sena": _PIN_MAC}})
    other = {"adapters": {"sena": _DEV_PIN}}
    assert capture.device_adapter({"adapter": "sena"}, other) == _DEV_PIN


def test_a_blank_per_device_adapter_inherits_rather_than_refusing(monkeypatch, caplog):
    """`adapter: ` in YAML reads as an empty string, and `adapter: ""` is how an operator un-pins one
    device. Both mean "no pin here", so both inherit. Reading a blank as a SPEC would warn on every
    connect of a device nobody pinned."""
    monkeypatch.setattr(capture, "ADAPTER", _PIN_MAC)
    monkeypatch.setattr(capture, "_CFG", {"adapter": _PIN_MAC})

    with caplog.at_level("WARNING"):
        assert capture.device_adapter({"adapter": ""}) == _PIN_MAC
        assert capture.device_adapter({"adapter": "   "}) == _PIN_MAC
        assert capture.device_adapter({"adapter": None}) == _PIN_MAC

    assert [r.getMessage() for r in caplog.records] == []


def test_an_unresolvable_per_device_spec_KEEPS_the_pin_and_names_the_device(monkeypatch, caplog):
    """The pin is a PREFERENCE (owner decision 2026-08-26). A typo'd name must not drop the device onto
    the BlueZ default radio that cannot hear it, and it must not stop the capture either — so the device
    keeps the process pin and the journal carries the device, the spec and the pin it kept.

    A non-string spec takes the same road: `adapter: 3` is a config error, not an address."""
    monkeypatch.setattr(capture, "ADAPTER", _PIN_MAC)
    monkeypatch.setattr(capture, "_CFG", {"adapter": _PIN_MAC, "adapters": {"sena": _DEV_PIN}})

    with caplog.at_level("WARNING"):
        assert capture.device_adapter({"name": "h10", "adapter": "snea"}) == _PIN_MAC
        assert capture.device_adapter({"address": "VERITY-01", "adapter": 3}) == _PIN_MAC

    said = [r.getMessage() for r in caplog.records]
    assert any("device h10 pins adapter 'snea'" in m and _PIN_MAC in m for m in said), said
    assert any("device VERITY-01 pins adapter 3" in m for m in said), said


def test_the_connect_helpers_default_to_the_process_pin():
    """The byte-identical half of item 1, read off the signatures: both helpers grew an argument whose
    default is None, and `adapter_kw(None)` resolves the process pin (the four tests at the top of this
    file). So a caller outside a device task connects exactly where it connected before."""
    import inspect

    for fn in (capture._connect, capture._connect_scan):
        assert inspect.signature(fn).parameters["adapter"].default is None, fn.__name__


def test_every_bonding_and_connect_site_in_a_device_task_asks_device_adapter():
    """GATE-ASSERTED, not asserted in prose (item 1's own words). Nine sites in the device tasks used to
    read the process-wide `ADAPTER`. A later edit that reaches for the global again reds here, which is
    the only way this rule survives a reader who has not read the brief.

    Counts are part of the assertion: a site that DISAPPEARS is as wrong as one that keeps the global,
    and `all()` over an empty list passes."""
    lines = module_source("capture.py").splitlines()

    bonds = [
        (i, ln)
        for i, ln in enumerate(lines, 1)
        if "bonding.ensure_bonded(addr," in ln or "bonding.is_bonded(addr," in ln
    ]
    assert len(bonds) == 5, [i for i, _ in bonds]
    assert [i for i, ln in bonds if "device_adapter(dev)" not in ln] == []

    conns = [
        (i, ln)
        for i, ln in enumerate(lines, 1)
        if any(f"async with {c}(addr" in ln for c in ("_connect", "_connect_found", "_connect_scan"))
    ]
    assert len(conns) == 5, [i for i, _ in conns]
    # Four are the device tasks. The fifth is inside `_connect_found`, which hands on the adapter that its
    # caller gave it: `test_find_before_connect.py` holds that the scan and the connect both get it.
    assert [ln.strip() for _, ln in conns if "adapter=device_adapter(dev)" not in ln] == [
        "async with _connect(addr, adapter=adapter) as client:"
    ]
