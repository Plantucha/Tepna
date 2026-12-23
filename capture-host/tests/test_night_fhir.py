# tepna-capture — tests/test_night_fhir.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""night_fhir — a night's readings as FHIR R4 NDJSON. All data is synthetic."""

import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import night_fhir as F  # noqa: E402
import pytest  # noqa: E402
from tests.test_night_omh import AT, RING, RRF, night  # noqa: E402


def run(d, tmp_path, *args):
    out = tmp_path / "out"
    code = F.main([str(d), "--out", str(out), *args])
    docs = {p.name: [json.loads(x) for x in p.read_text().splitlines()] for p in out.glob("*.ndjson")}
    m = out / "NIGHT-FHIR.json"
    return code, docs, json.loads(m.read_text()) if m.exists() else None


def quantity(v, unit, code):
    return {"value": v, "unit": unit, "system": "http://unitsofmeasure.org", "code": code}


def test_a_ring_file_gives_one_vital_sign_a_reading(tmp_path, capsys):
    d = night(tmp_path, ["22:00:00 02/01/2026,97,58,0", "22:00:01 02/01/2026,96,,3"])
    code, docs, m = run(d, tmp_path)
    assert code == 0
    assert sorted(docs) == [
        "Device.ndjson",
        "Observation.heart-rate.ndjson",
        "Observation.oxygen-saturation.ndjson",
        "Patient.ndjson",
    ]
    sat, pulse = docs["Observation.oxygen-saturation.ndjson"], docs["Observation.heart-rate.ndjson"]
    assert len(sat) == 2 and len(pulse) == 1
    ids = [o.pop("id") for o in sat + pulse]
    assert len(set(ids)) == 3 and all(re.fullmatch(r"[A-Za-z0-9\-.]{1,64}", i) for i in ids)
    vital = [
        {"coding": [{"system": "http://terminology.hl7.org/CodeSystem/observation-category", "code": "vital-signs"}]}
    ]
    assert sat[1] == {
        "resourceType": "Observation",
        "status": "final",
        "meta": {"profile": ["http://hl7.org/fhir/StructureDefinition/oxygensat"]},
        "category": vital,
        "code": {
            "coding": [
                {"system": "http://loinc.org", "code": "2708-6", "display": "Oxygen saturation in Arterial blood"},
                {
                    "system": "http://loinc.org",
                    "code": "59408-5",
                    "display": "Oxygen saturation in Arterial blood by Pulse oximetry",
                },
            ]
        },
        "subject": {"reference": "Patient/01"},
        "device": {"reference": "Device/wellue-o2ring-s"},
        "effectiveDateTime": AT % "01.000",
        "valueQuantity": quantity(96, "%", "%"),
    }
    assert pulse[0]["meta"] == {"profile": ["http://hl7.org/fhir/StructureDefinition/heartrate"]}
    assert pulse[0]["code"] == {"coding": [{"system": "http://loinc.org", "code": "8867-4", "display": "Heart rate"}]}
    assert pulse[0]["category"] == vital and pulse[0]["valueQuantity"] == quantity(58, "beats/minute", "/min")
    assert docs["Patient.ndjson"] == [{"resourceType": "Patient", "id": "01"}]
    assert docs["Device.ndjson"] == [
        {
            "resourceType": "Device",
            "id": "wellue-o2ring-s",
            "deviceName": [{"name": "Wellue O2Ring-S", "type": "model-name"}],
        }
    ]
    assert (m["schema"], m["utc_offset_min"], m["utc_offset_from"]) == ("tepna.night-fhir/1", -300, "recorded")
    assert m["files"][0]["series"][1] == {
        "schema": "heart-rate",
        "file": "Observation.heart-rate.ndjson",
        "measures": 1,
        "absent": 1,
    }
    assert m["files"][0]["rows"] == 2
    assert capsys.readouterr().out.splitlines()[-1] == "night_fhir: 2 series"


def test_an_interval_is_a_period_and_claims_no_vital_sign_profile(tmp_path):
    rr = ["2026-01-02T22:00:03.500;1000", "2026-01-02T22:00:03.500;1100"]
    _code, docs, _m = run(night(tmp_path, rr=rr), tmp_path, "--subject", "S-1.a")
    obs = docs["Observation.rr-interval.ndjson"]
    assert [o["effectivePeriod"] for o in obs] == [
        {"start": AT % "01.400", "end": AT % "02.400"},
        {"start": AT % "02.400", "end": AT % "03.500"},
    ]
    assert [o["valueQuantity"] for o in obs] == [quantity(1000, "ms", "ms"), quantity(1100, "ms", "ms")]
    assert obs[0]["code"]["coding"] == [
        {"system": "http://loinc.org", "code": "8637-1", "display": "R-R interval by EKG"}
    ]
    assert not {"meta", "category", "effectiveDateTime"} & set(obs[0])
    assert obs[0]["subject"] == {"reference": "Patient/S-1.a"} and docs["Patient.ndjson"][0]["id"] == "S-1.a"
    assert obs[0]["device"] == {"reference": "Device/polar-h10"}


def test_two_files_of_one_device_share_the_resource_files_and_no_identifier(tmp_path):
    d = night(tmp_path, rr=["2026-01-02T22:00:03.500;1000"])
    (d / f"{RRF.replace('220000', '230000')}.txt").write_text(
        (d / f"{RRF}.txt").read_text() + "2026-01-02T23:00:03.500;900\n"
    )
    _code, docs, m = run(d, tmp_path)
    ids = [o["id"] for o in docs["Observation.rr-interval.ndjson"]]
    assert len(ids) == len(set(ids)) == 3 and len(docs["Device.ndjson"]) == 1 and len(m["files"]) == 2


def test_no_resource_names_the_serial(tmp_path):
    d = night(tmp_path, ["22:00:00 02/01/2026,97,58,0"], ["2026-01-02T22:00:03.500;1000"])
    run(d, tmp_path)
    for p in (tmp_path / "out").glob("*.ndjson"):
        assert "TEST0001" not in p.read_text()


@pytest.mark.parametrize(
    "name", ["O2Ring_TEST0001_20260102220000_SPO2.csv", "O2Ring_TEST0001_20260102_220000_SPO2.csv"]
)
def test_a_name_without_its_id_part_is_refused(tmp_path, name):
    # The second part of such a name is the serial, and the Device would hold it as the model.
    d = night(tmp_path, ["22:00:00 02/01/2026,97,58,0"], ["2026-01-02T22:00:03.500;1000"])
    (d / f"{RING}.csv").rename(d / name)
    code, docs, m = run(d, tmp_path)
    assert code == 0 and sorted(docs) == ["Device.ndjson", "Observation.rr-interval.ndjson", "Patient.ndjson"]
    assert [r["id"] for r in docs["Device.ndjson"]] == ["polar-h10"]
    assert [(f["source"], f["refused"]) for f in m["files"]] == [(name, "unknown-name"), (f"{RRF}.txt", None)]


def test_a_copy_under_another_name_is_refused_and_repeats_no_identifier(tmp_path):
    d = night(tmp_path, ["22:00:00 02/01/2026,97,58,0"])
    copy = f"{RING.replace('220000', '230000')}.csv"
    (d / copy).write_bytes((d / f"{RING}.csv").read_bytes())
    last = f"{RING.replace('220000', '233000')}.csv"
    (d / last).write_text((d / copy).read_text().replace(",97,", ",96,"))
    code, docs, m = run(d, tmp_path)
    assert code == 0
    refused = [(f["source"], f["refused"]) for f in m["files"]]
    assert refused == [(f"{RING}.csv", None), (copy, "same-bytes"), (last, None)]
    sat = docs["Observation.oxygen-saturation.ndjson"]
    assert [o["valueQuantity"]["value"] for o in sat] == [97, 96] and len({o["id"] for o in sat}) == 2


def test_a_file_that_gives_nothing_is_refused_by_name(tmp_path, capsys):
    d = night(tmp_path, ["22:00:00 02/01/2026,,,0"])
    (d / f"{RRF}.txt").write_text("")
    code, docs, m = run(d, tmp_path)
    assert code == 1 and docs == {}
    assert [(f["source"], f["refused"]) for f in m["files"]] == [
        (f"{RRF}.txt", "empty"),
        (f"{RING}.csv", "no-reading"),
    ]
    assert capsys.readouterr().out.splitlines()[-1] == "night_fhir: 0 series"


@pytest.mark.parametrize("subject", ["", "a b", "x" * 65, "a\n"])
def test_a_bad_patient_id_is_refused(tmp_path, subject, capsys):
    d = night(tmp_path, ["22:00:00 02/01/2026,97,58,0"])
    assert run(d, tmp_path, "--subject", subject) == (2, {}, None)
    assert "--subject takes" in capsys.readouterr().err


def test_an_output_folder_that_exists_and_a_night_with_no_offset_are_refused(tmp_path, capsys):
    d = night(tmp_path, ["22:00:00 02/01/2026,97,58,0"], offsets=())
    assert run(d, tmp_path) == (2, {}, None)
    (tmp_path / "out").mkdir()
    assert run(d, tmp_path, "--utc-offset-min", "0") == (2, {}, None)
    err = capsys.readouterr().err.splitlines()
    assert err[0].startswith("night_fhir: STARTS.csv gives no single") and err[1] == "night_fhir: --out exists already"


def test_an_interval_before_a_lost_one_gives_no_resource_and_is_counted(tmp_path):
    at = "2026-01-02T22:00:03.500;"
    _code, docs, m = run(night(tmp_path, rr=[at + "1000", at + "x", at + "900"]), tmp_path)
    obs = docs["Observation.rr-interval.ndjson"]
    assert [o["valueQuantity"]["value"] for o in obs] == [900]
    assert obs[0]["effectivePeriod"] == {"start": AT % "02.600", "end": AT % "03.500"}
    (series,) = m["files"][0]["series"]
    assert (series["measures"], series["unplaced"], series["unreadable"]) == (1, 1, 1)


def test_the_help_names_the_tool_and_the_patient_id(monkeypatch, capsys):
    monkeypatch.setenv("COLUMNS", "200")
    with pytest.raises(SystemExit) as stop:
        F.main(["--help"])
    lines = [" ".join(x.split()) for x in capsys.readouterr().out.splitlines()]
    assert stop.value.code == 0
    assert "Export a night's SpO2, pulse rate and R-R intervals as FHIR R4 resources." in lines
    assert "--subject SUBJECT the Patient id: letters, digits, dots and hyphens" in lines


def test_a_second_export_never_adds_its_lines_to_the_first(tmp_path):
    d = night(tmp_path, ["22:00:00 02/01/2026,97,58,0"])
    F.export_night(str(d), str(tmp_path / "out"), 0, "stated")
    with pytest.raises(FileExistsError):
        F.export_night(str(d), str(tmp_path / "out"), 0, "stated")


def test_another_zone_offset_gives_other_identifiers(tmp_path):
    # The same file with a corrected offset holds other times, so a server must not take it for the old resources.
    d = night(tmp_path, ["22:00:00 02/01/2026,97,58,0"], offsets=())
    ids = [
        {r["id"] for r in run(d, tmp_path / m, "--utc-offset-min", m)[1]["Observation.oxygen-saturation.ndjson"]}
        for m in ("0", "60")
    ]
    assert len(ids[0]) == len(ids[1]) == 1 and not ids[0] & ids[1]
