# tepna-capture — tests/test_adversarial_capture.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""The KNOWN-CLOCK injector (Protocol B, targets 1 · 4): the refuse-production plant FIRST and shown to be
load-bearing, the frame perturbation byte-exact, the loss sequence deterministic, the truth sidecar recording
what was injected, the shim touching only the PMD data characteristic of a targeted device — and the shipped
daemon unable to reach any of it."""

from __future__ import annotations

import asyncio
import datetime as _dt
import json
import os
import re
import struct
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import adversarial_capture as A  # noqa: E402
import polar_pmd as pmd  # noqa: E402

NOW = _dt.datetime(2026, 9, 22, 1, 2, 3, tzinfo=_dt.timezone.utc)


def frame(meas: int, last_ns: int, payload: bytes = b"\x00\x01\x02", frame_type: int = 0) -> bytes:
    return bytes([meas]) + struct.pack("<Q", last_ns) + bytes([frame_type]) + payload


# ── THE PLANT: refuse production, and it is the guard that refuses ────────────────────────────────
@pytest.mark.parametrize(
    "root",
    ["/srv/tepna", "/srv/tepna/adversarial", "/srv/tepna/captures/adversarial", "/srv", "/"],
)
def test_a_root_that_is_production_or_under_it_or_above_it_is_REFUSED(root):
    with pytest.raises(A.Refused) as e:
        A.refuse_production(root, "/srv/tepna")
    assert e.value.code == A.EXIT_REFUSED and ("overlaps" in e.value.why or "adversarial" in e.value.why)


def test_the_config_s_own_root_is_refused_even_when_it_is_not_a_known_one(tmp_path):
    prod = tmp_path / "boxroot"
    with pytest.raises(A.Refused):
        A.refuse_production(str(prod / "adversarial"), str(prod))
    assert A.refuse_production(str(tmp_path / "adversarial"), str(prod)) == str(tmp_path / "adversarial")


def test_a_root_without_the_adversarial_component_is_refused_a_typo_beside_production_is_still_a_walkable_tree(
    tmp_path,
):
    with pytest.raises(A.Refused) as e:
        A.refuse_production(str(tmp_path / "nights"), None)
    assert "path component containing" in e.value.why


def test_a_symlink_into_production_is_refused_by_realpath_not_by_spelling(tmp_path):
    prod = tmp_path / "prod"
    prod.mkdir()
    link = tmp_path / "adversarial-link"
    link.symlink_to(prod)
    with pytest.raises(A.Refused) as e:
        A.refuse_production(str(link / "adversarial"), str(prod))
    assert "overlaps" in e.value.why


def _cfg(tmp_path, root="/srv/tepna"):
    p = tmp_path / "config.yaml"
    p.write_text(
        f"root: {root}\ndevices:\n  - address: AA:BB:CC:DD:EE:01\nalerts:\n  enabled: true\n  webhook_url: https://example.invalid/x\ncpap:\n  enabled: true\n"
    )
    return str(p)


def test_the_plant_is_load_bearing_the_run_WOULD_proceed_into_production_without_the_guard(
    tmp_path, monkeypatch, capsys
):
    """Verified to fail without the guard before it is trusted (the brief's own instruction): with
    `refuse_production` neutralised, a dry run pointed INTO production returns 0 and prints a plan for it.
    With the guard, the same argv exits 3. The difference is the guard, and nothing else."""
    argv = [
        "--config",
        _cfg(tmp_path),
        "--root",
        "/srv/tepna/adversarial",
        "--device",
        "AA:BB:CC:DD:EE:01",
        "--offset-ms",
        "250",
        "--dry-run",
    ]
    monkeypatch.setattr(A, "refuse_production", lambda root, cfg_root, known=(): os.path.realpath(root))
    assert A.run(argv) == 0
    assert json.loads(capsys.readouterr().out)["root"] == "/srv/tepna/adversarial", (
        "the guard removed: production accepted"
    )
    monkeypatch.undo()
    with pytest.raises(A.Refused) as e:
        A.run(argv)
    assert e.value.code == 3


def test_a_dry_run_into_a_separate_tree_prints_the_plan_and_a_config_that_cannot_page_or_harvest(tmp_path, capsys):
    root = str(tmp_path / "adversarial")
    assert (
        A.run(
            [
                "--config",
                _cfg(tmp_path),
                "--root",
                root,
                "--device",
                "aa:bb:cc:dd:ee:01",
                "--offset-ms",
                "-125.5",
                "--drop-p",
                "0.1",
                "--seed",
                "7",
                "--dry-run",
            ]
        )
        == 0
    )
    out = json.loads(capsys.readouterr().out)
    assert out["root"] == root and out["plan"] == {
        "devices": ["AA:BB:CC:DD:EE:01"],
        "offset_ns": -125_500_000,
        "drop_p": 0.1,
        "seed": 7,
        "targets": ["1-constant-offset", "4-packet-loss"],
    }
    assert out["config"]["root"] == root
    assert (
        out["config"]["alerts"] == {"enabled": False, "webhook_url": ""} and out["config"]["cpap"]["enabled"] is False
    )
    assert not (tmp_path / "adversarial").exists(), "a dry run writes nothing"


def test_a_plan_that_injects_nothing_and_an_empty_config_are_refused_by_name(tmp_path):
    with pytest.raises(SystemExit, match="nothing to inject"):
        A.run(
            [
                "--config",
                _cfg(tmp_path),
                "--root",
                str(tmp_path / "adversarial"),
                "--device",
                "AA:BB:CC:DD:EE:01",
                "--dry-run",
            ]
        )
    (tmp_path / "empty.yaml").write_text("")
    with pytest.raises(SystemExit, match="not a mapping"):
        A.run(
            [
                "--config",
                str(tmp_path / "empty.yaml"),
                "--root",
                str(tmp_path / "adversarial"),
                "--device",
                "X",
                "--offset-ms",
                "1",
                "--dry-run",
            ]
        )


# ── the perturbation, byte-exact ──────────────────────────────────────────────────────────────────
def test_offset_moves_only_the_u64_device_stamp_and_decode_sees_exactly_that_offset():
    f = frame(pmd.ECG, 5_000_000_000, payload=bytes(9))
    g = A.perturb_frame(f, offset_ns=250_000_000, drop=False)
    assert g[0] == f[0] and g[9:] == f[9:] and struct.unpack_from("<Q", g, 1)[0] == 5_250_000_000
    meas_f, s_f = pmd.decode_frame(f, NOW, fs=130.0)
    meas_g, s_g = pmd.decode_frame(g, NOW, fs=130.0)
    assert meas_f == meas_g == pmd.ECG and len(s_f) == len(s_g) == 3
    assert all(b.sensor_ns - a.sensor_ns == 250_000_000 for a, b in zip(s_f, s_g))
    assert [x.values for x in s_f] == [x.values for x in s_g], "values untouched: the offset is a CLOCK perturbation"


def test_a_negative_offset_wraps_within_u64_and_zero_offset_is_the_identity():
    f = frame(pmd.ACC, 10)
    assert struct.unpack_from("<Q", A.perturb_frame(f, offset_ns=-11, drop=False), 1)[0] == 2**64 - 1
    assert A.perturb_frame(f, offset_ns=0, drop=False) == f


def test_a_dropped_frame_is_None_and_a_frame_too_short_for_a_stamp_passes_through():
    assert A.perturb_frame(frame(pmd.ECG, 1), offset_ns=1, drop=True) is None
    assert A.perturb_frame(b"\x00\x01", offset_ns=1_000, drop=False) == b"\x00\x01"


def test_the_loss_sequence_is_deterministic_in_seed_address_and_index_and_close_to_p():
    a = [A.drop_decision(7, "aa:bb:cc:dd:ee:01", i, 0.2) for i in range(5000)]
    b = [A.drop_decision(7, "AA:BB:CC:DD:EE:01", i, 0.2) for i in range(5000)]
    assert a == b, "address case does not change the sequence"
    assert a != [A.drop_decision(8, "AA:BB:CC:DD:EE:01", i, 0.2) for i in range(5000)]
    assert 0.17 < sum(a) / 5000 < 0.23
    assert not any(A.drop_decision(7, "X", i, 0.0) for i in range(100))


def test_plan_refuses_no_device_and_an_out_of_range_p():
    with pytest.raises(ValueError):
        A.Plan([])
    with pytest.raises(ValueError):
        A.Plan(["X"], drop_p=1.0)
    assert A.Plan(["x"]).targets("X") and not A.Plan(["x"]).targets("Y")


# ── the truth sidecar records what was injected, never traffic ────────────────────────────────────
def test_inject_records_offsets_and_drops_with_original_and_injected_stamps_and_nothing_for_untouched_frames(tmp_path):
    plan = A.Plan(["AA:BB:CC:DD:EE:01"], offset_ns=1_000, drop_p=0.5, seed=3)
    truth = A.TruthWriter(str(tmp_path / "truth.jsonl"), plan, NOW)
    outs = [A.inject(plan, truth, "AA:BB:CC:DD:EE:01", frame(pmd.ECG, 100 + i), i, NOW) for i in range(40)]
    truth.close()
    rows = [json.loads(ln) for ln in (tmp_path / "truth.jsonl").read_text().splitlines()]
    assert rows[0]["schema"] == A.SCHEMA and rows[0]["plan"] == plan.as_dict() and "INJECTED" in rows[0]["note"]
    body = rows[1:]
    assert len(body) == 40 == truth.rows, "every frame was either offset or dropped — every one is recorded"
    drops = [r for r in body if r["action"] == "drop"]
    offs = [r for r in body if r["action"] == "offset"]
    assert drops and offs and all(r["injected_last_ns"] is None for r in drops)
    assert all(r["injected_last_ns"] - r["original_last_ns"] == 1_000 for r in offs)
    assert all(r["meas"] == "ecg" and r["address"] == "AA:BB:CC:DD:EE:01" for r in body)
    assert sum(o is None for o in outs) == len(drops)
    assert [r["i"] for r in body] == list(range(40)), "each row names the frame index it perturbed"
    # an untouched frame (no offset, not dropped) is delivered as-is and NOT recorded
    quiet = A.Plan(["AA:BB:CC:DD:EE:01"], offset_ns=0, drop_p=0.0)
    t2 = A.TruthWriter(str(tmp_path / "t2.jsonl"), quiet, NOW)
    assert A.inject(quiet, t2, "AA:BB:CC:DD:EE:01", frame(pmd.ACC, 1), 0, NOW) == frame(pmd.ACC, 1) and t2.rows == 0
    t2.close()
    # a frame too short for a stamp, dropped: original_last_ns is null, never fabricated
    plan3 = A.Plan(["Z"], drop_p=0.99, seed=1)
    t3 = A.TruthWriter(str(tmp_path / "t3.jsonl"), plan3, NOW)
    idx = next(i for i in range(100) if A.drop_decision(1, "Z", i, 0.99))
    assert A.inject(plan3, t3, "Z", b"\x00", idx, NOW) is None
    t3.close()
    assert json.loads((tmp_path / "t3.jsonl").read_text().splitlines()[-1])["original_last_ns"] is None


# ── the shim: only the PMD data char, only targeted devices ───────────────────────────────────────
class _FakeClient:
    """Stands in for bleak.BleakClient: remembers the callbacks start_notify registered."""

    def __init__(self, address, *a, **kw):
        # Everything the constructor was handed is recorded: the shim subclasses this and forwards to
        # `super().__init__`, so a shim that drops the address, a positional or a keyword is only
        # visible here (a real `BleakClient` with no address cannot connect).
        self.address = address
        self.ctor_args = a
        self.ctor_kw = kw
        self.notifies = {}

    async def start_notify(self, char, callback, *a, **kw):
        self.notifies[char] = callback
        self.notify_args = (a, kw)


async def _feed(client_class, address, n):
    """One link of `n` ECG frames through the shim, as the daemon opens it: a new client for each link."""
    c = client_class(address)
    await c.start_notify(pmd.PMD_DATA, lambda s, d: None)
    for i in range(n):
        c.notifies[pmd.PMD_DATA](0, bytearray(frame(pmd.ECG, i)))


def test_the_shim_wraps_only_the_pmd_data_char_of_a_targeted_device(tmp_path):
    plan = A.Plan(["AA:BB:CC:DD:EE:01"], offset_ns=500)
    truth = A.TruthWriter(str(tmp_path / "t.jsonl"), plan, NOW)
    Client = A.make_client_class(_FakeClient, plan, truth, lambda: NOW)
    seen = []
    cb = lambda s, d: seen.append(bytes(d))  # noqa: E731

    target = Client("AA:BB:CC:DD:EE:01")
    asyncio.run(target.start_notify(pmd.PMD_DATA, cb))
    asyncio.run(target.start_notify(pmd.PMD_CONTROL, cb))
    target.notifies[pmd.PMD_DATA](0, bytearray(frame(pmd.ECG, 100)))
    target.notifies[pmd.PMD_CONTROL](0, bytearray(frame(pmd.ECG, 100)))
    assert struct.unpack_from("<Q", seen[0], 1)[0] == 600, "data char: offset applied"
    assert struct.unpack_from("<Q", seen[1], 1)[0] == 100, "control char: untouched"
    assert target.notifies[pmd.PMD_CONTROL] is cb, "not even wrapped"

    other = Client("AA:BB:CC:DD:EE:02")
    asyncio.run(other.start_notify(pmd.PMD_DATA, cb))
    assert other.notifies[pmd.PMD_DATA] is cb, "an untargeted device gets the daemon's own callback"
    truth.close()
    assert truth.rows == 1


def test_the_shim_drops_frames_and_counts_each_frame_one_time(tmp_path):
    plan = A.Plan(["AA:BB:CC:DD:EE:01"], drop_p=0.5, seed=11)
    truth = A.TruthWriter(str(tmp_path / "t.jsonl"), plan, NOW)
    Client = A.make_client_class(_FakeClient, plan, truth, lambda: NOW)
    delivered = []
    c = Client("aa:bb:cc:dd:ee:01")
    asyncio.run(c.start_notify(pmd.PMD_DATA.upper(), lambda s, d: delivered.append(bytes(d))))
    for i in range(200):
        c.notifies[pmd.PMD_DATA.upper()](0, bytearray(frame(pmd.ECG, i)))
    truth.close()
    lost = [i for i in range(200) if A.drop_decision(11, "AA:BB:CC:DD:EE:01", i, 0.5)]
    assert len(delivered) == 200 - len(lost) and truth.rows == len(lost)
    rows = [json.loads(line) for line in (tmp_path / "t.jsonl").read_text().splitlines()]
    assert [r["i"] for r in rows if r.get("action") == "drop"] == lost


def test_a_device_object_with_an_address_attribute_is_targeted_by_that_address(tmp_path):
    class Dev:
        address = "AA:BB:CC:DD:EE:01"

    plan = A.Plan(["AA:BB:CC:DD:EE:01"], offset_ns=1)
    truth = A.TruthWriter(str(tmp_path / "t.jsonl"), plan, NOW)
    c = A.make_client_class(_FakeClient, plan, truth, lambda: NOW)(Dev())
    assert c._inj_address == "AA:BB:CC:DD:EE:01"
    truth.close()


# ── the shipped daemon cannot reach any of this ───────────────────────────────────────────────────
def test_the_shipped_daemon_cannot_reach_the_injector():
    """Ruling 2: no hook, no branch, no config key. `capture.py` never names this module or its seam, and
    the module's only way in is the `bleak` attribute it replaces in ITS OWN process."""
    from _srcscan import module_source  # never a raw read of a mutatable module (test_mutation_hygiene)

    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    src = module_source("capture.py")
    for token in ("adversarial_capture", "InjectingClient", "perturb_frame", "make_client_class", "INJECTION-TRUTH"):
        assert token not in src, token
    inj = module_source("adversarial_capture.py")
    assert "bleak.BleakClient = make_client_class(" in inj, (
        "the shim is installed on bleak, in the injector's process only"
    )
    example = open(os.path.join(here, "config.example.yaml"), encoding="utf-8").read()
    assert "adversarial" not in example and "inject" not in example.lower(), "no config key can enable it"


def test_run_writes_the_derived_config_and_truth_then_runs_capture_main_with_the_shim_installed(tmp_path, monkeypatch):
    """The real `run` up to the daemon: the config and truth land in the adversarial root, `bleak.BleakClient`
    is the shim, `capture.main` is invoked with `--config` pointing at the derived file, and the truth is
    closed afterwards with the row count printed."""
    import types

    fake_bleak = types.SimpleNamespace(BleakClient=_FakeClient)
    calls = {}

    async def fake_main():
        calls["argv"] = list(sys.argv)
        calls["client"] = fake_bleak.BleakClient
        await _feed(fake_bleak.BleakClient, "AA:BB:CC:DD:EE:01", 50)

    fake_capture = types.SimpleNamespace(main=fake_main, _now=lambda: NOW)
    monkeypatch.setitem(sys.modules, "bleak", fake_bleak)
    monkeypatch.setitem(sys.modules, "capture", fake_capture)
    root = str(tmp_path / "adversarial")
    assert (
        A.run(
            [
                "--config",
                _cfg(tmp_path),
                "--root",
                root,
                "--device",
                "AA:BB:CC:DD:EE:01",
                "--drop-p",
                "0.2",
                "--instance",
                "sena",
            ]
        )
        == 0
    )
    files = sorted(os.listdir(root))
    assert [f.split("-")[0] for f in files] == ["INJECTION", "adversarial"], files
    assert calls["argv"][1:3] == ["--config", os.path.join(root, files[1])] and calls["argv"][3:] == [
        "--instance",
        "sena",
    ]
    assert calls["client"] is not _FakeClient and issubclass(calls["client"], _FakeClient), (
        "the shim was installed on bleak"
    )
    import yaml

    derived = yaml.safe_load(open(os.path.join(root, files[1])))
    assert derived["root"] == root and derived["alerts"]["enabled"] is False
    header = json.loads(open(os.path.join(root, files[0])).readline())
    assert header["plan"]["targets"] == ["4-packet-loss"]


# ── the guard reached through `build`, not only called directly ────────────────────────────────────
def test_the_configs_own_root_is_refused_THROUGH_build_not_only_by_a_direct_call(tmp_path):
    """`build` is the only caller that supplies the config's half of the guard
    (`refuse_production(a.root, cfg.get("root"))`). Every fixture above uses `root: /srv/tepna`, which
    is already a KNOWN production root, so the config half is unobserved: a box whose capture root is
    anything else loses it. Here the config names a root that is NOT known, and the guard must still
    refuse a sibling-of-nothing under it."""
    boxroot = tmp_path / "boxroot"
    argv = [
        "--config",
        _cfg(tmp_path, root=str(boxroot)),
        "--root",
        str(boxroot / "adversarial"),
        "--device",
        "AA:BB:CC:DD:EE:01",
        "--offset-ms",
        "250",
        "--dry-run",
    ]
    with pytest.raises(A.Refused) as e:
        A.build(argv)
    assert e.value.code == A.EXIT_REFUSED
    assert str(boxroot) in e.value.why and "overlaps" in e.value.why
    # the control: the same config, a root outside it, is accepted — the refusal above is the overlap
    # and not the config path
    plan, root, _cfg_out, _a = A.build(argv[:3] + [str(tmp_path / "adversarial")] + argv[4:])
    assert root == str(tmp_path / "adversarial") and plan.offset_ns == 250_000_000


# ── the shim's own wiring: what it hands the real BleakClient ──────────────────────────────────────
def test_the_shim_forwards_the_address_and_every_other_constructor_argument_to_the_base_client(tmp_path):
    """`super().__init__(address_or_device, *a, **kw)` is the constructor every targeted device goes
    through in production. A shim that passes `None`, or drops a positional or a keyword, cannot
    connect — and no assertion on `_inj_address` can see it, because that is read off the ARGUMENT."""
    plan = A.Plan(["AA:BB:CC:DD:EE:01"], offset_ns=1)
    truth = A.TruthWriter(str(tmp_path / "t.jsonl"), plan, NOW)
    Client = A.make_client_class(_FakeClient, plan, truth, lambda: NOW)
    c = Client("AA:BB:CC:DD:EE:01", "a-positional", timeout=25.0, winrt={"x": 1})
    assert c.address == "AA:BB:CC:DD:EE:01", "the base client got the address, not None"
    assert c.ctor_args == ("a-positional",)
    assert c.ctor_kw == {"timeout": 25.0, "winrt": {"x": 1}}
    truth.close()


@pytest.mark.parametrize("char", ["pmd-data", "other"])
def test_the_shim_forwards_start_notifys_own_extra_arguments_on_both_paths(tmp_path, char):
    """Both `start_notify` returns forward `*a, **kw` to the base. The wrapped path and the
    pass-through path are separate statements, so each needs its own witness."""
    plan = A.Plan(["AA:BB:CC:DD:EE:01"], offset_ns=1)
    truth = A.TruthWriter(str(tmp_path / "t.jsonl"), plan, NOW)
    Client = A.make_client_class(_FakeClient, plan, truth, lambda: NOW)
    c = Client("AA:BB:CC:DD:EE:01")
    target = pmd.PMD_DATA if char == "pmd-data" else pmd.PMD_CONTROL
    asyncio.run(c.start_notify(target, lambda s, d: None, "extra-pos", force_indicate=True))
    assert c.notify_args == (("extra-pos",), {"force_indicate": True})
    truth.close()


# ── derive_config over a config that omits an optional block ───────────────────────────────────────
def test_a_config_without_an_alerts_or_cpap_block_is_still_switched_off_not_crashed():
    """`(out.get("alerts") or {})` exists for exactly this config: both blocks are optional in
    `config.example.yaml`'s sense, and a daemon config that omits one must still come back disabled
    rather than raising on `**None`."""
    out = A.derive_config({"root": "/srv/tepna", "devices": []}, "/srv/x/adversarial")
    assert out["root"] == "/srv/x/adversarial"
    assert out["alerts"] == {"enabled": False, "webhook_url": ""}
    assert out["cpap"] == {"enabled": False}
    # a block that IS present keeps its other keys and loses only the switches
    out2 = A.derive_config({"alerts": {"enabled": True, "webhook_url": "https://x.invalid", "keep": 1}}, "/r")
    assert out2["alerts"] == {"enabled": False, "webhook_url": "", "keep": 1}


# ── the truth row's identity, its stamps and its measurement label ────────────────────────────────
def test_a_dropped_frames_truth_row_carries_its_frame_index_and_the_stamp_it_destroyed(tmp_path):
    """A loss is scored by joining the sidecar against the stream on `i`, and `original_last_ns` is the
    only record of the stamp the drop removed. A row with either as null scores nothing."""
    plan = A.Plan(["Z"], drop_p=0.99, seed=5)
    truth = A.TruthWriter(str(tmp_path / "t.jsonl"), plan, NOW)
    idx = next(i for i in range(200) if A.drop_decision(5, "Z", i, 0.99))
    assert A.inject(plan, truth, "Z", frame(pmd.ECG, 4_242_424_242), idx, NOW) is None
    truth.close()
    row = json.loads((tmp_path / "t.jsonl").read_text().splitlines()[-1])
    assert row["action"] == "drop"
    assert row["i"] == idx
    assert row["original_last_ns"] == 4_242_424_242
    assert row["injected_last_ns"] is None
    assert row["arrival"] == NOW.isoformat(timespec="microseconds")
    assert set(row) == {"i", "address", "meas", "arrival", "action", "original_last_ns", "injected_last_ns"}


def test_a_measurement_byte_outside_MEAS_NAME_is_recorded_as_the_RAW_NUMBER_never_null(tmp_path):
    """`0x09` is deliberately absent from `MEAS_NAME` (`polar_pmd.py:318`). An unknown mode must reach
    the sidecar as the byte it was, because `null` there is indistinguishable from an absent field
    (§∅) and the operator loses the only evidence of which stream it came from."""
    plan = A.Plan(["Z"], offset_ns=1_000)
    truth = A.TruthWriter(str(tmp_path / "t.jsonl"), plan, NOW)
    A.inject(plan, truth, "Z", frame(0x09, 70), 0, NOW)
    truth.close()
    assert json.loads((tmp_path / "t.jsonl").read_text().splitlines()[-1])["meas"] == 9


def test_a_PPG_frame_is_labelled_ppg_and_not_folded_onto_ecg_by_the_mode_mask(tmp_path):
    """`data[0] & 0x3F` keeps the measurement bits and drops the frame-type bits. ECG is `0x00`, so
    every ECG-only test passes under a mask that zeroes the measurement: PPG (`0x01`) is the frame
    that tells the mask apart."""
    plan = A.Plan(["Z"], offset_ns=1_000)
    truth = A.TruthWriter(str(tmp_path / "t.jsonl"), plan, NOW)
    A.inject(plan, truth, "Z", frame(pmd.PPG, 70), 0, NOW)
    A.inject(plan, truth, "Z", frame(pmd.PPG | 0x80, 71), 1, NOW)  # a high frame-type bit is not the mode
    truth.close()
    rows = [json.loads(ln) for ln in (tmp_path / "t.jsonl").read_text().splitlines()[1:]]
    assert [r["meas"] for r in rows] == ["ppg", "ppg"]


def test_an_empty_notification_is_recorded_with_no_measurement_rather_than_raising(tmp_path):
    """A zero-length BLE notification is legal on the wire. `meas = (data[0] & 0x3F) if data else None`
    is the guard; without it the seam raises `IndexError` inside the daemon's own callback."""
    plan = A.Plan(["Z"], drop_p=0.99, seed=5)
    truth = A.TruthWriter(str(tmp_path / "t.jsonl"), plan, NOW)
    idx = next(i for i in range(200) if A.drop_decision(5, "Z", i, 0.99))
    assert A.inject(plan, truth, "Z", b"", idx, NOW) is None
    truth.close()
    row = json.loads((tmp_path / "t.jsonl").read_text().splitlines()[-1])
    assert row["meas"] is None and row["original_last_ns"] is None


def test_a_frame_of_exactly_ten_bytes_carries_a_stamp_and_IS_offset(tmp_path):
    """Ten bytes is the exact minimum the guard is written for: the measurement byte, the `u64` stamp
    and the frame type. A boundary off by one silently passes a real frame through unperturbed, so the
    injection the night claims never happened."""
    f = frame(pmd.ECG, 1_000, payload=b"")
    assert len(f) == 10
    out = A.perturb_frame(f, offset_ns=25, drop=False)
    assert struct.unpack_from("<Q", out, 1)[0] == 1_025
    assert A.perturb_frame(f[:9], offset_ns=25, drop=False) == f[:9], "nine bytes cannot carry a stamp"
    plan = A.Plan(["Z"], offset_ns=25)
    truth = A.TruthWriter(str(tmp_path / "t.jsonl"), plan, NOW)
    A.inject(plan, truth, "Z", f, 0, NOW)
    truth.close()
    row = json.loads((tmp_path / "t.jsonl").read_text().splitlines()[-1])
    assert row["original_last_ns"] == 1_000 and row["injected_last_ns"] == 1_025


# ── `run`'s own wiring: the argv it hands capture.py, its stamp, and a root that already exists ────
def _fake_daemon(monkeypatch):
    """Installs the fake `bleak`/`capture` pair and returns the dict `capture.main` fills in."""
    import types

    fake_bleak = types.SimpleNamespace(BleakClient=_FakeClient)
    calls = {}

    async def fake_main():
        calls["argv"] = list(sys.argv)
        calls["client"] = fake_bleak.BleakClient
        await _feed(fake_bleak.BleakClient, "AA:BB:CC:DD:EE:01", 50)

    monkeypatch.setitem(sys.modules, "bleak", fake_bleak)
    monkeypatch.setitem(sys.modules, "capture", types.SimpleNamespace(main=fake_main, _now=lambda: NOW))
    return calls


def test_a_run_with_no_instance_passes_NO_instance_option_at_all(tmp_path, monkeypatch):
    """The default invocation — the one the usage line shows. `["--instance", a.instance] if a.instance`
    must drop the pair entirely; a branch taken unconditionally hands `capture.py` the literal string
    `None` as its instance name, which is a different box in every path that reads it."""
    calls = _fake_daemon(monkeypatch)
    root = str(tmp_path / "adversarial")
    assert A.run(["--config", _cfg(tmp_path), "--root", root, "--device", "AA:BB:CC:DD:EE:01", "--drop-p", "0.2"]) == 0
    assert "--instance" not in calls["argv"], calls["argv"]
    assert calls["argv"][0] == "capture.py" and calls["argv"][1] == "--config"
    assert len(calls["argv"]) == 3


def test_the_sidecar_and_the_derived_config_share_one_UTC_stamp_in_the_nights_filename(tmp_path, monkeypatch):
    """An adversarial night is found by that stamp, and the two files are paired by it. A naive-local
    stamp names a different instant from the `started` field inside the sidecar, and a null one names
    none at all."""
    calls = _fake_daemon(monkeypatch)
    root = str(tmp_path / "adversarial")
    before = _dt.datetime.now(_dt.timezone.utc)
    assert A.run(["--config", _cfg(tmp_path), "--root", root, "--device", "AA:BB:CC:DD:EE:01", "--drop-p", "0.2"]) == 0
    files = sorted(os.listdir(root))
    m = re.fullmatch(r"INJECTION-TRUTH-(\d{8}T\d{6}Z)\.jsonl", files[0])
    assert m, files
    assert files[1] == f"adversarial-config-{m.group(1)}.yaml", files
    stamped = _dt.datetime.strptime(m.group(1), "%Y%m%dT%H%M%SZ").replace(tzinfo=_dt.timezone.utc)
    assert _dt.timedelta(seconds=-1) <= stamped - before <= _dt.timedelta(seconds=300), (
        f"{stamped} is not the UTC instant the run started ({before}) — a local clock names another"
    )
    header = json.loads(open(os.path.join(root, files[0])).readline())
    assert header["started"].startswith(stamped.isoformat(timespec="seconds")[:17]), header["started"]
    assert calls["argv"][2] == os.path.join(root, files[1])


def test_a_second_night_into_a_root_that_already_exists_runs(tmp_path, monkeypatch):
    """`exist_ok=True` is what makes the root reusable. Re-running a night is the ordinary case, and
    `FileExistsError` out of `makedirs` loses it with no night and no sidecar."""
    _fake_daemon(monkeypatch)
    root = tmp_path / "adversarial"
    root.mkdir()
    (root / "a-leftover-night.txt").write_text("x")
    argv = ["--config", _cfg(tmp_path), "--root", str(root), "--device", "AA:BB:CC:DD:EE:01", "--drop-p", "0.2"]
    assert A.run(argv) == 0
    _fake_daemon(monkeypatch)  # a second night is a second process, so its client class is not wrapped twice
    assert A.run(argv) == 0
    truths = [f for f in os.listdir(root) if f.startswith("INJECTION-TRUTH-")]
    assert len(truths) >= 1 and (root / "a-leftover-night.txt").exists()


def test_the_root_and_seed_defaults_are_the_shipped_ones_and_a_device_is_required(tmp_path):
    """Every test above passes each option explicitly, so the defaults are unobserved. Without
    `default=DEFAULT_ROOT` a run with no `--root` reaches `realpath(None)`; without `default=1` the
    loss sequence of an unseeded night is not the one the usage line documents."""
    plan, root, _c, a = A.build(["--config", _cfg(tmp_path), "--device", "AA:BB:CC:DD:EE:01", "--drop-p", "0.2"])
    assert root == A.DEFAULT_ROOT == "/srv/tepna-adversarial"
    assert plan.seed == 1 and plan.offset_ns == 0 and a.instance is None and a.dry_run is False
    assert A.DEFAULT_ROOT != "/srv/tepna", "the adversarial root is a SIBLING of production, never a child"
    with pytest.raises(SystemExit) as e:
        A.build(["--config", _cfg(tmp_path), "--drop-p", "0.2"])
    assert e.value.code == 2, "argparse refuses a run with no --device; it is not a Plan error"


def test_the_loss_sequence_is_a_pinned_function_of_the_UPPER_cased_address(tmp_path):
    """The sidecar records `address.upper()`, and a scorer re-derives the drops from seed, address and
    index months later. The hash input's case-folding direction is therefore part of the artifact: a
    change of it reproduces nothing an older night recorded."""
    import hashlib

    for addr in ("AA:BB:CC:DD:EE:01", "aa:bb:cc:dd:ee:01"):
        got = [i for i in range(24) if A.drop_decision(7, addr, i, 0.5)]
        want = [
            i
            for i in range(24)
            if int.from_bytes(hashlib.sha256(f"7:AA:BB:CC:DD:EE:01:{i}".encode()).digest()[:8], "big") / 2**64 < 0.5
        ]
        assert got == want, addr


# ── one frame index for each address, over all its links ───────────────────────────────────────────
def test_a_second_link_goes_on_with_the_frame_index_of_the_first(tmp_path):
    """The daemon makes a new client for each link. With the index in the client, two links gave two truth
    rows for one key and lost the same frame numbers; one link of the same length gave neither."""
    plan = A.Plan(["AA:BB:CC:DD:EE:01", "AA:BB:CC:DD:EE:02"], drop_p=0.3, seed=11)
    truth = A.TruthWriter(str(tmp_path / "t.jsonl"), plan, NOW)
    Client = A.make_client_class(_FakeClient, plan, truth, lambda: NOW)
    asyncio.run(_feed(Client, "AA:BB:CC:DD:EE:01", 100))
    asyncio.run(_feed(Client, "aa:bb:cc:dd:ee:01", 100))  # the same address in the other letter case
    asyncio.run(_feed(Client, "AA:BB:CC:DD:EE:02", 40))
    truth.close()
    rows = [json.loads(x) for x in (tmp_path / "t.jsonl").read_text().splitlines()[1:]]
    for address, n in (("AA:BB:CC:DD:EE:01", 200), ("AA:BB:CC:DD:EE:02", 40)):
        assert [r["i"] for r in rows if r["address"] == address] == [
            i for i in range(n) if A.drop_decision(11, address, i, 0.3)
        ], address


# ── the derived config holds no production place ───────────────────────────────────────────────────
def test_no_path_of_the_daemon_leads_out_of_the_adversarial_root():
    prod = {
        "root": "/srv/tepna",
        "alerts": {"enabled": True, "webhook_url": "https://x.invalid", "board_webhook_url": "https://y.invalid"},
        "cpap": {
            "enabled": True,
            "dest_subdir": "captures/cpap",
            "ble_stream": {"enabled": True, "edf_dir": "/srv/tepna/edf", "raw_record_dir": "~/raw"},
            "spool_pull": {"enabled": True, "root": "/srv/tepna/spool"},
            "wifi": {"ssid": "card"},
        },
        "qc": {"stitch_dir": "/mnt/derived/stitched", "keep": 3},
        "archive": {"enabled": True, "dest": "/mnt/nas/tepna"},
        "seal": {"enabled": True, "outbox": "/srv/tepna/outbox", "key_dir": "/srv/tepna/keys"},
        "pmd_probe": {"path": "/srv/tepna/probe.jsonl"},
        "heap": {"request_path": "captures/../../tepna/heap"},
        "radio_clock": {"port": "/dev/ttyUSB0"},
        "web": {"port": 8080},
        "extra": [{"path": "/srv/tepna-adversarial-2/x"}, "/srv/tepna-adversarial/ok", "a..b", "/mnt/nas/x", ["~/y"]],
    }
    dropped = []
    out = A.derive_config(prod, "/srv/tepna-adversarial", dropped)
    assert out == {
        "root": "/srv/tepna-adversarial",
        "alerts": {"enabled": False, "webhook_url": "", "board_webhook_url": ""},
        "cpap": {
            "enabled": False,
            "dest_subdir": "captures/cpap",
            "ble_stream": {"enabled": False},
            "spool_pull": {"enabled": False},
            "wifi": {"ssid": "card"},
        },
        "qc": {"keep": 3},
        "archive": {"enabled": False},
        "seal": {"enabled": False},
        "pmd_probe": {},
        "heap": {},
        "radio_clock": {"port": "/dev/ttyUSB0"},  # an input device, not a place a night writes to
        "web": {"port": 8080},
        "extra": [{}, "/srv/tepna-adversarial/ok", "a..b", []],
    }
    assert dropped == [
        "cpap.ble_stream.edf_dir",
        "cpap.ble_stream.raw_record_dir",
        "cpap.spool_pull.root",
        "qc.stitch_dir",
        "archive.dest",
        "seal.outbox",
        "seal.key_dir",
        "pmd_probe.path",
        "heap.request_path",
        "extra[0].path",
        "extra[3]",
        "extra[4][0]",
    ]
    assert prod["seal"]["enabled"] is True and prod["qc"]["stitch_dir"], "the config of the daemon does not change"


def test_a_dry_run_names_each_path_it_does_not_use(tmp_path, capsys):
    p = tmp_path / "c.yaml"
    p.write_text("root: /srv/tepna\ndevices:\n  - address: AA:BB:CC:DD:EE:01\nqc:\n  stitch_dir: /mnt/stitched\n")
    argv = ["--config", str(p), "--root", str(tmp_path / "adversarial"), "--device", "AA:BB:CC:DD:EE:01"]
    A.build([*argv, "--drop-p", "0.1"])
    assert "not used: qc.stitch_dir\n" in capsys.readouterr().err
    p.write_text("devices:\n  - address: AA:BB:CC:DD:EE:01\nqc:\n  keep: 3\n")
    A.build([*argv, "--drop-p", "0.1"])
    assert capsys.readouterr().err == ""


# ── a night with nothing injected is not a success ─────────────────────────────────────────────────
def test_an_address_that_no_device_has_stops_before_the_night(tmp_path):
    argv = ["--config", _cfg(tmp_path), "--root", str(tmp_path / "adversarial"), "--drop-p", "0.2"]
    with pytest.raises(SystemExit) as e:
        A.build([*argv, "--device", "AA:BB:CC:DD:EE:01", "--device", "AA:BB:CC:DD:EE:02"])
    assert str(e.value.code).endswith("no device has the address AA:BB:CC:DD:EE:02")
    assert A.unknown_devices({"devices": None}, A.Plan(["x"])) == ["X"]
    assert A.unknown_devices({"devices": ["x", {"name": "no address"}, {"address": "x"}]}, A.Plan(["X"])) == []
    for no_address in ({"name": "ring"}, {"address": None}, {"address": ""}):
        assert A.unknown_devices({"devices": [no_address]}, A.Plan(["none"])) == ["NONE"]


def test_a_night_with_no_truth_row_ends_with_its_own_exit_code(tmp_path, monkeypatch, capsys):
    _fake_daemon(monkeypatch)
    monkeypatch.setattr(sys.modules["capture"], "main", lambda: asyncio.sleep(0))  # no frame arrives
    argv = ["--config", _cfg(tmp_path), "--root", str(tmp_path / "adversarial"), "--device", "AA:BB:CC:DD:EE:01"]
    assert A.run([*argv, "--drop-p", "0.2"]) == A.EXIT_NOTHING_INJECTED == 4
    got = capsys.readouterr()
    assert "injected frames recorded: 0" in got.out and "NOTHING INJECTED" in got.err


def test_no_probe_of_the_environment_reaches_the_daemon(tmp_path, monkeypatch):
    """The frame probe of the strap and the probe of the ring also turn on from the environment, and each
    writes to its own file. A path in the config that is relative goes to the working directory."""
    _fake_daemon(monkeypatch)
    monkeypatch.setenv("PMD_FRAME_PROBE", "/srv/tepna/probe.jsonl")
    monkeypatch.setenv("OXYII_PPG_PROBE", "1")
    # a real import of a stand-in that reads the environment AS IT LOADS, because the daemon does
    monkeypatch.setitem(sys.modules, "_night_stand_in", sys.modules["capture"])
    monkeypatch.delitem(sys.modules, "capture")
    (tmp_path / "mods").mkdir()
    (tmp_path / "mods" / "capture.py").write_text(
        "import os\nfrom _night_stand_in import *\nfrom _night_stand_in import _now\n"
        'SEEN = {k: os.environ.get(k) for k in ("PMD_FRAME_PROBE", "OXYII_PPG_PROBE")}\n'
    )
    monkeypatch.syspath_prepend(str(tmp_path / "mods"))
    argv = ["--config", _cfg(tmp_path), "--root", str(tmp_path / "adversarial"), "--device", "AA:BB:CC:DD:EE:01"]
    assert A.run([*argv, "--drop-p", "0.2"]) == 0
    assert sys.modules["capture"].SEEN == {"PMD_FRAME_PROBE": None, "OXYII_PPG_PROBE": None}
    for block, want in (({"path": "probe.jsonl", "max_frames": 5}, {"max_frames": 5}), (None, {})):
        assert A.derive_config({"pmd_probe": block}, "/r")["pmd_probe"] == want


# ── the command line, the written config and the printed lines ─────────────────────────────────────
_ARGS = ["--device", "AA:BB:CC:DD:EE:01", "--drop-p", "0.2"]


def _calls(monkeypatch, module, name, real):
    """Put a recorder in front of one builtin of `module`, and return the list of its calls."""
    seen = []

    def spy(*a, **kw):
        seen.append((a, kw))
        return real(*a, **kw)

    monkeypatch.setattr(module, name, spy, raising=False)
    return seen


def test_the_help_states_the_purpose_and_each_option(capsys, monkeypatch):
    monkeypatch.setenv("COLUMNS", "400")  # argparse folds a long line inside a word at a hyphen
    with pytest.raises(SystemExit) as stop:
        A.build(["--help"])
    assert stop.value.code == 0
    text = " ".join(capsys.readouterr().out.split())
    for said in (
        "KNOWN-CLOCK injector: a capture run with a known perturbation, into a separate root",
        "the daemon's config; its root is what this refuses",
        f"adversarial output root (default {A.DEFAULT_ROOT}); must not overlap production",
        "BLE address to perturb (repeatable; address only)",
        "target 1: constant device-clock offset, ms (may be negative)",
        "target 4: per-frame loss probability in [0, 1)",
        "target 4: the loss sequence's seed",
        "passed to capture.py --instance",
        "refuse or print the plan and derived config; run nothing",
    ):
        assert said in text, said


def test_the_config_defaults_to_the_one_beside_the_command_and_is_read_as_utf8(tmp_path, monkeypatch):
    _cfg(tmp_path)
    monkeypatch.chdir(tmp_path)
    opened = _calls(monkeypatch, A, "open", open)
    plan, _root, _cfg_out, a = A.build([*_ARGS, "--root", str(tmp_path / "adversarial")])
    assert opened == [(("config.yaml",), {"encoding": "utf-8"})]
    assert plan.seed == 1 and a.instance is None


def test_a_seed_that_is_not_a_whole_number_is_refused_by_the_command_line(tmp_path, capsys):
    with pytest.raises(SystemExit) as stop:
        A.build([*_ARGS, "--config", _cfg(tmp_path), "--seed", "x"])
    assert stop.value.code == 2
    assert "argument --seed: invalid int value" in capsys.readouterr().err


def test_a_dry_run_prints_the_plan_with_one_space_of_indent(tmp_path, capsys):
    root = str(tmp_path / "adversarial")
    argv = [*_ARGS, "--config", _cfg(tmp_path), "--root", root]
    plan, _root, cfg, _a = A.build(argv)
    assert A.run([*argv, "--dry-run"]) == 0
    assert capsys.readouterr().out == json.dumps({"root": root, "plan": plan.as_dict(), "config": cfg}, indent=1) + "\n"


@pytest.mark.parametrize("fed", [50, 0])
def test_a_run_names_its_files_in_utc_and_prints_each_line_at_once(tmp_path, monkeypatch, fed):
    """The box runs in a local zone, so a stamp that ends in `Z` must not be its wall time. Each line is
    flushed, because the night behind it lasts for hours and can be killed."""
    import time
    import types

    import yaml

    fake_bleak = types.SimpleNamespace(BleakClient=_FakeClient)

    async def fake_main():
        await _feed(fake_bleak.BleakClient, "AA:BB:CC:DD:EE:01", fed)

    monkeypatch.setitem(sys.modules, "bleak", fake_bleak)
    monkeypatch.setitem(sys.modules, "capture", types.SimpleNamespace(main=fake_main, _now=lambda: NOW))
    monkeypatch.setenv("TZ", "Asia/Tokyo")
    time.tzset()
    try:
        printed = _calls(monkeypatch, A, "print", lambda *a, **kw: None)
        opened = _calls(monkeypatch, A, "open", open)
        dumped = _calls(monkeypatch, yaml, "safe_dump", yaml.safe_dump)
        root = str(tmp_path / "adversarial")
        before = _dt.datetime.now(_dt.timezone.utc).replace(microsecond=0)
        code = A.run([*_ARGS, "--config", _cfg(tmp_path), "--root", root])
        after = _dt.datetime.now(_dt.timezone.utc)
    finally:
        monkeypatch.delenv("TZ")
        time.tzset()
    truth, cfg = (os.path.join(root, f) for f in sorted(os.listdir(root)))
    stamp = re.search(r"-(\d{8}T\d{6}Z)\.yaml$", cfg)[1]
    at = _dt.datetime.strptime(stamp, "%Y%m%dT%H%M%SZ").replace(tzinfo=_dt.timezone.utc)
    assert before <= at <= after
    assert ((cfg, "w"), {"encoding": "utf-8"}) in opened
    assert [kw for _a, kw in dumped] == [{"sort_keys": False}]
    keys = [ln.split(":")[0] for ln in open(cfg).read().splitlines() if ln[:1].isalpha()]
    assert keys == ["root", "devices", "alerts", "cpap"], "the order of the daemon's own config"
    rows = len(open(truth).read().splitlines()) - 1
    plan = json.dumps(A.Plan(["AA:BB:CC:DD:EE:01"], drop_p=0.2, seed=1).as_dict())
    want = [
        ((f"adversarial capture → {root}\n  plan  {plan}\n  truth {truth}",), {"flush": True}),
        ((f"  injected frames recorded: {rows}",), {"flush": True}),
    ]
    if not fed:
        nothing = "  NOTHING INJECTED: no frame of a planned device changed"
        want.append(((nothing,), {"file": sys.stderr, "flush": True}))
    assert printed == want
    assert code == (0 if fed else A.EXIT_NOTHING_INJECTED)


@pytest.mark.parametrize("root", ["/x", "/x/", "/dataX/"])
def test_a_path_below_the_root_stays_however_the_root_ends(root):
    assert not A._leads_outside(root.rstrip("/") + "/night", root)
    assert A._leads_outside(root.rstrip("/") + "beside/night", root)


@pytest.mark.parametrize(
    ("path", "outside"),
    [
        ("/dev/ttyUSB0", False),
        ("/dev/serial/by-id/x", False),
        ("/dev/shmx", False),
        ("/dev/shm", True),
        ("/dev/shm/n", True),
    ],
)
def test_a_device_node_stays_and_the_file_system_in_memory_does_not(path, outside):
    assert A._leads_outside(path, "/srv/r") is outside
    assert not A._leads_outside("/dev/shm/r/night", "/dev/shm/r"), "a root in memory is still the root"


def test_each_enabled_goes_off_at_each_depth_and_no_block_gets_a_new_one():
    copy = {"hour": 4, "inner": {"enabled": True}, "each": [{"enabled": True, "n": 1}, "x"]}
    out = A.derive_config({"archive": {"copy": copy}, "cpap": {"copy": copy}, "seal": None}, "/r")
    off = {"hour": 4, "inner": {"enabled": False}, "each": [{"enabled": False, "n": 1}, "x"]}
    assert out["archive"] == out["cpap"] == {"copy": off, "enabled": False}
    assert out["seal"] == {"enabled": False}


def test_a_block_that_is_switched_off_keeps_its_other_keys():
    cfg = {
        "archive": {"enabled": True, "days": 3, "copy": {"enabled": True, "hour": 4}},
        "seal": {"enabled": True, "every": 5},
        "stitch": {"out": "/srv/elsewhere"},
    }
    out = A.derive_config(cfg, "/r")
    assert out["archive"] == {"enabled": False, "days": 3, "copy": {"enabled": False, "hour": 4}}
    assert out["seal"] == {"enabled": False, "every": 5}
    assert out["stitch"] == {}, "an outside path goes out also when the caller asks for no list"


def test_the_daemon_gets_the_sender_of_each_frame(tmp_path):
    plan = A.Plan(["AA:BB:CC:DD:EE:01"], offset_ns=500)
    truth = A.TruthWriter(str(tmp_path / "t.jsonl"), plan, NOW)
    client = A.make_client_class(_FakeClient, plan, truth, lambda: NOW)("AA:BB:CC:DD:EE:01")
    senders = []
    asyncio.run(client.start_notify(pmd.PMD_DATA, lambda sender, _data: senders.append(sender)))
    client.notifies[pmd.PMD_DATA](7, bytearray(frame(pmd.ECG, 100)))
    truth.close()
    assert senders == [7]
