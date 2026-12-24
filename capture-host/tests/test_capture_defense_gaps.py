"""capture.py gap-fill — the startup self-test and its sysfs probes.

`startup_defense_check` exists because the P0.1 autosuspend fix was installed but NOT IN FORCE for
weeks (`VIGIL-OVERNIGHT-FINDINGS`, the 50- vs 99- udev prefix), and only a daemon self-test revealed
it. So its own probes must degrade silently on any host that does not look like the box — a self-test
that raises would keep capture from starting, which is strictly worse than the problem it detects.
"""

import asyncio
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import capture  # noqa: E402


# ── _usb_power_control_path ─────────────────────────────────────────────────────────────────────────
def test_usb_power_control_path_walks_up_to_the_usb_device_node(tmp_path, monkeypatch):
    """Generic on purpose: walk `<hci>/device` upward to the first ancestor carrying idVendor, so it
    works on any host rather than being pinned to this box's bus-port."""
    usb = tmp_path / "usb1" / "1-2"
    (usb / "power").mkdir(parents=True)
    (usb / "idVendor").write_text("0bda\n")
    (usb / "power" / "control").write_text("on\n")
    leaf = usb / "1-2:1.0" / "bluetooth" / "hci0"
    leaf.mkdir(parents=True)
    monkeypatch.setattr(capture.os.path, "realpath", lambda _p: str(leaf))
    assert capture._usb_power_control_path("hci0") == str(usb / "power" / "control")


def test_usb_power_control_path_none_when_no_control_file(tmp_path, monkeypatch):
    """An ancestor with idVendor but no power/control — a non-USB or oddly-exported device."""
    usb = tmp_path / "dev"
    usb.mkdir()
    (usb / "idVendor").write_text("8087\n")
    monkeypatch.setattr(capture.os.path, "realpath", lambda _p: str(usb))
    assert capture._usb_power_control_path("hci0") is None


def test_usb_power_control_path_none_for_a_non_usb_adapter(tmp_path, monkeypatch):
    """No idVendor anywhere up the chain — a built-in UART radio, not USB. Not an error."""
    monkeypatch.setattr(capture.os.path, "realpath", lambda _p: str(tmp_path))
    assert capture._usb_power_control_path("hci0") is None


def test_usb_power_control_path_swallows_a_sysfs_error(monkeypatch):
    """Probing sysfs must never raise into startup."""

    def boom(_p):
        raise OSError("EACCES")

    monkeypatch.setattr(capture.os.path, "realpath", boom)
    assert capture._usb_power_control_path("hci0") is None


# ── startup_defense_check ───────────────────────────────────────────────────────────────────────────
def _empty_usb_tree(tmp_path, monkeypatch):
    """Point `usb_rung_probe` at an empty tmp tree. A test whose cfg names a `usb_path` otherwise reads the
    HOST's /sys/bus/usb/devices and /sys/class/bluetooth, so its warnings depend on the machine running it
    (Tern batch 30, row defense_gaps-1)."""
    real = capture.usb_rung_probe
    dev, bt = tmp_path / "usb-devices", tmp_path / "bt-class"
    dev.mkdir()
    bt.mkdir()
    monkeypatch.setattr(
        capture, "usb_rung_probe", lambda usb_path: real(usb_path, devices_dir=str(dev), bt_dir=str(bt))
    )


def test_startup_defense_check_reads_autosuspend_and_warns(tmp_path, monkeypatch, caplog):
    """`power/control=auto` on the pinned radio is the exact setting that cost ~110 min on 2026-07-23,
    so the daemon says so at boot rather than waiting for the night to lose data."""
    ctrl = tmp_path / "control"
    ctrl.write_text("auto\n")
    monkeypatch.setattr(capture, "_usb_power_control_path", lambda _h: str(ctrl))
    with caplog.at_level("WARNING"):
        asyncio.run(capture.startup_defense_check("hci0"))
    assert any("autosuspend" in r.getMessage().lower() for r in caplog.records)


def test_startup_defense_check_is_quiet_when_autosuspend_is_off(tmp_path, monkeypatch, caplog):
    ctrl = tmp_path / "control"
    ctrl.write_text("on\n")
    monkeypatch.setattr(capture, "_usb_power_control_path", lambda _h: str(ctrl))
    with caplog.at_level("WARNING"):
        asyncio.run(capture.startup_defense_check("hci0"))
    # The ENABLED warning names the offending value; other startup warnings (e.g. missing CAP_NET_ADMIN)
    # are unrelated and may legitimately fire on a dev box.
    assert not any("power/control=auto" in r.getMessage() for r in caplog.records)


def test_startup_defense_check_uses_ISMOUNT_not_isdir_for_the_archive_dest(tmp_path, monkeypatch, caplog):
    """THE trap `storage_targets` names, reached through the real wiring.

    An unmounted mountpoint is a present, empty, WRITABLE directory on the boot disk. `isdir` says yes, so
    ~350 MB/night lands on the wrong filesystem while the mirror reports success and the operator believes
    the nights are on the NAS. Only `ismount` can tell those apart.

    The pure-function tests above take `archive_dest_ready` as an argument, so they cannot see which probe
    produced it — this one drives `startup_defense_check` against a real directory that exists and is not a
    mount, which is exactly the failing shape."""
    ctrl = tmp_path / "control"
    ctrl.write_text("on\n")
    monkeypatch.setattr(capture, "_usb_power_control_path", lambda _h: str(ctrl))
    _empty_usb_tree(tmp_path, monkeypatch)
    dest = tmp_path / "archive"  # exists, writable, NOT a mountpoint
    dest.mkdir()
    cfg = {"watchdog": {"usb_path": "11-1.2"}, "archive": {"enabled": True, "dest": str(dest)}}
    with caplog.at_level("WARNING"):
        asyncio.run(capture.startup_defense_check("hci0", cfg))
    assert any("NOT ready (not mounted)" in r.getMessage() for r in caplog.records), [
        r.getMessage() for r in caplog.records
    ]


def test_startup_defense_check_warns_when_nothing_offloads(tmp_path, monkeypatch, caplog):
    """Measured on the live box 2026-08-04: no archive configured, 0 `.archived` markers across 11 nights.
    Capture was working perfectly, which is precisely why nothing surfaced it."""
    ctrl = tmp_path / "control"
    ctrl.write_text("on\n")
    monkeypatch.setattr(capture, "_usb_power_control_path", lambda _h: str(ctrl))
    _empty_usb_tree(tmp_path, monkeypatch)
    with caplog.at_level("WARNING"):
        asyncio.run(capture.startup_defense_check("hci0", {"watchdog": {"usb_path": "x"}}))
    msgs = [r.getMessage() for r in caplog.records]
    assert any("archive is NOT configured" in m for m in msgs), msgs


def test_archive_enabled_with_NO_destination_still_counts_as_unconfigured(tmp_path, monkeypatch, caplog):
    """`enabled: true` with no `dest`/`target` is the most reassuring possible misconfiguration: the config
    reads as if offloading is on, and nothing is ever copied. Armed-looking is the failure mode this whole
    self-test exists to catch, so the flag alone is not enough — a destination has to exist too."""
    ctrl = tmp_path / "control"
    ctrl.write_text("on\n")
    monkeypatch.setattr(capture, "_usb_power_control_path", lambda _h: str(ctrl))
    _empty_usb_tree(tmp_path, monkeypatch)
    cfg = {"watchdog": {"usb_path": "x"}, "archive": {"enabled": True}}  # no dest, no target
    with caplog.at_level("WARNING"):
        asyncio.run(capture.startup_defense_check("hci0", cfg))
    msgs = [r.getMessage() for r in caplog.records]
    assert any("archive is NOT configured" in m for m in msgs), msgs


def test_an_unprobeable_archive_dest_is_silent_rather_than_alarming(tmp_path, monkeypatch, caplog):
    """`ismount` can raise on a path the process cannot stat. Neither answer is knowable then, so the
    check says nothing about mountedness rather than guessing — the same rule as every other probe here.
    The "not configured" warning is separate and correctly stays quiet, since a dest IS set."""
    ctrl = tmp_path / "control"
    ctrl.write_text("on\n")
    monkeypatch.setattr(capture, "_usb_power_control_path", lambda _h: str(ctrl))
    _empty_usb_tree(tmp_path, monkeypatch)

    def boom(_p):
        raise OSError("permission denied")

    monkeypatch.setattr(capture.os.path, "ismount", boom)
    cfg = {"watchdog": {"usb_path": "x"}, "archive": {"enabled": True, "dest": str(tmp_path / "arch")}}
    with caplog.at_level("WARNING"):
        asyncio.run(capture.startup_defense_check("hci0", cfg))
    msgs = [r.getMessage() for r in caplog.records]
    assert not any("NOT ready (not mounted)" in m for m in msgs), msgs
    assert not any("archive is NOT configured" in m for m in msgs), msgs


def test_startup_defense_check_without_a_cfg_judges_no_config_defense(tmp_path, monkeypatch, caplog):
    """A check that cannot see its input must not report on it — in either direction. Called without a
    cfg (the pre-existing signature), the config-derived defenses are simply not assessed."""
    ctrl = tmp_path / "control"
    ctrl.write_text("on\n")
    monkeypatch.setattr(capture, "_usb_power_control_path", lambda _h: str(ctrl))
    with caplog.at_level("WARNING"):
        asyncio.run(capture.startup_defense_check("hci0"))
    msgs = [r.getMessage() for r in caplog.records]
    assert not any("usb_path is UNSET" in m or "archive is NOT" in m for m in msgs), msgs


def test_startup_defense_check_survives_an_unreadable_control_file(monkeypatch):
    """The path resolved but the read failed. Report what it can, never raise."""
    monkeypatch.setattr(capture, "_usb_power_control_path", lambda _h: "/nonexistent/control")
    asyncio.run(capture.startup_defense_check("hci0"))  # must not raise


def test_startup_defense_check_with_no_adapter_pinned(monkeypatch):
    """`hci` is None when no adapter is configured — skip the probe entirely rather than guessing."""
    monkeypatch.setattr(
        capture, "_usb_power_control_path", lambda _h: pytest.fail("must not probe without a pinned adapter")
    )
    asyncio.run(capture.startup_defense_check(None))


def test_startup_defense_check_survives_an_unreadable_proc_status(tmp_path, monkeypatch):
    """CapEff tells the watchdog whether its recovery ladder can actually fire. Unreadable /proc is a
    container quirk, not a reason to refuse to start."""
    ctrl = tmp_path / "control"
    ctrl.write_text("on\n")
    monkeypatch.setattr(capture, "_usb_power_control_path", lambda _h: str(ctrl))
    real = open

    def boom(path, *a, **k):
        if str(path) == "/proc/self/status":
            raise OSError("EACCES")
        return real(path, *a, **k)

    monkeypatch.setattr("builtins.open", boom)
    asyncio.run(capture.startup_defense_check("hci0"))  # must not raise


# ── §B2 — the Trusted-sensor tripwire (VIGIL-BLUETOOTH-ADVERSARIAL-AUDIT 2026-09-05) ────────────────
# A sensor left `Trusted` on the capture adapter arms the kernel's autoconnect, which races bleak for
# the single ACL slot. bond() no longer sets trust, but a flag leaked by the old script is invisible
# until the race bites — measured live: both Polars `Trusted: yes` months after the untrust shipped.


def test_defense_warnings_name_each_trusted_sensor():
    out = capture.defense_warnings("on", None, trusted_sensors=["AA:AA:AA:AA:AA:AA", "BB:BB:BB:BB:BB:BB"])
    hits = [w for w in out if "Trusted on the capture adapter" in w]
    assert len(hits) == 2
    assert "AA:AA:AA:AA:AA:AA" in hits[0] and "untrust AA:AA:AA:AA:AA:AA" in hits[0]
    assert "BB:BB:BB:BB:BB:BB" in hits[1]


def test_defense_warnings_are_quiet_when_no_sensor_is_trusted():
    for kw in ({}, {"trusted_sensors": ()}):
        assert not any("Trusted" in w for w in capture.defense_warnings("on", None, **kw))


def test_startup_defense_check_reads_trusted_flags_for_the_configured_sensors(tmp_path, monkeypatch, caplog):
    """The gather side: addresses come from cfg.devices, the adapter from cfg.adapter — the flag is
    PER-ADAPTER (measured: Trusted no on hci0, yes on hci1, same device), so querying the default
    controller would under-warn."""
    ctrl = tmp_path / "control"
    ctrl.write_text("on\n")
    monkeypatch.setattr(capture, "_usb_power_control_path", lambda _h: str(ctrl))
    calls = []

    async def fake(addrs, adapter=None):
        calls.append((list(addrs), adapter))
        return ["AA:BB:CC:DD:E0:10"]

    monkeypatch.setattr(capture.bonding, "trusted_flags", fake)
    cfg = {
        "adapter": "AA:BB:CC:DD:E0:24",
        "devices": [{"address": "AA:BB:CC:DD:E0:10"}, {"address": "AA:BB:CC:DD:E0:1A"}, {}],
    }
    with caplog.at_level("WARNING"):
        asyncio.run(capture.startup_defense_check("hci0", cfg))
    # ONE call, because every device here inherits the config-level radio. The call LIST is the
    # assertion rather than the flags returned: a per-radio grouping that collapsed to one global call
    # would return the same flags.
    assert calls == [(["AA:BB:CC:DD:E0:10", "AA:BB:CC:DD:E0:1A"], "AA:BB:CC:DD:E0:24")]
    assert any("AA:BB:CC:DD:E0:10 is Trusted" in r.getMessage() for r in caplog.records)


def test_startup_defense_check_reads_a_pinned_sensor_on_its_own_radio(tmp_path, monkeypatch, caplog):
    """A per-device pin moves the flag read with it, so the tripwire calls once per radio.

    Measured on this box: the same device reads Trusted no on one radio and yes on the other. So a
    read on the config-level radio answers about a radio the pinned sensor never connects on.
    DISCRIMINATING: the pinned address has to sit in its OWN call, and the device whose spec resolves
    to nothing has to group with the config-level radio rather than the BlueZ default."""
    ctrl = tmp_path / "control"
    ctrl.write_text("on\n")
    monkeypatch.setattr(capture, "_usb_power_control_path", lambda _h: str(ctrl))
    mac_a = "AA:BB:CC:DD:E0:24"
    mac_b = "AA:BB:CC:DD:E0:1F"
    calls = []

    async def fake(addrs, adapter=None):
        calls.append((list(addrs), adapter))
        return ["AA:BB:CC:DD:E0:10"] if adapter == mac_b else []

    monkeypatch.setattr(capture.bonding, "trusted_flags", fake)
    cfg = {
        "adapter": mac_a,
        "adapters": {"sena": mac_a, "ub500": mac_b},
        "devices": [
            {"address": "AA:BB:CC:DD:E0:1A"},
            {"address": "AA:BB:CC:DD:E0:10", "adapter": "ub500"},
            {"address": "AA:AA:AA:AA:AA:AA", "adapter": "typo"},
        ],
    }
    with caplog.at_level("WARNING"):
        asyncio.run(capture.startup_defense_check("hci0", cfg))
    assert calls == [
        (["AA:BB:CC:DD:E0:1A", "AA:AA:AA:AA:AA:AA"], mac_a),
        (["AA:BB:CC:DD:E0:10"], mac_b),
    ]
    assert any("AA:BB:CC:DD:E0:10 is Trusted" in r.getMessage() for r in caplog.records)


def test_startup_defense_check_survives_a_trusted_flags_failure(tmp_path, monkeypatch, caplog):
    """The tripwire must never keep capture from starting, and a failed read is silence, not a warn."""
    ctrl = tmp_path / "control"
    ctrl.write_text("on\n")
    monkeypatch.setattr(capture, "_usb_power_control_path", lambda _h: str(ctrl))

    async def boom(addrs, adapter=None):
        raise RuntimeError("no bluetoothctl here")

    monkeypatch.setattr(capture.bonding, "trusted_flags", boom)
    with caplog.at_level("WARNING"):
        asyncio.run(
            capture.startup_defense_check("hci0", {"adapter": "X", "devices": [{"address": "AA:AA:AA:AA:AA:AA"}]})
        )
    assert not any("Trusted" in r.getMessage() for r in caplog.records)


def test_startup_defense_check_survives_an_unbonded_pin_read_failure(tmp_path, monkeypatch, caplog):
    """The §3.4 re-bond tripwire sits in the same boot path, and it must not keep capture from starting.

    `warn_unbonded_pins` reads bluetoothctl per pinned device. An exception there is silence, the same
    honest-absence shape as the Trusted-flag read above: the tripwire can only under-warn.
    """
    ctrl = tmp_path / "control"
    ctrl.write_text("on\n")
    monkeypatch.setattr(capture, "_usb_power_control_path", lambda _h: str(ctrl))

    async def boom(address, adapter_mac=None):
        raise RuntimeError("no bluetoothctl here")

    monkeypatch.setattr(capture.bonding, "is_bonded", boom)
    cfg = {
        "adapter": "AA:BB:CC:DD:E0:1F",
        "adapters": {"sena": "AA:BB:CC:DD:E0:24"},
        "devices": [{"name": "H10", "address": "AA:BB:CC:DD:EE:01", "adapter": "sena"}],
    }
    with caplog.at_level("WARNING"):
        asyncio.run(capture.startup_defense_check("hci0", cfg))
    assert not any("re-bond" in r.getMessage() for r in caplog.records)


def test_usb_path_set_but_ABSENT_from_the_bus_is_reported():
    """THE THIRD WAY THE LAST RUNG CAN BE INOPERABLE, and the one that was live.

    The two existing checks cover UNSET and INCAPABLE. Neither asks whether the configured bus-port
    EXISTS. Measured on vigil 2026-09-16: `usb_path: 1-2` with `/sys/bus/usb/devices/1-2` absent, while
    the four Bluetooth radios sat at 1-3, 1-4, 1-5 and 1-9 — so the rung was armed against nothing and
    could not have fired for ANY of them. That is the unresolved half of residue
    `2026-09-11-dead-adapter-goes-unnoticed`, where a radio wedged for fifteen minutes with zero reset
    attempts logged.

    The file's own comment on the neighbouring check states the principle: "a configured-but-inoperable
    rung is worse than a disabled one: it reads as armed". A stale bus-port reads as armed identically.
    """
    w = capture.defense_warnings(
        None, None, usb_path="1-2", usb_path_present=False, usb_bus_ports=("1-3", "1-4", "1-5", "1-9")
    )
    hits = [x for x in w if "NO SUCH USB DEVICE" in x]
    assert len(hits) == 1, w
    # The ports that ARE present must be named: "wrong" without "here is the right value" is a warning
    # nobody can act on at 3 a.m.
    assert "1-3, 1-4, 1-5, 1-9" in hits[0], hits[0]
    # The target comes from the watched radio, so a stale value stops no reset, and the text says so.
    assert "takes the port from the radio that it watches" in hits[0] and "cannot fire" not in hits[0]


def test_a_usb_path_that_IS_present_says_nothing():
    """The negative control. A check that fires on a healthy box gets switched off."""
    w = capture.defense_warnings(None, None, usb_path="1-3", usb_path_present=True, usb_bus_ports=("1-3",))
    assert not any("NO SUCH USB DEVICE" in x for x in w), w


def test_an_UNPROBED_usb_path_is_not_treated_as_present():
    """`usb_path_present is None` means the sysfs read did not happen — unreadable, not fine. It must
    neither warn (we did not measure absence) nor be silently counted as present. Same honest-absence
    shape as `autosuspend`/`capeff` in this function's neighbours."""
    w = capture.defense_warnings(None, None, usb_path="1-2", usb_path_present=None)
    assert not any("NO SUCH USB DEVICE" in x for x in w), w


def test_absent_path_with_NO_readable_radios_still_warns_and_says_so():
    """If the bus-port list could not be read either, the warning must still fire — the rung is still
    dead — but must not imply a correct value it does not have."""
    w = capture.defense_warnings(None, None, usb_path="1-2", usb_path_present=False, usb_bus_ports=())
    hits = [x for x in w if "NO SUCH USB DEVICE" in x]
    assert len(hits) == 1 and "correct value is unknown here" in hits[0], w


def test_usb_rung_probe_reads_a_real_sysfs_shape(tmp_path):
    """Against a tmp tree shaped like sysfs: the configured port present, and the radios' ports read
    off the realpath's `usbN/<bus-port>/...` segment."""
    dev = tmp_path / "devices"
    (dev / "1-3").mkdir(parents=True)
    bt = tmp_path / "bluetooth"
    bt.mkdir()
    for hci, port in (("hci0", "1-3"), ("hci1", "1-9")):
        real = tmp_path / "sys" / "usb1" / port / f"{port}:1.0" / "bluetooth" / hci
        real.mkdir(parents=True)
        (bt / hci).symlink_to(real)
    present, ports = capture.usb_rung_probe("1-3", devices_dir=str(dev), bt_dir=str(bt))
    assert present is True and ports == ("1-3", "1-9"), (present, ports)


def test_usb_rung_probe_reports_an_ABSENT_port_while_still_listing_the_radios(tmp_path):
    """The live vigil shape: the configured port is not on the bus, but the radios are readable — which
    is what makes the warning actionable rather than merely alarming."""
    dev = tmp_path / "devices"
    (dev / "1-9").mkdir(parents=True)
    bt = tmp_path / "bluetooth"
    bt.mkdir()
    real = tmp_path / "sys" / "usb1" / "1-9" / "1-9:1.0" / "bluetooth" / "hci0"
    real.mkdir(parents=True)
    (bt / "hci0").symlink_to(real)
    present, ports = capture.usb_rung_probe("1-2", devices_dir=str(dev), bt_dir=str(bt))
    assert present is False and ports == ("1-9",), (present, ports)


def test_usb_rung_probe_returns_no_ports_when_the_bluetooth_dir_is_unreadable(tmp_path):
    """An unreadable `/sys/class/bluetooth` must not take the probe down, and must not invent ports.
    `present` is still whatever the devices dir said — the two reads fail independently."""
    dev = tmp_path / "devices"
    (dev / "1-3").mkdir(parents=True)
    present, ports = capture.usb_rung_probe("1-3", devices_dir=str(dev), bt_dir=str(tmp_path / "does-not-exist"))
    assert present is True and ports == (), (present, ports)


def test_usb_rung_probe_ignores_a_radio_with_no_usb_segment(tmp_path):
    """A built-in (non-USB) controller has no `usbN/` segment in its realpath. It contributes no port
    rather than an arbitrary path component — the inner loop must fall through, not guess."""
    dev = tmp_path / "devices"
    dev.mkdir()
    bt = tmp_path / "bluetooth"
    bt.mkdir()
    real = tmp_path / "sys" / "platform" / "soc" / "bluetooth" / "hci0"
    real.mkdir(parents=True)
    (bt / "hci0").symlink_to(real)
    present, ports = capture.usb_rung_probe("1-2", devices_dir=str(dev), bt_dir=str(bt))
    assert present is False and ports == (), (present, ports)


# ── does the last recovery rung accept the radio in use? The installed helper answers, by `--check` ────
_BTRESET = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "tepna-btreset.sh")


@pytest.fixture
def usb_radio(tmp_path, monkeypatch):
    """`hci1` on port 1-5 of a made-up bus, with the REAL helper. Returns a function that states the device."""
    dev = tmp_path / "devices" / "1-5"
    dev.mkdir(parents=True)
    driver = tmp_path / "driver"
    driver.mkdir()
    monkeypatch.setenv("TEPNA_USB_SYSFS", str(tmp_path / "devices"))
    monkeypatch.setattr(capture, "_USB_DRIVER_DIR", str(driver))
    monkeypatch.setattr(capture, "adapter_usb_id", lambda hci: {"hci1": "1-5"}.get(hci))
    monkeypatch.setattr(capture.helper_path, "resolve", lambda name: _BTRESET)

    def state(cls, vid, pid, product):
        for f, v in zip(("bDeviceClass", "bDeviceSubClass", "bDeviceProtocol"), cls.split(":")):
            (dev / f).write_text(v + "\n")
        for f, v in (("idVendor", vid), ("idProduct", pid), ("product", product)):
            (dev / f).write_text(v + "\n")

    return state


@pytest.mark.parametrize(
    "device,refused",
    [
        (("e0:01:01", "8087", "0026", "x"), None),
        (("ef:02:01", "2fe3", "0004", "Tepna HCI UART"), None),
        (("ef:02:01", "2fe3", "0004", "nRF Sniffer"), "class ef:02:01, id 2fe3:0004, is not a Bluetooth radio"),
        (("ef:02:01", "046d", "0825", "HCI"), "class ef:02:01, id 046d:0825, is not a Bluetooth radio"),
    ],
)
def test_the_start_check_gives_the_answer_of_the_helper_itself(usb_radio, device, refused):
    """ONE rule. The daemon asks the script that does the reset, so this reds when the two could differ."""
    usb_radio(*device)
    got = asyncio.run(capture.usb_reset_refusal("hci1"))
    assert got is None if refused is None else refused in got


def test_a_radio_with_no_usb_port_is_a_refusal(usb_radio):
    assert asyncio.run(capture.usb_reset_refusal("hci7")) == "no USB port can be found for hci7"


def test_no_helper_and_a_direct_write_are_no_refusal(usb_radio, monkeypatch, tmp_path):
    """The missing helper has its own warning, and with a direct write no helper runs."""
    asked = []

    async def run(*args, timeout):
        asked.append((args, timeout))
        return 2, "refusing"

    monkeypatch.setattr(capture, "_run_helper", run)
    monkeypatch.setattr(capture.helper_path, "resolve", lambda name: str(tmp_path / "none"))
    assert asyncio.run(capture.usb_reset_refusal("hci1")) is None
    monkeypatch.setattr(capture.helper_path, "resolve", lambda name: _BTRESET)
    (tmp_path / "driver" / "unbind").write_text("")
    assert asyncio.run(capture.usb_reset_refusal("hci1")) is None
    assert asked == []
    (tmp_path / "driver" / "unbind").unlink()
    assert asyncio.run(capture.usb_reset_refusal("hci1")) == "refusing"
    assert asked == [((_BTRESET, "--check", "1-5"), 10)], "no sudo, and a bounded wait"


@pytest.mark.parametrize(
    "rc,out,want",
    [
        (2, "bad usb bus-port: --check\n", "the installed tepna-btreset.sh is older than this daemon"),
        (124, "timed out", "timed out"),
        (3, " \n", "tepna-btreset.sh --check 1-5 ended with 3 and no text"),
        (2, "z" * 900, "z" * 300),
    ],
)
def test_an_answer_that_is_no_yes_is_told_as_it_is(usb_radio, monkeypatch, rc, out, want):
    async def run(*args, timeout):
        return rc, out

    monkeypatch.setattr(capture, "_run_helper", run)
    got = asyncio.run(capture.usb_reset_refusal("hci1"))
    assert got.startswith(want) and len(got) <= 300


def test_the_daemon_WARNS_at_the_start_and_names_the_class(usb_radio, monkeypatch, caplog):
    monkeypatch.setattr(capture, "_usb_power_control_path", lambda _h: None)
    monkeypatch.setattr(capture, "usb_rung_probe", lambda p: (True, ("1-5",)))

    def warned(hci, cfg):
        caplog.clear()
        with caplog.at_level("WARNING"):
            asyncio.run(capture.startup_defense_check(hci, cfg))
        return [r.getMessage() for r in caplog.records if "CANNOT RESET the radio in use" in r.getMessage()]

    armed = {"watchdog": {"usb_path": "1-5"}}
    usb_radio("ef:02:01", "2fe3", "0004", "nRF Sniffer")
    said = warned("hci1", armed)
    assert len(said) == 1 and "class ef:02:01, id 2fe3:0004" in said[0]
    assert warned("hci1", {"watchdog": {}}) == [], "a rung that is off has its own warning"
    assert warned(None, armed) == []
    usb_radio("ef:02:01", "2fe3", "0004", "Tepna HCI UART")
    assert warned("hci1", armed) == []
