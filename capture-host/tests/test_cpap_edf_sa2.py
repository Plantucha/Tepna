# tepna-capture — tests/test_cpap_edf_sa2.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""`build_sa2` and the derived EDF dictionary.

The AS11 writes SA2.edf every therapy night whether or not the optional wired oximeter is attached;
with none attached it is the -1 sentinel end to end. That makes the CONTAINER exceptionally well
evidenced — 386 files on the reference card at the 2026-12-02 read, one declaration set — and
leaves the channel empty,
which is the opening: the O2Ring can fill it.

⚠️ The fixture rule. Every constant asserted below came out of `tools/derive_edf_dict.py` reading a
real card, not out of a spec or a guess. Where the card cannot settle something — the encoding of a
REAL oximetry sample, which no file on that card contains — the test says so instead of inventing a
value that would pass while proving nothing.
"""

import glob
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import cpap_edf  # noqa: E402
import cpap_edf_dict  # noqa: E402


def _read(raw):
    return cpap_edf.read_edf(raw)


def _sig(edf, label):
    """`read_edf` leaves labels space-padded to the 16-byte EDF field; it does not strip, and
    other callers depend on that. Match on the trimmed name here rather than changing it."""
    return next(s for s in edf.signals if s.label.strip() == label)


def _decl(edf):
    return [tuple(str(v).strip() for v in (s.label, s.dim, s.pmin, s.pmax, s.dmin, s.dmax, s.spr)) for s in edf.signals]


def test_the_dictionary_carries_its_own_evidence():
    """A table without provenance is indistinguishable from a table someone typed."""
    for kind, spec in cpap_edf_dict.TYPES.items():
        assert spec["variants"] == 1, f"{kind} has more than one declaration set — do not trust it"
        assert spec["files"] >= 1 and spec["records"] >= 1
        assert spec["signals"], f"{kind} has no signals"


def test_annotation_types_are_EDF_plus_D_with_zero_record_seconds():
    """Measured, and easy to 'correct' into being wrong: EVE/CSL really do declare 0.00 and EDF+D."""
    for kind in ("EVE", "CSL"):
        assert cpap_edf_dict.TYPES[kind]["record_seconds"] == "0.00"
        assert cpap_edf_dict.TYPES[kind]["header_const"]["reserved"] == "EDF+D"
    assert cpap_edf_dict.TYPES["BRP"]["header_const"]["reserved"] == "EDF"


def test_a_written_sa2_matches_the_dictionary_declaration():
    """The whole point of a derived table: the writer is checked against the card, not against itself."""
    raw = cpap_edf.build_sa2([(0, 97, 64), (1, 96, 65)], (2026, 8, 30, 23, 0, 0), "20000000001")
    edf = _read(cpap_edf.write_edf(raw))
    assert cpap_edf.declaration_matches("SA2", _decl(edf), cpap_edf_dict.TYPES) == []


def test_a_gap_is_filled_with_the_sentinel_not_closed_up():
    """THE defect this API exists to prevent: a dropout must not shift every later sample earlier."""
    edf = _read(cpap_edf.write_edf(cpap_edf.build_sa2([(0, 97, 64), (30, 95, 66)], (2026, 8, 30, 23, 0, 0), "S")))
    spo2 = _sig(edf, "SpO2.1s")
    assert spo2.samples[0] == 97
    assert spo2.samples[30] == 95, "the second reading must stay at second 30, not slide to second 1"
    assert all(v == cpap_edf.SA2_ABSENT for v in spo2.samples[1:30]), "the gap must be sentinel"


def test_no_reading_never_becomes_a_zero_percent_desaturation():
    """`_num_signal` would clamp -1 to dig_min 0. A fabricated 0 % SpO2 is worse than a gap."""
    edf = _read(cpap_edf.write_edf(cpap_edf.build_sa2([(0, None, None)], (2026, 8, 30, 23, 0, 0), "S")))
    for lab in ("SpO2.1s", "Pulse.1s"):
        sig = _sig(edf, lab)
        assert sig.samples[0] == -1, f"{lab} sentinel was clamped into the declared range"


def test_the_tail_pads_with_the_sentinel_too():
    """Zero-padding a short record ends every recording with a burst of 0 % SpO2."""
    edf = _read(cpap_edf.write_edf(cpap_edf.build_sa2([(0, 97, 64)], (2026, 8, 30, 23, 0, 0), "S")))
    spo2 = _sig(edf, "SpO2.1s")
    assert len(spo2.samples) == 60, "one 60 s record"
    assert all(v == -1 for v in spo2.samples[1:])


def test_duplicate_and_negative_offsets_are_refused():
    """Both would silently lose a reading; neither is recoverable after the fact."""
    with pytest.raises(ValueError, match="duplicate sample offset"):
        cpap_edf.build_sa2([(5, 97, 64), (5, 96, 65)], (2026, 8, 30, 23, 0, 0), "S")
    with pytest.raises(ValueError, match="negative sample offset"):
        cpap_edf.build_sa2([(-1, 97, 64)], (2026, 8, 30, 23, 0, 0), "S")


def test_an_empty_recording_produces_a_header_only_file():
    edf = _read(cpap_edf.write_edf(cpap_edf.build_sa2([], (2026, 8, 30, 23, 0, 0), "S")))
    assert edf.n_records == 0


def test_record_count_rounds_up_to_whole_records():
    """61 seconds is two records, not one and a bit."""
    edf = _read(cpap_edf.write_edf(cpap_edf.build_sa2([(60, 97, 64)], (2026, 8, 30, 23, 0, 0), "S")))
    assert edf.n_records == 2


def test_the_serial_reaches_the_recording_id():
    edf = _read(cpap_edf.write_edf(cpap_edf.build_sa2([(0, 97, 64)], (2026, 8, 30, 23, 0, 0), "20000000001")))
    assert "SRN=20000000001" in edf.recording_id
    assert "SRN=UNKNOWN" not in edf.recording_id


def test_declaration_matches_names_the_field_that_differs():
    """A bool would not be actionable; the difference has to say which field and both values."""
    wrong = [
        ("Pulse.1s", "bpm", "0.00", "300.00", "0", "300", "60"),
        ("SpO2.1s", "%", "0.00", "100.00", "0", "200", "60"),
        ("Crc16", "", "-32768.0", "32767.00", "-32768", "32767", "1"),
    ]
    diffs = cpap_edf.declaration_matches("SA2", wrong, cpap_edf_dict.TYPES)
    assert len(diffs) == 1
    assert "SpO2.1s dig_max" in diffs[0] and "'200'" in diffs[0] and "'100'" in diffs[0]


def test_an_unknown_type_is_reported_not_silently_passed():
    diffs = cpap_edf.declaration_matches("NOPE", [], cpap_edf_dict.TYPES)
    assert diffs and "not in the dictionary" in diffs[0]


def _assert_card_matches(datalog):
    """Read up to three files of EACH recording type off a card and hold them to the dictionary. The
    count is per type: one total count passed a card whose PLD and SA2 globs found nothing."""
    for kind in ("BRP", "PLD", "SA2"):
        hits = sorted(glob.glob(f"{datalog}/*/*_{kind}.edf"))
        assert hits, f"the card is present but yielded no {kind} file — the glob is wrong"
        for path in hits[:3]:
            with open(path, "rb") as f:
                raw = f.read()  # read_edf unpacks every record; a truncated buffer raises
            edf = cpap_edf.read_edf(raw)
            assert cpap_edf.declaration_matches(kind, _decl(edf), cpap_edf_dict.TYPES) == [], path


_CARD_START = (2026, 8, 30, 23, 0, 0)


def _card_files():
    return {
        "BRP": cpap_edf.build_brp([0.1] * 1500, [6.0] * 1500, _CARD_START, "S"),
        "PLD": cpap_edf.build_pld({"Press.2s": [6.0] * 30}, _CARD_START, "S"),
        "SA2": cpap_edf.build_sa2([(0, 97, 64)], _CARD_START, "S"),
    }


def _plant_card(root, files):
    night = root / "20260830"
    night.mkdir(parents=True)
    for kind, edf in files.items():
        (night / f"20260830_230000_{kind}.edf").write_bytes(cpap_edf.write_edf(edf))
    return str(root)


def test_the_card_check_passes_a_card_with_every_recording_type(tmp_path):
    _assert_card_matches(_plant_card(tmp_path, _card_files()))


@pytest.mark.parametrize("absent", ["BRP", "PLD", "SA2"])
def test_the_card_check_names_a_recording_type_the_card_does_not_hold(tmp_path, absent):
    files = _card_files()
    del files[absent]
    with pytest.raises(AssertionError, match=f"yielded no {absent} file"):
        _assert_card_matches(_plant_card(tmp_path, files))


@pytest.mark.skipif(
    not os.path.isdir("/srv/tepna/captures/cpap/DATALOG"),
    reason="no reference card on this box — the dictionary cannot be re-checked here",
)
def test_the_dictionary_still_matches_the_real_card():
    """The one test that can catch the table going stale. Skips honestly rather than faking a card."""
    _assert_card_matches("/srv/tepna/captures/cpap/DATALOG")


def test_a_wrong_signal_COUNT_is_reported_before_the_field_walk():
    """A file with the right labels but a missing channel must not slip through on a zip() that
    silently stops at the shorter sequence."""
    short = [
        ("Pulse.1s", "bpm", "0.00", "300.00", "0", "300", "60"),
        ("SpO2.1s", "%", "0.00", "100.00", "0", "100", "60"),
    ]  # Crc16 absent
    diffs = cpap_edf.declaration_matches("SA2", short, cpap_edf_dict.TYPES)
    assert any("2 signals on disk, 3 in the dictionary" in d for d in diffs)


# ── THE WHOLE DICTIONARY, not only its SA2 row (Tern D1-D3, board #10966) ─────────────────────────
# `build_sa2` reproduces the SA2 declaration, so SA2's ranges are pinned by the round trip above.
# Every other type's ranges and every file and record count were free: a changed digit in the PLD or
# STR block raised nothing and no assertion read it. The values below came out of
# `tools/derive_edf_dict.py` reading the reference card, the same card the docstring names.
_DECLARED = {
    "BRP": (
        ("Flow.40ms", "L/s", "-2.00", "3.00", "-1000", "1500", "1500"),
        ("Press.40ms", "cmH2O", "0.00", "40.00", "0", "2000", "1500"),
        ("Crc16", "", "-32768.0", "32767.00", "-32768", "32767", "1"),
    ),
    "CSL": (
        ("EDF Annotations", "", "-32768.0", "32767.00", "-32768", "32767", "31"),
        ("Crc16", "", "-32768.0", "32767.00", "-32768", "32767", "1"),
    ),
    "EVE": (
        ("EDF Annotations", "", "-32768.0", "32767.00", "-32768", "32767", "31"),
        ("Crc16", "", "-32768.0", "32767.00", "-32768", "32767", "1"),
    ),
    "PLD": (
        ("MaskPress.2s", "cmH2O", "0.00", "40.00", "0", "2000", "30"),
        ("Press.2s", "cmH2O", "0.00", "50.00", "0", "2500", "30"),
        ("EprPress.2s", "cmH2O", "0.00", "30.00", "0", "1500", "30"),
        ("Leak.2s", "L/s", "0.00", "2.00", "0", "100", "30"),
        ("RespRate.2s", "bpm", "0.00", "90.00", "0", "450", "30"),
        ("TidVol.2s", "L", "0.00", "4.00", "0", "200", "30"),
        ("MinVent.2s", "L/min", "0.00", "30.00", "0", "240", "30"),
        ("Snore.2s", "", "0.00", "5.00", "0", "250", "30"),
        ("FlowLim.2s", "", "0.00", "1.00", "0", "100", "30"),
        ("Crc16", "", "-32768.0", "32767.00", "-32768", "32767", "1"),
    ),
    "SA2": (
        ("Pulse.1s", "bpm", "0.00", "300.00", "0", "300", "60"),
        ("SpO2.1s", "%", "0.00", "100.00", "0", "100", "60"),
        ("Crc16", "", "-32768.0", "32767.00", "-32768", "32767", "1"),
    ),
}

# `files` · `records` · `variants` · `record_seconds` · `header_bytes` · `reserved`, per type.
# `files` and `records` are FLOORS: the card read of 2026-12-02. The card writes each night, so a
# refreshed module holds higher counts and is right. The other four are declarations and stay equal.
_CARD = {
    "BRP": (386, 132849, 1, "60.00", "1024", "EDF"),
    "CSL": (395, 443, 1, "0.00", "768", "EDF+D"),
    "EVE": (395, 7180, 1, "0.00", "768", "EDF+D"),
    "PLD": (386, 132858, 1, "60.00", "2816", "EDF"),
    "SA2": (386, 132848, 1, "60.00", "1024", "EDF"),
    "STR": (1, 125, 1, "86400.00", "20224", "EDF"),
}

# The counts-per-unit STR declares. Many changed digits keep the gain inside this set, so the set is a
# shape check only; `_STR_DECLARED` below pins the rows.
_GAINS = (0.002, 0.02, 0.1, 0.125, 0.2, 1.0)

# STR's 78 rows, grouped by the declaration they share: (unit, phys_min, phys_max, dig_min, dig_max, spr).
# Read against the STR.edf header of the card on 2026-12-16: all 78 rows equal.
_STR_DECLARED = {
    ("", "0.00", "24836.00", "0", "24836", "1"): ("Date",),
    ("MINUTES", "0.00", "1440.00", "0", "1440", "20"): (
        "MaskOn",
        "MaskOff",
    ),
    ("", "0.00", "255.00", "0", "255", "1"): ("MaskEvents",),
    ("min.", "0.00", "1440.00", "0", "1440", "1"): (
        "Duration",
        "SpO2Thresh",
    ),
    ("", "0", "16", "0", "16", "1"): (
        "Mode",
        "S.AS.Comfort",
        "S.RampEnable",
        "S.EPR.ClinEnable",
        "S.EPR.EPREnable",
        "S.EPR.EPRType",
        "S.SmartStart",
        "S.PtAccess",
        "S.ABFilter",
        "S.Mask",
        "S.Tube",
        "S.ClimateControl",
        "S.HumEnable",
        "S.TempEnable",
        "HeatedTube",
        "Humidifier",
    ),
    ("cmH2O", "4.00", "20.00", "200", "1000", "1"): (
        "S.C.StartPress",
        "S.C.Press",
        "S.A.StartPress",
        "S.A.MaxPress",
        "S.A.MinPress",
        "S.AFH.StartPress",
        "S.AFH.MaxPress",
        "S.AFH.MinPress",
    ),
    ("min.", "5.00", "45.00", "5", "45", "1"): ("S.RampTime",),
    ("cmH2O", "1.00", "3.00", "50", "150", "1"): ("S.EPR.Level",),
    ("", "1.00", "8.00", "1", "8", "1"): ("S.HumLevel",),
    ("Celsius", "15.60", "30.00", "156", "300", "1"): ("S.Temp",),
    ("cmH2O", "-10.00", "45.00", "-500", "2250", "1"): (
        "BlowPress.95",
        "BlowPress.5",
    ),
    ("L/s", "-2.00", "3.00", "-1000", "1500", "1"): (
        "Flow.95",
        "Flow.5",
    ),
    ("L/s", "-4.00", "4.00", "-2000", "2000", "1"): ("BlowFlow.50",),
    ("mg/L", "0.00", "100.00", "0", "1000", "1"): ("AmbHumidity.50",),
    ("Celsius", "0.00", "100.00", "0", "1000", "1"): ("HumTemp.50",),
    ("Celsius", "0.00", "40.00", "0", "400", "1"): ("HTubeTemp.50",),
    ("%", "0.00", "100.00", "0", "1000", "1"): (
        "HTubePow.50",
        "HumPow.50",
    ),
    ("%", "0.00", "100.00", "0", "100", "1"): (
        "SpO2.50",
        "SpO2.95",
        "SpO2.Max",
    ),
    ("cmH2O", "0.00", "40.00", "0", "2000", "1"): (
        "MaskPress.50",
        "MaskPress.95",
        "MaskPress.Max",
    ),
    ("cmH2O", "0.00", "50.00", "0", "2500", "1"): (
        "TgtIPAP.50",
        "TgtIPAP.95",
        "TgtIPAP.Max",
    ),
    ("cmH2O", "0.00", "30.00", "0", "1500", "1"): (
        "TgtEPAP.50",
        "TgtEPAP.95",
        "TgtEPAP.Max",
    ),
    ("L/s", "0.00", "2.00", "0", "100", "1"): (
        "Leak.50",
        "Leak.95",
        "Leak.70",
        "Leak.Max",
    ),
    ("L/min", "0.00", "30.00", "0", "240", "1"): (
        "MinVent.50",
        "MinVent.95",
        "MinVent.Max",
    ),
    ("bpm", "0.00", "90.00", "0", "450", "1"): (
        "RespRate.50",
        "RespRate.95",
        "RespRate.Max",
    ),
    ("L", "0.00", "4.00", "0", "200", "1"): (
        "TidVol.50",
        "TidVol.95",
        "TidVol.Max",
    ),
    ("", "0.00", "240.00", "0", "2400", "1"): (
        "AHI",
        "HI",
        "AI",
        "OAI",
        "CAI",
        "UAI",
        "RIN",
    ),
    ("", "0.00", "1440.00", "0", "1440", "1"): ("CSR",),
    ("", "-32768.0", "32767.00", "-32768", "32767", "1"): ("Crc16",),
}


# STR's 78 channel names, in the card's own order.
_STR_LABELS = (
    "Date",
    "MaskOn",
    "MaskOff",
    "MaskEvents",
    "Duration",
    "Mode",
    "S.C.StartPress",
    "S.C.Press",
    "S.A.StartPress",
    "S.A.MaxPress",
    "S.A.MinPress",
    "S.AFH.StartPress",
    "S.AFH.MaxPress",
    "S.AFH.MinPress",
    "S.AS.Comfort",
    "S.RampEnable",
    "S.RampTime",
    "S.EPR.ClinEnable",
    "S.EPR.EPREnable",
    "S.EPR.Level",
    "S.EPR.EPRType",
    "S.SmartStart",
    "S.PtAccess",
    "S.ABFilter",
    "S.Mask",
    "S.Tube",
    "S.ClimateControl",
    "S.HumEnable",
    "S.HumLevel",
    "S.TempEnable",
    "S.Temp",
    "HeatedTube",
    "Humidifier",
    "BlowPress.95",
    "BlowPress.5",
    "Flow.95",
    "Flow.5",
    "BlowFlow.50",
    "AmbHumidity.50",
    "HumTemp.50",
    "HTubeTemp.50",
    "HTubePow.50",
    "HumPow.50",
    "SpO2.50",
    "SpO2.95",
    "SpO2.Max",
    "SpO2Thresh",
    "MaskPress.50",
    "MaskPress.95",
    "MaskPress.Max",
    "TgtIPAP.50",
    "TgtIPAP.95",
    "TgtIPAP.Max",
    "TgtEPAP.50",
    "TgtEPAP.95",
    "TgtEPAP.Max",
    "Leak.50",
    "Leak.95",
    "Leak.70",
    "Leak.Max",
    "MinVent.50",
    "MinVent.95",
    "MinVent.Max",
    "RespRate.50",
    "RespRate.95",
    "RespRate.Max",
    "TidVol.50",
    "TidVol.95",
    "TidVol.Max",
    "AHI",
    "HI",
    "AI",
    "OAI",
    "CAI",
    "UAI",
    "RIN",
    "CSR",
    "Crc16",
)


def test_the_dictionary_holds_the_SIX_types_the_card_wrote_and_no_other():
    assert set(cpap_edf_dict.TYPES) == {"BRP", "CSL", "EVE", "PLD", "SA2", "STR"}
    assert len(cpap_edf_dict.TYPES["STR"]["signals"]) == 78, "the summary block, all of it"


def test_the_STR_block_NAMES_its_78_channels_in_the_cards_own_order():
    assert tuple(s[0] for s in cpap_edf_dict.TYPES["STR"]["signals"]) == _STR_LABELS


@pytest.mark.parametrize("kind", sorted(_DECLARED))
def test_every_channel_of_a_RECORDING_type_declares_what_the_card_declared(kind):
    """SA2 alone was pinned, by `build_sa2`'s round trip. BRP, PLD, CSL and EVE were free."""
    assert cpap_edf_dict.TYPES[kind]["signals"] == _DECLARED[kind]


def _counts_hold(files, records, floor_files, floor_records):
    """A count of a LIVE card has one invariant: it does not fall under a number the card already
    reached. A lower count means a different card or a wipe. A higher count is one more night."""
    return files >= floor_files and records >= floor_records


def test_a_grown_card_count_holds_and_a_shrunk_one_does_not():
    """The floor itself, on stated numbers. An equality pin stood here before, and it could only red:
    over 92 nights the card moved 294 to 386 files for three types, every count of them right."""
    assert _counts_hold(386, 132849, 386, 132849), "the floor itself holds"
    assert _counts_hold(387, 132849, 386, 132849), "one more file is one more night"
    assert _counts_hold(386, 132850, 386, 132849), "one more record is the same night, longer"
    assert _counts_hold(478, 164500, 386, 132849), "92 more nights hold"
    assert not _counts_hold(385, 132849, 386, 132849), "one file under the floor is another card"
    assert not _counts_hold(386, 132848, 386, 132849), "one record under the floor is another card"
    assert not _counts_hold(385, 132850, 386, 132849), "more records never excuse fewer files"
    assert not _counts_hold(387, 132848, 386, 132849), "more files never excuse fewer records"


@pytest.mark.parametrize("kind", sorted(_CARD))
def test_every_type_declares_the_FILE_and_RECORD_counts_of_the_card_it_came_from(kind):
    """The counts are the evidence behind every claim about this container. 386 SA2 files is why the
    channel is known empty. A changed count is a changed claim, and nothing read them.

    THE CARD IS LIVE, so the two counts are held to a FLOOR and never to equality: the card wrote 92
    more nights between the first read and 2026-12-02, and an equality pin redded on every refresh of
    the module over data that was right. The variant count, the record length and the two header
    fields are declarations of the container. They do not grow, so they stay equal."""
    spec = cpap_edf_dict.TYPES[kind]
    floor_files, floor_records = _CARD[kind][:2]
    assert _counts_hold(spec["files"], spec["records"], floor_files, floor_records), (
        f"{kind}: {spec['files']} files / {spec['records']} records sit under the card floor "
        f"{floor_files} / {floor_records} — a different card, or a wipe"
    )
    declared = (
        spec["variants"],
        spec["record_seconds"],
        spec["header_const"]["header_bytes"],
        spec["header_const"]["reserved"],
    )
    assert declared == _CARD[kind][2:]
    assert spec["header_const"]["version"] == "0"
    if kind == "STR":
        # One file on the card, so its patient and recording lines are CONSTANT and recorded.
        assert spec["header_const"]["patient"] == "X X X X 02FB D197"
        assert spec["header_const"]["recording"] == ("Startdate 29-JUL-2026 X X X SRN=20000000001 MID=46 VID=3")
        assert "header_varies" not in spec, "one file varies from nothing"
    else:
        assert spec["header_varies"] == ["patient", "recording"], "recorded, never guessed"
        assert set(spec["header_const"]) == {"version", "header_bytes", "reserved"}


def test_every_STR_channel_declares_a_PARSEABLE_range_whose_gain_the_card_uses():
    """STR holds 78 summary channels and no round trip reaches them. Rather than transpose the
    block, this reads the invariant every row of it carries: both ranges parse, both run upward, and
    the implied counts-per-unit is one of the six STR declares."""
    checked = 0
    for label, _unit, pmin, pmax, dmin, dmax, spr in cpap_edf_dict.TYPES["STR"]["signals"]:
        assert label and label == label.strip(), label
        lo, hi, dlo, dhi = float(pmin), float(pmax), int(dmin), int(dmax)
        assert lo < hi and dlo < dhi, (label, pmin, pmax, dmin, dmax)
        assert int(spr) >= 1, (label, spr)
        gain = round((hi - lo) / (dhi - dlo), 6)
        assert gain in _GAINS, (label, gain, "not a gain this card declares")
        checked += 1
    assert checked == 78, "every row read, none skipped"


def test_every_STR_row_declares_the_unit_range_and_rate_the_card_declares():
    """The gain check passed a changed `Mode` range, a changed `MaskOn` unit and a changed `MaskOn`
    rate. This one compares the whole row."""
    want = {label: decl for decl, labels in _STR_DECLARED.items() for label in labels}
    got = {s[0]: s[1:] for s in cpap_edf_dict.TYPES["STR"]["signals"]}
    assert len(want) == 78
    assert got == want


@pytest.mark.parametrize(
    "j, field", list(enumerate(("label", "unit", "phys_min", "phys_max", "dig_min", "dig_max", "spr")))
)
def test_declaration_matches_reads_EVERY_field_of_a_row(j, field):
    """The other tests change only `dig_max`, so a matcher that read that field alone passed them."""
    want = cpap_edf_dict.TYPES["SA2"]["signals"]
    row = list(want[1])
    row[j] = "planted"
    diffs = cpap_edf.declaration_matches("SA2", [want[0], tuple(row), want[2]], cpap_edf_dict.TYPES)
    assert diffs == [f"SA2 sig[1] SpO2.1s {field}: disk='planted' dict={want[1][j]!r}"]


@pytest.mark.parametrize("kind", ["BRP", "CSL", "EVE", "PLD", "SA2", "STR"])
def test_declaration_matches_walks_EVERY_type_and_names_the_one_that_differs(kind):
    """The card test calls `declaration_matches` for BRP, PLD and SA2 only when the card is mounted,
    and the unit tests call it for SA2 alone. It must answer for all six, STR's 78 rows included."""
    declared = list(cpap_edf_dict.TYPES[kind]["signals"])
    assert cpap_edf.declaration_matches(kind, declared, cpap_edf_dict.TYPES) == []
    wrong = list(declared)
    first = list(wrong[0])
    first[5] = str(int(first[5]) + 1)  # one digital maximum off by one
    wrong[0] = tuple(first)
    diffs = cpap_edf.declaration_matches(kind, wrong, cpap_edf_dict.TYPES)
    assert len(diffs) == 1 and diffs[0].startswith(f"{kind} sig[0] {declared[0][0]} dig_max:"), diffs


# ── the SA2 axis: device-stamped like its BRP neighbour, or refused ──────────────────────────────────
class _Off:
    """Stands in for acq_evidence.ClockOffset — `measured` is `offset_sec is not None`, and
    `offset_sec` is POSITIVE when the DEVICE reads LATER than the reference."""

    def __init__(self, offset_sec):
        self.offset_sec = offset_sec

    @property
    def measured(self):
        return self.offset_sec is not None


def test_an_unmeasured_offset_REFUSES_rather_than_writing_an_unknown_axis():
    """`ClockOffset.unknown()` means nobody measured the difference. Writing anyway asserts an
    alignment that was never established, and the resulting EDF is well-formed and wrong by an
    unmeasured amount — the same fabrication `offset_for_envelope` refuses when it declines to render
    None as a zero."""
    with pytest.raises(ValueError, match="UNKNOWN"):
        cpap_edf.device_start_from_host((2026, 6, 13, 22, 0, 0), _Off(None))


def test_offset_ZERO_is_a_measured_result_and_must_NOT_refuse():
    """0.0 is a legitimate measurement — the clocks agreed. Treating it as absent is exactly the
    conflation `ClockOffset.measured` exists to prevent."""
    assert cpap_edf.device_start_from_host((2026, 6, 13, 22, 0, 0), _Off(0.0)) == (2026, 6, 13, 22, 0, 0)


def test_the_SIGN_is_pinned_not_just_the_magnitude():
    """🔴 A magnitude-only assertion passes under BOTH conventions, which is why this checks direction.

    `as11_clock` measures the AS11 ~21 min FAST, so `ClockOffset` carries ~ +1260 s and the instant
    the host calls 22:00:00 the device calls 22:21:00. Getting it backwards yields 21:39:00 — still a
    plausible clock story, and a 42-minute error against the BRP beside it."""
    got = cpap_edf.device_start_from_host((2026, 6, 13, 22, 0, 0), _Off(21 * 60))
    assert got == (2026, 6, 13, 22, 21, 0), "device reads LATER, so the device-axis start is LATER"
    assert got != (2026, 6, 13, 21, 39, 0), "sign inverted — this is the 42-minute failure"


def test_a_device_behind_the_host_moves_the_start_EARLIER():
    """The opposite sign must also hold, or the test above passes on a hard-coded addition."""
    assert cpap_edf.device_start_from_host((2026, 6, 13, 22, 0, 0), _Off(-90)) == (2026, 6, 13, 21, 58, 30)


def test_the_conversion_carries_across_a_day_boundary():
    """Civil-tuple arithmetic done by hand is where `t -= 86400` lives. This one goes through
    datetime, so the rollover is the library's problem rather than ours."""
    assert cpap_edf.device_start_from_host((2026, 6, 13, 23, 50, 0), _Off(20 * 60)) == (2026, 6, 14, 0, 10, 0)


def test_build_sa2_applies_NO_correction_of_its_own():
    """The builder stays a pure encoder: whatever start it is handed is what lands in the header. The
    axis decision belongs to the caller, once, at `device_start_from_host`."""
    edf = cpap_edf.build_sa2([(0, 95, 60)], (2026, 6, 13, 22, 21, 0), "S1", record_seconds=60)
    assert edf.starttime.strip() == "22.21.00"


def test_a_POPULATED_sa2_round_trips_through_our_own_reader():
    """The scaling arithmetic for REAL readings, which no other test reaches — every existing SA2 test
    exercises the sentinel path because every SA2 in the corpus is entirely sentinel.

    ⚠️ WHAT THIS DOES AND DOES NOT PROVE. It proves our encoder and decoder agree and that the declared
    ranges produce the physical values we intend. It does NOT prove the AS11 writes SpO2 as a plain
    integer percent — that is the standing `[INF]`, and it is unfalsifiable here: measured 2026-09-04
    across **267 SA2.edf**, every SpO2.1s and Pulse.1s channel decoded, **zero non-sentinel samples**.
    A round-trip against our own convention cannot settle the device's. Naming the limit in the test is
    the point; a green here must never be read as the encoding being confirmed."""
    samples = [(0, 97, 58), (1, 96, 59), (2, None, 60), (3, 95, None)]
    edf = cpap_edf.build_sa2(samples, (2026, 6, 13, 22, 21, 0), "S1", record_seconds=60)
    back = cpap_edf.read_edf(cpap_edf.write_edf(edf))

    got = {s.label.strip(): s.samples for s in back.signals if s.label.strip() in ("SpO2.1s", "Pulse.1s")}
    assert set(got) == {"SpO2.1s", "Pulse.1s"}, "both oximetry channels must survive the round trip"

    # 1:1 declared mapping: digital == physical percent / bpm, so a real reading is its own value.
    assert got["SpO2.1s"][:4] == [97, 96, cpap_edf.SA2_ABSENT, 95]
    assert got["Pulse.1s"][:4] == [58, 59, 60, cpap_edf.SA2_ABSENT]

    # and the two channels are independent — a missing SpO2 must not blank the pulse beside it
    assert got["Pulse.1s"][2] == 60, "sample 2 has no SpO2 but a real pulse"
    assert got["SpO2.1s"][3] == 95, "sample 3 has no pulse but a real SpO2"


# ── the two header CRCs the AS11 writes into the patient field ───────────────────────────────────────
def test_a_written_file_carries_BOTH_header_crcs_in_the_patient_field():
    """A real card writes `X X X X F69F D4BA`; this writer used to emit `X X X X`, so its output was
    well-formed and still distinguishable from a device file at byte 8 — an unstated exception to the
    module header's "byte-identical to what the device would have written".

    Measured over 1351 EDFs of all five types: crc1 = CCITT(hdr[0x19:256]) 1351/1351,
    crc2 = CCITT(signal block) 1351/1351, all-zeros control 0/1351."""
    edf = cpap_edf.build_sa2([(0, 97, 60)], (2026, 6, 13, 22, 21, 0), "S1", record_seconds=60)
    raw = cpap_edf.write_edf(edf)
    parts = raw[8:88].decode("latin1").split()
    assert parts[:4] == ["X", "X", "X", "X"], "the de-identified prefix must survive"
    assert len(parts) == 6, f"expected two CRC tokens after the prefix, got {parts}"

    ns = int(raw[252:256])
    hdr_bytes = 256 + ns * 256
    assert int(parts[4], 16) == cpap_edf.crc16_ccitt(raw[0x19:256]), "crc1 is over hdr[0x19:256]"
    assert int(parts[5], 16) == cpap_edf.crc16_ccitt(raw[256:hdr_bytes]), "crc2 is over the signal block"


def test_the_crc_range_starts_PAST_the_bytes_it_writes():
    """🔴 The property that makes this implementable at all. crc1 begins at byte 25 and the longest
    patient string ("X X X X F69F D4BA", 17 chars) ends at byte 24, so stamping the value cannot
    change the range that produced it. If the range ever moved down, the file would be self-
    invalidating and this test is what says so."""
    assert cpap_edf._CRC1_FROM == 0x19
    assert cpap_edf._CRC1_FROM >= 8 + len("X X X X FFFF FFFF"), (
        "the covered range must start past the longest patient string, or writing the CRC breaks it"
    )


def test_stamping_is_IDEMPOTENT_so_a_re_encode_does_not_drift():
    """Writing the CRC changes bytes 8..24, which crc1 does not cover — so encoding twice must give
    the same bytes. A drift here would mean every re-encode produced a different file."""
    edf = cpap_edf.build_sa2([(0, 95, 58)], (2026, 1, 2, 3, 4, 5), "S2", record_seconds=60)
    once = cpap_edf.write_edf(edf)
    twice = cpap_edf.write_edf(cpap_edf.read_edf(once))
    assert once == twice, "re-encoding a written file must be a fixed point"


def test_a_recording_with_no_records_still_carries_its_two_header_CRCs():
    """No record follows, but the signal HEADER block is there, so both CRCs have bytes to cover. The
    buffer is exactly `hdr_bytes` long: the edge of the length guard."""
    edf = cpap_edf.build_sa2([], (2026, 1, 1, 0, 0, 0), "S3", record_seconds=60)
    raw = cpap_edf.write_edf(edf)
    assert len(raw) == 1024 == int(raw[184:192]), "header only"
    crc1, crc2 = cpap_edf.crc16_ccitt(raw[0x19:256]), cpap_edf.crc16_ccitt(raw[256:1024])
    assert raw[8:88].decode("latin1").rstrip() == f"X X X X {crc1:04X} {crc2:04X}"


def test_a_buffer_shorter_than_its_header_is_returned_unstamped():
    """The length guard's other side: one byte short of the signal block, and nothing is written."""
    whole = cpap_edf.write_edf(cpap_edf.build_sa2([], (2026, 1, 1, 0, 0, 0), "S3", record_seconds=60))
    short = bytearray(whole[:1023])
    short[8:88] = b"X X X X".ljust(80)
    before = bytes(short)
    assert bytes(cpap_edf._stamp_header_crcs(short, 1024)) == before


def test_an_edf_with_NO_signals_is_returned_unstamped_rather_than_crashing():
    """The guard's other arc. `hdr_bytes == _MAIN` for a zero-signal Edf, so there is no signal block
    to hash and `crc2` has no meaning — the buffer comes back untouched instead of hashing an empty
    span and writing a confident-looking CRC over nothing.

    Reachable rather than defensive: `Edf(..., signals=[])` is constructible, and the coverage gate
    found this arc unexercised. A guard nothing drives is a guard nobody knows works."""
    empty = cpap_edf.Edf("0", "X X X X", "rec", "13.06.26", "23.14.33", "EDF", 0, "1.00", [])
    raw = cpap_edf.write_edf(empty)
    assert raw[8:88].decode("latin1").rstrip() == "X X X X", (
        "a zero-signal file must keep the bare patient field — there is nothing to checksum"
    )
    assert len(raw) == 256, "header only, no signal block"


def test_the_sa2_header_carries_every_constant_the_card_writes():
    """One leg pins the whole constructed header: the version literal, the de-identified patient field,
    the recording id with its own MID and VID, and both date fields. The serial test above reads the
    SRN alone, so a None or an off-by-one in any other position reached no assertion (#7413)."""
    edf = cpap_edf.build_sa2([(0, 95, 60)], (2026, 6, 13, 23, 14, 33), "SER9")
    assert edf.version == "0", "the EDF version field is the literal 0"
    assert edf.patient_id == "X X X X", "the SA2 patient field stays de-identified"
    assert edf.recording_id == "Startdate 13-JUN-2026 X X X SRN=SER9 MID=46 VID=3"
    assert edf.startdate == "13.06.26", "the startdate is DD.MM.YY"
    assert edf.starttime == "23.14.33", "the starttime is HH.MM.SS"
