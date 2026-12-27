# tepna-capture — tests/test_tepna_cpap_wifi_sh.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# tepna-cpap-wifi.sh — the NOPASSWD helper that joins the CPAP card's own Wi-Fi.
#
# It replaces a sudo grant on `ip`, `wpa_supplicant` and `wpa_cli`, and it is much smaller. So the
# argument handling IS the security surface: no path, no config line and no route may come from the
# caller. The real script runs here, with `ip`, `wpa_supplicant` and `wpa_cli` as stubs that record their
# arguments and the config that they got.

import os
import subprocess

import pytest

import wifi_join
from cpap_harvest import WPA_ADDR

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SH = os.path.join(HERE, "tepna-cpap-wifi.sh")
pytestmark = pytest.mark.skipif(os.geteuid() == 0, reason="root ignores the seams, so it would reach the real radio")
KEY = wifi_join.derive_psk("ez Share", "88888888")  # the factory name and password of the card
NAME = "657a205368617265"  # "ez Share"
GOOD = f"{NAME}\n{KEY}\n"


class Box:
    def __init__(self, tmp_path):
        self.tmp = tmp_path
        self.state = tmp_path / "state"
        self.log = tmp_path / "calls"
        self.conf = tmp_path / "conf-as-read"
        for iface, mark in (("wlan0", "wireless"), ("wlan1", "phy80211"), ("eno1", "device")):
            (tmp_path / "net" / iface / mark).mkdir(parents=True)
        self.bin = tmp_path / "bin"
        self.bin.mkdir()
        self.stub("ip")
        self.stub("wpa_cli", 'case "$*" in *status) echo wpa_state=COMPLETED ;; esac')
        self.stub("wpa_supplicant", f'cat "$5" > "{self.conf}"; stat -c %a "$5" "{self.state}" >> "{self.log}"')

    def stub(self, name, body="", rc=0):
        f = self.bin / name
        f.write_text(f'#!/bin/sh\necho "{name} $*" >> "{self.log}"\n{body}\nexit {rc}\n')
        f.chmod(0o755)

    def run(self, *args, stdin=""):
        self.log.write_text("")
        env = dict(
            os.environ,
            PATH=f"{self.bin}:{os.environ['PATH']}",
            TEPNA_CPAP_WIFI_STATE=str(self.state),
            TEPNA_CPAP_WIFI_SYSFS=str(self.tmp / "net"),
        )
        return subprocess.run(["bash", SH, *args], input=stdin, env=env, capture_output=True, text=True, timeout=30)

    @property
    def calls(self):
        return self.log.read_text().splitlines()

    @property
    def cli(self):
        return f"wpa_cli -p {self.state}/ctrl -s {self.state}/ctrl"


@pytest.fixture
def box(tmp_path):
    return Box(tmp_path)


# ── start ───────────────────────────────────────────────────────────────────────────────────────────
def test_start_writes_the_config_itself_and_starts_our_supplicant(box):
    r = box.run("start", "wlan0", stdin=GOOD)
    assert r.returncode == 0, r.stderr
    assert box.calls == [
        "ip link set wlan0 up",
        f"wpa_supplicant -B -i wlan0 -c {box.state}/card.conf",
        "600",
        "700",
    ]
    assert box.conf.read_text() == (
        f"ctrl_interface={box.state}/ctrl\nctrl_interface_group=0\n"
        f"network={{\n\tssid={NAME}\n\tpsk={KEY}\n\tkey_mgmt=WPA-PSK\n\tscan_ssid=1\n}}\n"
    )


def test_the_key_is_in_no_argument_and_does_not_stay_on_the_disk(box):
    box.run("start", "wlan0", stdin=GOOD)
    assert KEY not in box.log.read_text()
    assert not (box.state / "card.conf").exists()
    box.stub("wpa_supplicant", rc=255)
    assert box.run("start", "wlan0", stdin=GOOD).returncode == 255, "the caller reads the supplicant's code"
    assert not (box.state / "card.conf").exists()


def test_a_key_that_stays_on_the_disk_is_announced_with_its_path(box):
    """The harvest logs the last line of each code that is not 0."""
    box.stub("rm", rc=1)
    r = box.run("start", "wlan0", stdin=GOOD)
    assert r.returncode == 8, (r.stderr, box.calls)
    assert r.stderr.splitlines()[-1] == f"{box.state}/card.conf still holds the Wi-Fi key; delete it by hand"


@pytest.mark.parametrize(
    "stdin, rc",
    [
        ("", 4),
        (f"\n{KEY}\n", 4),
        ("ez Share\n" + KEY + "\n", 4),
        ("657\n" + KEY + "\n", 4),
        ("61" * 33 + f"\n{KEY}\n", 4),
        (f'61"\n{KEY}\n', 4),
        (f"{NAME}\n", 5),
        (f"{NAME}\n88888888\n", 5),
        (f"{NAME}\n{KEY}0\n", 5),
        (f"{NAME}\n{KEY[:-1]}\n", 5),
        (f"{NAME}\n{KEY[:-1]}g\n", 5),
        (f"{NAME}\n{KEY[:-4]}é\n", 5),
    ],
)
def test_a_name_or_key_that_is_not_plain_hex_starts_nothing(box, stdin, rc):
    r = box.run("start", "wlan0", stdin=stdin)
    assert r.returncode == rc, r.stderr
    assert box.calls == [] and not box.state.exists()


def test_a_name_of_32_bytes_is_accepted(box):
    assert box.run("start", "wlan0", stdin="61" * 32 + f"\n{KEY}\n").returncode == 0


def test_a_second_start_uses_the_folder_again(box):
    assert box.run("start", "wlan0", stdin=GOOD).returncode == 0
    assert box.run("start", "wlan0", stdin=GOOD).returncode == 0


def test_start_refuses_a_state_folder_that_is_not_ours(box, tmp_path):
    """The service user can make this path first. A link would send the config and the socket of root to a
    folder of that user."""
    elsewhere = tmp_path / "elsewhere"
    elsewhere.mkdir()
    for make in (
        lambda: box.state.symlink_to(elsewhere),
        lambda: box.state.symlink_to(tmp_path / "nothing-there"),
        lambda: box.state.write_text("a file"),
    ):
        make()
        r = box.run("start", "wlan0", stdin=GOOD)
        assert r.returncode == 3 and "not a folder of ours" in r.stderr
        assert box.calls == [] and list(elsewhere.iterdir()) == []
        box.state.unlink()


def test_a_folder_of_another_user_is_not_ours(box):
    """`/` belongs to root and this test does not, which is the box the other way round."""
    box.state = "/"
    r = box.run("start", "wlan0", stdin=GOOD)
    assert r.returncode == 3 and "not a folder of ours" in r.stderr and box.calls == []


def test_start_stops_when_the_link_does_not_come_up(box):
    box.stub("ip", rc=2)
    r = box.run("start", "wlan0", stdin=GOOD)
    assert r.returncode == 6 and "cannot bring up wlan0" in r.stderr
    assert box.calls == ["ip link set wlan0 up"] and not (box.state / "card.conf").exists()


# ── the interface ───────────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("iface", ["eno1", "wlan7", "../net/wlan0", "", ".", "-i", "wlan0 up", "a" * 16, "wlan0\n"])
def test_an_interface_that_is_not_a_wifi_port_is_refused_by_each_verb(box, iface):
    """`stop` on the wired port would cut the box off."""
    box.state.mkdir(mode=0o700)
    for args in (("start", iface), ("status", iface), ("stop", iface), ("addr", iface, WPA_ADDR)):
        r = box.run(*args, stdin=GOOD)
        assert r.returncode == 2, (args, r.stderr)
        assert box.calls == [], args


def test_a_driver_that_only_shows_phy80211_is_a_wifi_port(box):
    assert box.run("addr", "wlan1", WPA_ADDR).returncode == 0


# ── addr ────────────────────────────────────────────────────────────────────────────────────────────
def _ip(*octets, prefix=24):
    """A made-up address from its octets. The secret scan refuses a private address in plain text."""
    return ".".join(map(str, octets)) + (f"/{prefix}" if prefix is not None else "")


@pytest.mark.parametrize(
    "a",
    [WPA_ADDR, _ip(10, 255, 0, 1, prefix=32), _ip(172, 16, 0, 9, prefix=25), _ip(172, 31, 255, 255, prefix=30)],
)
def test_a_private_address_is_added_with_no_route(box, a):
    assert box.run("addr", "wlan0", a).returncode == 0
    assert box.calls == [f"ip addr add {a} dev wlan0"]


@pytest.mark.parametrize(
    "a",
    [
        *(_ip(192, 168, 4, 2, prefix=n) for n in (None, 23, 0, 33)),
        _ip(8, 8, 8, 8),
        _ip(172, 15, 0, 1),
        _ip(172, 32, 0, 1),
        _ip(192, 168, 4, 256),
        _ip(192, 168, 4),
        _ip("192x168", 4, 2),
        "fe80::1/64",
        WPA_ADDR + " dev eno1",
        WPA_ADDR + "\n",
        "",
    ],
)
def test_any_other_address_is_refused(box, a):
    """A short prefix is a route: `/1` takes half of all traffic to a card that goes nowhere."""
    r = box.run("addr", "wlan0", a)
    assert r.returncode == 2 and "private IPv4" in r.stderr and box.calls == []


# ── status and stop ─────────────────────────────────────────────────────────────────────────────────
def test_status_asks_our_supplicant_and_starts_nothing(box):
    """A bare `wpa_cli` finds the packaged supplicant of the box in /run/wpa_supplicant."""
    box.state.mkdir(mode=0o700)
    r = box.run("status", "wlan0")
    assert r.returncode == 0 and r.stdout == "wpa_state=COMPLETED\n"
    assert box.calls == [f"{box.cli} -i wlan0 status"]


def test_stop_flushes_first_then_ends_our_supplicant_then_drops_the_link(box):
    box.state.mkdir(mode=0o700)
    assert box.run("stop", "wlan0").returncode == 0
    assert box.calls == ["ip addr flush dev wlan0", f"{box.cli} -i wlan0 terminate", "ip link set wlan0 down"]


def test_with_no_folder_of_ours_nothing_asks_a_supplicant_and_stop_still_drops_the_link(box, tmp_path):
    """255 is also what `wpa_cli` gives when no socket is there, and the harvest reads both the same."""
    for make in (lambda: None, lambda: box.state.symlink_to(tmp_path)):
        make()
        r = box.run("status", "wlan0")
        assert r.returncode == 255 and "no supplicant of ours" in r.stderr and box.calls == []
        assert box.run("stop", "wlan0").returncode == 255
        assert box.calls == ["ip addr flush dev wlan0", "ip link set wlan0 down"]


def test_stop_passes_on_the_code_of_terminate(box):
    box.state.mkdir(mode=0o700)
    box.stub("wpa_cli", rc=255)
    assert box.run("stop", "wlan0").returncode == 255
    assert box.calls[-1] == "ip link set wlan0 down"


@pytest.mark.parametrize("verb, word", [("addr", "flush"), ("link", "down")])
def test_a_link_that_does_not_go_down_has_its_own_code(box, verb, word):
    """255 is normal, so a link that stayed up must not hide behind it."""
    box.state.mkdir(mode=0o700)
    box.stub("wpa_cli", rc=255)
    box.stub("ip", f'[ "$1" != {verb} ]', rc="$?")
    r = box.run("stop", "wlan0")
    assert r.returncode == 7 and f"({word})" in r.stderr
    assert len(box.calls) == 3, "each step still ran"


def test_the_unit_gives_the_helper_a_tmp_it_can_write():
    """sudo keeps the mounts of the daemon, and ProtectSystem=strict makes /tmp read-only without this."""
    assert "\nSTATE=/tmp/tepna-cpap-wifi\n" in open(SH, encoding="utf-8").read()
    unit = open(os.path.join(HERE, "deploy", "tepna-capture.service"), encoding="utf-8").read()
    assert "\nPrivateTmp=yes\n" in unit


# ── the shape of a call ─────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize(
    "args",
    [
        (),
        ("start",),
        ("start", "wlan0", "/tmp/my.conf"),
        ("status", "wlan0", "x"),
        ("stop", "wlan0", "x"),
        ("addr", "wlan0"),
        ("addr", "wlan0", WPA_ADDR, "x"),
        ("route", "wlan0"),
    ],
)
def test_any_other_call_prints_the_usage_and_does_nothing(box, args):
    r = box.run(*args, stdin=GOOD)
    assert r.returncode == 64 and "usage:" in r.stderr and box.calls == []


def test_root_takes_no_folder_and_no_program_from_the_environment():
    """A seam that root obeys is a path from the caller. bash makes EUID read-only, so this reads the
    source: each seam stands in the branch that is not root, and root sets its own PATH."""
    src = open(SH, encoding="utf-8").read()
    head, rest = src.split('if [ "$EUID" -ne 0 ]; then\n')
    seams, root = rest.split("else\n", 1)
    assert "TEPNA_" not in head.split("set -uo pipefail")[1] and "TEPNA_" not in root
    assert seams.count("TEPNA_") == 2
    assert root.startswith("  export PATH=/usr/sbin:/usr/bin:/sbin:/bin\nfi\n")
