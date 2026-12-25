# tepna-capture — tests/test_flash_nrf52840_sh.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# deploy/flash-nrf52840-hci.sh runs for real here, and NO DONGLE IS IN REACH: `nrfutil`, `west`, `lsusb` and
# `hciconfig` are stand-ins, PATH holds only their folder and the system folders, and HOME is a new folder.
# The script puts $HOME/.local/bin in front of PATH, so with the real HOME the real nrfutil would run.
import os
import subprocess

import pytest

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SH = os.path.join(HERE, "deploy", "flash-nrf52840-hci.sh")
OLD_RADIO = "Bus 001 Device 004: ID 2fe3:000b Zephyr Project USBD BT HCI"
NEW_RADIO = "Bus 001 Device 009: ID 2fe3:000b Zephyr Project USBD BT HCI"
BOOT = "usb-Nordic_Semiconductor_Open_DFU_Bootloader_{}-if00"


class Bench:
    def __init__(self, tmp_path):
        self.tmp, self.bin, self.byid, self.log = (tmp_path / n for n in ("t", "bin", "by-id", "calls"))
        for d in (self.tmp, self.bin, self.byid):
            d.mkdir()
        self.log.write_text("")
        (tmp_path / "zephyr/samples/bluetooth/hci_usb").mkdir(parents=True)
        self.usb = tmp_path / "usb"
        self.usb.write_text(OLD_RADIO + "\n")
        self.after = tmp_path / "usb-after"  # what the bus holds after the write
        self.after.write_text(f"{OLD_RADIO}\n{NEW_RADIO}\n")
        self.build = tmp_path / "build"
        z = self.build / "build/zephyr"
        self.stub("west", f'case "$1" in build) mkdir -p "{z}"; : > "{z}/zephyr.hex"; : > "{z}/.config" ;; esac')
        self.stub("nrfutil", f'case "$*" in *"dfu usb-serial"*) cp "{self.after}" "{self.usb}" ;; esac')
        self.stub("lsusb", f'cat "{self.usb}"')
        self.stub("hciconfig")
        self.stub("sleep")
        self.env = {
            "HOME": str(self.tmp),
            "USER": "nobody",
            "PATH": f"{self.bin}:/usr/bin:/bin",
            "ZEPHYR_BASE": str(tmp_path / "zephyr"),
            "BUILD_DIR": str(self.build),
            "TEPNA_SERIAL_BY_ID": str(self.byid),
        }

    def stub(self, name, body=":", rc=0):
        f = self.bin / name
        f.write_text(f'#!/bin/sh\necho "{name} $*" >> "{self.log}"\n{body}\nexit {rc}\n')
        f.chmod(0o755)

    def dongle(self, serial):
        p = self.byid / BOOT.format(serial)
        p.write_text("")
        return str(p)

    def run(self, *args, answer="y\n", **env):
        return subprocess.run(
            ["bash", SH, *args], input=answer, capture_output=True, text=True, env={**self.env, **env}, timeout=60
        )

    @property
    def calls(self):
        return self.log.read_text().splitlines()

    @property
    def written(self):
        return [c.split(" -p ")[1] for c in self.calls if "dfu usb-serial" in c]


@pytest.fixture
def bench(tmp_path):
    return Bench(tmp_path)


def test_the_old_image_needs_its_option(bench):
    bench.dongle("A1")
    r = bench.run()
    assert r.returncode == 1 and bench.calls == [], "no build, no question, no write"
    assert "briefs/NRF52840-DONGLE-FLASHING-2026-09-07" in r.stderr and "--old-image" in r.stderr


def test_the_header_names_the_brief_before_anything_else():
    with open(SH, encoding="utf-8") as f:
        head = f.read().split("set -uo pipefail")[0]
    assert head.index("READ briefs/NRF52840-DONGLE-FLASHING-2026-09-07") < head.index("WHY ")


@pytest.mark.parametrize("args", [("--biuld",), ("--old-image", "x"), ("--build", "--verify"), ("--verify", "--build")])
def test_a_wrong_option_does_nothing(bench, args):
    bench.dongle("A1")
    r = bench.run(*args)
    assert r.returncode == 2 and bench.calls == []


def test_verify_and_build_need_no_option_and_write_nothing(bench):
    bench.dongle("A1")
    r = bench.run("--verify")
    assert r.returncode == 0 and "ZEPHYR (flashed)" in r.stdout
    assert not [c for c in bench.calls if c.startswith(("west", "nrfutil"))]
    r = bench.run("--build")
    assert r.returncode == 0 and "nothing was written to a dongle" in r.stdout
    assert [c for c in bench.calls if c.startswith("west build")] and bench.written == []
    assert "Dongle in DFU mode" not in r.stdout


def test_it_writes_to_the_one_bootloader(bench):
    port = bench.dongle("A1")
    (bench.byid / "usb-Zephyr_Project_Zephyr_HCI_UART_B2-if00").write_text("")  # a radio that works
    r = bench.run("--old-image")
    assert r.returncode == 0, r.stdout + r.stderr
    assert bench.written == [port]
    assert f"the new radio: {NEW_RADIO}" in r.stdout


def test_no_bootloader_is_a_refusal(bench):
    (bench.byid / "usb-Zephyr_Project_Zephyr_HCI_UART_B2-if00").write_text("")
    r = bench.run("--old-image")
    assert r.returncode == 1 and "no Nordic bootloader" in r.stderr and bench.written == []


def test_two_bootloaders_are_a_refusal_that_names_both(bench):
    ports = [bench.dongle("A1"), bench.dongle("B2")]
    r = bench.run("--old-image")
    assert r.returncode == 1 and bench.written == []
    assert "2 dongles are in DFU mode" in r.stderr and all(p in r.stderr for p in ports)


def test_a_port_that_a_person_names_is_used(bench, tmp_path):
    bench.dongle("A1")
    bench.dongle("B2")
    mine = tmp_path / "mine"
    mine.write_text("")
    assert bench.run("--old-image", PORT=str(mine)).returncode == 0
    assert bench.written == [str(mine)]


@pytest.mark.skipif(os.geteuid() == 0, reason="root can write each file")
def test_a_port_that_cannot_be_written_is_a_refusal(bench, tmp_path):
    mine = tmp_path / "mine"
    mine.write_text("")
    mine.chmod(0o444)
    r = bench.run("--old-image", PORT=str(mine))
    assert r.returncode == 1 and "not writable" in r.stderr and bench.written == []


def test_no_answer_writes_nothing(bench):
    bench.dongle("A1")
    r = bench.run("--old-image", answer="")
    assert r.returncode == 0 and "nothing was written" in r.stdout and bench.written == []


@pytest.mark.parametrize("after", ["", OLD_RADIO + "\n"])
def test_a_dongle_that_stays_silent_is_a_failure(bench, after):
    """The second case holds a radio that was there before the write. It is not the new one."""
    bench.dongle("A1")
    bench.after.write_text(after)
    r = bench.run("--old-image")
    assert len(bench.written) == 1 and r.returncode == 1
    assert "No new 2fe3:* device came back" in r.stderr and "to actually USE it" not in r.stdout
    assert bench.calls.count("sleep 1") == 15


def test_a_radio_that_needs_some_seconds_is_found(bench, tmp_path):
    bench.dongle("A1")
    late = tmp_path / "late"
    late.write_text(bench.after.read_text())
    bench.after.write_text(OLD_RADIO + "\n")
    n = tmp_path / "n"
    bench.stub("sleep", f'echo x >> "{n}"; [ "$(wc -l < "{n}")" -lt 6 ] || cp "{late}" "{bench.usb}"')
    r = bench.run("--old-image")
    assert r.returncode == 0 and bench.calls.count("sleep 1") == 6


def test_a_failed_write_is_a_failure(bench):
    bench.dongle("A1")
    bench.stub("nrfutil", 'case "$*" in *"dfu usb-serial"*) exit 1 ;; esac')
    r = bench.run("--old-image")
    assert r.returncode == 1 and "DFU failed" in r.stderr
