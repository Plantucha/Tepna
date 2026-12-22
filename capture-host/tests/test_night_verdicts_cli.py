# tepna-capture — tests/test_night_verdicts_cli.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""`night_verdicts.py` — the corpus-free emission the adoption gate runs, and the re-emit for a night
written before the verdicts existed. Every object it writes is validated by both halves of the contract."""

import json
import os

import night_verdicts
import verdict
from tests.test_verdict import js_validate


def _both(d):
    qc = json.load(open(os.path.join(d, "QC-VERDICT.json")))
    bc = json.load(open(os.path.join(d, "BACKCHECK-VERDICT.json")))
    for o in (qc, bc):
        verdict.validate(o)
        v = js_validate(o)
        assert v["ok"], v["errors"]
        assert o["scope"] == "internal"  # REQUIRED on read by the adoption gate — written, never defaulted
    return qc, bc


def test_sample_writes_two_well_formed_objects_without_a_corpus(tmp_path, capsys):
    out = tmp_path / "sample"
    assert night_verdicts.main(["--sample", str(out)]) == 0
    qc, bc = _both(str(out))
    assert (
        qc["gate"] == "night-qc"
        and qc["status"] == "PASS"
        and qc["population"] == {"checked": 2, "eligible": 3, "excluded": 1}
    )
    assert bc["gate"] == "night-backcheck" and bc["status"] == "PASS" and bc["population"]["checked"] == 1
    printed = capsys.readouterr().out.strip().split("\n")
    assert printed == [str(out / "QC-VERDICT.json"), str(out / "BACKCHECK-VERDICT.json")]
    (out / "Wellue_O2Ring-S_S8AW_sample_PPG.txt").write_text("x")
    assert night_verdicts.main(["--sample", str(out)]) == 0, "a second run over the same folder is legal"
    assert (out / "Wellue_O2Ring-S_S8AW_sample_PPG.txt").read_text() == "x", "and it keeps the file that stands there"


def test_a_real_night_is_re_emitted_from_its_summary_and_a_missing_summary_exits_2(tmp_path, capsys):
    root = tmp_path / "captures"
    d = root / "2026-09-08"
    d.mkdir(parents=True)
    (d / "Wellue_O2Ring-S_S8AW2100_20260908034935_PPG.txt").write_text("x\n")
    summary = {
        "devices": [{"name": "Ring", "streams": {"ppg": 900}, "coverage": {"ppg": 0.97}}],
        "missing": [],
        "degraded": [],
        "gaps_in_night": [],
        "span_sec": 20000,
        "class_b": [{"file": "Wellue_O2Ring-S_S8AW2100_20260908034935_PPG.txt", "clips": {"ppg": 25}, "held": None}],
    }
    (d / "QC-SUMMARY.json").write_text(json.dumps(summary))
    assert night_verdicts.main([str(root), "2026-09-08"]) == 0
    # The re-emit branch PRINTS the two paths it wrote, and nothing read them: `print(p)` mutated to
    # `print(None)` survived (Shrike, 2026-12-01). The --sample branch asserts its pair; this one does too.
    assert capsys.readouterr().out.strip().split("\n") == [
        str(d / "QC-VERDICT.json"),
        str(d / "BACKCHECK-VERDICT.json"),
    ]
    qc, bc = _both(str(d))
    assert qc["status"] == "PASS" and qc["population"] == {"checked": 1, "eligible": 1, "excluded": 0}
    # The 09-08 night, as an object: the old summary counts its clipped regions and cannot size them.
    assert bc["status"] == "UNKNOWN" and bc["result"]["clip_regions"] == 25
    assert night_verdicts.main([str(root), "2026-09-09"]) == 2
    assert "no readable QC-SUMMARY.json" in capsys.readouterr().err
    assert night_verdicts.main(["--sample"]) == 2
    # The usage line is the only thing a wrong invocation gets back, and it was free text on an
    # unasserted stream: four mutations of it and one of `file=sys.stderr` survived.
    assert (
        capsys.readouterr().err.strip()
        == "usage: night_verdicts.py <captures_root> <night> | --sample <out_dir> | --sample-json <gate>"
        " | --contributions-sample"
    )
    # The summary opens as bytes, so JSON's own encoding rule applies: a byte-order mark is legal there.
    (d / "QC-SUMMARY.json").write_text(json.dumps(summary), encoding="utf-8-sig")
    assert night_verdicts.main([str(root), "2026-09-08"]) == 0
    capsys.readouterr()
    (d / "QC-SUMMARY.json").write_text("[1, 2]")
    assert night_verdicts.main([str(root), "2026-09-08"]) == 2 and "not an object" in capsys.readouterr().err


def test_sample_json_prints_one_validated_object_per_gate_and_refuses_an_unknown_gate(capsys):
    for gate in ("night-qc", "night-backcheck"):
        assert night_verdicts.main(["--sample-json", gate]) == 0
        o = json.loads(capsys.readouterr().out)
        verdict.validate(o)
        assert js_validate(o)["ok"] and o["gate"] == gate and o["status"] == "PASS"
    assert night_verdicts.main(["--sample-json", "night-sniffer"]) == 2
    assert "unknown gate" in capsys.readouterr().err


def test_sample_json_night_seal_seals_a_synthetic_night_or_says_it_could_not(capsys, monkeypatch):
    assert night_verdicts.main(["--sample-json", "night-seal"]) == 0
    o = json.loads(capsys.readouterr().out)
    verdict.validate(o)
    assert js_validate(o)["ok"] and o["gate"] == "night-seal" and o["status"] == "PASS"  # cryptography is here
    assert o["result"]["revision"] == 1 and o["population"] == {"checked": 1, "eligible": 1, "excluded": 0}
    # WHICH night, in WHICH box, over WHICH bytes. Shrike's MUT sweep (2026-12-01) mutated `night` to
    # None, `box_id` and the outbox path, and every assertion above stayed green: a seal of a null night
    # read PASS. The seal's own filename carries both, and `files`/`bytes` carry what was written.
    assert o["evidence"][-1].endswith(os.path.join("outbox", "sample-2026-01-01.tepna")), o["evidence"]
    assert o["result"]["files"] == 1 and o["result"]["bytes"] == 8  # the one 8-byte sample file
    # where sealbox cannot import (the JS lane's system python), the emission is NOT_RUN naming it
    import builtins

    real = builtins.__import__

    def no_sealbox(name, *a, **k):
        if name == "sealbox":
            raise ImportError("No module named cryptography")
        return real(name, *a, **k)

    monkeypatch.setattr(builtins, "__import__", no_sealbox)
    o = night_verdicts.seal_sample()
    monkeypatch.setattr(builtins, "__import__", real)
    verdict.validate(o)
    assert o["status"] == "NOT_RUN" and "cryptography" in o["reason"] and js_validate(o)["ok"]
    # The adoption gate SELECTS by `gate`, so the one arm whose job is to say "I could not run" must say
    # it under the name that gate matches. Two renames of it survived the sweep, and so did the
    # criterion the object certifies and its own provenance strings.
    assert o["gate"] == "night-seal" and o["producedBy"]["tool"] == "capture-host/night_verdicts.py"
    assert o["criterion"] == {
        "name": "seal_verifies_after_write",
        "threshold": 0,
        "unit": "refusals",
        "direction": "eq",
    }
    assert o["evidence"] == ["capture-host/sealbox.py"]


def test_sample_json_night_loss_FAILS_the_owner_s_bar_with_the_number(capsys):
    """CASCADE of the owner's 1 % bar (2026-09-29), the fifth and the one in another file — which is why
    the gate is the arbiter and not the module's own suite: `loss_audit.sample_object()`'s numbers (2.0 min
    lost of a 10.0 min worn span = 20 %) are a FAIL against the bar, and this CLI surfaces the same object.

    The numbers are deliberately NOT retuned to keep the sample green: what the adoption gate needs from
    this object is a valid shape under both validators, and a FAIL demonstrates a real reason string where
    UNKNOWN demonstrated a placeholder. `daemon_caused_min` stays asserted because it is the durable
    channel for the cause — it survived the reason text it used to be appended to."""
    assert night_verdicts.main(["--sample-json", "night-loss"]) == 0
    o = json.loads(capsys.readouterr().out)
    verdict.validate(o)
    assert js_validate(o)["ok"] and o["gate"] == "night-loss" and o["status"] == "FAIL"
    assert o["result"]["daemon_caused_min"] == 2.0
    assert o["result"]["worn_but_not_recorded_fraction"] == 0.2
    assert "20.0% of the worn span unrecorded (bar 1.0%)" in o["reason"], o["reason"]


def test_sample_json_solid_night_passes_four_terms_and_names_the_one_it_waits_for(capsys):
    """The adoption gate's corpus-free object: a clean synthetic H10 night through the REAL suppliers."""
    assert night_verdicts.main(["--sample-json", "solid-night"]) == 0
    text = capsys.readouterr().out
    o = json.loads(text)
    assert text == json.dumps(o, indent=1) + "\n"
    verdict.validate(o)
    assert js_validate(o)["ok"] and o["gate"] == "solid-night" and o["status"] == "PASS"
    # A5 IS BUILT, and this is what changed: the sample's axis is a realistic (jittered) device column
    # with the record set present and empty, the tripwire finds no candidate, and the term PASSES. Until
    # it ran this object was UNKNOWN by construction, which is precisely what made it a poor sample — the
    # adoption gate's corpus-free night could not show a clean night reading clean.
    assert o["reason"] is None
    assert o["result"]["failing"] == 0 and o["result"]["unknown"] == 0
    assert o["result"]["devices"]["Polar H10 SAMPLE"] == {
        "status": "PASS",
        "reasons": [],
        # one device: co-wear is undefined, so the scored interval is the worn interval unchanged
        "cowear": "single device",
        "pre_cowear": None,
        # and nothing was excluded from the band: a clean night states that too, rather than omitting it
        "restart_gaps": None,
    }


def test_the_contributions_sample_prints_the_loss_verdict_alone(capsys):
    assert night_verdicts.main(["--contributions-sample"]) == 0
    text = capsys.readouterr().out
    o = json.loads(text)
    assert text == json.dumps(o, indent=1) + "\n"
    assert o["gate"] == "night-loss" and o["contributions"]["dominant"] == "Strap · link:disconnected"
