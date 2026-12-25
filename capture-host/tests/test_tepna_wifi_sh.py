# tepna-capture — tests/test_tepna_wifi_sh.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""tepna-wifi.sh — the NOPASSWD helper that owns the box's Wi-Fi UPLINK.

It starts a supplicant as ROOT on a config that it writes, from a name and a key that a web client typed.
Three things need a pin, and none of them is visible from Python coverage:

  1. No byte of the name or the key can add a line to that config, and nobody else can put another config
     in its place.
  2. The name and the key come on stdin. Each local user can read the arguments of a process in /proc.
  3. `status` starts nothing. During a card harvest it would fight the harvest for the one radio.

Each privileged command is a stand-in on PATH, and the supplicant of the stand-ins has a state: it answers
only between its start and its `terminate`."""

import os
import re
import subprocess

import pytest

import wifi_join

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SH = os.path.join(HERE, "tepna-wifi.sh")
NAME = "HotelWifi"
HEX = NAME.encode().hex()
KEY = wifi_join.derive_psk(NAME, "correct horse battery")
GOOD = f"{HEX}\n{KEY}\n"

pytestmark = pytest.mark.skipif(os.geteuid() == 0, reason="root ignores the seams, so it would reach the real radio")


class Box:
    def __init__(self, tmp_path, *, alive=False, state="COMPLETED"):
        self.tmp = tmp_path
        self.dir = tmp_path / "uplink"
        self.dir.mkdir(mode=0o700)
        self.log = tmp_path / "calls"
        self.log.write_text("")
        self.conf = tmp_path / "conf-as-read"
        self.live = tmp_path / "supplicant-is-alive"
        self.link = tmp_path / "link"
        self.link.write_text("down\n")  # the state after the card harvest took the link down
        if alive:
            self.live.touch()
        self.bin = tmp_path / "bin"
        self.bin.mkdir()
        self.stub("ip", f'case "$1 $2" in "link set") echo "$4" > "{self.link}" ;; "-br addr") echo "$4 UP" ;; esac')
        self.stub("dhcpcd")
        self.stub(
            "wpa_cli",
            f'[ -e "{self.live}" ] || exit 255\n'
            f'case "$*" in *" status") printf "ssid=x\\nwpa_state={state}\\n" ;; *" terminate") rm -f "{self.live}" ;;'
            ' *" scan_results") echo the-results ;; esac',
        )
        self.supplicant = f'cat "$5" > "{self.conf}"; stat -c %a "$5" >> "{self.log}"; touch "{self.live}"'
        self.stub("wpa_supplicant", self.supplicant)

    def stub(self, name, body=":", rc=0):
        f = self.bin / name
        f.write_text(f'#!/bin/sh\necho "{name} $*" >> "{self.log}"\n{body}\nexit {rc}\n')
        f.chmod(0o755)

    def run(self, *args, stdin=""):
        self.log.write_text("")
        env = {
            **os.environ,
            "PATH": f"{self.bin}:{os.environ['PATH']}",
            "TEPNA_WIFI_RUNDIR": str(self.dir),
            "TEPNA_WIFI_IFACE": "wlantest0",
            # Only the SLEEPS go to 0. The counts of the tries stay, so a loop that gives up still does so.
            **dict.fromkeys((f"TEPNA_WIFI_{w}_S" for w in ("SOCK", "SCAN", "SETTLE", "ASSOC")), "0"),
        }
        return subprocess.run(["bash", SH, *args], input=stdin, env=env, capture_output=True, text=True, timeout=90)

    @property
    def calls(self):
        return self.log.read_text().splitlines()

    def started(self):
        return [c for c in self.calls if c.startswith("wpa_supplicant ")]


@pytest.fixture
def box(tmp_path):
    return Box(tmp_path)


# ── what root starts on ───────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize(
    "key, auth", [(KEY, f"psk={KEY}"), (KEY.upper(), f"psk={KEY.upper()}"), ("OPEN", "key_mgmt=NONE")]
)
def test_the_whole_config_of_a_join(box, key, auth):
    r = box.run("join", stdin=f"{HEX}\n{key}\n")
    assert r.returncode == 0, r.stderr
    assert box.conf.read_text() == (
        f"ctrl_interface={box.dir}/ctrl\nctrl_interface_group=0\nnetwork={{\n\tssid={HEX}\n\t{auth}\n}}\n"
    )
    assert "600" in box.calls, "the config holds the key, so only its owner reads it"
    assert r.stdout == "wlantest0 UP\n"


@pytest.mark.parametrize(
    "raw",
    [
        b'a"\n}\nctrl_interface=/x',
        b"caf\xc3\xa9",
        b"caf\xe9",  # not UTF-8
        "é".encode() * 16,  # 32 bytes, 16 characters
        b"The Hotel WiFi",
        b'a"b',
        b"a\\x41",
        b"-n",
        b"\x00",
        b"x" * 32,
    ],
)
def test_each_byte_of_a_name_stays_inside_the_name(box, raw):
    r = box.run("join", stdin=f"{raw.hex()}\n{KEY}\n")
    assert r.returncode == 0, r.stderr
    assert box.conf.read_text().splitlines()[3:] == [f"\tssid={raw.hex()}", f"\tpsk={KEY}", "}"]


@pytest.mark.parametrize("name", ["", "Hotel", 'a"', "4", "4G", "4A", "78" * 33, f"{HEX} ", f" {HEX}"])
def test_a_name_that_is_not_1_to_32_bytes_of_hex_is_refused(box, name):
    r = box.run("join", stdin=f"{name}\n{KEY}\n")
    assert r.returncode == 4 and "ssid" in r.stderr
    assert box.calls == []


@pytest.mark.parametrize(
    "key",
    [
        "",
        "correct horse battery",
        KEY[:32],
        KEY + "a",
        KEY[:63] + "\t",
        "a" + "\tx" * 31 + "b",  # 64 characters, and the first one is hex: the old check read that one only
        "a" + 'k" #' * 15 + "abc",
        "open",
        "OPEN ",
        f" {KEY}",
    ],
)
def test_a_key_that_is_not_64_hex_characters_is_refused(box, key):
    r = box.run("join", stdin=f"{HEX}\n{key}\n")
    assert r.returncode == 5 and "64 hex" in r.stderr
    assert box.calls == []


def test_the_test_keys_really_have_64_characters():
    assert len(KEY) == len("a" + "\tx" * 31 + "b") == len("a" + 'k" #' * 15 + "abc") == 64


@pytest.mark.parametrize("stdin, rc", [("", 4), (f"{HEX}\n", 5), (HEX, 4)])
def test_a_line_that_is_absent_is_refused(box, stdin, rc):
    assert box.run("join", stdin=stdin).returncode == rc
    assert box.calls == []


def test_the_name_and_the_key_reach_no_argument_of_a_child(box):
    r = box.run("join", stdin=GOOD)
    assert r.returncode == 0, r.stderr
    text = "\n".join(box.calls)
    assert KEY not in text and HEX not in text and NAME not in text


# ── the folder ────────────────────────────────────────────────────────────────────────────────────
def _no_folder(box):
    box.dir.rmdir()


def _link(box):
    real = box.tmp / "elsewhere"
    box.dir.rename(real)
    box.dir.symlink_to(real)


def _open(box):
    box.dir.chmod(0o770)


def _file(box):
    box.dir.rmdir()
    box.dir.write_text("")


@pytest.mark.parametrize("spoil", [_no_folder, _link, _open, _file])
@pytest.mark.parametrize("args, stdin", [(("scan",), ""), (("join",), GOOD)])
def test_nothing_starts_without_a_folder_that_is_ours_alone(box, spoil, args, stdin):
    spoil(box)
    r = box.run(*args, stdin=stdin)
    assert r.returncode == 7 and "enable-clock-control.sh" in r.stderr
    assert box.calls == []


def test_a_folder_of_another_user_is_refused(box):
    """A test cannot make a folder of somebody else, so this one points at the home folder of root, which
    has mode 0700 too."""
    box.dir = "/root"
    r = box.run("scan")
    assert r.returncode == 7 and "/root is absent, or it is not a folder of root" in r.stderr
    assert box.calls == []


def test_status_and_leave_still_answer_without_a_folder(tmp_path):
    box = Box(tmp_path, alive=True)
    _no_folder(box)
    assert box.run("status").stdout == "wpa_state=INTERFACE_DISABLED\nwlantest0 UP\n"
    assert not [c for c in box.calls if c.startswith("wpa_cli")], "a folder that is not ours names no supplicant"
    assert box.run("leave").stdout == "down\n" and box.link.read_text() == "down\n"


@pytest.mark.parametrize("args, stdin", [(("scan",), ""), (("join",), GOOD)])
def test_text_of_a_different_writer_is_never_started_on(box, args, stdin):
    (box.dir / "uplink.conf").write_text("wpa_supplicant config of somebody else\n")
    assert box.run(*args, stdin=stdin).returncode == 0
    assert "somebody else" not in box.conf.read_text()


def test_a_file_or_a_link_in_the_place_of_the_config_is_replaced(box, tmp_path):
    conf, other = box.dir / "uplink.conf", tmp_path / "other"
    conf.write_text("")
    conf.chmod(0o644)  # a plain `>` keeps this mode, and the key would be readable
    assert box.run("join", stdin=GOOD).returncode == 0
    assert "600" in box.calls
    box.live.unlink()
    other.write_text("untouched")
    conf.symlink_to(other)
    assert box.run("join", stdin=GOOD).returncode == 0
    assert other.read_text() == "untouched"


def test_the_config_of_a_scan_holds_no_network(box):
    assert box.run("scan").returncode == 0
    assert box.conf.read_text() == f"ctrl_interface={box.dir}/ctrl\nctrl_interface_group=0\n\n"


@pytest.mark.parametrize("args, stdin, body", [(("scan",), "", None), (("join",), GOOD, None), (("join",), GOOD, ":")])
def test_the_config_is_gone_after_each_start(box, args, stdin, body):
    if body:  # a supplicant that makes no socket
        box.stub("wpa_supplicant", body)
    assert box.run(*args, stdin=stdin).returncode == (3 if body else 0)
    assert box.started() and list(box.dir.iterdir()) == []


def test_the_key_is_gone_before_the_wait_for_the_association(box):
    box.stub("dhcpcd", f'ls "{box.dir}" >> "{box.log}"')
    assert box.run("join", stdin=GOOD).returncode == 0
    assert "uplink.conf" not in box.calls


def test_a_config_that_cannot_be_written_starts_nothing(box):
    (box.dir / "uplink.conf").mkdir()
    r = box.run("join", stdin=GOOD)
    assert r.returncode == 8 and "can still hold the Wi-Fi key" in r.stderr
    assert "cannot write" in r.stderr and box.started() == []


def test_the_service_user_cannot_write_the_folder_nor_its_parent():
    """The place itself: outside each path that the unit gives to the service user, opened by the drop-in,
    and named the same by the helper, the installer and the unit."""
    src = open(SH, encoding="utf-8").read()
    place = re.search(r"^RUNDIR=(\S+)$", src, re.M).group(1)
    unit = open(os.path.join(HERE, "deploy", "tepna-capture.service"), encoding="utf-8").read()
    of_the_user = re.search(r"^ReadWritePaths=(.+)$", unit, re.M).group(1).split()
    assert of_the_user and not [p for p in of_the_user if (place + "/").startswith(p.lstrip("-") + "/")]
    assert os.path.dirname(place) == "/var/lib"
    clock = open(os.path.join(HERE, "deploy", "enable-clock-control.sh"), encoding="utf-8").read()
    opened = re.search(r"^ReadWritePaths=(.+)$", clock, re.M).group(1).split()
    assert f"-{place}" in opened
    assert f"\nUPLINK_DIR={place} " in clock


def test_root_ignores_each_seam():
    """A seam that root obeys is a path from the caller. bash makes EUID read-only, so this reads the
    source: each seam stands in the branch that is not root, and root sets its own PATH."""
    src = open(SH, encoding="utf-8").read()
    head, rest = src.split('if [ "$EUID" -ne 0 ]; then\n')
    seams, root = rest.split("else\n", 1)
    assert "TEPNA_" not in head.split("set -uo pipefail")[1] and "TEPNA_" not in root
    assert seams.count("TEPNA_") == 6
    assert root.startswith("  export PATH=/usr/sbin:/usr/bin:/sbin:/bin\nfi\n")


# ── one supplicant, and it is ours ────────────────────────────────────────────────────────────────
def test_each_wpa_cli_call_names_our_folder_for_both_sockets(tmp_path):
    box = Box(tmp_path, alive=True)
    calls = []
    for args, stdin in ((("scan",), ""), (("join",), GOOD), (("status",), ""), (("leave",), "")):
        assert box.run(*args, stdin=stdin).returncode == 0
        calls += [c for c in box.calls if c.startswith("wpa_cli")]
    assert len(calls) >= 6
    pin = f"wpa_cli -p {box.dir}/ctrl -s {box.dir}/ctrl -i wlantest0 "
    assert [c for c in calls if not c.startswith(pin)] == []


def test_a_join_ends_the_supplicant_of_the_network_before(tmp_path):
    box = Box(tmp_path, alive=True)
    assert box.run("join", stdin=GOOD).returncode == 0
    start = f"wpa_supplicant -B -i wlantest0 -c {box.dir}/uplink.conf"
    ends = [i for i, c in enumerate(box.calls) if c.endswith(" terminate")]
    assert len(ends) == 1 and ends[0] < box.calls.index(start) and box.started() == [start]


def test_an_old_supplicant_that_goes_on_is_no_success_for_the_new_network(tmp_path):
    """It answers COMPLETED, and that is the state of the OLD network."""
    box = Box(tmp_path, alive=True)
    box.stub("wpa_cli", 'case "$*" in *" status") echo wpa_state=COMPLETED ;; esac')
    r = box.run("join", stdin=GOOD)
    assert r.returncode == 3 and "did not end" in r.stderr
    assert box.started() == []


def test_a_socket_that_answers_nothing_is_no_live_supplicant(box):
    box.stub("wpa_cli")  # exit 0 with no text
    r = box.run("scan")
    assert r.returncode == 3 and "control socket" in r.stderr


def test_a_scan_uses_the_supplicant_that_runs(tmp_path):
    box = Box(tmp_path, alive=True)
    r = box.run("scan")
    assert r.returncode == 0 and r.stdout == "the-results\n"
    assert box.started() == [], "a second start would drop the association"


def test_a_supplicant_that_never_associates_is_a_failure(tmp_path):
    box = Box(tmp_path, state="SCANNING")
    r = box.run("join", stdin=GOOD)
    assert r.returncode == 6 and r.stderr == "did not associate\n"
    assert not [c for c in box.calls if c.startswith("dhcpcd")]


# ── status must observe, never act ────────────────────────────────────────────────────────────────
def test_status_starts_nothing(box):
    r = box.run("status")
    assert r.returncode == 0 and r.stdout.startswith("wpa_state=INTERFACE_DISABLED\n")
    assert box.started() == [] and box.link.read_text() == "down\n"


def test_status_gives_the_text_of_the_supplicant_and_the_address(tmp_path):
    r = Box(tmp_path, alive=True).run("status")
    assert r.returncode == 0 and r.stdout == "ssid=x\nwpa_state=COMPLETED\nwlantest0 UP\n"


# ── the radio ─────────────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("alive", [True, False])
@pytest.mark.parametrize("args, stdin", [(("scan",), ""), (("join",), GOOD)])
def test_the_radio_is_on_after_a_scan_and_a_join(tmp_path, alive, args, stdin):
    """A live control socket proves that a SUPPLICANT EXISTS, not that the radio is on. The `stop` of the
    card harvest takes the link down while our supplicant goes on. A scan on a DOWN radio then gives
    `ok:true` with an empty list, and that reads as "no networks in range" (vigil 2026-08-30)."""
    box = Box(tmp_path, alive=alive)
    assert box.link.read_text() == "down\n"
    assert box.run(*args, stdin=stdin).returncode == 0
    assert box.link.read_text() == "up\n"


def test_a_radio_that_does_not_come_up_is_a_failure(box):
    box.stub("ip", rc=2)
    r = box.run("scan")
    assert r.returncode == 2 and "cannot bring up wlantest0" in r.stderr


def test_leave_ends_the_supplicant_releases_the_address_and_takes_the_link_down(box):
    assert box.run("join", stdin=GOOD).returncode == 0
    r = box.run("leave")
    assert r.returncode == 0 and r.stdout == "down\n"
    assert not box.live.exists() and "dhcpcd -k wlantest0" in box.calls
    assert box.link.read_text() == "down\n"


# ── arguments ─────────────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize(
    "args", [(), ("reboot",), ("join", NAME), ("scan", "x"), ("status", "x"), ("leave", "x"), ("",)]
)
def test_any_other_call_is_a_usage_error(box, args):
    """`join <name>` is the call of a daemon from before 2026-12-25. It must fail, not join."""
    r = box.run(*args, stdin=GOOD)
    assert r.returncode == 64 and "usage:" in r.stderr
    assert box.calls == []


def test_the_helper_does_not_reach_for_a_place_that_the_sandbox_hides():
    """/run is read-only for the daemon, and /tmp is a private one that goes with it."""
    src = open(SH, encoding="utf-8").read()
    code = [ln for ln in src.splitlines() if not ln.lstrip().startswith("#")]
    assert not [ln for ln in code if re.search(r"(?:^|[\s:=\"'])/(?:run|tmp|srv)(?:/|[\s\"'}]|$)", ln)]
