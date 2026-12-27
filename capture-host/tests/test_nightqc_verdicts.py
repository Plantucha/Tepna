# tepna-capture — tests/test_nightqc_verdicts.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""The two box-side nightly verdicts (VERDICT-CONTRACT §3b, wave 1): `night-qc` from summarize's own
`ok`, and `night-backcheck` from the class-B blocks — each ONE `tepna.verdict/1` object beside
QC-SUMMARY.json. Every test reads the OBJECT, never the prose; the criterion is the module constant
written before these tests, and a crash is UNKNOWN naming the exception, never a traceback."""

import json
import os
from typing import Any

import nightqc
import verdict

DEV = [
    {"name": "H10", "device_id": "02849638", "streams": ["ecg", "acc"]},
    {"name": "Spare", "device_id": "ZZZZ", "streams": ["hr"], "optional": True},
]


def _summary(**kw):
    base = {
        # `span_basis` is what production publishes per stream, and the verdict now reads it. A fixture
        # that omits it makes an unlabelled-coverage claim rather than a device-basis one.
        "devices": [
            {"name": "H10", "coverage": {"ecg": 0.98, "acc": 0.97}, "span_basis": {"ecg": "device", "acc": "device"}}
        ],
        "missing": [],
        "degraded": [],
        "gaps_in_night": [],
        # The bound production publishes beside that list (`_SESSION_GAP_SEC`). A fixture that omits it
        # would let the verdict report a count with no question attached to it.
        "gaps_bound_s": 3600.0,
        "span_sec": 7200,
    }
    base.update(kw)
    return base


def test_the_criterion_is_pre_stated_as_a_constant_not_computed_from_the_night():
    assert nightqc._QC_CRITERION == {
        "name": "stream_coverage",
        "threshold": nightqc._DEGRADED_BELOW,
        "unit": "fraction",
        "direction": "gte",
    }
    assert nightqc._BACKCHECK_CRITERION == {
        "name": "largest_share_of_one_file_clipped_or_held",
        "threshold": nightqc.CLIPPED_SHARE_MAX,
        "unit": "share of records",
        "direction": "lte",
    }


def test_night_qc_pass_names_the_population_split_by_optional():
    o = nightqc.qc_verdict(_summary(), DEV, night_dir="/n/2026-09-19")
    verdict.validate(o)
    assert o["gate"] == "night-qc" and o["status"] == "PASS" and o["reason"] is None
    assert o["population"] == {"checked": 2, "eligible": 3, "excluded": 1}  # the Spare's hr is declared, not judged
    assert o["result"]["coverage"] == {"H10:ecg": 0.98, "H10:acc": 0.97}
    assert o["result"]["span_sec"] == 7200  # mutant 71: summary.get(None)
    assert o["result"]["absent_witnessed_by"] == []  # mutant 136: nothing absent ⇒ no witnesses named
    assert "/n/2026-09-19/QC-SUMMARY.json" in o["evidence"]


def test_night_qc_fail_names_what_missed_and_by_how_much():
    o = nightqc.qc_verdict(_summary(missing=["H10:acc", "H10:hr"], degraded=["H10:ecg 31%", "H10:rr 40%"]), DEV)
    assert o["status"] == "FAIL"
    assert "missing: H10:acc, H10:hr" in o["reason"]
    assert "degraded (< 50 %): H10:ecg 31%, H10:rr 40%" in o["reason"]
    # No night folder was named, so the evidence is the bare name of the summary.
    assert o["evidence"] == [nightqc._TOOL, nightqc._SUMMARY_NAME]


def test_night_qc_shortfall_is_a_headline_met_with_a_session_excluded_inside_the_night():
    o = nightqc.qc_verdict(
        _summary(
            gaps_in_night=["23:10->01:40 150min gap; 1 later session(s), 9 rows, excluded from coverage [in-night]"]
        ),
        DEV,
    )
    assert o["status"] == "SHORTFALL" and "excluded from the judgement" in o["reason"]
    assert o["result"]["gaps_in_night"]
    # THE BOUND BESIDE THE COUNT: which gap question this verdict answered, in the verdict itself.
    assert "a session splits at a gap over 3600 s, or at a recorded daemon start" in o["reason"]
    assert o["result"]["gaps_bound_s"] == 3600.0


def test_night_qc_underpowered_under_the_minimum_span_is_unknown_not_low():
    for span in (None, 120):
        o = nightqc.qc_verdict(_summary(span_sec=span, devices=[{"name": "H10", "coverage": {}}]), DEV)
        assert o["status"] == "UNDERPOWERED", span
        assert "300 s minimum" in o["reason"] and "unknown, not low" in o["reason"]
        assert o["result"] is not None and o["result"]["span_sec"] == span  # mutant 325: result=None
        # mutants 339-343: the span is named when there is one, and "unknown" when there is not
        assert o["reason"].startswith("span unknown s" if span is None else f"span {span} s"), o["reason"]


def test_night_qc_with_no_device_configured_is_not_run_not_pass():
    o = nightqc.qc_verdict(_summary(), [])
    assert o["status"] == "NOT_RUN" and o["result"] is None and o["population"]["checked"] == 0


def test_night_qc_missing_outranks_the_span_gate():
    """A stream that is absent is absent whatever the span; UNDERPOWERED is for coverage, not presence."""
    o = nightqc.qc_verdict(_summary(missing=["H10:ecg"], span_sec=None), DEV)
    assert o["status"] == "FAIL"


def test_a_crash_inside_night_qc_is_UNKNOWN_naming_the_exception():
    o = nightqc.qc_verdict({"devices": "not-a-list"}, DEV)  # .items() on a str inside the builder
    verdict.validate(o)
    assert o["status"] == "UNKNOWN" and "the gate raised" in o["reason"]
    assert "AttributeError" in o["reason"], o["reason"]  # mutant 397: exc=None loses WHICH exception


# ── back-check ──────────────────────────────────────────────────────────────────────────────────────


def _night(tmp_path, names):
    d = tmp_path / "2026-09-19"
    d.mkdir()
    for n in names:
        (d / n).write_text("x\n")
    return str(d)


def test_backcheck_counts_the_files_the_SUMMARY_names_and_not_the_folder(tmp_path):
    """The reports of a night stand in the evening's folder, and the summary can name files of the next."""
    d = _night(tmp_path, ["Wellue_O2Ring-S_S8AW_20260919_PPG.txt"])
    block = {"file": "Wellue_O2Ring-S_S8AW_20260920_PPG.txt", "clips": {"ppg": 0}, "held": None}
    other = "Polar_H10_0284_20260920_ECG.txt"
    o = nightqc.backcheck_verdict(d, {"class_b": [block], "class_b_files": [block["file"], other]})
    verdict.validate(o)
    assert o["status"] == "PASS" and o["population"] == {"checked": 1, "eligible": 2, "excluded": 1}
    # No class-B file in the judged night is NOT_RUN, whatever the folder holds.
    assert nightqc.backcheck_verdict(d, {"class_b": [], "class_b_files": []})["status"] == "NOT_RUN"
    # A summary from before the field falls back to the folder, and a block from elsewhere does not count.
    assert nightqc.backcheck_verdict(d, {"class_b": [block]})["status"] == "UNKNOWN"


def test_backcheck_names_its_evidence_and_counts_only_whole_positive_clip_regions(tmp_path):
    """A clip count that is no whole positive number adds nothing, and it does not end the verdict."""
    d = _night(tmp_path, [])
    names = [f"Polar_H10_0284_2026092{i}_ECG.txt" for i in range(4)]
    odd = {"file": names[0], "clips": {"a": -3, "b": True, "c": 2.5, "d": 0}, "held": None}
    absent = {"file": names[1], "clips": None, "held": None}
    o = nightqc.backcheck_verdict(d, {"class_b": [odd, absent], "class_b_files": names})
    verdict.validate(o)
    assert o["status"] == "PASS" and o["result"]["clip_regions"] == 0, o
    assert o["evidence"] == ["capture-host/nightqc.py", os.path.join(d, nightqc._SUMMARY_NAME)]
    # Two held streams and one clipped file without a hold: each one is counted and named on its own.
    clipped = {"file": names[1], "clips": {"a": 2, "b": 1}, "held": None}
    held = [{"file": n, "clips": {"a": 0}, "held": {"value": 7}} for n in names[2:]]
    o = nightqc.backcheck_verdict(d, {"class_b": [odd, clipped, *held], "class_b_files": names})
    verdict.validate(o)
    assert o["status"] == "FAIL" and o["result"]["clip_regions"] == 3 and o["result"]["held_streams"] == 2
    assert o["reason"] == (f"2 of 4 file(s) held, constant, or clipped over 1%: {names[2]}: held; {names[3]}: held")
    # UNKNOWN keeps what the foreign blocks held, so a reader can see that the sets do not meet.
    o = nightqc.backcheck_verdict(d, {"class_b": [clipped], "class_b_files": names[2:]})
    assert o["status"] == "UNKNOWN" and o["result"]["clip_regions"] == 3, o


def test_backcheck_pass_over_every_class_b_file(tmp_path):
    d = _night(
        tmp_path,
        ["Wellue_O2Ring-S_S8AW_20260919_PPG.txt", "Polar_H10_0284_20260919_ECG.txt", "Polar_H10_0284_20260919_ACC.txt"],
    )
    summ = {
        "class_b": [
            {"file": "Wellue_O2Ring-S_S8AW_20260919_PPG.txt", "clips": {"ppg": 0}, "held": None},
            {"file": "Polar_H10_0284_20260919_ECG.txt", "clips": {"ecg": 0}, "held": None},
        ]
    }
    o = nightqc.backcheck_verdict(d, summ)
    verdict.validate(o)
    assert o["status"] == "PASS" and o["population"] == {"checked": 2, "eligible": 2, "excluded": 0}
    assert o["result"] == {
        "clip_regions": 0,
        "held_streams": 0,
        "constant_channels": 0,
        "files": {
            "Wellue_O2Ring-S_S8AW_20260919_PPG.txt": {
                "clip_regions": 0,
                "held": False,
                "clipped_share": 0.0,
                "constant_channels": [],
            },
            "Polar_H10_0284_20260919_ECG.txt": {
                "clip_regions": 0,
                "held": False,
                "clipped_share": 0.0,
                "constant_channels": [],
            },
        },
    }


def test_backcheck_fail_counts_clips_across_channels_and_held_streams_per_file(tmp_path):
    d = _night(tmp_path, ["A_1_PPG.txt", "A_1_PPG2W.txt", "B_1_ECG.txt"])
    summ = {
        "class_b": [
            {"file": "A_1_PPG.txt", "clips": {"ppg": 25}, "held": None},
            {"file": "A_1_PPG2W.txt", "clips": {"ppg2w:ch0": 2, "ppg2w:ch1": 0}, "held": None},
            {"file": "B_1_ECG.txt", "clips": {}, "held": 512},
        ]
    }
    o = nightqc.backcheck_verdict(d, summ)
    assert o["status"] == "FAIL" and o["result"]["clip_regions"] == 27 and o["result"]["held_streams"] == 1
    assert o["reason"] == "1 of 3 file(s) held, constant, or clipped over 1%: B_1_ECG.txt: held"


def test_backcheck_makes_the_skipped_files_VISIBLE_as_excluded(tmp_path):
    """The new information. class_b_quality `continue`s past a file it cannot judge, so a night whose
    only PPG file was skipped produced an empty list — which night_report read as '0 spans, ok'.
    eligible counts the files on disk; checked counts the blocks; the difference is what nobody examined."""
    d = _night(tmp_path, ["A_1_PPG.txt", "A_1_ECG.txt", "A_1_ACC.txt"])
    o = nightqc.backcheck_verdict(d, {"class_b": [{"file": "A_1_ECG.txt", "clips": {"ecg": 0}, "held": None}]})
    assert o["status"] == "PASS" and o["population"] == {"checked": 1, "eligible": 2, "excluded": 1}
    o = nightqc.backcheck_verdict(d, {"class_b": []})
    assert o["status"] == "UNKNOWN" and o["population"] == {"checked": 0, "eligible": 2, "excluded": 2}
    assert "nothing was examined" in o["reason"]


def test_backcheck_with_no_class_b_file_is_NOT_RUN_and_a_missing_dir_too(tmp_path):
    d = _night(tmp_path, ["A_1_ACC.txt", "QC-SUMMARY.json"])
    o = nightqc.backcheck_verdict(d, {"class_b": []})
    assert o["status"] == "NOT_RUN" and o["result"] is None and o["population"]["eligible"] == 0
    o = nightqc.backcheck_verdict(str(tmp_path / "gone"), {})
    assert o["status"] == "NOT_RUN"


def test_a_crash_inside_backcheck_is_UNKNOWN_naming_the_exception(tmp_path):
    d = _night(tmp_path, ["A_1_PPG.txt"])
    o = nightqc.backcheck_verdict(
        d,
        {
            "class_b": [
                {"file": "A_1_PPG.txt", "clips": {"ppg": "25"}, "held": None},
                {"file": None, "clips": {"x": 1}, "held": None},
            ]
        },
    )
    verdict.validate(o)
    assert o["status"] in ("PASS", "FAIL", "UNKNOWN")  # a string count is ignored, a None file tolerated
    o = nightqc.backcheck_verdict(d, {"class_b": 5})  # not a list: iterating an int raises
    assert o["status"] == "UNKNOWN" and "the gate raised TypeError" in o["reason"]


def test_write_verdicts_puts_the_objects_beside_the_summary_and_survives_a_read_only_dir(tmp_path, monkeypatch, caplog):
    d = _night(tmp_path, ["A_1_PPG.txt"])
    summ = _summary(class_b=[{"file": "A_1_PPG.txt", "clips": {"ppg": 0}, "held": None}])
    nightqc.write_verdicts(d, summ, DEV)
    qc = json.load(open(os.path.join(d, "QC-VERDICT.json")))
    bc = json.load(open(os.path.join(d, "BACKCHECK-VERDICT.json")))
    verdict.validate(qc)
    verdict.validate(bc)
    ah = json.load(open(os.path.join(d, "ADAPTERHCI-VERDICT.json")))  # the third object (adapter_hci, 2026-09-22)
    verdict.validate(ah)
    assert qc["gate"] == "night-qc" and bc["gate"] == "night-backcheck" and ah["gate"] == "adapter-hci"
    assert ah["status"] == "NOT_RUN", "a night with no ADAPTERHCI.csv rows in its window is NOT_RUN, never PASS"
    assert not os.path.exists(os.path.join(d, "QC-VERDICT.json.tmp"))
    monkeypatch.setattr(verdict, "write", lambda p, o: (_ for _ in ()).throw(OSError("read-only")))
    with caplog.at_level("WARNING"):
        nightqc.write_verdicts(d, summ, DEV)  # logged, not raised — the summary write is not lost to it
    assert sum("could not write" in r.getMessage() for r in caplog.records) == 3


# ── ABSENT IS NOT DEGRADED — SOLID-NIGHT night 1, 2026-09-25 ─────────────────────────────────────
# A synthetic fixture of the numbers measured on the box at 21:33 EDT on 2026-09-24, before the kit was
# strapped on at 21:49: three expected devices, the Verity answering `in_charger` on every PMD
# negotiation, the H10 and ring at `connected=0`, and the Verity linked at RSSI −47 / battery 100 as the
# radio witness. Synthetic on purpose — the corpus rule keeps recordings out of the repo, and the live
# evidence was overwritten the moment capture started.
# Annotated: a bare heterogeneous list infers `object`, so `d["name"]` below reads as unindexable.
NIGHT1: list[dict[str, Any]] = [
    {"name": "Polar H10 02849638", "device_id": "02849638", "streams": ["ecg", "acc", "hr"]},
    {"name": "Polar Sense 0C301E3F", "device_id": "0C301E3F", "streams": ["ppg", "acc", "ppi"]},
    {"name": "Wellue O2Ring-S", "device_id": "S8AW2100", "streams": ["spo2", "ppg", "acc"]},
    {"name": "COOSPO 808S", "device_id": "0022265", "streams": ["hr"], "optional": True},
]
_ALL_NINE = [f"{d['name']}:{s}" for d in NIGHT1 if not d.get("optional") for s in d["streams"]]


def test_PLANT_a_night_nobody_wore_is_UNKNOWN_not_FAIL():
    """The defect this was written for. Every zero-row stream lands in `missing`, and ANY `missing`
    entry used to be a FAIL — so a kit on its dock convicted the box of a fault belonging to nobody.
    The band says a no-wear night is NOT_APPLICABLE and never FAIL, and the counter SKIPS it."""
    o = nightqc.qc_verdict(_summary(devices=[], missing=list(_ALL_NINE)), NIGHT1)
    verdict.validate(o)
    assert o["status"] == "UNKNOWN", f"a night nobody wore is not a failed night: {o['status']}"
    assert "indistinguishable" in o["reason"], o["reason"]
    # It must say WHICH two states it cannot separate, not merely that it does not know.
    assert "dead adapter" in o["reason"] and "wore" in o["reason"], o["reason"]
    assert o["result"]["absent"] == sorted({d["name"] for d in NIGHT1 if not d.get("optional")})
    assert o["result"]["absent_witnessed_by"] == [], "nothing recorded, so nothing witnesses the radio"


def test_PLANT_the_population_stays_an_EQUALITY_when_devices_are_absent():
    """An absent device was DECLARED, so it is excluded and never silently dropped — and a PASS over
    `checked: 0` is refused by the schema rather than by convention."""
    o = nightqc.qc_verdict(_summary(devices=[], missing=list(_ALL_NINE)), NIGHT1)
    p = o["population"]
    assert p["checked"] + p["excluded"] == p["eligible"], p
    assert p == {"checked": 0, "eligible": 10, "excluded": 10}, p  # 9 expected + the COOSPO's hr


def test_PLANT_a_recording_sibling_WITNESSES_the_radio_and_the_absent_one_is_excluded():
    """The discriminator. One device recording proves the radio worked, so the silent one is
    declared-but-not-judged and the verdict comes from the device that did record — NOT a FAIL for the
    absence, and NOT a PASS that pretends nine streams were examined."""
    miss = [m for m in _ALL_NINE if not m.startswith("Polar H10")]
    o = nightqc.qc_verdict(
        _summary(
            devices=[{"name": "Polar H10 02849638", "coverage": {"ecg": 0.99, "acc": 0.99, "hr": 0.99}}], missing=miss
        ),
        NIGHT1,
    )
    verdict.validate(o)
    assert o["status"] == "PASS", f"the recording device met coverage: {o['status']} / {o['reason']}"
    assert o["result"]["absent"] == ["Polar Sense 0C301E3F", "Wellue O2Ring-S"]
    assert o["result"]["absent_witnessed_by"] == ["Polar H10 02849638"]
    assert o["population"] == {"checked": 3, "eligible": 10, "excluded": 7}


def test_CONTROL_a_genuine_low_coverage_recording_STILL_FAILS():
    """The refusal must not blind the gate. A device that recorded and lost packets is the loss this
    metric exists to catch, and 0.47 on a stream with rows is still a FAIL — unchanged by any of the
    above. Asserts only keys that exist before and after, so it runs against origin/main too."""
    o = nightqc.qc_verdict(
        _summary(
            devices=[{"name": "Polar H10 02849638", "coverage": {"ecg": 0.47, "acc": 0.47, "hr": 0.47}}],
            degraded=["Polar H10 02849638:ecg 47%"],
        ),
        NIGHT1,
    )
    verdict.validate(o)
    assert o["status"] == "FAIL", "rows present and coverage under the floor is a real loss"
    assert "47%" in o["reason"]


def test_PLANT_a_PARTIALLY_missing_device_is_not_absent_and_still_FAILS():
    """A PLANT, not a control: it asserts `absent`/`absent_witnessed_by`, which main does not publish.\n\n    The boundary. Absence is ALL of a device's streams; one stream down while the others record is a
    partial failure, which is exactly what this gate is for."""
    others = [m for m in _ALL_NINE if not m.startswith("Polar H10")]
    o = nightqc.qc_verdict(
        _summary(
            devices=[{"name": "Polar H10 02849638", "coverage": {"ecg": 0.99, "acc": 0.99}}],
            missing=["Polar H10 02849638:hr"] + others,
        ),
        NIGHT1,
    )
    verdict.validate(o)
    assert o["status"] == "FAIL", "one stream of a recording device is a fault, not an absence"
    # The H10 recorded two of three, so it is NOT absent and its one gap convicts it. The other two
    # produced nothing at all and are excluded, witnessed by the H10.
    assert o["result"]["absent"] == ["Polar Sense 0C301E3F", "Wellue O2Ring-S"]
    assert o["result"]["absent_witnessed_by"] == ["Polar H10 02849638"]
    assert "Polar H10 02849638:hr" in o["reason"]
    assert not any(m.startswith(("Polar Sense", "Wellue")) for m in o["result"]["missing"]), (
        "an excluded device's absence must not ALSO be reported as a fault to judge"
    )
    assert o["population"] == {"checked": 3, "eligible": 10, "excluded": 7}


def test_a_config_of_only_OPTIONAL_backups_examined_nothing_and_says_NOT_RUN():
    """`eligible` is non-zero — backups were declared — but nothing was EXPECTED, so nothing was judged.
    Distinct from the no-device case above (`eligible == 0`) and from the all-absent UNKNOWN: there is no
    expected device to be absent, so there is nothing for a sibling to witness. A PASS here would be a
    pass over `checked: 0`, which the schema refuses."""
    only_backups = [{"name": "COOSPO 808S", "device_id": "0022265", "streams": ["hr"], "optional": True}]
    o = nightqc.qc_verdict(_summary(devices=[]), only_backups)
    verdict.validate(o)
    assert o["status"] == "NOT_RUN", o["status"]
    assert o["population"] == {"checked": 0, "eligible": 1, "excluded": 1}
    assert o["result"] is None, "NOT_RUN examined nothing, so it carries no result"


# ── A SESSION-BASIS COVERAGE IS NOT THE DEVICE'S COVERAGE — night 1's real mechanism ─────────────
# The 21:33 shape: nine streams, every one on the session fallback (`span_basis: "session"`,
# `span_sec: None`), rows present, and `coverage == session_coverage` to the digit — rows ÷ (rate × the
# UNION span across TWO capture sessions) = 0.47 for devices that recorded through one of them.
_N1_COV = {"ecg": 0.52, "acc": 0.52, "hr": 0.52}


def _night1_summary(basis):
    return _summary(
        devices=[
            {
                "name": "Polar H10 02849638",
                "coverage": dict(_N1_COV),
                "span_basis": {s: basis for s in _N1_COV} if basis else {},
                "session_coverage": dict(_N1_COV),
            }
        ],
        degraded=["Polar H10 02849638:ecg 52%"],
        span_sec=20200,
    )


def test_PLANT_a_session_basis_coverage_is_not_reported_as_the_devices_coverage():
    """The defect. Both denominators arrived in one `coverage` map, so a reader could not tell "we got
    what this device sent" from "this device's rows covered 52 % of the whole session's elapsed time" —
    and on a directory holding two capture sessions the second is not a fault at all."""
    o = nightqc.qc_verdict(_night1_summary("session"), NIGHT1)
    verdict.validate(o)
    assert o["result"]["coverage"] == {}, "no stream had a device-basis denominator"
    assert o["result"]["coverage_session_basis"] == {f"Polar H10 02849638:{s}": v for s, v in _N1_COV.items()}
    assert o["result"]["coverage_basis_unknown"] == {}


def test_PLANT_an_UNLABELLED_basis_is_its_own_bucket_and_not_assumed_to_be_the_device():
    """§∅ one level up: absence of the label is not evidence of which denominator was used. An older
    summary read back by this reader must not have `device` inferred for it."""
    o = nightqc.qc_verdict(_night1_summary(None), NIGHT1)
    verdict.validate(o)
    assert o["result"]["coverage"] == {}, "an unlabelled coverage is not a device-basis coverage"
    assert o["result"]["coverage_basis_unknown"] == {f"Polar H10 02849638:{s}": v for s, v in _N1_COV.items()}
    assert o["result"]["coverage_session_basis"] == {}


def test_CONTROL_the_alarm_is_UNCHANGED_by_the_split():
    """The split must not quieten anything. `degraded` keys on `session_coverage`, which is computed
    independently of whether a device span could be bounded — so the FAIL and its reason are the same
    before and after. Asserts only keys that exist on both sides, so it runs against origin/main."""
    o = nightqc.qc_verdict(_night1_summary("session"), NIGHT1)
    assert o["status"] == "FAIL" and "52%" in o["reason"], (o["status"], o["reason"])


def test_CONTROL_a_device_basis_coverage_still_travels_as_coverage():
    """The ordinary case is untouched: a bounded device span puts its number where every reader already
    looks. Passes on both sides."""
    o = nightqc.qc_verdict(_summary(), DEV)
    verdict.validate(o)
    assert o["result"]["coverage"] == {"H10:ecg": 0.98, "H10:acc": 0.97}
    assert o["status"] == "PASS"


# ── A DEVICE WITH NO IDENTITY MUST NOT TAKE DOWN THE VERDICT ──────────────────────────────────────
# `d.get("name") or d.get("device_id")` is None when a configured device carries NEITHER, and that
# None became a dict KEY. `sorted()` then compared it against the str keys beside it:
#     TypeError: '<' not supported between instances of 'NoneType' and 'str'
# Reproduced 2026-09-25, on main, in the QC verdict path — the thing that decides whether a night is
# judged at all, so ONE malformed entry silently convicted every other device of nothing at all.
# It is reachable: #3040 hardened the qc ALERT path against exactly this input. That one was guarded
# and this one was not.
_NAMELESS = [
    {"name": "Polar H10 02849638", "device_id": "02849638", "streams": ["ecg", "acc"]},
    {"streams": ["ppg"]},  # neither name nor device_id — the malformed entry
]


def test_PLANT_a_malformed_device_does_not_make_the_whole_night_unjudgeable():
    """The regression, stated as the OBSERVABLE it produces rather than the exception it raises.

    ⚠️ IT IS NOT A CRASH, AND MY FIRST TWO FIXTURES NEVER FOUND THAT OUT. `qc_verdict` wraps this
    region (nightqc.py `try:` … `except Exception`, "a crash is not a verdict; it is UNKNOWN with the
    exception named"), so the TypeError is SWALLOWED and the night returns:

        status  UNKNOWN
        reason  the gate raised TypeError: '<' not supported between instances of 'NoneType' and 'str'
        result  None

    — every correctly-configured device's coverage and degradation discarded with it. So the
    assertion is on the VERDICT, not on an exception that never escapes.

    ⚠️ TWO GREEN FIXTURES THAT NEVER REACHED THE COMPARISON, in this one test. First `missing` was
    empty, so `absent` (gated on ALL streams missing) filtered the None out before `sorted()` ever
    saw it. Then only the nameless device was missing — and `sorted()` over a SINGLE element never
    compares. Both read as passing regression tests against the live defect. It took planting the
    defect a third time, with the plant itself VERIFIED as applied, to see that the exception was
    being caught at all."""
    summ = _summary(missing=["H10:ecg", "H10:acc", "None:ppg"])
    devs = [{"name": "H10", "device_id": "02849638", "streams": ["ecg", "acc"]}, {"streams": ["ppg"]}]
    o = nightqc.qc_verdict(summ, devs)
    verdict.validate(o)
    assert "TypeError" not in str(o.get("reason") or ""), o.get("reason")
    assert o["result"] is not None, "a malformed entry must not discard every other device's findings"


def test_the_unidentified_device_is_EXCLUDED_and_the_population_equality_holds():
    """§∅ at the population layer: it is declared, so it cannot simply be dropped — dropping it would
    shrink `eligible` and the equality would still balance, which is exactly how this would hide."""
    o = nightqc.qc_verdict(_summary(), _NAMELESS)
    pop = o["population"]
    assert pop["checked"] + pop["excluded"] == pop["eligible"]
    assert pop["eligible"] == 3, "two H10 streams plus the nameless device's one"


def test_the_unidentified_device_is_NAMED_by_what_it_carried():
    """It has no name to be named by, so it is named by its streams — the same "name what arrived"
    shape #3040 used for the alert path. A silent exclusion would be an absence reported as nothing."""
    o = nightqc.qc_verdict(_summary(), _NAMELESS)
    assert o["result"]["unidentified_devices"] == [["ppg"]]


def test_CONTROL_a_fully_identified_devices_list_gains_no_such_key():
    """The ordinary case is untouched: no malformed entry, no new key, byte-identical result shape."""
    o = nightqc.qc_verdict(_summary(), DEV)
    assert "unidentified_devices" not in o["result"]


def test_CONTROL_a_device_identified_only_by_device_id_is_still_judged():
    """`name` absent but `device_id` present is NOT unidentified — the `or` is doing real work and the
    guard must not swallow it."""
    devs = [{"device_id": "02849638", "streams": ["ecg"]}]
    o = nightqc.qc_verdict(_summary(), devs)
    assert "unidentified_devices" not in o["result"]


# ── #3266's diff-scoped survivors in qc_verdict ─────────────────────────────────────────────────────


def test_a_span_EXACTLY_at_the_minimum_is_judged_not_underpowered():
    """mutant 320: `span <= _MIN_SPAN_SEC` would refuse a span sitting on the minimum."""
    o = nightqc.qc_verdict(_summary(span_sec=nightqc._MIN_SPAN_SEC), DEV)
    assert o["status"] == "PASS", o["reason"]


def test_a_fail_reason_names_only_the_kinds_that_occurred():
    """mutants 250 / 258: `or True` writes an empty `missing:` / `degraded` clause beside the real one."""
    only_degraded = nightqc.qc_verdict(_summary(degraded=["H10:ecg 31%"]), DEV)
    assert only_degraded["status"] == "FAIL" and "missing" not in only_degraded["reason"], only_degraded["reason"]
    only_missing = nightqc.qc_verdict(_summary(missing=["H10:acc"]), DEV)
    assert only_missing["status"] == "FAIL" and "degraded" not in only_missing["reason"], only_missing["reason"]


def test_an_OPTIONAL_device_with_no_identity_is_not_reported_as_unidentified():
    """mutant 81: `d.get(None)` for "optional" would judge an anonymous backup as a malformed entry."""
    devs = [DEV[0], {"streams": ["hr"], "optional": True}]
    o = nightqc.qc_verdict(_summary(), devs)
    assert o["status"] == "PASS" and "unidentified_devices" not in o["result"], o["result"]


def test_a_device_with_a_NAME_and_no_device_id_is_identified():
    """mutant 86: `d.get(None) or d.get("device_id")` would call a named device unidentified."""
    devs = [{"name": "H10", "streams": ["ecg", "acc"]}]
    o = nightqc.qc_verdict(_summary(), devs)
    assert o["status"] == "PASS" and "unidentified_devices" not in o["result"], o["result"]
    assert o["population"] == {"checked": 2, "eligible": 2, "excluded": 0}


def test_an_absent_device_whose_NAME_CARRIES_A_COLON_is_still_excluded_whole():
    """`m.split(":", 1)[0]` cut "Ring:A:spo2" at its first colon, so the absent Ring:A's stream stayed in
    `missing` and the night FAILED although its only recording sibling was clean (mutants 235/236/238)."""
    devs = [DEV[0], {"name": "Ring:A", "device_id": "S8AW", "streams": ["spo2"]}]
    o = nightqc.qc_verdict(_summary(missing=["Ring:A:spo2"]), devs)
    assert o["status"] == "PASS", o["reason"]
    assert o["result"]["absent"] == ["Ring:A"] and o["result"]["missing"] == []


def test_each_reason_list_joins_its_entries_with_one_separator():
    """Mutation survivors on PR #7765: three `"; ".join(...)` sites in `qc_verdict` only ever met a
    one-entry list, so a mangled separator passed. Two entries in each list pin the exact text."""
    fail = nightqc.qc_verdict(_summary(missing=["H10:acc"], degraded=["H10:ecg 31%"]), DEV)
    assert fail["status"] == "FAIL"
    assert fail["reason"] == "missing: H10:acc; degraded (< 50 %): H10:ecg 31%"

    unread = nightqc.qc_verdict(_summary(unreadable=["H10:acc (a.txt)", "H10:ecg (b.txt)"]), DEV)
    assert unread["status"] == "UNKNOWN"
    assert unread["reason"].endswith("delivered nor missing: H10:acc (a.txt); H10:ecg (b.txt)"), unread["reason"]

    gaps = nightqc.qc_verdict(_summary(gaps_in_night=["23:10->01:40 gap", "03:00->04:10 gap"]), DEV)
    assert gaps["status"] == "SHORTFALL"
    assert gaps["reason"].endswith("daemon start): 23:10->01:40 gap; 03:00->04:10 gap"), gaps["reason"]


def _clipped(name, spans, n_records):
    """A class-B block as `class_b_runs` writes it: `spans` is one (channel, samples) pair per region."""
    clips: dict[str, int] = {}
    for ch, _n in spans:
        clips[ch] = clips.get(ch, 0) + 1
    rows = [{"stream": ch, "rule": "clip", "n_samples": n} for ch, n in spans]
    return {"file": name, "clips": clips, "held": None, "rows": rows, "n_records": n_records}


def test_a_short_clip_is_counted_and_does_not_fail_the_night(tmp_path):
    """The limit was zero regions, so 103 of 103 archived nights read FAIL and the verdict said nothing."""
    d = _night(tmp_path, ["A_1_PPG.txt", "B_1_ECG.txt"])
    ring = _clipped("A_1_PPG.txt", [("ppg", 13), ("ppg", 87)], 10_000)  # 1 % exactly: the limit is inclusive
    o = nightqc.backcheck_verdict(d, {"class_b": [ring, _clipped("B_1_ECG.txt", [], 9_000)]})
    verdict.validate(o)
    assert o["status"] == "PASS" and o["reason"] is None
    assert o["result"]["clip_regions"] == 2
    assert o["result"]["files"]["A_1_PPG.txt"] == {
        "clip_regions": 2,
        "held": False,
        "clipped_share": 0.01,
        "constant_channels": [],
    }


def test_a_file_clipped_over_the_limit_fails_and_names_its_share(tmp_path):
    d = _night(tmp_path, ["A_1_PPG.txt", "B_1_ECG.txt", "C_1_PPG.txt"])
    blocks = [
        _clipped("A_1_PPG.txt", [("ppg", 101)], 10_000),
        _clipped("B_1_ECG.txt", [("ecg", 5)], 10_000),
        {"file": "C_1_PPG.txt", "clips": {"ppg": 4}, "held": None},  # a count with no size does not hide the FAIL
    ]
    o = nightqc.backcheck_verdict(d, {"class_b": blocks})
    verdict.validate(o)
    assert o["status"] == "FAIL"
    assert o["reason"] == "1 of 3 file(s) held, constant, or clipped over 1%: A_1_PPG.txt: 1.01% in 1 clip region(s)"


def test_clipped_regions_with_no_readable_share_are_UNKNOWN(tmp_path):
    """A summary written before `n_records` counts the regions and cannot size them. That is no small share."""
    d = _night(tmp_path, ["A_1_PPG.txt", "B_1_ECG.txt"])
    old = {"file": "A_1_PPG.txt", "clips": {"ppg": 25}, "held": None, "rows": []}
    o = nightqc.backcheck_verdict(d, {"class_b": [old, _clipped("B_1_ECG.txt", [("ecg", 5)], 10_000)]})
    verdict.validate(o)
    assert o["status"] == "UNKNOWN" and o["result"]["files"]["A_1_PPG.txt"]["clipped_share"] is None
    assert o["reason"] == "clipped regions with no readable share of the file: A_1_PPG.txt: 25 clip region(s)"
    both = nightqc.backcheck_verdict(d, {"class_b": [old, dict(old, file="B_1_ECG.txt", clips={"ecg": 3})]})
    assert both["reason"].endswith(": A_1_PPG.txt: 25 clip region(s); B_1_ECG.txt: 3 clip region(s)")


def test_clipped_share_reads_the_worst_channel_and_refuses_rows_that_disagree():
    share = nightqc.clipped_share
    two = _clipped("A", [("ppg:ch0", 30), ("ppg:ch1", 10), ("ppg:ch1", 40)], 1_000)
    assert share(two) == 0.05, "the worst channel, not the sum over channels and not the first one"
    assert share({"held": {"ratio": 6.4}, "clips": {}}) == 1.0
    assert share({"clips": {"ppg": 0}, "held": None}) == 0.0, "no region needs no denominator"
    assert share(_clipped("A", [("ppg", 1)], 1)) == 1.0
    good = _clipped("A", [("ppg", 10)], 1_000)
    assert share(good) == 0.01
    other_rule = {"stream": "ppg", "rule": "other", "n_samples": 500}
    assert share(dict(good, rows=[*good["rows"], other_rule])) == 0.01, "only the clip rows count"
    for broken in (
        dict(good, n_records=None),
        dict(good, n_records=0),
        dict(good, n_records=1_000.0),
        dict(good, rows=None),
        dict(good, rows=25),
        dict(good, rows=[]),
        dict(good, rows=[7]),
        dict(good, rows=[{"stream": "ppg", "rule": "clip"}]),
        dict(good, rows=good["rows"] * 2),
    ):
        assert share(broken) is None, broken
