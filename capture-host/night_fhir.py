# tepna-capture — night_fhir.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# A night folder's readings → HL7 FHIR R4 resources, as the NDJSON files that Bulk Data tools load:
#
#   Patient.ndjson · Device.ndjson · Observation.<measure>.ndjson
#
# The sources, the zone rule and the placing of an R-R interval are night_omh's, so both exports hold the
# same readings. What FHIR changes:
#
# 1. ONE OBSERVATION A READING. The vital-signs profiles of R4 want a single quantity with a time. The
#    other form, SampledData, wants an exact period between samples, and the ring rows have none.
# 2. AN ABSENT READING GIVES NO RESOURCE (CLAUDE.md §∅). The manifest counts it.
# 3. THE PATIENT IS A LABEL. The vital-signs profiles need a subject, so the export writes a Patient with
#    an id and no other fact. The Device holds the model only. No resource names a serial, so a file name
#    without its id part is refused. ⚠️ NIGHT-FHIR.json names the source files, and a file name can hold
#    a serial.
# 4. AN IDENTIFIER COMES FROM THE BYTES OF THE FILE. The same file gives the same ids each time. Export a
#    night after it ends, because a file that grows gives new ids to all its readings.
#
# Codes are LOINC, units are UCUM. The oxygen profile fixes 2708-6; 59408-5 beside it says "by pulse
# oximetry". This material contains content from LOINC (http://loinc.org). LOINC is copyright Regenstrief
# Institute, Inc. and the LOINC Committee, and is available at no cost under the license at
# http://loinc.org/license.
#
# Run it off the capture box or in daytime. It writes only under --out, never into the night folder.
from __future__ import annotations

import itertools
import json
import os
import re
import sys
from typing import NamedTuple

import night_omh as M

PROFILE = "http://hl7.org/fhir/StructureDefinition/"
VITAL = {"system": "http://terminology.hl7.org/CodeSystem/observation-category", "code": "vital-signs"}
NAME = re.compile(r"([^_]+)_([^_]+)_[^_]+_\d{8}_?\d{6}_[A-Z0-9]+\.\w+")  # vendor, model, id, stamp, kind
SUBJECT = re.compile(r"[A-Za-z0-9.-]{1,64}")  # the FHIR `id` datatype


class Coded(NamedTuple):
    codes: tuple  # (LOINC code, its display)
    unit: str  # for a person
    ucum: str
    profile: str | None  # the R4 vital-signs profile, where one exists


CODED = {
    M.SPO2.schema: Coded(
        (
            ("2708-6", "Oxygen saturation in Arterial blood"),
            ("59408-5", "Oxygen saturation in Arterial blood by Pulse oximetry"),
        ),
        "%",
        "%",
        "oxygensat",
    ),
    M.PULSE.schema: Coded((("8867-4", "Heart rate"),), "beats/minute", "/min", "heartrate"),
    M.RR.schema: Coded((("8637-1", "R-R interval by EKG"),), "ms", "ms", None),
}


def fixed_part(mz: M.Measure, subject: str, device: str) -> dict:
    """The part that every Observation of one series shares."""
    c = CODED[mz.schema]
    out: dict = {"resourceType": "Observation", "status": "final"}
    if c.profile:
        out["meta"] = {"profile": [PROFILE + c.profile]}
        out["category"] = [{"coding": [VITAL]}]
    out["code"] = {"coding": [{"system": "http://loinc.org", "code": k, "display": d} for k, d in c.codes]}
    out["subject"] = {"reference": f"Patient/{subject}"}
    out["device"] = {"reference": f"Device/{device}"}
    return out


def observations(mz: M.Measure, points, offset_min: int, series: str, shared: dict):
    c = CODED[mz.schema]
    for k, (_t, v, end) in enumerate(points):
        at = M.iso(end, offset_min)
        when = {"effectivePeriod": {"start": M.iso(end - v, offset_min), "end": at}}
        yield {
            **shared,
            "id": f"{series}-{k}",
            **(when if mz is M.RR else {"effectiveDateTime": at}),
            "valueQuantity": {"value": v, "unit": c.unit, "system": "http://unitsofmeasure.org", "code": c.ucum},
        }


def write_lines(path: str, resources) -> None:
    with open(path, "wb") as fh:
        for r in resources:
            fh.write(json.dumps(r).encode() + b"\n")  # ensure_ascii: the bytes are ASCII


def export_night(night: str, out_dir: str, offset_min: int, offset_from: str, subject: str = "01") -> dict:
    """The stream files of one night folder → NDJSON files and NIGHT-FHIR.json under out_dir."""
    os.makedirs(out_dir)  # a second export must not mix with the first
    files, devices, seen = [], {}, set()
    parts: dict[str, list] = {}  # output file → the resources of each series: two source files can share one
    for name in sorted(os.listdir(night)):
        lay = M.layout_of(name)
        if lay is None:
            continue
        path = os.path.join(night, name)
        entry: dict = {"source": name, "refused": None, "series": []}
        files.append(entry)
        named_as = NAME.fullmatch(name)
        if named_as is None:
            entry["refused"] = "unknown-name"
            continue
        read = M.read_measures(path, lay)
        if read is None:
            entry["refused"] = M.why_unread(path)
            continue
        ids = [M.series_id(path, mz, offset_min) for mz in lay.measures]
        if ids[0] in seen:  # a copy under another name: its readings would repeat the ids
            entry["refused"] = "same-bytes"
            continue
        seen.add(ids[0])
        got, lost, entry["rows"] = read
        model = " ".join(named_as.groups())
        device = re.sub(r"[^A-Za-z0-9]+", "-", model).lower()
        for mz, series, points, gone in zip(lay.measures, ids, got, lost):
            out = f"Observation.{mz.schema}.ndjson" if points else None
            entry["series"].append(M.tally(mz, out, points, gone))
            if out:
                devices[device] = model
                shared = fixed_part(mz, subject, device)
                parts.setdefault(out, []).append(observations(mz, points, offset_min, series, shared))
        if not any(s["file"] for s in entry["series"]):
            entry["refused"] = "no-reading"
    if devices:
        parts["Patient.ndjson"] = [[{"resourceType": "Patient", "id": subject}]]
        named = [
            {"resourceType": "Device", "id": k, "deviceName": [{"name": v, "type": "model-name"}]}
            for k, v in sorted(devices.items())
        ]
        parts["Device.ndjson"] = [named]
    for out, series_parts in parts.items():
        write_lines(os.path.join(out_dir, out), itertools.chain.from_iterable(series_parts))
    return M.write_manifest(out_dir, "fhir", night, offset_min, offset_from, files)


def main(argv: list[str] | None = None) -> int:
    ap = M.parser("Export a night's SpO2, pulse rate and R-R intervals as FHIR R4 resources.")
    ap.add_argument("--subject", default="01", help="the Patient id: letters, digits, dots and hyphens")
    a = ap.parse_args(argv)
    offset = M.checked_offset(a, "night_fhir")
    if offset is None:
        return 2
    if not SUBJECT.fullmatch(a.subject):
        print("night_fhir: --subject takes 1 to 64 letters, digits, dots and hyphens", file=sys.stderr)
        return 2
    if os.path.exists(a.out):
        print("night_fhir: --out exists already", file=sys.stderr)
        return 2
    return M.report(export_night(a.night, a.out, *offset, a.subject), "night_fhir")


if __name__ == "__main__":  # pragma: no cover
    sys.exit(main())
