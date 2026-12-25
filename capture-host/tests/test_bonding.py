# tepna-capture — tests/test_bonding.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# The bluetoothctl wrapper. A Polar H10 REFUSES PMD on an unauthenticated link and drops ~1-2 s after
# connect, so a correct bond is the difference between a night of ECG and a night of nothing. All of the
# logic here is text-scraping a CLI whose output format is not a contract, which is exactly why it needs
# tests: the failure mode is a silent misparse (a device reported unbonded forever, or a failed pair
# reported as success), not an exception.
#
# _btctl / _delayed_script are the only subprocess surface; both are stubbed, so no BlueZ is touched.

import asyncio

import pytest

import bonding

DEVICES_OUT = """\
Device AA:BB:CC:DD:EE:FF Polar H10 02849638
Device 11:22:33:44:55:66 Polar Verity Sense 0C301E3F
Device 99:88:77:66:55:44 Some Random Speaker
Device AA:BB:CC:DD:EE:FF Polar H10 02849638
"""

INFO_BONDED = """\
Device AA:BB:CC:DD:EE:FF (public)
\tName: Polar H10 02849638
\tPaired: yes
\tBonded: yes
\tConnected: yes
\tRSSI: 0xffffffc8 (-56)
"""

INFO_FRESH = """\
Device 11:22:33:44:55:66 (public)
\tName: Polar Verity Sense
\tPaired: no
\tBonded: no
\tConnected: no
\tRSSI: 0xffffffb0 (-80)
"""


@pytest.fixture(autouse=True)
def _no_real_bluez(monkeypatch):
    """This box HAS bluetoothctl and the CI runner does not, so a test that forgets to stub a subprocess
    entry is green here and red there — which is how two tests below shipped reaching the real binary
    (#937). `scan()` has TWO entries, `_delayed_session` and `_btctl`; stubbing one is not stubbing it.
    A test that means to drive the exec itself patches it after this fixture, so its own setattr wins."""

    async def _forbidden(*argv, **kw):
        raise AssertionError(
            f"a bonding test reached the real bluetoothctl ({argv!r}) — use _stub(), which patches "
            "BOTH _delayed_session and _btctl"
        )

    monkeypatch.setattr(asyncio, "create_subprocess_exec", _forbidden)


def _run(coro):
    return asyncio.run(coro)


def _stub(monkeypatch, *, delayed="", info_by_addr=None, record=None, complete=True):
    async def fake_delayed(lines):
        if record is not None:
            record.extend(lines)
        return delayed

    async def fake_session(lines):
        return await fake_delayed(lines), complete

    async def fake_btctl(script, timeout=20.0):
        if record is not None:
            record.append(script)
        for addr, out in (info_by_addr or {}).items():
            if addr in script:
                return out
        return delayed

    monkeypatch.setattr(bonding, "_delayed_script", fake_delayed)
    monkeypatch.setattr(bonding, "_delayed_session", fake_session)
    monkeypatch.setattr(bonding, "_btctl", fake_btctl)


def _bluez_view(monkeypatch, listed: dict, hci_of: dict | None = None):
    """What BlueZ lists ({address: hciN}) and what the kernel address resolves to ({mac: hciN})."""
    calls = []

    async def dbus():
        return dict(listed)

    async def resolve(mac, refresh=False):
        calls.append((mac, refresh))
        return (hci_of or {}).get(mac)

    monkeypatch.setattr(bonding.link_rssi, "dbus_hci", dbus)
    monkeypatch.setattr(bonding.link_rssi, "resolve_hci", resolve)
    return calls


@pytest.fixture(autouse=True)
def _empty_bluez_view(monkeypatch):
    """⚠️ THIS WAS NAMED `_no_real_bluez` AND SILENTLY REPLACED THE FIXTURE OF THAT NAME ABOVE — a
    module-level rebind, so the subprocess guard #937 added was dead from 2026-09-12 until it was
    renamed here. Two autouse fixtures cannot share a name; the later one simply wins, and nothing
    reports it but mypy's `no-redef`.

    This module is exempt from conftest's identity pin so the resolver can be tested; the default
    here is an EMPTY BlueZ view, so a test that does not set one up gets the configured address
    passed through (the documented unresolvable path) and never touches D-Bus or hcitool."""
    _bluez_view(monkeypatch, {})


# ── bluez_address: the address bluetoothctl `select` actually accepts (2026-09-12) ─────────────────
# A Zephyr dongle has two addresses — the kernel's (`hciconfig`, what an operator pins) and the
# static-random one BlueZ assigned it (`bluetoothctl list`). `select <kernel address>` prints
# "Controller … not available", exits 0, and CARRIES ON ON THE DEFAULT CONTROLLER. Measured on the box:
# every bond/forget/power-cycle pinned to hci0's dongle ran on hci3's.
def test_bluez_address_returns_the_configured_address_when_bluez_lists_it(monkeypatch):
    calls = _bluez_view(monkeypatch, {"AA:BB:CC:DD:E0:24": "hci1"})
    assert _run(bonding.bluez_address("aa:bb:cc:dd:e0:24")) == "AA:BB:CC:DD:E0:24"
    assert calls == [], "a listed address needs no hci resolution"


def test_bluez_address_maps_a_kernel_address_to_the_bluez_identity_of_the_same_hci(monkeypatch):
    calls = _bluez_view(
        monkeypatch, {"AA:BB:CC:DD:E0:6A": "hci0", "AA:BB:CC:DD:E0:B5": "hci3"}, hci_of={"AA:BB:CC:DD:E0:2E": "hci0"}
    )
    assert _run(bonding.bluez_address("AA:BB:CC:DD:E0:2E")) == "AA:BB:CC:DD:E0:6A"
    assert calls == [("AA:BB:CC:DD:E0:2E", True)], "resolved FRESH — a stale hci map is a wrong radio"


def test_bluez_address_unresolvable_passes_the_configured_value_through_with_a_warning(monkeypatch, caplog):
    """Refusing would turn a resolver hiccup into a strap that never bonds; passing through keeps the
    failure VISIBLE as `Controller X not available` in the transcript, and warns."""
    _bluez_view(monkeypatch, {"AA:BB:CC:DD:E0:6A": "hci0"}, hci_of={})
    with caplog.at_level("WARNING", logger="tepna.bonding"):
        assert _run(bonding.bluez_address("AA:BB:CC:DD:E0:2E")) == "AA:BB:CC:DD:E0:2E"
    assert any("AA:BB:CC:DD:E0:2E" in r.getMessage() and "default controller" in r.getMessage() for r in caplog.records)


def test_bluez_address_resolved_hci_that_bluez_does_not_list_is_unresolvable(monkeypatch):
    _bluez_view(monkeypatch, {"AA:BB:CC:DD:E0:6A": "hci0"}, hci_of={"AA:AA:AA:AA:AA:AA": "hci7"})
    assert _run(bonding.bluez_address("AA:AA:AA:AA:AA:AA")) == "AA:AA:AA:AA:AA:AA"


def test_bluez_address_and_select_line_are_empty_when_unpinned():
    assert _run(bonding.bluez_address(None)) is None
    assert _run(bonding.bluez_address("")) is None
    assert _run(bonding.select_line(None)) == ""


def test_select_line_is_the_bluez_address(monkeypatch):
    _bluez_view(monkeypatch, {"AA:BB:CC:DD:E0:6A": "hci0"}, hci_of={"AA:BB:CC:DD:E0:2E": "hci0"})
    assert _run(bonding.select_line("AA:BB:CC:DD:E0:2E")) == "select AA:BB:CC:DD:E0:6A\n"


def test_bluez_lists_says_whether_select_would_AIM_and_never_hides_it_behind_the_fallback(monkeypatch):
    """`bluez_address` answers the lenient question and WARNS, because refusing a resolver hiccup
    outright would turn it into a strap that never bonds. A caller about to power-cycle "the pinned
    radio" needs the other reading: `select <unlisted address>` prints `Controller ... not available`
    and bluetoothctl carries on ON THE DEFAULT CONTROLLER, so that caller would reset a healthy radio
    (Tern batch 32 row A3). The two answers come from ONE resolver, so they cannot drift."""
    _bluez_view(monkeypatch, {"AA:BB:CC:DD:E0:6A": "hci0"}, hci_of={"AA:BB:CC:DD:E0:2E": "hci0"})
    assert _run(bonding.bluez_lists("AA:BB:CC:DD:E0:2E")) is True, "resolved through hciN and back"
    assert _run(bonding.bluez_lists("AA:BB:CC:DD:E0:6A")) is True, "already the BlueZ form"
    assert _run(bonding.bluez_lists(None)) is True, "unpinned: the default controller IS the target"

    _bluez_view(monkeypatch, {"AA:BB:CC:DD:E0:6A": "hci0"}, hci_of={"AA:AA:AA:AA:AA:AA": "hci7"})
    assert _run(bonding.bluez_lists("AA:AA:AA:AA:AA:AA")) is False, "BlueZ lists no controller there"
    assert _run(bonding.bluez_address("AA:AA:AA:AA:AA:AA")) == "AA:AA:AA:AA:AA:AA", (
        "the lenient reading must not change: the transcript shows `Controller X not available`"
    )


def test_every_public_entry_point_selects_by_the_bluez_address(monkeypatch):
    """scan · bond · is_bonded · trusted_flags · forget — all five reach bluetoothctl through the
    resolver, so a pinned Zephyr dongle is addressed by the identity BlueZ has for it."""
    _bluez_view(monkeypatch, {"AA:BB:CC:DD:E0:6A": "hci0"}, hci_of={"AA:BB:CC:DD:E0:2E": "hci0"})
    rec = []
    _stub(monkeypatch, delayed=INFO_BONDED, record=rec)
    k = "AA:BB:CC:DD:E0:2E"
    _run(bonding.scan(k, seconds=0))
    _run(bonding.bond("AA:BB:CC:DD:EE:FF", k))
    _run(bonding.is_bonded("AA:BB:CC:DD:EE:FF", k))
    _run(bonding.trusted_flags(["AA:BB:CC:DD:EE:FF"], k))
    _run(bonding.forget("AA:BB:CC:DD:EE:FF", k))
    # _delayed_script records (delay, line) tuples — one script per `select` line; _btctl records whole
    # scripts. EVERY bluetoothctl session must open with the resolved select, including scan's
    # per-device `info` enrichment, which was unselected until 2026-09-12 and read bond state off the
    # default controller.
    sessions = [r for r in rec if isinstance(r, str)]
    selects = [r[1] for r in rec if isinstance(r, tuple) and r[1].startswith("select")]
    assert len(selects) == 2, rec  # scan + bond
    assert len(sessions) >= 4, rec  # scan's info · is_bonded · trusted · forget
    assert all(s == "select AA:BB:CC:DD:E0:6A" for s in selects), selects
    assert all(s.startswith("select AA:BB:CC:DD:E0:6A\n") for s in sessions), sessions
    assert not any(k in r for r in sessions), "the kernel address must never reach bluetoothctl"


# ── adapter selection ───────────────────────────────────────────────────────────────────────────────
def test_adapter_prefix_selects_the_configured_radio_or_nothing():
    assert bonding._adapter_prefix("AA:AA:AA:AA:AA:AA") == [(0, "select AA:AA:AA:AA:AA:AA")]
    assert bonding._adapter_prefix(None) == [], "unconfigured must not emit a select at all"


def test_scan_selects_the_adapter_before_scanning(monkeypatch):
    """On a multi-radio host, scanning the wrong controller finds nothing and looks like a dead sensor."""
    rec = []
    _stub(monkeypatch, delayed=DEVICES_OUT, record=rec)
    _run(bonding.scan("AA:AA:AA:AA:AA:AA", seconds=0))
    assert rec[0] == (0, "select AA:AA:AA:AA:AA:AA"), "select must come first, before scan on"


# ── scan parsing ────────────────────────────────────────────────────────────────────────────────────
def test_scan_parses_devices_and_dedupes_by_address(monkeypatch):
    _stub(monkeypatch, delayed=DEVICES_OUT)
    found = _run(bonding.scan(seconds=0))
    addrs = [f.address for f in found]
    assert len(addrs) == len(set(addrs)) == 3, "a repeated advertisement must not duplicate the device"
    assert "AA:BB:CC:DD:EE:FF" in addrs


def test_scan_flags_known_health_sensors(monkeypatch):
    _stub(monkeypatch, delayed=DEVICES_OUT)
    by = {f.address: f for f in _run(bonding.scan(seconds=0))}
    assert by["AA:BB:CC:DD:EE:FF"].health is True
    assert by["11:22:33:44:55:66"].health is True
    assert by["99:88:77:66:55:44"].health is False, "a speaker must not be foregrounded as a sensor"


def test_scan_enriches_from_info(monkeypatch):
    _stub(
        monkeypatch,
        delayed=DEVICES_OUT,
        info_by_addr={"AA:BB:CC:DD:EE:FF": INFO_BONDED, "11:22:33:44:55:66": INFO_FRESH},
    )
    by = {f.address: f for f in _run(bonding.scan(seconds=0))}
    h10 = by["AA:BB:CC:DD:EE:FF"]
    assert h10.bonded is True and h10.connected is True and h10.rssi == -56
    verity = by["11:22:33:44:55:66"]
    assert verity.bonded is False and verity.connected is False and verity.rssi == -80


def test_scan_reads_the_signed_rssi_not_the_hex_word(monkeypatch):
    """bluetoothctl prints `RSSI: 0xffffffc8 (-56)`. Taking the hex would yield 4294967240."""
    _stub(monkeypatch, delayed="Device AA:BB:CC:DD:EE:FF X\n", info_by_addr={"AA:BB:CC:DD:EE:FF": INFO_BONDED})
    assert _run(bonding.scan(seconds=0))[0].rssi == -56


def test_scan_leaves_rssi_none_when_absent(monkeypatch):
    """No RSSI line means unknown. A fabricated 0 would sort as the strongest signal on the list."""
    _stub(
        monkeypatch,
        delayed="Device AA:BB:CC:DD:EE:FF Polar H10\n",
        info_by_addr={"AA:BB:CC:DD:EE:FF": "Device AA:BB:CC:DD:EE:FF\n\tBonded: no\n"},
    )
    assert _run(bonding.scan(seconds=0))[0].rssi is None


def test_scan_orders_health_first_then_strongest_signal(monkeypatch):
    """Ordering is what the UI shows first — a bedside user picking their strap should not have to hunt
    past a neighbour's speaker."""
    out = (
        "Device 99:88:77:66:55:44 Loud Speaker\n"
        "Device AA:BB:CC:DD:EE:FF Polar H10\n"
        "Device 11:22:33:44:55:66 Polar Verity Sense\n"
    )
    _stub(
        monkeypatch,
        delayed=out,
        info_by_addr={
            "99:88:77:66:55:44": "\tRSSI: 0x0 (-30)\n",  # strongest, but not a sensor
            "AA:BB:CC:DD:EE:FF": "\tRSSI: 0x0 (-70)\n",
            "11:22:33:44:55:66": "\tRSSI: 0x0 (-50)\n",
        },
    )
    order = [f.address for f in _run(bonding.scan(seconds=0))]
    assert order[0] == "11:22:33:44:55:66", "health sensors first, strongest of them leading"
    assert order[1] == "AA:BB:CC:DD:EE:FF"
    assert order[2] == "99:88:77:66:55:44", "non-sensor sorts last despite the best RSSI"


def test_scan_puts_unknown_rssi_after_known_within_the_same_class(monkeypatch):
    out = "Device AA:BB:CC:DD:EE:FF Polar A\nDevice 11:22:33:44:55:66 Polar B\n"
    _stub(
        monkeypatch,
        delayed=out,
        info_by_addr={
            "AA:BB:CC:DD:EE:FF": "\tBonded: no\n",  # no RSSI at all
            "11:22:33:44:55:66": "\tRSSI: 0x0 (-90)\n",  # weak, but known
        },
    )
    assert [f.address for f in _run(bonding.scan(seconds=0))][0] == "11:22:33:44:55:66"


# ── is_bonded / ensure_bonded ───────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize(
    "info,expected",
    [
        ("\tBonded: yes\n", True),
        ("\tBonded: yes\n\tPaired: yes\n", True),
        # VIGIL-DEEP-ANALYSIS §2D: `Paired: yes` WITHOUT `Bonded: yes` is a transient LE pairing with no
        # stored long-term keys — NOT bonded. It used to return True, so ensure_bonded skipped the re-pair
        # and the strap kept dropping discovery. Now it falls through to a re-pair (idempotent, costs nothing).
        ("\tPaired: yes\n", False),
        ("\tBonded: no\n\tPaired: yes\n", False),
        ("\tBonded: no\n\tPaired: no\n", False),
        ("", False),  # device unknown to the controller
    ],
)
def test_is_bonded_requires_bonded_not_merely_paired(monkeypatch, info, expected):
    _stub(monkeypatch, delayed=info)
    assert _run(bonding.is_bonded("AA:BB:CC:DD:EE:FF")) is expected


def test_ensure_bonded_short_circuits_when_already_bonded(monkeypatch):
    """Called before every connect. Re-pairing an already-bonded strap costs ~20 s of scripted
    bluetoothctl and can drop a live link, so the fast path must not touch bond()."""
    _stub(monkeypatch, delayed="\tBonded: yes\n")
    called = []
    monkeypatch.setattr(bonding, "bond", lambda *a, **k: called.append(a))
    assert _run(bonding.ensure_bonded("AA:BB:CC:DD:EE:FF")) is True
    assert not called, "must not re-bond an already-bonded device"


def test_ensure_bonded_bonds_when_not_yet_paired(monkeypatch):
    _stub(monkeypatch, delayed="\tBonded: no\n")

    async def fake_bond(address, adapter_mac=None):
        return {"ok": True, "detail": "paired", "address": address}

    monkeypatch.setattr(bonding, "bond", fake_bond)
    assert _run(bonding.ensure_bonded("AA:BB:CC:DD:EE:FF")) is True


def test_ensure_bonded_reports_failure_rather_than_raising(monkeypatch):
    _stub(monkeypatch, delayed="\tBonded: no\n")

    async def fake_bond(address, adapter_mac=None):
        return {"ok": False, "detail": "auth-failed", "address": address}

    monkeypatch.setattr(bonding, "bond", fake_bond)
    assert _run(bonding.ensure_bonded("AA:BB:CC:DD:EE:FF")) is False


# ── bond ────────────────────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize(
    "out,ok,detail",
    [
        ("Pairing successful", True, "paired"),
        ("[CHG] Device AA:BB:CC:DD:EE:FF Bonded: yes\n", True, "paired"),
        # Another device that bonds while this session is open (board #23544, B5).
        ("[CHG] Device AA:BB:CC:00:00:01 Bonded: yes\n", False, "failed"),
        ("\tBonded: yes\n", False, "failed"),
        ("Failed to pair: org.bluez.Error.AuthenticationFailed", False, "auth-failed"),
        ("Device AA:BB:CC:DD:EE:FF not available", False, "not-found"),
        ("some other noise", False, "failed"),
    ],
)
def test_bond_classifies_the_outcome(monkeypatch, out, ok, detail):
    """The detail string drives what the UI tells the user to do — retry, move closer, or wake the
    device. Collapsing these into a bare False sends them to the wrong remedy."""
    _stub(monkeypatch, delayed=out)
    r = _run(bonding.bond("AA:BB:CC:DD:EE:FF"))
    assert r["ok"] is ok and r["detail"] == detail and r["address"] == "AA:BB:CC:DD:EE:FF"


def test_bond_registers_a_just_works_agent_before_pairing(monkeypatch):
    """Headless: with no agent registered the pair prompts on a console nobody is watching and times out."""
    rec = []
    _stub(monkeypatch, delayed="Pairing successful", record=rec)
    _run(bonding.bond("AA:BB:CC:DD:EE:FF"))
    cmds = [c for _d, c in rec if isinstance(_d, (int, float))]
    assert "agent NoInputNoOutput" in cmds and "default-agent" in cmds
    assert cmds.index("agent NoInputNoOutput") < cmds.index("pair AA:BB:CC:DD:EE:FF")


def test_bond_never_sets_trust_and_still_untrusts_after_pair(monkeypatch):
    """The §B2 leak window is CLOSED BY CONSTRUCTION (VIGIL-BLUETOOTH-ADVERSARIAL-AUDIT 2026-09-05).

    The old script set `trust` ~10 s before revoking it, so a session death in between leaked the
    flag permanently — measured on the live box: both Polars `Trusted: yes` months after the untrust
    shipped. A script that never issues `trust` has no window to leak; the trailing `untrust` stays
    as retrofit cleanup for flags left by the old script or an operator's hand-`trust`.
    (Deliberately replaces the former 'trust must precede pair — 2026-07-16' assertion.)"""
    rec = []
    _stub(monkeypatch, delayed="Pairing successful", record=rec)
    _run(bonding.bond("AA:BB:CC:DD:EE:FF"))
    cmds = [c for _d, c in rec if isinstance(_d, (int, float))]
    assert "trust AA:BB:CC:DD:EE:FF" not in cmds
    assert cmds.index("pair AA:BB:CC:DD:EE:FF") < cmds.index("untrust AA:BB:CC:DD:EE:FF")


# ── trusted_flags — the §B2 startup tripwire ────────────────────────────────────────────────────────
def test_trusted_flags_returns_only_the_trusted_subset(monkeypatch):
    _stub(
        monkeypatch,
        info_by_addr={
            "AA:AA:AA:AA:AA:AA": "Paired: yes\n\tBonded: yes\n\tTrusted: yes",
            "BB:BB:BB:BB:BB:BB": "Paired: yes\n\tBonded: yes\n\tTrusted: no",
            "CC:CC:CC:CC:CC:CC": "Device CC:CC:CC:CC:CC:CC not available",
        },
    )
    got = _run(bonding.trusted_flags(["AA:AA:AA:AA:AA:AA", "BB:BB:BB:BB:BB:BB", "CC:CC:CC:CC:CC:CC"]))
    assert got == ["AA:AA:AA:AA:AA:AA"]


def test_trusted_flags_selects_the_configured_adapter(monkeypatch):
    """Trust is PER-ADAPTER (the live box read Trusted:no on hci0 and yes on hci1 for the same
    device) — an unselected query answers about the wrong radio and under-warns."""
    rec = []
    _stub(monkeypatch, delayed="Trusted: yes", record=rec)
    got = _run(bonding.trusted_flags(["AA:AA:AA:AA:AA:AA"], "00:11:22:33:44:55"))
    assert got == ["AA:AA:AA:AA:AA:AA"]
    assert rec and rec[0].startswith("select 00:11:22:33:44:55\n")


def test_trusted_flags_treats_a_read_failure_as_unknown_not_trusted(monkeypatch):
    async def boom(script, timeout=20.0):
        raise RuntimeError("bluetoothctl unavailable")

    monkeypatch.setattr(bonding, "_btctl", boom)
    assert _run(bonding.trusted_flags(["AA:AA:AA:AA:AA:AA"])) == []


# ── forget ──────────────────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize(
    "out,ok",
    [
        ("Device has been removed", True),
        ("[DEL] Device AA:BB:CC:DD:EE:FF removed", True),
        ("Device AA:BB:CC:DD:EE:FF not available", False),
    ],
)
def test_forget_reports_removal(monkeypatch, out, ok):
    _stub(monkeypatch, delayed=out)
    assert _run(bonding.forget("AA:BB:CC:DD:EE:FF"))["ok"] is ok


def test_forget_targets_the_configured_adapter(monkeypatch):
    rec = []
    _stub(monkeypatch, delayed="Device has been removed", record=rec)
    _run(bonding.forget("AA:BB:CC:DD:EE:FF", "AA:AA:AA:AA:AA:AA"))
    assert "select AA:AA:AA:AA:AA:AA" in rec[0]
    assert "remove AA:BB:CC:DD:EE:FF" in rec[0]


# ── property updates are not names (2026-07-19) ─────────────────────────────────────────────────────
# bluetoothctl prints announcements and property updates in the SAME `Device <addr> <rest>` shape:
#     [NEW] Device AA:BB:CC:DD:E0:15 Polar Sense 0C301E3F
#     [CHG] Device AA:BB:CC:DD:E0:15 RSSI: 0xffffffd8 (-40)
# A naive capture takes the RSSI line for the name. That is not cosmetic — the monitor infers
# vendor/model from the name, matches nothing, and the identity gate then REFUSES to remember the
# sensor: "not recognised — needs vendor, model", for a device sitting at -40 dBm that BlueZ knew
# perfectly well as "Polar Sense 0C301E3F".

SCAN_WITH_PROPS = """\
[NEW] Device AA:BB:CC:DD:E0:15 Polar Sense 0C301E3F
[CHG] Device AA:BB:CC:DD:E0:15 RSSI: 0xffffffd8 (-40)
[CHG] Device AA:BB:CC:DD:E0:15 TxPower: 4
[CHG] Device AA:BB:CC:DD:E0:15 ManufacturerData Key: 0x006b
[NEW] Device 99:88:77:66:55:44 99-88-77-66-55-44
[CHG] Device 99:88:77:66:55:44 Name: Later Real Name
"""


@pytest.mark.parametrize(
    "tail",
    [
        "RSSI: 0xffffffd8 (-40)",
        "TxPower: 4",
        "Connected: yes",
        "Paired: no",
        "ServicesResolved: yes",
        "UUIDs: 0000180f-0000-1000-8000-00805f9b34fb",
        "Battery Percentage: 0x64",
    ],
)
def test_property_updates_are_not_treated_as_names(tail):
    assert bonding.is_property_line(tail) is True


@pytest.mark.parametrize(
    "name", ["Polar Sense 0C301E3F", "Polar H10 02849638", "S8-AW 2100", "Laser Carver", "PR BT 6C03"]
)
def test_real_names_are_not_mistaken_for_properties(name):
    assert bonding.is_property_line(name) is False


def test_a_real_name_survives_an_rssi_line_arriving_first(monkeypatch):
    """THE regression. Order must not decide the name."""
    _stub(monkeypatch, delayed=SCAN_WITH_PROPS)
    by = {f.address: f for f in _run(bonding.scan(seconds=0))}
    assert by["AA:BB:CC:DD:E0:15"].name == "Polar Sense 0C301E3F"
    assert by["AA:BB:CC:DD:E0:15"].health is True, "a correctly-named Polar must be flagged a sensor"


def test_rssi_is_taken_from_the_scan_stream(monkeypatch):
    """`info` reports RSSI only for a LIVE connection, so every discovered device came back with
    rssi=None — while the value sat in the scan lines being discarded as names."""
    _stub(monkeypatch, delayed=SCAN_WITH_PROPS, info_by_addr={"AA:BB:CC:DD:E0:15": "\tBonded: yes\n"})
    by = {f.address: f for f in _run(bonding.scan(seconds=0))}
    assert by["AA:BB:CC:DD:E0:15"].rssi == -40


def test_a_real_name_replaces_an_address_placeholder(monkeypatch):
    _stub(monkeypatch, delayed=SCAN_WITH_PROPS)
    assert bonding.is_placeholder_name("99-88-77-66-55-44") is True
    assert bonding.is_placeholder_name("Polar Sense 0C301E3F") is False


def test_info_supplies_a_name_when_the_scan_only_saw_a_placeholder(monkeypatch):
    """Last resort: BlueZ's cached Name is authoritative and survives a scan that never announced one."""
    _stub(
        monkeypatch,
        delayed="[NEW] Device AA:BB:CC:DD:E0:15 AA-BB-CC-DD-E0-15\n",
        info_by_addr={"AA:BB:CC:DD:E0:15": "\tName: Polar Sense 0C301E3F\n\tBonded: yes\n"},
    )
    f = _run(bonding.scan(seconds=0))[0]
    assert f.name == "Polar Sense 0C301E3F" and f.health is True


def test_a_placeholder_never_overwrites_a_real_name(monkeypatch):
    _stub(
        monkeypatch,
        delayed=(
            "[NEW] Device AA:BB:CC:DD:E0:15 Polar Sense 0C301E3F\n[CHG] Device AA:BB:CC:DD:E0:15 AA-BB-CC-DD-E0-15\n"
        ),
    )
    assert _run(bonding.scan(seconds=0))[0].name == "Polar Sense 0C301E3F"


def test_bond_untrusts_after_pairing_so_bleak_is_the_sole_initiator(monkeypatch):
    # VIGIL-DEEP-ANALYSIS §2D: the LTK from `pair` is the bond; persistent `trust` makes the kernel
    # auto-reconnect and race bleak. bond() must revoke it (untrust) after pairing.
    rec = []
    _stub(monkeypatch, delayed="Pairing successful\n", record=rec)
    _run(bonding.bond("AA:BB:CC:DD:EE:FF"))
    cmds = " ".join(c for _, c in [x if isinstance(x, tuple) else (0, x) for x in rec])
    assert "untrust AA:BB:CC:DD:EE:FF" in cmds
    assert "pair AA:BB:CC:DD:EE:FF" in cmds  # still pairs (the bond is kept)


# ── _btctl: the pipes, and the script that reaches bluetoothctl ─────────────────────────────────────
# Every bond, scan and info goes through one `create_subprocess_exec`. Existing tests fake it and assert
# the PARSED result, so the three pipe arguments and the script bytes were never observed.


def test_btctl_wires_all_three_pipes_and_feeds_the_script_on_stdin(monkeypatch):
    """bluetoothctl is interactive: without `stdin=PIPE` the script cannot be delivered at all and the
    session sits at its prompt until the timeout. Without `stdout=PIPE` the answer goes to the daemon's
    own stdout and `out` is None. And `stderr=STDOUT` is why a failed pair — which bluetoothctl reports
    on stderr — reaches the `"Pairing successful" in out` test rather than vanishing."""
    seen = {}

    class P:
        returncode = 0

    async def fake_exec(*argv, **kw):
        seen["argv"], seen["kw"] = list(argv), kw
        return P()

    async def fake_comm(proc, timeout, stdin=None):
        seen["stdin"], seen["timeout"] = stdin, timeout
        return b"Bonded: yes\n", b""

    monkeypatch.setattr(bonding.asyncio, "create_subprocess_exec", fake_exec)
    monkeypatch.setattr(bonding.proc_util, "communicate", fake_comm)

    out = _run(bonding._btctl("info AA:BB\nquit\n", timeout=8))
    assert out == "Bonded: yes\n"
    assert seen["argv"] == ["bluetoothctl"]
    assert seen["kw"]["stdin"] is bonding.asyncio.subprocess.PIPE, "no stdin pipe = the script is never delivered"
    assert seen["kw"]["stdout"] is bonding.asyncio.subprocess.PIPE, "no stdout pipe = no answer to parse"
    assert seen["kw"]["stderr"] is bonding.asyncio.subprocess.STDOUT, (
        "bluetoothctl reports pairing failures on stderr; they must land in the stream that is read"
    )
    assert seen["stdin"] == b"info AA:BB\nquit\n", "the script must arrive verbatim, as bytes"
    assert seen["timeout"] == 8, "the caller's bound must reach communicate, which kills AND reaps"


def test_a_btctl_timeout_yields_NONE_rather_than_raising_or_an_empty_transcript(monkeypatch):
    """Never a raise — that would take down a bond attempt. But not `""` either (ABSENCE-SURVEY
    3720ab19bc82): an empty transcript reads as "Bonded: no" to every substring test, which forced a
    re-pair and spent a re-bond attempt on no evidence. None says the state was not read."""

    class P:
        returncode = 0

    async def fake_exec(*a, **k):
        return P()

    async def boom(proc, timeout, stdin=None):
        raise bonding.asyncio.TimeoutError()

    monkeypatch.setattr(bonding.asyncio, "create_subprocess_exec", fake_exec)
    monkeypatch.setattr(bonding.proc_util, "communicate", boom)
    assert _run(bonding._btctl("x\n")) is None
    monkeypatch.setattr(bonding, "select_line", lambda _a: _sel())
    assert _run(bonding.is_bonded("AA:BB:CC:DD:EE:01")) is None, "an unanswered info is an unknown bond, not 'no'"
    assert _run(bonding.forget("AA:BB:CC:DD:EE:01"))["ok"] is False


async def _sel():
    return ""


def test_the_pair_script_revokes_trust_and_ends_cleanly(monkeypatch):
    """The `untrust` is deliberate and documented: `trust` only sets the kernel auto-reconnect flag,
    which RACES bleak for the single ACL slot and produces br-connection-canceled. Dropping it leaves
    the kernel competing with the app for every future connect — a failure that shows up nowhere near
    the bond that caused it."""
    seen = {}

    async def fake_delayed(lines):
        seen["lines"] = list(lines)
        return "Pairing successful\n"

    monkeypatch.setattr(bonding, "_delayed_script", fake_delayed)
    _run(bonding.bond("AA:BB:CC:DD:EE:FF"))

    cmds = [c for _d, c in seen["lines"]]
    assert "pair AA:BB:CC:DD:EE:FF" in cmds, "the address must reach the pair command"
    assert "untrust AA:BB:CC:DD:EE:FF" in cmds, (
        "trust is revoked so bleak is the sole initiator — omitting it re-opens the ACL race"
    )
    assert cmds[-1] == "quit", "the session must be closed, not left for the timeout to reap"
    assert cmds.index("pair AA:BB:CC:DD:EE:FF") < cmds.index("untrust AA:BB:CC:DD:EE:FF"), (
        "untrust follows the pair — reversing it revokes nothing"
    )
    assert all(d >= 0 for d, _c in seen["lines"]), "every step is delay-paced; bluetoothctl drops fast input"


# ── _delayed_script: the session that must stay open, and be closed ─────────────────────────────────
def _script_harness(monkeypatch, output=b"", wait_raises=None):
    """A bluetoothctl stand-in that records the pipes, every byte written, and whether it was reaped."""
    seen = {"writes": [], "killed": False, "stdin_closed": False, "sleeps": [], "reads": [], "reaps": []}

    class _Stdin:
        def write(self, b):
            seen["writes"].append(b)

        async def drain(self):
            pass

        def close(self):
            seen["stdin_closed"] = True

    class _Stdout:
        def __init__(self, data):
            self._d = [*data, b""] if isinstance(data, list) else [data, b""]

        async def read(self, n):
            seen["reads"].append(n)
            # Strict: a read after EOF raises (IndexError). A lenient `b""` forever lets a drain loop that
            # ignores EOF spin without ever yielding, which the mutation gate reads as a TIMEOUT.
            return self._d.pop(0)

    class P:
        returncode = 0

        def __init__(self):
            self.stdin, self.stdout = _Stdin(), _Stdout(output)

        async def wait(self):
            if wait_raises:
                raise wait_raises
            return 0

        def kill(self):
            seen["killed"] = True

    async def fake_exec(*argv, **kw):
        seen["argv"], seen["kw"] = list(argv), kw
        return P()

    async def fake_sleep(d):
        seen["sleeps"].append(d)

    monkeypatch.setattr(bonding.asyncio, "create_subprocess_exec", fake_exec)

    async def fake_wait_for(aw, timeout):
        seen["reaps"].append(timeout)
        return await aw

    monkeypatch.setattr(bonding.asyncio, "sleep", fake_sleep)
    monkeypatch.setattr(bonding.asyncio, "wait_for", fake_wait_for)
    return seen


def test_the_scripted_session_writes_every_command_and_closes_stdin(monkeypatch):
    """ONE bluetoothctl session, because a cross-session scan loses the discovery cache — that is why
    this exists instead of separate `_btctl` calls. Each command is newline-terminated and delivered on
    stdin; closing stdin is what makes bluetoothctl exit rather than sit until the 5 s reap."""
    seen = _script_harness(monkeypatch, output=b"Device AA:BB Polar H10\n")
    out = _run(bonding._delayed_script([(0.5, "scan on"), (1.0, "scan off"), (0, "quit")]))

    assert out == "Device AA:BB Polar H10\n", "the drained stdout must be returned, decoded"
    assert seen["writes"] == [b"scan on\n", b"scan off\n", b"quit\n"], "every command, in order, newline-terminated"
    assert seen["stdin_closed"] is True, "stdin must close or bluetoothctl never exits on its own"
    assert seen["kw"]["stdin"] is bonding.asyncio.subprocess.PIPE
    assert seen["kw"]["stdout"] is bonding.asyncio.subprocess.PIPE
    assert seen["kw"]["stderr"] is bonding.asyncio.subprocess.STDOUT


def test_the_delays_are_honoured_because_discovery_needs_time(monkeypatch):
    """`scan on` must be given real time before `devices` is asked, or the listing is empty. A dropped
    delay does not fail — it returns a SHORTER device list, which reads as "nothing was advertising"."""
    seen = _script_harness(monkeypatch)
    _run(bonding._delayed_script([(0.5, "scan on"), (8.0, "scan off"), (0, "quit")]))
    assert 0.5 in seen["sleeps"] and 8.0 in seen["sleeps"], "each stated delay is actually awaited"
    assert 0 not in seen["sleeps"], "a zero delay is skipped, not slept on"


def test_a_session_that_will_not_exit_is_killed_rather_than_left(monkeypatch):
    """CAPTURE-HOST-DEEP-AUDIT §E1's neighbour: a bluetoothctl that ignores its closed stdin must be
    killed, or it holds the adapter for the daemon's lifetime and every later scan finds nothing."""
    seen = _script_harness(monkeypatch, wait_raises=bonding.asyncio.TimeoutError())
    _run(bonding._delayed_script([(0, "quit")]))
    assert seen["killed"] is True, "the reap is bounded at 5s and then it is killed"


def test_scan_asks_for_devices_after_scanning_and_quits(monkeypatch):
    """The order is the whole function: scan on -> wait -> scan off -> devices -> quit. Asking for
    `devices` before `scan off` returns a partial list; omitting `quit` leaves the session to time out."""
    rec = []
    _stub(
        monkeypatch,
        delayed="Device AA:BB:CC:DD:EE:FF Polar H10 ABCDEF\n",
        info_by_addr={"AA:BB:CC:DD:EE:FF": "Bonded: yes\n"},
        record=rec,
    )
    found = _run(bonding.scan(seconds=3.0))

    script = [x for x in rec if isinstance(x, tuple)]
    assert [c for _d, c in script] == ["scan on", "scan off", "devices", "quit"], "the order is load-bearing"
    assert [d for d, c in script if c == "scan off"] == [3.0], (
        "the caller's duration is what the scan actually runs for"
    )
    # The `info` enrichment is part of scan(), not a separate call the caller makes. An earlier version
    # of this test stubbed only _delayed_script, so this loop ran against the REAL bluetoothctl.
    assert [x for x in rec if isinstance(x, str)] == ["info AA:BB:CC:DD:EE:FF\nquit\n"], (
        "one info query per discovered address, and nothing else reaches bluetoothctl"
    )
    assert len(found) == 1 and found[0].address == "AA:BB:CC:DD:EE:FF"
    assert found[0].health is True, "a Polar H10 is a health device"
    assert found[0].bonded is True, "bonded comes from the info pass; the scan lines cannot supply it"


def test_a_real_name_replaces_a_placeholder_for_the_same_address(monkeypatch):
    """bluetoothctl announces a device by MAC first and its real name later. Keeping the first sighting
    would leave every device listed as its own address, which is what the operator picks from."""
    _stub(
        monkeypatch,
        delayed=("Device AA:BB:CC:DD:EE:FF AA-BB-CC-DD-EE-FF\nDevice AA:BB:CC:DD:EE:FF Polar H10 ABCDEF\n"),
        info_by_addr={"AA:BB:CC:DD:EE:FF": ""},
    )
    found = _run(bonding.scan())
    assert len(found) == 1, "one address, one entry"
    assert "Polar" in found[0].name, "the real name must win over the placeholder"


# ── absence drain group 4b: the diff-scoped survivors in _btctl / is_bonded / scan / trusted_flags ───
A1, A2 = "11:22:33:44:55:01", "11:22:33:44:55:02"
A3 = "AA:00:00:00:00:01"


def _scan_with(monkeypatch, out, infos):
    """Run `scan` against a scripted bluetoothctl transcript and per-address `info` answers; record calls."""
    seen = {"script": None, "timeouts": []}

    async def fake_delayed(script):
        seen["script"] = list(script)
        return out

    async def fake_session(script):
        return await fake_delayed(script), True

    async def fake_btctl(script, timeout=20.0):
        seen["timeouts"].append(timeout)
        addr = script.split("info ")[1].split("\n")[0]
        return infos.get(addr)

    async def no_sel(_a):
        return ""

    async def no_addr(_a):
        return None

    monkeypatch.setattr(bonding, "_delayed_script", fake_delayed)
    monkeypatch.setattr(bonding, "_delayed_session", fake_session)
    monkeypatch.setattr(bonding, "_btctl", fake_btctl)
    monkeypatch.setattr(bonding, "select_line", no_sel)
    monkeypatch.setattr(bonding, "bluez_address", no_addr)
    return _run(bonding.scan()), seen


def test_scan_runs_the_exact_timed_script_and_asks_info_with_an_8s_budget(monkeypatch):
    """The `(delay, command)` script and the info timeout are the scan's whole timing contract."""
    found, seen = _scan_with(monkeypatch, f"[NEW] Device {A1} Polar H10\n", {A1: "Bonded: no\n"})
    assert seen["script"][-4:] == [(0.5, "scan on"), (8.0, "scan off"), (0.3, "devices"), (0.2, "quit")]
    assert seen["timeouts"] == [8]


def test_scan_skips_a_property_line_and_keeps_reading(monkeypatch):
    """A `[CHG] … RSSI:` line is skipped with `continue`; a `break` would lose every announcement after it."""
    out = f"[CHG] Device {A1} RSSI: 0xffffffc4 (-60)\n[NEW] Device {A2} Polar H10\n"
    found, _ = _scan_with(monkeypatch, out, {A2: "Bonded: no\n"})
    assert [f.address for f in found] == [A2]


def test_scan_marks_an_UNANSWERED_info_unknown_and_still_enriches_the_rest(monkeypatch):
    out = f"[NEW] Device {A1} Polar H10\n[NEW] Device {A2} Polar Sense\n"
    found, _ = _scan_with(monkeypatch, out, {A1: None, A2: "Bonded: yes\nConnected: yes\n"})
    by = {f.address: f for f in found}
    assert by[A1].bonded is None and by[A1].connected is None
    assert by[A2].bonded is True and by[A2].connected is True


def test_scan_takes_the_info_name_over_each_line_of_the_scan(monkeypatch):
    """The `Name:` of `info` is the authority (board #23573, B1). A device with no such line keeps the name
    of the scan."""
    out = f"[NEW] Device {A1} Polar H10\n[NEW] Device {A2} {A2.replace(':', '-')}\n[NEW] Device {A3} Polar OH1\n"
    infos = {A1: "Name: Something Else\n", A2: "Name: Polar Sense ABC\n", A3: "\tName:\n\tAlias: not a name\n"}
    found, _ = _scan_with(monkeypatch, out, infos)
    by = {f.address: f for f in found}
    assert (by[A1].name, by[A1].health) == ("Something Else", False)
    assert by[A3].name == "Polar OH1", "an empty `Name:` line does not take the line after it"
    assert by[A2].name == "Polar Sense ABC"


def test_info_queries_carry_their_8s_budget(monkeypatch):
    budgets = []

    async def fake_btctl(script, timeout=20.0):
        budgets.append(timeout)
        return "Trusted: yes\nBonded: yes\n"

    async def no_sel(_a):
        return ""

    monkeypatch.setattr(bonding, "_btctl", fake_btctl)
    monkeypatch.setattr(bonding, "select_line", no_sel)
    _run(bonding.is_bonded(A1))
    _run(bonding.trusted_flags([A1]))
    assert budgets == [8, 8]


def test_btctl_without_a_timeout_hands_communicate_its_20s_default(monkeypatch):
    """Observed at the call, not via inspect.signature: the default is what reaches proc_util.communicate."""
    seen = []

    class _Proc:
        pass

    async def fake_exec(*_a, **_k):
        return _Proc()

    async def fake_communicate(proc, timeout, data):
        seen.append(timeout)
        return b"Bonded: yes\n", b""

    monkeypatch.setattr(bonding.asyncio, "create_subprocess_exec", fake_exec)
    monkeypatch.setattr(bonding.proc_util, "communicate", fake_communicate)
    assert _run(bonding._btctl("info X\nquit\n")) == "Bonded: yes\n"
    assert seen == [20.0]


def test_trusted_flags_continues_past_an_address_that_RAISED(monkeypatch):
    async def fake_btctl(script, timeout=20.0):
        if A1 in script:
            raise RuntimeError("bluetoothctl died")
        return "Trusted: yes\n"

    async def no_sel(_a):
        return ""

    monkeypatch.setattr(bonding, "_btctl", fake_btctl)
    monkeypatch.setattr(bonding, "select_line", no_sel)
    assert _run(bonding.trusted_flags([A1, A2])) == [A2]


def test_scan_ranks_an_RSSI_of_0_dBm_as_the_STRONGEST_not_as_absent(monkeypatch):
    """0 is a legal reading. The old key `-(rssi or -999)` read it as absent and sorted it after -70 dBm."""
    out = f"[NEW] Device {A1} Polar H10\n[NEW] Device {A2} Polar Sense\n"
    out += f"[CHG] Device {A1} RSSI: 0xffffffba (-70)\n[CHG] Device {A2} RSSI: 0x00000000 (0)\n"
    found, _ = _scan_with(monkeypatch, out, {A1: "Bonded: no\n", A2: "Bonded: no\n"})
    assert [(f.address, f.rssi) for f in found] == [(A2, 0), (A1, -70)]


# ── 2026-10-10: "TxPower is nil" was a NAME, and a nameless device had no identity at all ────────────
def test_a_cleared_property_line_is_not_a_name():
    for line in ("RSSI is nil", "TxPower is nil", "ManufacturerData is nil", "rssi  is  nil"):
        assert bonding.is_property_line(line) is True, line
    # a real name that merely contains the words is still a name
    assert bonding.is_property_line("Nil Sensor") is False and bonding.is_property_line("RSSI meter") is False


def test_scan_drops_nil_lines_and_takes_the_cached_name_and_kind(monkeypatch):
    _stub(
        monkeypatch,
        delayed=(
            "[CHG] Device AA:BB:CC:00:00:01 TxPower is nil\n"
            "[CHG] Device AA:BB:CC:00:00:01 RSSI: 0xffffffe6 (-26)\n"
            "Device AA:BB:CC:00:00:01 AA-BB-CC-00-00-01\n"
        ),
        info_by_addr={
            "AA:BB:CC:00:00:01": (
                "\tName: ResMed 000001\n"
                "\tUUID: Unknown                   (0000fd56-0000-1000-8000-00805f9b34fb)\n"
                "\tManufacturerData.Key: 0x038d (909)\n"
            )
        },
    )
    f = _run(bonding.scan(seconds=0))[0]
    assert (f.name, f.kind, f.label, f.rssi) == ("ResMed 000001", "cpap", "maker 0x038d", -26)


def test_describe_info_prefers_a_specific_service_then_the_maker_then_nothing():
    tile = "\tAlias: AA-BB-CC-00-00-02\n\tUUID: Tile, Inc.                (0000feed-0000-1000-8000-00805f9b34fb)\n"
    assert bonding.describe_info(tile) == {"label": "Tile, Inc.", "kind": None}
    generic = (
        "\tUUID: Device Information        (0000180a-0000-1000-8000-00805f9b34fb)\n"
        "\tUUID: Vendor specific           (4553867f-f809-49f4-aefc-e190a1f459f3)\n"
        "\tManufacturerData Key: 0x4c\n"
    )
    assert bonding.describe_info(generic) == {"label": "maker 0x004c", "kind": None}
    assert bonding.describe_info("\tAlias: AA-BB-CC-00-00-03\n") == {"label": None, "kind": None}


def test_scan_counts_a_paired_but_not_bonded_device_as_bonded_in_the_list(monkeypatch):
    """The LIST shows `Paired: yes` alone as bonded (an LE pairing in flight is still a pairing to offer
    Unbond for); `is_bonded` — the reconnect gate — stays strict on `Bonded: yes`. Exact case: BlueZ
    prints `Paired: yes`, and nothing else."""
    _stub(
        monkeypatch,
        delayed="[NEW] Device AA:BB:CC:00:00:01 ResMed 000001\n[NEW] Device AA:BB:CC:00:00:02 Other\n",
        info_by_addr={"AA:BB:CC:00:00:01": "\tPaired: yes\n\tBonded: no\n", "AA:BB:CC:00:00:02": "\tpaired: yes\n"},
    )
    by = {f.address: f for f in _run(bonding.scan(seconds=0))}
    assert by["AA:BB:CC:00:00:01"].bonded is True and by["AA:BB:CC:00:00:02"].bonded is False


# ── ∅ a session killed before it showed anything read NOTHING (Tern batch 32 B1) ──


def test_a_scan_whose_session_was_killed_with_nothing_shown_is_None_not_empty(monkeypatch):
    """`[]` says "the radio heard nothing" and the deafness rung restarts bluetooth on it. A bluetoothctl
    that hung and was killed read nothing at all, so the answer is `None`."""
    _stub(monkeypatch, delayed="", complete=False)
    assert _run(bonding.scan(seconds=0)) is None


def test_a_clean_session_with_no_devices_is_still_an_empty_list(monkeypatch):
    """The control: a session that finished and listed nothing DID read the radio."""
    _stub(monkeypatch, delayed="", complete=True)
    assert _run(bonding.scan(seconds=0)) == []


def test_a_killed_session_that_showed_a_device_still_returns_it(monkeypatch):
    """Seeing a device is proof, whatever came after: only the ABSENCE of any is unread."""
    _stub(monkeypatch, delayed="Device AA:BB:CC:DD:EE:FF Polar H10 ABCDEF\n", complete=False)
    found = _run(bonding.scan(seconds=0))
    assert found is not None and [f.address for f in found] == ["AA:BB:CC:DD:EE:FF"]


def test_the_reader_stops_at_end_of_output_instead_of_spinning(monkeypatch):
    """A drain loop that carries on after EOF spins forever on a closed pipe: mutmut sees that as a TIMEOUT,
    which is unmeasured. Here a read after EOF raises, so the same mutant FAILS this test instead."""
    _script_harness(monkeypatch, output=b"x\n")
    calls = {"after_eof": 0}

    class _Strict:
        def __init__(self):
            self._d = [b"x\n"]

        async def read(self, _n):
            if self._d:
                return self._d.pop(0)
            calls["after_eof"] += 1
            assert calls["after_eof"] == 1, "the drain read again after EOF"
            return b""

    real = bonding.asyncio.create_subprocess_exec

    async def exec_(*a, **k):
        p = await real(*a, **k)
        p.stdout = _Strict()
        return p

    monkeypatch.setattr(bonding.asyncio, "create_subprocess_exec", exec_)
    assert _run(bonding._delayed_session([(0, "quit")])) == ("x\n", True)


def test_the_session_names_its_program_its_read_size_its_settle_and_its_reap_bound(monkeypatch):
    """Each literal the session is made of. The program name is what gets spawned. The settle after the
    last command lets bluetoothctl print its answer. The reap bound is how long a hung session may hold
    the adapter. Chunks join with nothing between them, or a split line reads as two."""
    seen = _script_harness(monkeypatch, output=[b"Device AA:BB Po", b"lar H10\n"])
    out = _run(bonding._delayed_session([(2.0, "scan on"), (0, "quit")]))
    assert out == ("Device AA:BB Polar H10\n", True), "chunks join with no separator"
    assert seen["argv"] == ["bluetoothctl"]
    assert seen["reads"] == [4096, 4096, 4096], "two chunks and the EOF read, each of one page"
    assert seen["sleeps"] == [2.0, 0.5], "the stated delay, then the 0.5 s settle before stdin closes"
    assert seen["reaps"] == [5], "the reap is bounded at 5 s"


def test_the_session_reports_whether_it_had_to_be_killed(monkeypatch):
    _script_harness(monkeypatch, output=b"x\n", wait_raises=bonding.asyncio.TimeoutError())
    assert _run(bonding._delayed_session([(0, "quit")])) == ("x\n", False)
    _script_harness(monkeypatch, output=b"y\n")
    assert _run(bonding._delayed_session([(0, "quit")])) == ("y\n", True)


# ── U24 (board #19406): what the radio HEARD, and a bluetoothctl that exited early ──────────────────
_HEARD_TRANSCRIPT = (
    "[NEW] Device 11:22:33:44:55:66 Stored Ring\n"
    "Discovery started\n"
    "[CHG] Controller 00:11:22:33:44:55 Discovering: yes\n"
    "[NEW] Device AA:BB:CC:DD:EE:FF Polar H10\n"
    "[CHG] Device AA:BB:CC:00:00:01 RSSI: 0xffffffc4 (-60)\n"
    "Discovery stopped\n"
    "[NEW] Device AA:BB:CC:00:00:02 After Stop\n"
    "Device 11:22:33:44:55:66 Stored Ring\n"
    "Device AA:BB:CC:00:00:01 Old Friend\n"
    "Device AA:BB:CC:DD:EE:FF Polar H10\n"
    "Device AA:BB:CC:00:00:02 After Stop\n"
)


def test_heard_is_an_RSSI_line_or_a_NEW_line_inside_the_discovery_span():
    assert bonding.heard_addresses(_HEARD_TRANSCRIPT) == {"AA:BB:CC:DD:EE:FF", "AA:BB:CC:00:00:01"}


def test_a_NEW_tag_with_colour_codes_still_counts():
    t = "Discovery started\n[\x1b[0;92mNEW\x1b[0m] Device AA:BB:CC:DD:EE:FF Polar H10\n"
    assert bonding.heard_addresses(t) == {"AA:BB:CC:DD:EE:FF"}, "a span with no stop marker runs to the end"


def test_a_transcript_with_no_start_marker_has_no_scan_span():
    t = "[NEW] Device 11:22:33:44:55:66 Stored Ring\n[CHG] Device AA:BB:CC:00:00:01 RSSI: 0xffffffc4 (-60)\n"
    assert bonding.heard_addresses(t) == {"AA:BB:CC:00:00:01"}, "only the RSSI line needs an advertisement"
    assert bonding.heard_addresses("") == set()


def test_scan_marks_each_device_heard_or_stored_only(monkeypatch):
    _stub(monkeypatch, delayed=_HEARD_TRANSCRIPT)
    found = _run(bonding.scan(seconds=0))
    assert {f.address: f.heard for f in found} == {
        "11:22:33:44:55:66": False,
        "AA:BB:CC:00:00:01": True,
        "AA:BB:CC:DD:EE:FF": True,
        "AA:BB:CC:00:00:02": False,
    }
    assert bonding.Found(address="x", name="y").heard is False, "not heard until a scan says so"


@pytest.mark.parametrize("exc", [ConnectionResetError("pipe"), BrokenPipeError("pipe")])
def test_a_bluetoothctl_that_exited_early_is_a_cut_short_session_not_a_crash(monkeypatch, exc):
    """U24 N4. The next `drain` on the closed pipe raises a ConnectionError, and the kill then finds
    no process. Both went out of the scan as an exception before."""
    seen = _script_harness(monkeypatch, output=b"x\n")
    real = bonding.asyncio.create_subprocess_exec

    async def exec_(*a, **k):
        p = await real(*a, **k)

        async def drain():
            raise exc

        def kill():
            seen["killed"] = True
            raise ProcessLookupError()

        p.stdin.drain = drain
        p.kill = kill
        return p

    monkeypatch.setattr(bonding.asyncio, "create_subprocess_exec", exec_)
    assert _run(bonding._delayed_session([(0, "quit")])) == ("x\n", False)
    assert seen["killed"] is True, "the kill is still tried"


# ── radio_unlisted: the kernel has the radio, does BlueZ? (vigil 2026-12-24) ──────────────────────
@pytest.mark.parametrize(
    "views, want, reads",
    [
        ([{"AA:BB:CC:DD:E0:24": "hci1"}], False, 1),
        ([{"AA:BB:CC:DD:E0:38": "hci2"}, {"AA:BB:CC:DD:E0:38": "hci2"}], True, 2),
        ([{"AA:BB:CC:DD:E0:38": "hci2"}, {"AA:BB:CC:DD:E0:24": "hci1"}], False, 2),
        ([{}], None, 1),
        ([{"AA:BB:CC:DD:E0:38": "hci2"}, {}], None, 2),
    ],
)
def test_radio_unlisted_needs_two_misses_and_an_empty_view_is_unknown(monkeypatch, views, want, reads):
    left, n = list(views), []

    async def dbus_hci():
        n.append(1)
        return left.pop(0)

    monkeypatch.setattr(bonding.link_rssi, "dbus_hci", dbus_hci)
    assert asyncio.run(bonding.radio_unlisted("hci1")) is want
    assert len(n) == reads


@pytest.mark.parametrize("hci", [None, ""])
def test_radio_unlisted_asks_nothing_about_a_radio_with_no_name(monkeypatch, hci):
    async def dbus_hci():
        raise AssertionError("no radio, so no question")

    monkeypatch.setattr(bonding.link_rssi, "dbus_hci", dbus_hci)
    assert asyncio.run(bonding.radio_unlisted(hci)) is None


# ── board #23544: property lines, a refused scan, a cancelled session, and the bond of our device ────
@pytest.mark.parametrize(
    "line",
    [
        "ManufacturerData.Key: 0x006b (107)",
        "ManufacturerData.Value:",
        "ServiceData.0000feed-0000-1000-8000-00805f9b34fb:",
        "AdvertisingData.Key: 0x16",
        "AdvertisingData is nil",
        "AddressType: random",
        "CablePairing: no",
        "PreferredBearer: last-used",
        "Name is nil",
    ],
)
def test_a_property_line_with_a_suffix_never_becomes_the_name(monkeypatch, line):
    assert bonding.is_property_line(line)
    out = f"[NEW] Device {A1} {A1.replace(':', '-')}\n[CHG] Device {A1} {line}\nDevice {A1} Polar Sense 0C301E3F\n"
    found, _ = _scan_with(monkeypatch, out, {})
    assert [(f.name, f.health) for f in found] == [("Polar Sense 0C301E3F", True)]


@pytest.mark.parametrize("name", ["Name Tag 5", "Class.room", "RSSIbeacon", "Icon.ic Speaker"])
def test_a_name_that_starts_like_a_property_is_still_a_name(name):
    assert not bonding.is_property_line(name)


def test_the_value_of_a_Name_line_is_a_name(monkeypatch):
    out = f"[NEW] Device {A1} {A1.replace(':', '-')}\n[CHG] Device {A1} Name: Polar Sense 0C301E3F\n"
    found, _ = _scan_with(monkeypatch, out, {})
    assert [(f.name, f.health) for f in found] == [("Polar Sense 0C301E3F", True)]


@pytest.mark.parametrize(
    "transcript, want",
    [
        ("Discovery started\n", None),
        ("Failed to start discovery: org.bluez.Error.InProgress\n", "org.bluez.Error.InProgress"),
        ("Failed to start discovery: org.bluez.Error.NotReady\nDevice X y\n", "org.bluez.Error.NotReady"),
        ("Failed to start discovery\n[bluetooth]# quit\n", "no reason given"),
        ("No default controller available\n", "No default controller available"),
        # It started, so a later refusal is of a second command.
        ("Discovery started\nFailed to start discovery: org.bluez.Error.InProgress\n", None),
        # Nothing says that it did not start: that is no refusal.
        ("[bluetooth]# scan on\n", None),
    ],
)
def test_scan_refusal_reads_the_words_of_BlueZ(transcript, want):
    assert bonding.scan_refusal(transcript) == want


def test_a_refused_scan_carries_its_reason_beside_the_stored_devices(monkeypatch, caplog):
    out = f"Failed to start discovery: org.bluez.Error.NotReady\nDevice {A1} Polar H10\n"
    with caplog.at_level("INFO", logger="tepna.bonding"):
        found, _ = _scan_with(monkeypatch, out, {})
    assert [f.name for f in found] == ["Polar H10"] and found[0].heard is False
    assert found.refused == "org.bluez.Error.NotReady" and found.busy is False
    assert "the scan did not start: org.bluez.Error.NotReady" in caplog.text


def test_a_scan_that_started_carries_no_refusal(monkeypatch, caplog):
    with caplog.at_level("INFO", logger="tepna.bonding"):
        found, _ = _scan_with(monkeypatch, "Discovery started\n", {})
    assert found == [] and found.refused is None and found.busy is False
    assert "did not start" not in caplog.text


def test_a_refused_scan_is_told_from_a_hung_one_even_when_the_session_was_killed(monkeypatch):
    async def killed(_lines):
        return "Failed to start discovery: org.bluez.Error.InProgress\n", False

    monkeypatch.setattr(bonding, "_delayed_session", killed)
    found = _run(bonding.scan(seconds=0))
    assert found == [] and found.busy is True


@pytest.mark.parametrize(
    "info, ok, detail",
    [
        ("Paired: yes\n\tBonded: yes\n", True, "already-bonded"),
        ("Paired: yes\n\tBonded: no\n", False, "already-exists"),
        (None, False, "already-exists"),
    ],
)
def test_AlreadyExists_is_a_success_only_when_info_shows_our_bond(monkeypatch, info, ok, detail):
    asked = []

    async def session(_lines):
        return "Failed to pair: org.bluez.Error.AlreadyExists\n", True

    async def btctl(script, timeout=20.0):
        asked.append(script)
        return info

    monkeypatch.setattr(bonding, "_delayed_session", session)
    monkeypatch.setattr(bonding, "_btctl", btctl)
    assert _run(bonding.bond(A1)) == {"ok": ok, "detail": detail, "address": A1}
    assert asked == [f"info {A1}\nquit\n"]


def test_AlreadyExists_asks_info_on_the_pinned_adapter(monkeypatch):
    seen = []

    async def session(_lines):
        return "Failed to pair: org.bluez.Error.AlreadyExists\n", True

    async def bonded(address, adapter):
        seen.append((address, adapter))
        return True

    monkeypatch.setattr(bonding, "_delayed_session", session)
    monkeypatch.setattr(bonding, "is_bonded", bonded)
    _bluez_view(monkeypatch, {"AA:BB:CC:DD:E0:24": "hci1"})
    assert _run(bonding.bond(A1, "AA:BB:CC:DD:E0:24"))["ok"] is True
    assert seen == [(A1, "AA:BB:CC:DD:E0:24")]


def test_a_cancelled_session_ends_its_child_and_stays_cancelled(monkeypatch):
    """B4, with a real child in the place of bluetoothctl. The old session left it alive with `scan on`."""
    real = bonding.asyncio.subprocess.create_subprocess_exec
    procs = []

    async def exec_(_name, **kw):
        procs.append(await real("cat", **kw))
        return procs[0]

    monkeypatch.setattr(bonding.asyncio, "create_subprocess_exec", exec_)

    async def go():
        task = bonding.asyncio.ensure_future(bonding._delayed_session([(0, "scan on"), (60, "quit")]))
        for _ in range(200):
            if procs:
                break
            await bonding.asyncio.sleep(0.01)
        await bonding.asyncio.sleep(0.05)
        task.cancel()
        with pytest.raises(bonding.asyncio.CancelledError):
            await task
        left = [t for t in bonding.asyncio.all_tasks() if t is not bonding.asyncio.current_task() and not t.done()]
        return procs[0].returncode, left

    code, left = _run(go())
    assert code is not None and code < 0, "killed and reaped"
    assert left == [], "the reader ends with the session"


def test_an_unexpected_error_ends_the_child_and_a_reader_that_has_no_end(monkeypatch):
    """The error goes to the caller as it is. The pipe stays open here, as when a grandchild holds it."""
    did = []

    class P:
        returncode = None

        class stdin:
            @staticmethod
            def write(_b):
                raise RuntimeError("not one of the three")

        class stdout:
            @staticmethod
            async def read(_n):
                await bonding.asyncio.Event().wait()

        def terminate(self):
            did.append("terminate")

        def kill(self):
            did.append("kill")

        async def wait(self):
            did.append("wait")
            self.returncode = -15
            return -15

    async def exec_(*_a, **_k):
        return P()

    monkeypatch.setattr(bonding.asyncio, "create_subprocess_exec", exec_)

    async def go():
        with pytest.raises(RuntimeError, match="not one of the three"):
            await bonding._delayed_session([(0.01, "scan on")])
        return [t for t in bonding.asyncio.all_tasks() if t is not bonding.asyncio.current_task() and not t.done()]

    assert _run(go()) == []
    assert did == ["terminate", "wait", "wait"], "SIGTERM ended it, so no SIGKILL follows"


def test_radios_unlisted_answers_for_each_radio_from_one_view(monkeypatch):
    left = [{"AA:BB:CC:DD:E0:24": "hci0"}, {"AA:BB:CC:DD:E0:24": "hci0", "AA:BB:CC:DD:E0:38": "hci2"}]

    async def dbus_hci():
        return left.pop(0)

    monkeypatch.setattr(bonding.link_rssi, "dbus_hci", dbus_hci)
    # hci1 misses both reads, hci2 misses one, and a row with no controller is not asked about
    assert asyncio.run(bonding.radios_unlisted(["hci0", "hci1", "", "hci2"])) == {
        "hci0": False,
        "hci1": True,
        "hci2": False,
    }
    assert left == []


def test_radios_unlisted_an_empty_second_view_leaves_only_the_missed_radio_unknown(monkeypatch):
    left = [{"AA:BB:CC:DD:E0:24": "hci0"}, {}]

    async def dbus_hci():
        return left.pop(0)

    monkeypatch.setattr(bonding.link_rssi, "dbus_hci", dbus_hci)
    assert asyncio.run(bonding.radios_unlisted(["hci0", "hci1"])) == {"hci0": False, "hci1": None}


def test_a_bond_sends_its_whole_script_with_each_wait(monkeypatch):
    """The waits ARE the bond: 9.8 s of discovery before `pair`, and 11 s for the pair to end."""
    sent = []
    _stub(monkeypatch, delayed="Pairing successful", record=sent)
    a = "AA:BB:CC:DD:EE:FF"
    assert _run(bonding.bond(a))["detail"] == "paired"
    assert sent == [
        (0.5, "agent NoInputNoOutput"),
        (0.5, "default-agent"),
        (0.5, "scan on"),
        (9.8, f"pair {a}"),
        (11.0, "scan off"),
        (0.5, f"untrust {a}"),
        (0.3, "quit"),
    ]
