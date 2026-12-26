# tepna-capture — tests/test_probe_opcode_sweeps_pins.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# Pins for the survivors of the MUT sweep of the two opcode probes (Tern batch 34, rows 10-21). The real
# code at each site is correct; what no test pinned was the exit code of an aborted sweep, the argparse
# surface, the notify characteristic, the power-cycle call and the report keys. Each test names the row
# it pins. Every pinned value is read off the module under test, never typed from memory, where a name
# exists for it.

import asyncio
import json

import pytest

import polar_pmd as pmd
import probe_oxyii_opcodes as oxs
import probe_pmd_opcodes as pms


def _run(c):
    return asyncio.run(c)


@pytest.fixture(autouse=True)
def _bounded_waits(monkeypatch):
    """Every wait here passes a bound; a `None` timeout can only be a defect, and it must fail at once."""
    real = asyncio.wait_for

    async def bounded(aw, timeout):
        if timeout is None:
            if hasattr(aw, "close"):
                aw.close()
            raise AssertionError("an unbounded wait: wait_for(..., timeout=None)")
        return await real(aw, timeout)

    monkeypatch.setattr(asyncio, "wait_for", bounded)
    monkeypatch.setattr(pms, "require_free_link", lambda: None)  # no test asks this machine for its daemon


def _fake_run_returning(mod, monkeypatch, result, seen=None):
    async def fake(*a, **k):
        if seen is not None:
            seen.update(args=a, kwargs=k)
        return result

    monkeypatch.setattr(mod, "run", fake)


# ── the exit code is the probe's verdict ───────────────────────────────────────────────────────────


@pytest.mark.parametrize("result", [{"aborted_at": "0x05"}, {"error": "device not found"}])
def test_pmd_main_exits_1_for_an_aborted_or_failed_sweep(monkeypatch, capsys, result):
    _fake_run_returning(pms, monkeypatch, result)
    assert pms.main(["--address", "AA:BB", "--i-accept-the-risk"]) == 1
    capsys.readouterr()


def test_pmd_main_exits_0_only_for_a_sweep_that_neither_aborted_nor_failed(monkeypatch, capsys):
    _fake_run_returning(pms, monkeypatch, {"planned": []})
    assert pms.main(["--address", "AA:BB", "--i-accept-the-risk"]) == 0
    capsys.readouterr()


@pytest.mark.parametrize("result", [{"aborted_at": "0x05"}, {"error": "x"}, {"link_lost": True}])
def test_oxyii_main_exits_1_for_each_kind_of_stopped_sweep(monkeypatch, capsys, result):
    _fake_run_returning(oxs, monkeypatch, result)
    assert oxs.main(["--address", "AA:BB", "--dry-run"]) == 1
    capsys.readouterr()


def test_oxyii_main_exits_0_for_a_clean_sweep(monkeypatch, capsys):
    _fake_run_returning(oxs, monkeypatch, {"planned": 0})
    assert oxs.main(["--address", "AA:BB", "--dry-run"]) == 0
    capsys.readouterr()


# ── status_of ──────────────────────────────────────────────────────────────────────────────────────


def test_status_of_an_empty_reply_is_no_ack_and_never_an_index_error():
    assert pms.status_of(b"")[0] == pmd.NO_ACK
    assert pms.status_of(None) == (pmd.NO_ACK, "no_response")


def test_status_of_reads_byte_3_of_an_ack_and_no_status_from_anything_else():
    assert pms.status_of(bytes([0xF0, 0x05, 0xFF, 0x01, 0x00]))[0] == 0x01
    assert pms.status_of(bytes([0x10, 0x20, 0x30])) == (pmd.NO_ACK, "malformed_reply")  # no 0xF0 lead


def test_status_of_reads_the_status_of_a_four_byte_ack_the_shortest_that_carries_one():
    assert pms.status_of(bytes([0xF0, 0x05, 0xFF, 0x03])) == (0x03, "not_supported")
    assert pms.status_of(bytes([0xF0, 0x05, 0xFF])) == (pmd.NO_ACK, "malformed_reply")


def test_status_of_names_an_unlisted_code_by_its_hex_value():
    assert pms.status_of(bytes([0xF0, 0x05, 0xFF, 0x7E])) == (0x7E, "unknown_0x7e")


# ── the range parsers and the argparse surface ─────────────────────────────────────────────────────


def test_pmd_main_passes_the_range_through_both_parsers_in_hex_and_decimal(monkeypatch, capsys):
    seen = {}
    _fake_run_returning(pms, monkeypatch, {}, seen)
    assert pms.main(["--address", "AA:BB", "--dry-run", "--from", "0x10", "--to", "0x20"]) == 0
    capsys.readouterr()
    a = seen["args"]
    assert (a[0], a[1], a[2], a[3], a[4], a[5]) == ("AA:BB", None, 0x10, 0x20, False, True)


def test_pmd_main_defaults_are_the_whole_documented_space(monkeypatch, capsys):
    seen = {}
    _fake_run_returning(pms, monkeypatch, {}, seen)
    assert pms.main(["--address", "AA:BB", "--adapter", "hci1", "--i-accept-the-risk", "--include-dangerous"]) == 0
    capsys.readouterr()
    assert seen["args"] == ("AA:BB", "hci1", 0x00, 0x3F, True, False, None)


def test_pmd_main_requires_an_address():
    with pytest.raises(SystemExit) as e:
        pms.main(["--dry-run"])
    assert e.value.code == 2


def test_pmd_main_refuses_with_exit_2_and_names_both_ways_out(capsys):
    assert pms.main(["--address", "AA:BB"]) == 2
    out = capsys.readouterr().out
    assert "--dry-run" in out and "--i-accept-the-risk" in out


def test_pmd_main_writes_the_json_it_prints(monkeypatch, tmp_path, capsys):
    _fake_run_returning(pms, monkeypatch, {"k": 1})
    p = tmp_path / "o.json"
    pms.main(["--address", "AA:BB", "--dry-run", "--json", str(p)])
    assert json.loads(p.read_text()) == {"k": 1} and p.read_text().endswith("\n")
    assert json.loads(capsys.readouterr().out) == {"k": 1}


def test_oxyii_main_passes_address_adapter_and_every_default_to_run(monkeypatch, capsys):
    seen = {}
    _fake_run_returning(oxs, monkeypatch, {}, seen)
    assert oxs.main(["--address", "AA:BB", "--adapter", "hci1", "--dry-run"]) == 0
    capsys.readouterr()
    assert seen["args"] == ("AA:BB", "hci1", 0x00, 0xFF, True, None, [], None)


def test_oxyii_main_parses_the_range_in_hex_and_decimal(monkeypatch, capsys):
    seen = {}
    _fake_run_returning(oxs, monkeypatch, {}, seen)
    oxs.main(["--address", "AA:BB", "--dry-run", "--from", "0x10", "--to", "0x20", "--json", "/dev/null"])
    capsys.readouterr()
    assert seen["args"][2:4] == (0x10, 0x20) and seen["args"][7] == "/dev/null"


def test_oxyii_main_requires_an_address():
    with pytest.raises(SystemExit) as e:
        oxs.main(["--dry-run"])
    assert e.value.code == 2


def test_oxyii_main_refuses_with_exit_2_and_never_checks_the_link(monkeypatch, capsys):
    monkeypatch.setattr(oxs, "require_free_link", lambda: pytest.fail("a refused run checked the link"))
    assert oxs.main(["--address", "AA:BB"]) == 2
    out = capsys.readouterr().out
    assert "--dry-run" in out and "--i-accept-the-risk" in out


def test_oxyii_max_ops_zero_is_zero_ops_and_not_the_whole_space():
    assert len(oxs.plan_ops(0x00, 0xFF)) == 248
    assert oxs.plan_ops(0x00, 0xFF, limit=0) == []


def test_oxyii_main_passes_a_zero_limit_through(monkeypatch, capsys):
    seen = {}
    _fake_run_returning(oxs, monkeypatch, {}, seen)
    oxs.main(["--address", "AA:BB", "--dry-run", "--max-ops", "0"])
    capsys.readouterr()
    assert seen["args"][5] == 0


# ── the notify characteristic and the snapshot ─────────────────────────────────────────────────────


class _Rec:
    def __init__(self):
        self.notified, self.writes = [], []

    async def start_notify(self, char, cb):
        self.notified.append(char)

    async def write_gatt_char(self, char, data, response=None):
        self.writes.append((char, bytes(data), response))


def test_pmd_control_subscribes_to_the_pmd_control_characteristic_only():
    c = _Rec()
    _run(pms.Control(c).start())
    assert c.notified == [pmd.PMD_CONTROL] == ["fb005c81-02e7-f387-1cad-8acd2d8df0c8"]


def test_oxyii_ring_subscribes_to_the_oxyii_notify_characteristic_only():
    c = _Rec()
    _run(oxs.Ring(c).start())
    assert c.notified == [oxs.oxyii.OXYII_NOTIFY] == ["e8fb0003-a14b-98f9-831b-4e2941d01248"]


def test_pmd_snapshot_reads_five_named_states_with_the_commands_that_read_them():
    sent, replies = [], {}

    class CP:
        async def send(self, cmd):
            sent.append(bytes(cmd))
            return replies.get(bytes(cmd))

    replies[bytes([0x06])] = b"\xf0\x06\xff\x00"
    snap = _run(pms.snapshot(CP()))
    assert list(snap) == ["measurement_status", "sdk_mode", "trigger_status", "ppg_settings", "acc_settings"]
    assert sent == [bytes([0x05]), bytes([0x06]), bytes([0x07]), bytes([0x01, pmd.PPG]), bytes([0x01, pmd.ACC])]
    assert snap["sdk_mode"] == "f006ff00" and snap["measurement_status"] is None


def test_pmd_diff_reports_a_moved_key_an_unread_key_and_nothing_else():
    d = pms.diff({"a": "01", "b": "02", "c": None, "d": "04"}, {"a": "01", "b": "03", "c": None, "d": None})
    assert d == {
        "b": {"before": "02", "after": "03"},
        "c": {"before": None, "after": None, "unread": True},
        "d": {"before": "04", "after": None, "unread": True},
    }


# ── the report keys ────────────────────────────────────────────────────────────────────────────────


def test_pmd_dry_run_report_carries_exactly_these_keys_and_values():
    out = _run(pms.run("AA:BB", None, 0x07, 0x0A, False, True))
    assert sorted(out) == ["address", "dry_run", "method", "planned", "probed_at", "range", "skipped"]
    assert out["address"] == "AA:BB" and out["range"] == "0x07-0x0a"
    assert out["planned"] == ["0x07", "0x0a"] and out["dry_run"] == "nothing was sent"
    assert sorted(out["skipped"]) == ["0x08", "0x09"]
    assert all(v.endswith(" — persists across power cycles") for v in out["skipped"].values())


def test_pmd_dry_run_with_the_dangerous_flag_skips_nothing_and_plans_them():
    out = _run(pms.run("AA:BB", None, 0x08, 0x09, True, True))
    assert out["skipped"] == {} and out["planned"] == ["0x08", "0x09"]


def test_oxyii_dry_run_report_carries_exactly_these_keys_and_values():
    out = _run(oxs.run("AA:BB", None, 0x00, 0xFF, True, 3, [0x01]))
    assert sorted(out) == [
        "address",
        "dry_run",
        "first_20",
        "method",
        "plan_order",
        "planned",
        "probed_at",
        "range",
        "skipped_characterised",
        "skipped_known",
    ]
    assert out["address"] == "AA:BB" and out["range"] == "0x00-0xff"
    assert out["planned"] == 3 and out["first_20"] == ["0x03", "0x05", "0x0f"]
    assert out["skipped_characterised"] == ["0x01"] and out["dry_run"] == "nothing sent"
    assert out["skipped_known"]["0x04"] == "LIVE" and out["skipped_known"]["0xff"] == "AUTH"


# ── the power cycle ────────────────────────────────────────────────────────────────────────────────


def test_cycle_adapter_runs_bluetoothctl_power_off_then_on_and_settles(monkeypatch):
    calls, slept, waited = [], [], []

    class Proc:
        async def wait(self):
            waited.append(len(calls))

    async def spawn(*argv, **kw):
        calls.append((argv, kw))
        return Proc()

    async def sleep(s):
        slept.append(s)

    monkeypatch.setattr(asyncio, "create_subprocess_exec", spawn)
    monkeypatch.setattr(asyncio, "sleep", sleep)
    assert _run(oxs._cycle_adapter()) is True
    assert [c[0] for c in calls] == [("bluetoothctl", "power", "off"), ("bluetoothctl", "power", "on")]
    assert all(c[1] == {"stdout": asyncio.subprocess.DEVNULL, "stderr": asyncio.subprocess.DEVNULL} for c in calls)
    assert waited == [1, 2] and slept == [2, 2, 3]


def test_cycle_adapter_gives_a_15_second_bound_to_each_command(monkeypatch):
    seen = []

    class Proc:
        async def wait(self):
            return 0

    async def spawn(*a, **k):
        return Proc()

    async def rec(aw, timeout):
        seen.append(timeout)
        return await aw

    async def sleep(_s):
        return None

    monkeypatch.setattr(asyncio, "create_subprocess_exec", spawn)
    monkeypatch.setattr(asyncio, "sleep", sleep)
    monkeypatch.setattr(asyncio, "wait_for", rec)
    assert _run(oxs._cycle_adapter()) is True
    assert seen == [15, 15]


def test_cycle_adapter_reports_false_when_bluetoothctl_cannot_run(monkeypatch):
    async def spawn(*a, **k):
        raise FileNotFoundError("bluetoothctl")

    monkeypatch.setattr(asyncio, "create_subprocess_exec", spawn)
    assert _run(oxs._cycle_adapter()) is False


# ── #8842 · the survivors of the diff-scoped mutation gate in the PMD `main` ─────────────────────────
PMD_HELP_LINES = (
    "Map the PMD instruction set, undocumented ops included",
    "also send 0x08/0x09 — they PERSIST across power cycles",
    "print the plan, send nothing",
    "required to send anything: an undocumented op needing NO parameters will "
    "EXECUTE on a bare probe, and this cannot be prevented from outside the firmware",
)


@pytest.mark.parametrize("line", PMD_HELP_LINES)
def test_pmd_main_help_carries_the_description_and_every_help_line(capsys, line):
    """argparse wraps to the terminal width and breaks after a hyphen, so both sides lose their white space."""
    with pytest.raises(SystemExit):
        pms.main(["--help"])
    assert "".join(line.split()) in "".join(capsys.readouterr().out.split())


def test_pmd_main_prints_and_writes_two_space_json_and_names_an_unencodable_value(monkeypatch, tmp_path, capsys):
    _fake_run_returning(pms, monkeypatch, {"frame": b"\x01", "map": {"0x01": "ok"}})
    p = tmp_path / "o.json"
    assert pms.main(["--address", "AA:BB", "--dry-run", "--json", str(p)]) == 0
    want = '{\n  "frame": "b\'\\\\x01\'",\n  "map": {\n    "0x01": "ok"\n  }\n}\n'
    assert capsys.readouterr().out == want
    assert p.read_text() == want
