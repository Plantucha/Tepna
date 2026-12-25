# tepna-capture — tests/test_loss_audit.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""The nightly loss ledger (CAPTURE-LOSS-PRECEDENCE-AUDIT R4): gaps in the primary stream attributed to
the journal line before them, minutes per cause per device, and ONE `night-loss` verdict — UNKNOWN with
the number until the owner sets a bar, never a bar this module invented."""

import datetime as dt
import json
import os
import statistics

import pytest

import loss_audit
import nightqc
import nights_index
import oxyii
import verdict

pytestmark = pytest.mark.usefixtures("no_host_journal")
from tests.test_verdict import js_validate

T0 = dt.datetime(2026, 9, 20, 22, 0, 0)


def _stream(path, holes, n=600, step=1.0, header="Phone timestamp;x"):
    """n rows at `step` s from T0, skipping the (start, end) second ranges in `holes`."""
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(header + "\n")
        for i in range(n):
            if any(a <= i * step < b for a, b in holes):
                continue
            fh.write((T0 + dt.timedelta(seconds=i * step)).isoformat(timespec="milliseconds") + ";1\n")


def _night(tmp_path, holes=((200, 320),), hr=62):
    d = tmp_path / "captures" / "2026-09-20"
    d.mkdir(parents=True)
    _stream(str(d / "Polar_H10_0284_20260920220000_ECG.txt"), holes)
    (d / "Polar_H10_0284_20260920220000_HR.txt").write_text("Phone timestamp;HR [bpm]\n" + T0.isoformat() + f";{hr}\n")
    return str(d)


DEV = [{"name": "Polar H10 0284", "model": "H10"}]


def test_stream_gaps_uses_the_cadence_cut_and_reports_span(tmp_path):
    d = _night(tmp_path, holes=((200, 320), (500, 503)))
    gaps, _delays, span, cut = _split(os.path.join(d, "Polar_H10_0284_20260920220000_ECG.txt"))
    assert cut == 5.0 and span == 599.0  # 1 s rows ⇒ cut 5 s; a 3 s hole is not a gap
    with open(os.path.join(d, "Polar_H10_0284_20260920220000_ECG.txt"), "a") as fh:
        fh.write("garbled row\n2026-09-20T22:10:00.000;1\n")  # a torn row is skipped; the stream goes on
    gaps2, _delays2, span2, _ = _split(os.path.join(d, "Polar_H10_0284_20260920220000_ECG.txt"))
    assert span2 == 600.0 and len(gaps2) == len(gaps)
    empty = os.path.join(d, "empty.txt")
    open(empty, "w").write("Phone timestamp;x\n# a comment before the first stamp\n")
    # ∅ no readable stamp ⇒ no span: None, never a measured 0.0 (Tern, board 2026-12-22)
    assert _split(empty) == ([], [], None, loss_audit._ni.GAP_S)
    assert [(g[0], g[1]) for g in gaps] == [(T0 + dt.timedelta(seconds=199), 121.0)]


def test_attribution_takes_the_last_journal_line_within_the_window_or_says_unattributed():
    gaps = [(T0 + dt.timedelta(seconds=199), 121.0), (T0 + dt.timedelta(seconds=400), 60.0)]
    ev = [(T0 + dt.timedelta(seconds=198), "daemon:not-worn drop"), (T0 + dt.timedelta(seconds=300), "link:dbus busy")]
    assert loss_audit.attribute(gaps, ev) == {"daemon:not-worn drop": 121 / 60, "unattributed": 1.0}
    assert loss_audit.attribute(gaps, None) == {"unattributed (no journal)": 181 / 60}
    assert loss_audit.attribute([], ev) == {}
    # the per-gap list is what the sum is made from: each gap keeps its start, length and cause, in order
    assert loss_audit.attribute_gaps(gaps, ev) == [
        (T0 + dt.timedelta(seconds=199), 121.0, "daemon:not-worn drop"),
        (T0 + dt.timedelta(seconds=400), 60.0, "unattributed"),
    ]
    assert loss_audit.attribute_gaps(gaps, None) == [
        (T0 + dt.timedelta(seconds=199), 121.0, "unattributed (no journal)"),
        (T0 + dt.timedelta(seconds=400), 60.0, "unattributed (no journal)"),
    ]


def test_read_journal_bins_the_box_lines_and_returns_none_when_journalctl_is_unavailable():
    class R:
        returncode = 0
        stdout = (
            "2026-09-21T23:23:31-04:00 vigil python[1]: 2026-09-21 23:23:31,037 INFO Polar H10 02849638: not worn for 180s — dropping the link to save battery\n"
            "2026-09-21T23:24:00-04:00 vigil python[1]: 2026-09-21 23:24:00,000 WARNING Polar Sense 0C301E3F link error: TimeoutError('x')\n"
            "2026-09-21T23:25:00-04:00 vigil python[1]: 2026-09-21 23:25:00,000 INFO Polar H10 02849638 link error: BleakDBusError('org.bluez.Error.InProgress')\n"
            "2026-09-21T23:26:00-04:00 vigil python[1]: 2026-09-21 23:26:00,000 INFO Polar H10 02849638 connected\n"  # a line with no cause bin
            "-- no entries --\n"
        )

    ev = loss_audit.read_journal("Polar H10 02849638", T0, T0 + dt.timedelta(hours=8), run=lambda *a, **k: R())
    assert ev == [
        (dt.datetime(2026, 9, 21, 23, 23, 31), "daemon:not-worn drop"),
        (dt.datetime(2026, 9, 21, 23, 25, 0), "link:dbus busy"),
    ]

    def boom(*a, **k):
        raise OSError("no journalctl")

    assert loss_audit.read_journal("x", T0, T0, run=boom) is None

    class Bad:
        returncode = 1
        stdout = ""

    assert loss_audit.read_journal("x", T0, T0, run=lambda *a, **k: Bad()) is None


def test_audit_night_names_the_daemon_as_the_cause_and_the_verdict_FAILS_with_the_number(tmp_path):
    d = _night(tmp_path)
    planted = [(T0 + dt.timedelta(seconds=199), "daemon:not-worn drop")]
    a = loss_audit.audit_night(d, DEV, journal=lambda name, since, until: planted)
    v = a["devices"]["Polar H10 0284"]
    assert v["fragments"] == 2 and v["lost_min"] == 2.0 and v["by_cause"] == {"daemon:not-worn drop": 2.0}
    assert v["worn_evidence"] is True and v["worn_lost_min"] == 2.0 and v["daemon_caused_min"] == 2.0
    # each gap by its local start, to the second — what `by_cause` sums, published so a consumer can count
    # only the gaps inside the worn interval
    # the entry gained provenance, additively: WHICH SIDE of the gap start the cause was found on, the
    # backward candidate kept as secondary evidence, any event deeper in the outage, and the fragment the
    # gap came from. `cause` is unchanged, which is the part that was ever the contract.
    assert v["gaps"] == [
        {
            "at": "2026-09-20T22:03:19",
            "s": 121.0,
            "cause": "daemon:not-worn drop",
            "cause_dir": "after",
            "backward_cause": "daemon:not-worn drop",
            "in_gap_cause": None,
            "file": "Polar_H10_0284_20260920220000_ECG.txt",
        }
    ]

    o = loss_audit.night_verdict(a, night_dir=d, commit="abc1234")
    verdict.validate(o)
    assert js_validate(o)["ok"]
    # CASCADE of the owner's 1 % bar (2026-09-29): this fixture loses 2.0 of ~2 min of worn span, which is
    # orders above the bar, so the verdict that used to be UNKNOWN-with-the-number is now FAIL-with-the-
    # number. The NUMBER is unchanged and still asserted; what changed is that there is now a bar to
    # compare it against. The daemon-cause text moved out of the reason with the "no bar" wording it was
    # attached to, and `result.daemon_caused_min` — which is the durable channel — is asserted instead.
    assert o["status"] == "FAIL", o["reason"]
    assert "of the worn span unrecorded (bar 1.0%)" in o["reason"] and "daemon:not-worn drop" in o["reason"]
    assert o["result"]["daemon_caused_min"] == 2.0
    # the DENOMINATOR is the worn span, never the file span. This leg read `v["span_min"]` and passed
    # only because this plant's worn interval covers the whole file; the substitution it relied on left
    # `night_verdict` on 2026-11-18, so the leg now names the quantity the fraction is defined over.
    assert o["result"]["worn_but_not_recorded_fraction"] == round(v["worn_lost_min"] / v["worn_span_min"], 4)
    assert o["result"]["by_device"]["Polar H10 0284"]["top_cause"] == "daemon:not-worn drop"
    assert o["population"] == {"checked": 1, "eligible": 1, "excluded": 0}


def test_devices_without_a_primary_are_excluded_and_a_night_with_none_is_NOT_RUN(tmp_path):
    d = _night(tmp_path)
    devs = DEV + [{"name": "Ring", "model": "O2Ring-S"}, {"name": "Muse", "model": "Athena"}, "junk"]
    a = loss_audit.audit_night(d, devs, journal=lambda *a: [])
    assert a["devices"]["Ring"]["file"] is None and "no primary file" in a["devices"]["Ring"]["reason"]
    assert a["devices"]["Muse"]["primary"] is None
    o = loss_audit.night_verdict(a, night_dir=d)
    assert o["population"] == {"checked": 1, "eligible": 3, "excluded": 2}
    empty = tmp_path / "captures" / "2026-09-19"
    empty.mkdir()
    o = loss_audit.night_verdict(loss_audit.audit_night(str(empty), DEV, journal=lambda *a: []), night_dir=str(empty))
    assert o["status"] == "NOT_RUN" and "no configured device left a primary stream" in o["reason"]
    o = loss_audit.night_verdict(loss_audit.audit_night(str(empty), [], journal=lambda *a: []), night_dir=str(empty))
    assert o["status"] == "NOT_RUN" and "no device is configured" in o["reason"]


def test_no_journal_is_said_not_hidden_and_worn_evidence_is_tri_state(tmp_path):
    d = _night(tmp_path, hr=0)  # the HR file carries no beat: not worn
    a = loss_audit.audit_night(d, DEV, journal=lambda *a: None)
    assert a["journal"].startswith("unavailable")
    v = a["devices"]["Polar H10 0284"]
    assert (
        v["by_cause"] == {"unattributed (no journal)": 2.0}
        and v["worn_evidence"] is False
        and v["worn_lost_min"] == 0.0
    )
    os.unlink(os.path.join(d, "Polar_H10_0284_20260920220000_HR.txt"))
    a = loss_audit.audit_night(d, DEV, journal=lambda *a: [])
    assert a["devices"]["Polar H10 0284"]["worn_evidence"] is None  # no evidence file at all ⇒ null, not False
    o = loss_audit.night_verdict(a, night_dir=d)
    # CASCADE of the 1 % bar: with no worn evidence the fraction is undefined, and an undefined fraction
    # cannot be compared against a bar — so this is NOT_APPLICABLE ("the criterion does not bind"), which
    # the verdict contract requires to carry `result: null`. Before the bar it was UNKNOWN with the
    # number, and the number was None. Both spellings say "not judged"; only this one says WHY.
    assert o["status"] == "NOT_APPLICABLE" and o["result"] is None
    assert "no device carried worn evidence" in o["reason"]
    # a garbled row is skipped, not fatal -- the column is still read, so the verdict is still ours to give
    hr = tmp_path / "captures" / "2026-09-20" / "Polar_H10_0284_20260920220000_HR.txt"
    hr.write_text("Phone timestamp;HR [bpm]\nx;notanumber\n1;0;3\nshort\n")
    assert loss_audit._has_worn_evidence(d, "H10") is False
    # a file that could not be OPENED examined nothing, so it reports null rather than "not worn"
    os.chmod(hr, 0)
    try:
        assert loss_audit._has_worn_evidence(d, "H10") is None
    finally:
        os.chmod(hr, 0o644)
    # ... and so does a header that names no such column, and an empty file
    hr.write_text("h\nx;notanumber\n1;0;3\nshort\n")
    assert loss_audit._has_worn_evidence(d, "H10") is None
    hr.write_text("")
    assert loss_audit._has_worn_evidence(d, "H10") is None
    assert loss_audit._has_worn_evidence(d, "Athena") is None


# The two column orders the corpus actually holds for `_PPI.txt`, headers verbatim off the box. The box
# wrote the first until 2026-08-05 and the second after; a positional reader of column 1 gets the beat
# interval from one and `sensor timestamp [ns]` -- 0 on every row ever written -- from the other.
_PPI_BOX = "Phone timestamp;sensor timestamp [ns];HR [bpm];PP-interval [ms];error estimate [ms];blocker;skin contact;skin contact supported"
_PPI_PHONE = "Phone Data RX timestamp;PP-interval [ms];error estimate [ms];blocker;contact;contact;hr [bpm]"


@pytest.mark.parametrize(
    "header,row",
    [
        (_PPI_BOX, "2026-08-04T23:00:57.020;0;0;393;30;1;1;1"),
        (_PPI_PHONE, "2026-08-19T22:33:10.377;363;30;1;1;1;0"),
    ],
    ids=["box-layout-through-2026-08-05", "phone-layout-after"],
)
def test_a_measured_beat_is_wear_evidence_in_either_PPI_column_order(tmp_path, header, row):
    """Both rows carry a real beat. Read positionally, the box row's column 1 is a fabricated 0 and the
    night -- 24 997 such rows on 2026-08-04 -- scored `worn_evidence: False`."""
    d = tmp_path / "captures" / "2026-08-04"
    d.mkdir(parents=True)
    (d / "Polar_VeritySense_0C30_20260804230037_PPI.txt").write_text(header + "\n" + row + "\n")
    assert loss_audit._has_worn_evidence(str(d), "VeritySense") is True


def test_an_empty_file_does_not_stop_the_search_and_a_later_file_still_vouches(tmp_path, monkeypatch):
    """An empty file cannot vouch, but it must not END the search either — the night's evidence is in
    the next file. The order is PINNED rather than left to the filesystem: `glob` gives no ordering
    guarantee, so without this the case only arises when the directory happens to enumerate the empty
    file first, and the test would pass vacuously on a machine that enumerates the other way."""
    d = tmp_path / "captures" / "2026-08-04"
    d.mkdir(parents=True)
    empty = d / "Polar_VeritySense_0C30_20260804000001_PPI.txt"
    beats = d / "Polar_VeritySense_0C30_20260804230037_PPI.txt"
    empty.write_text("")
    beats.write_text(_PPI_BOX + "\n2026-08-04T23:00:57.020;0;0;393;30;1;1;1\n")
    monkeypatch.setattr(loss_audit.glob, "glob", lambda _pat: [str(empty), str(beats)])
    assert loss_audit._has_worn_evidence(str(d), "VeritySense") is True


def test_a_single_smallest_positive_interval_is_still_a_measured_value(tmp_path):
    """The test is `> 0`, not `> 1`: the question is whether the device wrote a measurement, not
    whether the measurement is large. A PP-interval of exactly 1 ms is implausible and is still data."""
    d = tmp_path / "captures" / "2026-08-04"
    d.mkdir(parents=True)
    (d / "Polar_VeritySense_0C30_20260804230037_PPI.txt").write_text(
        _PPI_BOX + "\n2026-08-04T23:00:57.020;0;0;1;30;1;1;1\n"
    )
    assert loss_audit._has_worn_evidence(str(d), "VeritySense") is True


def test_an_undecodable_byte_does_not_lose_the_night(tmp_path):
    """Capture files are written live and a torn write can leave a byte that is not valid UTF-8. The
    reader opens with errors="replace" so such a file is still READ; without it the decode raises
    UnicodeDecodeError, which is not an OSError and would escape the handler entirely."""
    d = tmp_path / "captures" / "2026-08-04"
    d.mkdir(parents=True)
    f = d / "Polar_VeritySense_0C30_20260804230037_PPI.txt"
    f.write_bytes(
        _PPI_BOX.encode() + b"\n2026-08-04T23:00:57.020;0;0;\xff\xfe;30;1;1;1"
        b"\n2026-08-04T23:00:58.020;0;0;393;30;1;1;1\n"
    )
    assert loss_audit._has_worn_evidence(str(d), "VeritySense") is True


def test_a_PPI_file_of_nothing_but_absent_intervals_is_not_wear_evidence(tmp_path):
    """The other direction: the column is found and every value in it is absent. That IS a verdict."""
    d = tmp_path / "captures" / "2026-08-04"
    d.mkdir(parents=True)
    (d / "Polar_VeritySense_0C30_20260804230037_PPI.txt").write_text(
        _PPI_BOX + "\n" + "\n".join("2026-08-04T23:00:57.020;0;0;0;30;1;1;1" for _ in range(3)) + "\n"
    )
    assert loss_audit._has_worn_evidence(str(d), "VeritySense") is False


def test_wear_by_device_keys_by_name_and_omits_what_it_cannot_judge(tmp_path, monkeypatch):
    """The mapping `nightqc.summarize` consumes. A device with no model, an unknown model, or a
    non-dict entry is ABSENT rather than present with a null — `nightqc` reads a missing key as "not
    determined", and an entry saying nothing is one more thing that can be mistaken for a measurement."""
    d = tmp_path / "captures" / "2026-09-20"
    d.mkdir(parents=True)
    monkeypatch.setattr(
        loss_audit,
        "wear_ends",
        lambda night_dir, model, address: {"available": True, "model": model, "address": address, "dir": night_dir},
    )
    out = loss_audit.wear_by_device(
        str(d),
        [
            "not a dict",  # junk → skipped, not fatal — and the devices after it are still read
            {"name": "Athena", "model": "Athena-9"},  # unknown model → no wear rule → omitted
            {"name": "H10 chest", "model": "H10", "address": "AA:BB:CC:DD:EE:01"},  # named → keyed by the name
            {"name": "No model"},  # no model at all → omitted
            {"model": "VeritySense"},  # unnamed → keyed by the model, as audit_night does
        ],
    )
    assert set(out) == {"H10 chest", "VeritySense"}
    assert out["H10 chest"]["model"] == "H10" and out["VeritySense"]["model"] == "VeritySense"
    # the address reaches the WORN.csv reader; a device the config gives none passes None, never ""
    assert out["H10 chest"]["address"] == "AA:BB:CC:DD:EE:01" and out["VeritySense"]["address"] is None
    assert out["H10 chest"]["dir"] == str(d)
    assert loss_audit.wear_by_device(str(d), []) == {} and loss_audit.wear_by_device(str(d), None) == {}


def test_write_night_puts_both_files_beside_the_summary_and_a_crash_is_UNKNOWN(tmp_path, monkeypatch):
    d = _night(tmp_path)
    o = loss_audit.write_night(d, DEV, commit="abc1234", journal=lambda *a: [])
    assert json.load(open(os.path.join(d, "LOSS-AUDIT.json")))["night"] == "2026-09-20"
    # CASCADE of the 1 % bar: the same fixture as above, so FAIL. The crash path below is STILL UNKNOWN,
    # and that is the distinction this test exists for — an audit that threw decided nothing, which is a
    # different thing from an audit that measured a loss above the bar.
    assert json.load(open(os.path.join(d, "LOSS-VERDICT.json")))["gate"] == "night-loss" and o["status"] == "FAIL"
    monkeypatch.setattr(loss_audit, "audit_night", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("disk gone")))
    o = loss_audit.write_night(d, DEV, journal=lambda *a: [])
    assert o["status"] == "UNKNOWN" and "RuntimeError: disk gone" in o["reason"]
    monkeypatch.setattr(loss_audit._verdict, "write", lambda p, o: (_ for _ in ()).throw(OSError("ro")))
    assert (
        loss_audit.write_night(d, DEV, journal=lambda *a: [])["gate"] == "night-loss"
    )  # returned even when the file cannot be written


def test_an_unreadable_primary_and_a_night_name_that_is_not_a_date(tmp_path, monkeypatch):
    d = _night(tmp_path)
    # `stream_scan`, not `stream_gaps_split`: the audit needs each fragment's ENDPOINTS to judge a
    # boundary, so that is the call it makes. Same contract — an unreadable primary does not end the night.
    monkeypatch.setattr(loss_audit, "stream_scan", lambda p: (_ for _ in ()).throw(OSError("eio")))
    a = loss_audit.audit_night(d, DEV, journal=lambda *a: [])
    assert "unreadable" in a["devices"]["Polar H10 0284"]["reason"]
    odd = tmp_path / "captures" / "not-a-date"
    odd.mkdir()
    assert loss_audit.audit_night(str(odd), DEV, journal=lambda *a: [])["night"] == "not-a-date"


def test_the_sample_object_is_corpus_free_and_valid_under_both_validators():
    o = loss_audit.sample_object()
    verdict.validate(o)
    # CASCADE of the 1 % bar: the sample's own numbers (2.0 min lost of a 10.0 min worn span = 20 %) are a
    # FAIL against it. The numbers are NOT retuned to make the sample read green — a sample tuned to pass
    # its own gate would be documentation of nothing — so the shipped example now demonstrates a real
    # reason string, which is more use to a reader than UNKNOWN was.
    assert js_validate(o)["ok"] and o["gate"] == "night-loss" and o["status"] == "FAIL"
    assert o["result"]["daemon_caused_min"] == 2.0 and o["result"]["by_device"]["Polar H10 SAMPLE"]["fragments"] == 2
    assert o["result"]["journal_shape"] is None, "a synthetic night HAS no journal — never a zeroed shape (§∅)"


def test_the_SAMPLE_FIXTURE_carries_the_properties_the_verdict_cannot_hold(tmp_path):
    """Measured on the BYTES, because the verdict publishes the hole's LENGTH and nothing else about the
    layout: 2.0 min lost of a 10.0 min worn span, in two fragments. Move the hole, shift the start, drop
    the first row or step the planted line and every one of those numbers still reads the same — which is
    why twenty-seven mutations of this layout survived the mutation gate while `sample_object` was the
    only way in (residue 2026-10-13-sixty-three-mutants-survive-the-sidecar-note-and-the-journal-shape).

    The same split `solid_night.sample_night` made, held the same way."""
    night = tmp_path / loss_audit.SAMPLE_NIGHT
    night.mkdir()
    devices, readers = loss_audit.sample_night(str(night))
    assert devices == [loss_audit.SAMPLE_DEVICE] and devices[0] is not loss_audit.SAMPLE_DEVICE, (
        "one device, and a COPY of it — the caller passes this list into an audit that may annotate it"
    )

    lines = (night / f"{loss_audit.SAMPLE_BASE}_ECG.txt").read_text(encoding="utf-8").splitlines()
    assert lines[0] == "Phone timestamp;x"
    rows = lines[1:]

    # 1 · THE START COMES FROM THE FILENAME, NEVER FROM A SECOND LITERAL. The 14-digit stamp in the base
    # name is the declared start (Clock Contract §4, anchor rule 2); taking it from row 0 instead would
    # make row 0 correct by construction and let the fixture disagree with its own name.
    t0 = dt.datetime.strptime(loss_audit.SAMPLE_BASE.rsplit("_", 1)[1], "%Y%m%d%H%M%S")
    stamps = [dt.datetime.fromisoformat(r.split(";")[0]) for r in rows]
    assert stamps[0] == t0, f"row 0 is the declared start: {stamps[0]} vs {t0}"
    assert all(r.split(";")[1] == "1" for r in rows), "one constant sample value — this fixture is a CLOCK"

    # 2 · `SAMPLE_ROWS` SECONDS AT 1 Hz, both ends on the nominal, so the worn span is a length and not a
    # rounding: the last recorded second is `SAMPLE_ROWS - 1`, and 600 s is the 10.0 min the verdict names.
    recorded = {int((s - t0).total_seconds()) for s in stamps}
    assert len(recorded) == len(stamps), "no second is recorded twice"
    assert min(recorded) == 0 and max(recorded) == loss_audit.SAMPLE_ROWS - 1, (min(recorded), max(recorded))
    assert all((s - t0).total_seconds() == float(int((s - t0).total_seconds())) for s in stamps), stamps[:3]

    # 3 · ONE HOLE, HALF-OPEN, STRICTLY INSIDE THE SPAN. Strictly inside is what makes it a TEAR: a hole
    # touching either end is a short recording, which is a different finding and two fragments fewer.
    lo, hi = loss_audit.SAMPLE_HOLE
    assert 0 < lo < hi < loss_audit.SAMPLE_ROWS, loss_audit.SAMPLE_HOLE
    assert recorded == set(range(0, lo)) | set(range(hi, loss_audit.SAMPLE_ROWS)), sorted(recorded)[:5]
    assert (hi - lo) / 60.0 == 2.0, "the hole IS the 2.0 min the verdict publishes"

    # 4 · THE DROP LINE SITS ON THE LAST RECORDED SECOND BEFORE THE HOLE — one second earlier and it is a
    # line about nothing; one second later and it falls INSIDE the gap it is meant to explain. Either way
    # the cause the verdict names stops being attributable to the tear.
    assert loss_audit.SAMPLE_PLANTED_S == lo - 1 and loss_audit.SAMPLE_PLANTED_S in recorded, lo
    assert readers["journal"]("Polar H10 SAMPLE", t0, t0) == [
        (t0 + dt.timedelta(seconds=lo - 1), loss_audit.SAMPLE_PLANTED_CAUSE)
    ], readers["journal"]("Polar H10 SAMPLE", t0, t0)

    # 5 · THE SHAPE READER RETURNS `None`, AND IT TRAVELS WITH THE NIGHT. A synthetic night has no
    # journal, so `None` is the honest value (§∅) and the only deterministic one. `0` here, or falling
    # through to the real reader, both survived while this was wired at the call site: rig-x870 answers
    # `journalctl -u tepna-capture` with nothing, so "nobody looked" and "looked, found nothing" read
    # alike — and on the capture box itself they would not.
    assert readers["journal_shape_of"](t0, t0) is None, readers["journal_shape_of"](t0, t0)
    assert set(readers) == {"journal", "journal_shape_of"}, readers

    # 6 · THE HR FILE IS WHAT MAKES THE SPAN WORN — one row, at the start, so the wear window covers the
    # tear. Without it there is nothing "worn but not recorded" and the whole sample reads as no finding.
    hr = (night / f"{loss_audit.SAMPLE_BASE}_HR.txt").read_text(encoding="utf-8").splitlines()
    assert hr == ["Phone timestamp;HR [bpm]", f"{t0.isoformat(timespec='milliseconds')};{loss_audit.SAMPLE_HR_BPM}"], hr


def test_the_SAMPLE_FIXTURE_DECLARES_ITS_ENCODING_on_both_of_its_writes(tmp_path):
    """`encoding="utf-8"` -> `None` / dropped, on both files `sample_night` writes.

    The sample is the corpus-free object the adoption gate publishes, so it must read the same on this
    box and on a `C`-locale systemd unit. `encoding=None` takes `locale.getencoding()` instead, and
    every byte this fixture writes is ASCII, so nothing raises and no byte moves here — the wrong codec
    would surface the day a non-ASCII device name reaches a sample line, which is too late for a gate
    object. The declaration is the property; the test observes the DECLARATION.

    CPython resolves the default encoding in C, so no in-process patch reaches it; `-X
    warn_default_encoding -W error::EncodingWarning` is the supported lever and asserts on the CALL.
    Same two rules as the siblings in test_solid_night.py and test_solid_night_inputs.py:
    IN-PROCESS FIRST (mutmut selects a mutant's tests from coverage and a subprocess is invisible to
    the tracer, so without the direct call this never runs against the mutants it kills), and NO
    `env=` (the child must inherit `MUTANT_UNDER_TEST`, or it runs the original function however the
    parent was mutated)."""
    import subprocess
    import sys

    night = tmp_path / loss_audit.SAMPLE_NIGHT
    night.mkdir()
    devices, readers = loss_audit.sample_night(str(night))
    assert devices == [loss_audit.SAMPLE_DEVICE] and set(readers) == {"journal", "journal_shape_of"}
    src = (
        "import loss_audit\n"
        f"devices, readers = loss_audit.sample_night({str(night)!r})\n"
        "assert devices and set(readers) == {'journal', 'journal_shape_of'}, (devices, readers)\n"
    )
    r = subprocess.run(
        [sys.executable, "-X", "warn_default_encoding", "-W", "error::EncodingWarning", "-c", src],
        capture_output=True,
        text=True,
        cwd=os.path.dirname(os.path.abspath(loss_audit.__file__)),
    )
    assert r.returncode == 0, r.stderr[-600:]


def test_stream_gaps_reads_the_ring_s_own_csv_layout(tmp_path):
    p = tmp_path / "Wellue_O2Ring-S_S8AW_20260920220000_SPO2.csv"
    rows = ["Time,Oxygen Level,Pulse Rate,Motion"]
    for i in range(0, 300):
        if 100 <= i < 160:
            continue
        rows.append((T0 + dt.timedelta(seconds=i)).strftime("%H:%M:%S %d/%m/%Y") + ",96,62,0")
    p.write_text("\n".join(rows) + "\n")
    gaps, _delays, span, cut = _split(str(p))
    assert span == 299.0 and len(gaps) == 1 and gaps[0][1] == 61.0


# the two attribution blind spots measured on the box 2026-09-23 (28 nights): a clock re-sync pauses live
# capture and matched no bin (147 H10 min read `unattributed`), and the offline-op pause line carries only
# the ADDRESS (8,369 of 8,956), so a name-only filter never saw it. Line shapes are the box's own.
_ADDR = "AA:BB:CC:00:00:01"
_RESYNC = (
    "2026-09-20T22:03:17-04:00 vigil python[1]: 2026-09-20 22:03:17,548 WARNING Polar H10 0284 device clock is"
    " -29.2s off host (tolerance 2.0s) — re-syncing\n"
)
_PAUSED = (
    f"2026-09-20T22:06:37-04:00 vigil python[1]: 2026-09-20 22:06:37,848 INFO Polar {_ADDR}: offline-recording op"
    " — live capture paused\n"
)
_OTHER = (
    "2026-09-20T22:08:17-04:00 vigil python[1]: 2026-09-20 22:08:17,000 INFO Polar AA:BB:CC:00:00:02:"
    " offline-recording op — live capture paused\n"
)


def _journal_of(text):
    class R:
        returncode = 0
        stdout = text

    return lambda keys, since, until: loss_audit.read_journal(keys, since, until, run=lambda *a, **k: R())


def test_a_clock_resync_is_the_daemon_tearing_its_own_recording_not_an_unattributed_gap(tmp_path):
    d = _night(tmp_path, holes=((200, 290),))  # the gap opens at T0+199 s, 2 s after the re-sync line
    a = loss_audit.audit_night(d, DEV, journal=_journal_of(_RESYNC))
    v = a["devices"]["Polar H10 0284"]
    assert v["by_cause"] == {"daemon:clock re-sync": 1.5} and v["daemon_caused_min"] == 1.5


def test_an_address_only_pause_line_attributes_to_the_device_it_names_and_to_no_other(tmp_path):
    d = _night(tmp_path, holes=((400, 460), (500, 560)))  # T0+399 s after OUR pause; T0+499 s after ANOTHER's
    dev = [{"name": "Polar H10 0284", "model": "H10", "address": _ADDR}]
    a = loss_audit.audit_night(d, dev, journal=_journal_of(_PAUSED + _OTHER))
    assert a["devices"]["Polar H10 0284"]["by_cause"] == {"daemon:pull paused live": 1.0, "unattributed": 1.0}
    # the same night with no address configured: the pause line is invisible, as it was on every corpus night
    a = loss_audit.audit_night(d, DEV, journal=_journal_of(_PAUSED + _OTHER))
    assert a["devices"]["Polar H10 0284"]["by_cause"] == {"unattributed": 2.0}


def test_read_journal_takes_a_name_or_every_key_and_ignores_an_empty_one():
    class R:
        returncode = 0
        stdout = _RESYNC + _PAUSED + _OTHER

    def causes(keys):
        return [c for _, c in loss_audit.read_journal(keys, T0, T0, run=lambda *a, **k: R())]

    assert causes("Polar H10 0284") == ["daemon:clock re-sync"]
    assert causes(("Polar H10 0284", _ADDR)) == ["daemon:clock re-sync", "daemon:pull paused live"]
    assert causes(("Polar H10 0284", "")) == ["daemon:clock re-sync"]


# #2977's diff-scoped mutation run mutated audit_night and read_journal WHOLE (a changed line puts the
# function in scope) and 49 mutants survived — behaviour the original tests never observed. Each test
# below names the survivors it kills.


def test_the_journal_window_is_the_night_minus_6h_to_the_band_end_and_a_trailing_slash_is_the_same_night(tmp_path):
    # kills: the rstrip("/") mutants, the ±6 h / band-end window mutants, the undated-night midnight mutants
    d = _night(tmp_path)
    seen = []
    a = loss_audit.audit_night(d + "/", DEV, journal=lambda keys, since, until: seen.append((since, until)) or [])
    assert a["night"] == "2026-09-20"
    assert seen == [(dt.datetime(2026, 9, 19, 18, 0), dt.datetime(2026, 9, 21, 10, 0, 3))]
    odd = tmp_path / "captures" / "not-a-date"
    odd.mkdir()
    _stream(str(odd / "Polar_H10_0284_20260920220000_ECG.txt"), ())
    seen.clear()
    loss_audit.audit_night(str(odd), DEV, journal=lambda keys, since, until: seen.append((since, until)) or [])
    # an undated night has NO window — the journal is never asked (Clock Contract §2.6: never now)
    assert seen == []


def test_the_journal_is_asked_for_the_name_alone_or_the_name_and_the_address(tmp_path):
    d = _night(tmp_path)
    keys = []
    j = lambda k, since, until: keys.append(k) or []  # noqa: E731
    a = loss_audit.audit_night(d, DEV, journal=j)
    loss_audit.audit_night(d, [{"name": "Polar H10 0284", "model": "H10", "address": _ADDR}], journal=j)
    assert keys == ["Polar H10 0284", ("Polar H10 0284", _ADDR)]
    assert a["journal"] == "read"  # a journal that answered is said to have been read


def test_published_numbers_are_rounded_exactly_and_causes_are_ordered_by_minutes(tmp_path):
    # kills: span/lost/worn_lost rounding (round(x, None) is an INT — 10 == 10.0 would pass), the by_cause
    # sort key. Span 590 s = 9.8 min; gaps 31 s (first, alphabetically first) and 101 s (second).
    d = tmp_path / "captures" / "2026-09-20"
    d.mkdir(parents=True)
    _stream(str(d / "Polar_H10_0284_20260920220000_ECG.txt"), ((100, 130), (200, 300)), n=591)
    (d / "Polar_H10_0284_20260920220000_HR.txt").write_text("Phone timestamp;HR [bpm]\n" + T0.isoformat() + ";62\n")
    planted = [
        (T0 + dt.timedelta(seconds=98), "daemon:clock re-sync"),
        (T0 + dt.timedelta(seconds=198), "link:dbus busy"),
    ]
    v = loss_audit.audit_night(str(d), DEV, journal=lambda *a: planted)["devices"]["Polar H10 0284"]
    assert v["span_min"] == 9.8 and v["lost_min"] == 2.2 and v["worn_lost_min"] == 2.2
    assert all(type(v[k]) is float for k in ("span_min", "lost_min", "worn_lost_min"))
    assert list(v["by_cause"].items()) == [("link:dbus busy", 1.7), ("daemon:clock re-sync", 0.5)]


def test_the_gap_cut_is_published_to_two_decimals(tmp_path):
    # kills the round(cut, 2) mutants: a 0.457 s cadence gives a cut with a third decimal
    d = tmp_path / "captures" / "2026-09-20"
    d.mkdir(parents=True)
    p = str(d / "Polar_H10_0284_20260920220000_ECG.txt")
    _stream(p, (), n=300, step=0.457)
    cut = loss_audit._ni._cadence_gap(p)
    assert round(cut, 2) != round(cut, 3)  # the fixture can tell the mutants apart (else this test is vacuous)
    v = loss_audit.audit_night(str(d), DEV, journal=lambda *a: [])["devices"]["Polar H10 0284"]
    assert v["gap_cut_s"] == round(cut, 2) and type(v["gap_cut_s"]) is float


def test_the_largest_primary_is_audited_and_an_unreadable_one_does_not_end_the_night(tmp_path, monkeypatch):
    d = _night(tmp_path)
    # a SMALLER file that sorts LAST: max(files) without the size key would pick it
    _stream(os.path.join(d, "Polar_H10_0284_20260920235959_ECG.txt"), (), n=5)
    a = loss_audit.audit_night(d, DEV, journal=lambda *a: [])
    assert a["devices"]["Polar H10 0284"]["file"] == "Polar_H10_0284_20260920220000_ECG.txt"
    _stream(os.path.join(d, "Wellue_O2Ring-S_S8_20260920220000_SPO2.csv"), ())
    real = loss_audit.stream_scan

    def eio_for_the_h10(p):
        if "H10" in os.path.basename(p):
            raise OSError("eio")
        return real(p)

    monkeypatch.setattr(loss_audit, "stream_scan", eio_for_the_h10)
    devs = DEV + [{"name": "Ring", "model": "O2Ring-S"}]
    a = loss_audit.audit_night(d, devs, journal=lambda *a: [])
    assert "unreadable" in a["devices"]["Polar H10 0284"]["reason"] and a["devices"]["Ring"]["fragments"] == 1


def test_read_journal_asks_journalctl_for_exactly_the_capture_unit_and_the_window():
    calls = []

    class R:
        returncode = 0
        stdout = ""

    def run(*a, **k):
        calls.append((a, k))
        return R()

    loss_audit.read_journal("x", T0, T0 + dt.timedelta(hours=1), run=run)
    assert calls == [
        (
            (
                [
                    "journalctl",
                    "-u",
                    "tepna-capture",
                    "--no-pager",
                    "-o",
                    "short-iso",
                    "--since",
                    "2026-09-20 22:00:00",
                    "--until",
                    "2026-09-20 23:00:00",
                ],
            ),
            {"capture_output": True, "text": True, "timeout": 120},
        )
    ]


def test_a_junk_entry_or_an_unknown_model_does_not_end_the_night_and_absent_wear_evidence_is_null(tmp_path):
    # kills the `continue` → `break` mutants on the two early skips (the original test put them LAST, where
    # a break is invisible), and the no-evidence branch of worn_lost_min
    d = _night(tmp_path)
    a = loss_audit.audit_night(d, ["junk", {"name": "Muse", "model": "Athena"}] + DEV, journal=lambda *a: [])
    assert a["devices"]["Polar H10 0284"]["fragments"] == 2
    v = a["devices"]["Polar H10 0284"]
    assert v["worn_evidence"] is True and v["worn_lost_min"] == 2.0
    os.unlink(os.path.join(d, "Polar_H10_0284_20260920220000_HR.txt"))
    v = loss_audit.audit_night(d, DEV, journal=lambda *a: [])["devices"]["Polar H10 0284"]
    assert v["worn_evidence"] is None and v["worn_lost_min"] is None
    # a file whose named column was read and held nothing but absent values IS a "not worn" verdict ...
    (tmp_path / "captures" / "2026-09-20" / "Polar_H10_0284_20260920220000_HR.txt").write_text(
        "Phone timestamp;HR [bpm]\n1;0\n"
    )
    v = loss_audit.audit_night(d, DEV, journal=lambda *a: [])["devices"]["Polar H10 0284"]
    assert v["worn_evidence"] is False and v["worn_lost_min"] == 0.0 and type(v["worn_lost_min"]) is float
    # ... where one whose header names no such column examined nothing, and says so
    (tmp_path / "captures" / "2026-09-20" / "Polar_H10_0284_20260920220000_HR.txt").write_text("h\n1;0\n")
    v = loss_audit.audit_night(d, DEV, journal=lambda *a: [])["devices"]["Polar H10 0284"]
    assert v["worn_evidence"] is None and v["worn_lost_min"] is None


# ── WEAR ENDS ─────────────────────────────────────────────────────────────────────────────────────
# Synthetic files at low rates (epoch_stats is rate-agnostic), shaped on the measured nights: a worn H10
# at a small sd with an off-body tail ~12x above it (2026-09-23: 80 µV → 1 100–2 200 µV); a Verity whose
# final epoch carries the removal burst.
import math as _m

W0 = dt.datetime(2026, 9, 23, 23, 0, 0)


def _wave(
    path, secs, fs, amp_of, header="Phone timestamp;sensor timestamp [ns];timestamp [ms];ecg [uV]", t0=W0, cols=1
):
    """`secs` seconds of rows at `fs`; `amp_of(t)` gives the sample amplitude at second t (a sine, so the
    epoch sd is amp/√2). `cols` = 1 writes one value in column 3; 3 writes an ACC-like x;y;z in columns 2–4."""
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(header + "\n")
        for i in range(int(secs * fs)):
            t = i / fs
            v = amp_of(t) * _m.sin(2 * _m.pi * 1.3 * t)
            stamp = (t0 + dt.timedelta(seconds=t)).isoformat(timespec="milliseconds")
            if cols == 1:
                fh.write(f"{stamp};0;0;{v:.3f}\n")
            else:
                # gravity on z, the motion on x AND z: an arm that moves changes |a|, which is what the rule reads
                fh.write(f"{stamp};0;{v:.3f};0;{1000 + v:.3f}\n")


def _ppg(path, secs, fs, amb_sd_of, t0=W0):
    """A Verity-shaped PPG: ambient in column 5, oscillating with amplitude amb_sd_of(t)·√2 around -180."""
    with open(path, "w", encoding="utf-8") as fh:
        fh.write("Phone timestamp;sensor timestamp [ns];channel 0;channel 1;channel 2;ambient\n")
        for i in range(int(secs * fs)):
            t = i / fs
            a = -180 + amb_sd_of(t) * _m.sqrt(2) * _m.sin(2 * _m.pi * 0.9 * t)
            fh.write(
                f"{(t0 + dt.timedelta(seconds=t)).isoformat(timespec='milliseconds')};0;400000;400000;400000;{a:.2f}\n"
            )


def test_h10_tail_calls_a_sustained_off_body_tail_and_publishes_its_own_margin():
    worn = [80.0] * 100
    assert loss_audit.h10_tail(worn + [800.0] * 6) == {
        "epochs": 106,
        "trailing_off_epochs": 6,
        "tail_off": True,
        "max_worn_run": 0,
    }
    # one epoch short of the rule is NOT a doff — the boundary is the run length, stated at 6
    assert loss_audit.h10_tail(worn + [800.0] * 5)["tail_off"] is False
    # exactly 5x the median counts (>=); just under does not
    assert loss_audit.h10_tail(worn + [400.0] * 6)["tail_off"] is True
    assert loss_audit.h10_tail(worn + [399.0] * 6)["trailing_off_epochs"] == 0
    # the worn run is counted OUTSIDE the trailing run, so the margin is visible on every block
    mid = worn[:50] + [600.0] * 4 + worn[50:] + [900.0] * 7
    assert loss_audit.h10_tail(mid) == {"epochs": 111, "trailing_off_epochs": 7, "tail_off": True, "max_worn_run": 4}
    assert loss_audit.h10_tail(worn[:59]) is None  # no baseline under 10 min
    assert loss_audit.h10_tail([0.0] * 80) is None  # no variance to judge against


def test_verity_end_rule_and_the_named_reasons():
    assert loss_audit.verity_end_doff(1.5, None) is True
    assert loss_audit.verity_end_doff(None, 150.0) is True
    assert loss_audit.verity_end_doff(1.49, 149.9) is False
    assert loss_audit.verity_end_doff(0.96, 139.5) is False  # the held-out miss, 2026-09-19 06:04, as recorded
    assert loss_audit.verity_end_doff(None, None) is None
    assert loss_audit.end_reason(True, None) == "doff"
    assert loss_audit.end_reason(True, 30.0) == "doff"  # a removal is a removal even if re-worn soon
    assert loss_audit.end_reason(False, 1800.0) == "link-loss"
    assert loss_audit.end_reason(None, 90.0) == "link-loss"
    assert loss_audit.end_reason(False, 1801.0) == "quiet-end-unclassified"
    assert loss_audit.end_reason(False, None) == "quiet-end-unclassified"
    # THE §∅ THIRD STATE: a relink witness that could not be read is named, never spent as a quiet end.
    assert loss_audit.end_reason(False, None, relink_undetermined=True) == "quiet-end-relink-undetermined"
    assert loss_audit.end_reason(True, None, relink_undetermined=True) == "doff"  # the device's own evidence wins
    assert loss_audit.end_reason(False, 90.0, relink_undetermined=True) == "link-loss"  # a measured gap wins
    assert loss_audit.end_reason(False, 1801.0, relink_undetermined=True) == "quiet-end-unclassified"


def test_the_relink_stamp_is_read_ANCHORED_and_an_unstamped_sibling_names_its_own_absence(tmp_path):
    """The relink witness reads the START stamp, never the first 14-digit run in the name.

    A box-written name is `vendor_model_id_stamp_TAG` (`writers.capture_filename`), and an H10's device
    id IS a 14-digit serial — `writers.file_stamp` cites this exact name from audit F5. The unanchored
    `_(\\d{14})_` that stood in `_relink_gap` took the SERIAL, strptime'd it to 2025-01-01, sorted it
    before every real end, dropped it from `later`, and reported no next appearance at all. A measured
    658 s link loss printed `quiet-end-unclassified` on the box.

    Third case: a sibling whose name carries no stamp at all is COUNTED and said, because "no later
    file" is not what the search measured (CLAUDE.md §∅)."""
    d, _ = _h10_night(tmp_path, 50)
    nxt = tmp_path / "captures" / "2026-09-24"
    nxt.mkdir(parents=True)
    last_row = dt.datetime(2026, 9, 23, 23, 15, 49, 950000)  # 950 s of 20 Hz rows from 23:00:00
    want = round((dt.datetime(2026, 9, 23, 23, 20, 46) - last_row).total_seconds())

    def one(name):
        for f in nxt.glob("*"):
            f.unlink()
        (nxt / name).write_text("Phone timestamp;x\n")
        return loss_audit.wear_ends(str(d), "H10")["ends"][0]

    e = one("Polar_H10_20250101000000_20260923232046_ECG.txt")  # id slot = a 14-digit serial
    assert e["reason"] == "link-loss" and e["relink_gap_s"] == want, e
    assert e["relink_names_unstamped"] == 0

    e = one("Polar_H10_0284_20260923_232046_ECG.txt")  # the split stamp a Sensor-Logger export carries
    assert e["reason"] == "link-loss" and e["relink_gap_s"] == want, e

    e = one("Polar_H10_0284_nostamp_ECG.txt")  # no start stamp in either layout
    assert e["reason"] == "quiet-end-relink-undetermined", e
    assert e["relink_gap_s"] is None and e["relink_names_unstamped"] == 1


def test_epoch_stats_bins_on_the_clock_across_midnight_and_drops_torn_edges(tmp_path):
    p = tmp_path / "x_ECG.txt"
    # 23:59:40 → 00:00:40 at 10 Hz: six clock-aligned epochs spanning midnight; amplitude 10 then 100
    _wave(str(p), 60, 10, lambda t: 10.0 if t < 30 else 100.0, t0=dt.datetime(2026, 9, 23, 23, 59, 40))
    with open(p, "a", encoding="utf-8") as fh:
        fh.write("Phone timestamp;junk\n2026-09-24T00:00:40.000;0;0;notanumber\nshort\n")
        fh.write("2026-09-24T00:00:45.000;0;0;5.0\n")  # ONE row into a new epoch: under half fill → dropped
    ep, last = loss_audit.epoch_stats(str(p), [3])
    assert [e[0] for e in ep] == [dt.datetime(2026, 9, 23, 23, 59, 40) + dt.timedelta(seconds=10 * k) for k in range(6)]
    assert all(e[1] == 100 for e in ep)
    assert round(ep[0][2], 1) == round(10 / _m.sqrt(2), 1) and round(ep[5][2], 1) == round(100 / _m.sqrt(2), 1)
    assert last == dt.datetime(2026, 9, 24, 0, 0, 45)  # the last parsed row, torn ones excluded
    acc = tmp_path / "a_ACC.txt"
    _wave(str(acc), 20, 10, lambda t: 50.0, cols=3)
    ep, _ = loss_audit.epoch_stats(str(acc), [2, 3, 4])  # three columns → vector magnitude
    assert len(ep) == 2 and all(e[2] > 0 for e in ep)
    empty = tmp_path / "e_ECG.txt"
    empty.write_text("Phone timestamp;x\n")
    assert loss_audit.epoch_stats(str(empty), [3]) == ([], None)


def _h10_night(tmp_path, tail_secs, *, name="2026-09-23", start="20260923230000", off_amp=1600.0):
    d = tmp_path / "captures" / name
    d.mkdir(parents=True, exist_ok=True)
    f = d / f"Polar_H10_0284_{start}_ECG.txt"
    worn_secs = 900
    _wave(str(f), worn_secs + tail_secs, 20, lambda t: 110.0 if t < worn_secs else off_amp)
    return d, f


def _worn_csv(d, rows):
    """A `WORN.csv` in the box's own shape (`writers.append_worn_decision`): `rows` = (stamp, address, worn cell, why)."""
    with open(d / "WORN.csv", "w", encoding="utf-8") as fh:
        fh.write("Phone timestamp;device;address;worn;why;trigger;votes\n")
        for t, addr, cell, why in rows:
            fh.write(f"{t};Polar H10 ABCD0001;{addr};{cell};{why};change;\n")


def test_EACH_WEAR_END_CARRIES_THE_DAEMONS_WORN_VERDICT_IN_FORCE_AT_IT(tmp_path):
    """Residue 2026-11-04-the-worn-and-host-clock-sidecars-have-no-reader: the box wrote `WORN.csv` every
    night and nothing read it. The wear end now carries the daemon's live verdict at the file end, so a
    reader sees where the audit and the daemon agree. The row for another address, a torn row and a row
    AFTER the end must not win; a blank cell is an abstention, never not-worn."""
    me, other = "AA:BB:CC:DD:EE:01", "AA:BB:CC:DD:EE:02"
    d, _ = _h10_night(tmp_path, 300)  # file ends 23:19:59
    _worn_csv(
        d,
        [
            ("2026-09-23T23:00:05.000", me, "1", "worn per hr-contact-bit"),
            ("2026-09-23T23:16:10.000", me, "0", "not worn per hr-contact-bit, ecg-level"),
            ("2026-09-23T23:18:00.000", other, "1", "worn per hr-beats"),
            ("torn", me, "1", "worn per hr-beats"),
            ("2026-09-23T23:25:00.000", me, "1", "worn per hr-beats"),
        ],
    )
    with open(d / "WORN.csv", "a", encoding="utf-8") as fh:
        fh.write("2026-09-23T23:17:00.000;short\n")
    (e,) = loss_audit.wear_ends(str(d), "H10", me.lower())["ends"]
    assert e["daemon_worn"] == {
        "at": "2026-09-23T23:16:10",
        "worn": False,
        "why": "not worn per hr-contact-bit, ecg-level",
        "reason": None,
    }
    assert e["reason"] == "doff"  # it annotates; the end keeps its own reason
    # the boundary: a row stamped AT the end is in force; a blank cell reads None, not False
    _worn_csv(d, [("2026-09-23T23:19:59.000", me, "", "no detector in domain")])
    (e,) = loss_audit.wear_ends(str(d), "H10", me)["ends"]
    assert e["daemon_worn"]["worn"] is None and e["daemon_worn"]["at"] == "2026-09-23T23:19:59", e
    # no row at or before the end, and no file at all: said in words, every value None
    _worn_csv(d, [("2026-09-23T23:20:00.000", me, "0", "not worn per hr-contact-bit")])
    (e,) = loss_audit.wear_ends(str(d), "H10", me)["ends"]
    assert e["daemon_worn"] == {
        "at": None,
        "worn": None,
        "why": None,
        "reason": "no WORN.csv row for this address at or before the end",
    }
    (d / "WORN.csv").write_text("Phone timestamp;device\n2026-09-23T23:00:00.000;x\n")  # no decision columns
    assert loss_audit.wear_ends(str(d), "H10", me)["ends"][0]["daemon_worn"]["reason"] is not None
    assert loss_audit.daemon_worn_rows(str(d), me) == []
    (d / "WORN.csv").unlink()
    (e,) = loss_audit.wear_ends(str(d), "H10", me)["ends"]
    assert e["daemon_worn"]["reason"] == "no WORN.csv in the recording's folders" and e["daemon_worn"]["worn"] is None
    # without an address the end carries no key: nothing was asked
    assert "daemon_worn" not in loss_audit.wear_ends(str(d), "H10")["ends"][0]
    # an end too short to judge has no end stamp to look up, so it carries no key either
    _wave(
        str(d / "Polar_H10_0284_20260923235000_ECG.txt"), 30, 20, lambda t: 110.0, t0=dt.datetime(2026, 9, 23, 23, 50)
    )
    ends = loss_audit.wear_ends(str(d), "H10", me)["ends"]
    assert [e["usable"] for e in ends] == [True, False] and "daemon_worn" not in ends[1], ends


def test_THE_WORN_ROWS_SPAN_THE_RECORDINGS_NEXT_DAY_FOLDER(tmp_path):
    """`append_worn_decision` files a row under the date it was written, so the morning's rows sit in the
    next folder. The reader reads the recording's folder set, as the file ends do."""
    me = "AA:BB:CC:DD:EE:01"
    d, _ = _h10_night(tmp_path, 300)
    nxt = tmp_path / "captures" / "2026-09-24"
    nxt.mkdir()
    _worn_csv(d, [("2026-09-23T23:00:05.000", me, "1", "worn per hr-beats")])
    # out of stamp order inside the file (a restart after a host clock step), and a cell the writer never makes;
    # a torn row FIRST, so a reader that stopped at it would lose the rows after it
    _worn_csv(
        nxt,
        [
            ("torn", me, "0", "not a stamp"),
            ("2026-09-24T00:10:00.000", me, "0", "not worn per hr-contact-bit"),
            ("2026-09-24T00:05:00.000", me, "1", "worn per hr-beats"),
            ("2026-09-24T00:06:00.000", me, "x", "not a decision"),
        ],
    )
    rows = loss_audit.daemon_worn_rows(str(d), me)
    assert [(r[0].isoformat(), r[1]) for r in rows] == [
        ("2026-09-23T23:00:05", True),
        ("2026-09-24T00:05:00", True),
        ("2026-09-24T00:10:00", False),
    ]
    # a file with no decision columns is skipped, and the NEXT file is still read
    (d / "WORN.csv").write_text("Phone timestamp;device\n2026-09-23T23:00:00.000;x\n")
    assert [r[1] for r in loss_audit.daemon_worn_rows(str(d), me)] == [True, False]
    # an EMPTY file (a write cut short on a full disk) holds no header and no decision
    (d / "WORN.csv").write_text("")
    assert len(loss_audit.daemon_worn_rows(str(d), me)) == 2


def test_A_WORN_ROW_IS_READ_VERBATIM_AND_A_STAMP_TIE_KEEPS_THE_FILE_ORDER(tmp_path):
    """The `why` cell reaches the reader byte for byte: CRLF line ends do not stick to it, a trailing space
    stays, and a non-UTF-8 byte reads as U+FFFD instead of stopping the night. Two rows on one stamp keep
    the order the daemon wrote them, so the later decision is the one in force — an abstention among them
    must not make the sort compare a None with a bool."""
    me = "AA:BB:CC:DD:EE:01"
    d, _ = _h10_night(tmp_path, 300)
    with open(d / "WORN.csv", "wb") as fh:
        fh.write(b"Phone timestamp;device;address;worn;why\r\n")
        fh.write(b"2026-09-23T23:10:00.000;x;" + me.encode() + b";1;worn per hr-beats \r\n")
        fh.write(b"2026-09-23T23:12:00.000;x;" + me.encode() + b";;no detector \xff in domain\r\n")
        fh.write(b"2026-09-23T23:12:00.000;x;" + me.encode() + b';0;"not" worn per ecg-level\r\n')
    rows = loss_audit.daemon_worn_rows(str(d), me)
    assert [(r[1], r[2]) for r in rows] == [
        (True, "worn per hr-beats "),
        (None, "no detector \ufffd in domain"),
        (False, '"not" worn per ecg-level'),  # a quote is a character, never CSV quoting
    ]
    at = loss_audit.daemon_worn_at(rows, dt.datetime(2026, 9, 23, 23, 15))
    assert at["worn"] is False and at["why"] == '"not" worn per ecg-level'


def test_an_h10_that_ends_off_body_is_a_doff_and_its_worn_interval_ends_where_the_tail_began(tmp_path):
    d, _ = _h10_night(tmp_path, 300)  # 5 min of empty strap after 15 min worn
    w = loss_audit.wear_ends(str(d), "H10")
    (e,) = w["ends"]
    assert e["reason"] == "doff" and e["trailing_off_epochs"] == 30 and e["max_worn_run"] == 0
    assert e["worn_end_at"] == "2026-09-23T23:15:00" and e["end_at"] == "2026-09-23T23:19:59"
    assert w["worn_end"] == {"at": "2026-09-23T23:15:00", "reason": "doff", "file": e["file"]}


def test_a_clean_h10_end_is_a_link_loss_when_the_stream_returns_and_unclassified_when_it_does_not(tmp_path):
    d, _ = _h10_night(tmp_path, 50)  # 50 s of tail: under the 60 s rule
    e = loss_audit.wear_ends(str(d), "H10")["ends"][0]
    assert e["reason"] == "quiet-end-unclassified" and e["relink_gap_s"] is None and e["worn_end_at"] == e["end_at"]
    # the same stream's next file 5 min later — in TOMORROW's folder, which the reconnect search reads too
    nxt = tmp_path / "captures" / "2026-09-24"
    nxt.mkdir()
    (nxt / "Polar_H10_0284_20260923232046_ECG.txt").write_text("Phone timestamp;x\n")
    e = loss_audit.wear_ends(str(d), "H10")["ends"][0]
    last_row = dt.datetime(2026, 9, 23, 23, 15, 49, 950000)  # 950 s of 20 Hz rows from 23:00:00
    assert e["reason"] == "link-loss" and e["relink_gap_s"] == round(
        (dt.datetime(2026, 9, 23, 23, 20, 46) - last_row).total_seconds()
    )
    assert loss_audit._relink_gap(str(tmp_path / "not-a-date"), "Polar_H10_*_ECG.txt", W0) == (None, 0)


def test_files_that_cannot_be_judged_say_why_and_never_supply_the_worn_end(tmp_path, monkeypatch):
    d = tmp_path / "captures" / "2026-09-23"
    d.mkdir(parents=True)
    _wave(str(d / "Polar_H10_0284_20260923230000_ECG.txt"), 300, 20, lambda t: 100.0)  # 30 epochs < 60
    _wave(str(d / "Polar_H10_0284_20260923231000_ECG.txt"), 700, 20, lambda t: 0.0)  # flat: no variance
    w = loss_audit.wear_ends(str(d), "H10")
    assert [e["reason"] for e in w["ends"]] == ["under 60 epochs of 10 s", "no ECG variance to judge a tail against"]
    assert w["worn_end"] is None
    real = loss_audit.epoch_stats
    monkeypatch.setattr(
        loss_audit, "epoch_stats", lambda p, c: (_ for _ in ()).throw(OSError("eio")) if "231000" in p else real(p, c)
    )
    assert loss_audit.wear_ends(str(d), "H10")["ends"][1]["reason"].startswith("unreadable")
    assert loss_audit.wear_ends(str(d), "CPAP") == {
        "available": False,
        "reason": "no wear-end rule for model 'CPAP'",
    }


def test_a_verity_end_is_judged_on_its_final_clock_aligned_epoch(tmp_path):
    d = tmp_path / "captures" / "2026-09-23"
    d.mkdir(parents=True)
    # 6 min worn (ambient sd 37), then the final epoch uncovered (sd x3, the dark-room 09-23 shape)
    ppg = d / "Polar_VeritySense_0C30_20260923230000_PPG.txt"
    _ppg(str(ppg), 370, 20, lambda t: 37.0 if t < 360 else 111.0)
    w = loss_audit.wear_ends(str(d), "VeritySense")
    (e,) = w["ends"]
    assert e["reason"] == "doff" and e["final_amb_ratio"] == 3.0 and e["final_acc_sd"] is None
    assert e["doff_witness"] == "final-epoch" and e["pulse_tail"] is None and e["dock"] is None
    assert e["final_epoch_at"] == "2026-09-23T23:06:00" and e["worn_end_at"] == e["end_at"]
    # dark AND still (ambient flat) but the arm moves: the ACC half of the rule, from the ACC file's tail
    _ppg(str(ppg), 370, 20, lambda t: 37.0)
    acc = d / "Polar_VeritySense_0C30_20260923230000_ACC.txt"
    _wave(
        str(acc),
        370,
        10,
        lambda t: 2.0 if t < 360 else 400.0,
        header="Phone timestamp;sensor timestamp [ns];X [mg];Y [mg];Z [mg]",
        cols=3,
    )
    e = loss_audit.wear_ends(str(d), "VeritySense")["ends"][0]
    assert e["reason"] == "doff" and e["final_amb_ratio"] == 1.0 and e["final_acc_sd"] > 150
    # neither cue: a link loss if the stream came back, which is what the label was
    _wave(str(acc), 370, 10, lambda t: 2.0, header="h", cols=3)
    (d / "Polar_VeritySense_0C30_20260923231000_PPG.txt").write_text("Phone timestamp;x\n")
    e = loss_audit.wear_ends(str(d), "VeritySense")["ends"][0]
    assert e["reason"] == "link-loss" and e["final_acc_sd"] < 150 and "doff_witness" not in e
    # too few ACC rows in the final epoch is not a motion measurement
    _wave(str(acc), 365, 5, lambda t: 400.0, header="h", cols=3)
    assert loss_audit._final_acc_sd(str(acc), dt.datetime(2026, 9, 23, 23, 6, 0)) is None


def test_audit_night_carries_the_wear_block_per_device(tmp_path):
    d, _ = _h10_night(tmp_path, 300, name="2026-09-20", start="20260920220000")
    a = loss_audit.audit_night(str(d), DEV, journal=lambda *a: [])
    assert a["devices"]["Polar H10 0284"]["wear"]["worn_end"]["reason"] == "doff"
    # the configured address reaches the WORN.csv reader; a device the config gives none asks nothing
    # a worn decision first: a file whose decisions hold no wear is not worn (WEAR_SUSTAIN_S)
    _worn_csv(
        d,
        [
            ("2026-09-20T22:00:00.000", "AA:BB:CC:DD:EE:01", "1", "worn per hr-contact-bit"),
            ("2026-09-20T22:16:00.000", "AA:BB:CC:DD:EE:01", "0", "not worn per hr-contact-bit"),
        ],
    )
    assert "daemon_worn" not in a["devices"]["Polar H10 0284"]["wear"]["ends"][0]
    dev = [{**DEV[0], "address": "AA:BB:CC:DD:EE:01"}]
    (e,) = loss_audit.audit_night(str(d), dev, journal=lambda *a: [])["devices"]["Polar H10 0284"]["wear"]["ends"]
    assert e["daemon_worn"]["worn"] is False and e["daemon_worn"]["at"] == "2026-09-20T22:16:00", e


def _rows(path, rows, header="Phone timestamp;sensor timestamp [ns];timestamp [ms];ecg [uV]", raw_tail=b""):
    """Write explicit rows: [(stamp_str, [values...])] → 'stamp;0;<values joined by ;>'. `raw_tail` is appended
    as BYTES, so a non-UTF-8 row can be planted."""
    with open(path, "wb") as fh:
        if header is not None:
            fh.write((header + "\n").encode())
        for stamp, vals in rows:
            fh.write((stamp + ";0;" + ";".join(f"{v}" for v in vals) + "\n").encode())
        fh.write(raw_tail)


def _st(t0, secs):
    return (t0 + dt.timedelta(seconds=secs)).isoformat(timespec="milliseconds")


def test_epoch_stats_sd_is_the_population_sd_of_exactly_the_epochs_rows(tmp_path):
    # a DC offset AND a phase, so every epoch's mean is far from its first value: a variance formula that
    # got the mean term wrong cannot hide behind a zero-mean sine
    t0 = dt.datetime(2026, 9, 23, 23, 59, 40)
    vals = [(k, 500.0 + 37.0 * _m.cos(0.9 * k) + (k % 7)) for k in range(60)]  # 1 Hz: six 10-s epochs
    p = tmp_path / "x_ECG.txt"
    _rows(str(p), [(_st(t0, k), [0, v]) for k, v in vals])
    ep, last = loss_audit.epoch_stats(str(p), [3])
    assert [e[0] for e in ep] == [t0 + dt.timedelta(seconds=10 * j) for j in range(6)]  # across midnight
    for j, (_start, n, sd) in enumerate(ep):
        want = statistics.pstdev([v for k, v in vals if 10 * j <= k < 10 * j + 10])
        assert n == 10 and abs(sd - want) < 1e-9
    assert last == t0 + dt.timedelta(seconds=59)


def test_epoch_stats_skips_what_is_not_a_sample_and_keeps_what_is(tmp_path):
    t0 = dt.datetime(2026, 9, 23, 23, 0, 0)
    rows = [(_st(t0, k), [0, float(k)]) for k in range(20)]
    rows.append(("2026-09-23T23:00:20", [0, 7.0]))  # a 19-char stamp (no ms) IS a sample
    rows += [
        (_st(t0, k), [0, float(k)]) for k in range(25, 30)
    ]  # fill the third epoch past half, so only the planted rows decide
    p = tmp_path / "x_ECG.txt"
    _rows(
        str(p),
        rows,
        raw_tail=(
            "2026-09-23T23:00:21.000;0;0\n"  # a row missing its value column: skipped, no crash
            "2026-09-23T23:00:22.000;0;0;notanumber\n"  # torn: skipped
            "2026-09-23T23:00:2;0;0;1.0\n"  # an 18-char stamp: skipped
        ).encode()
        + b"2026-09-23T23:00:23.000;0;0;\xff9\n"  # a non-UTF-8 byte in the value: skipped, not fatal
        + b"2026-09-23T23:00:24.500Z;0;0;3.0\n",
    )  # a zone suffix after the ms: the time still parses
    ep, last = loss_audit.epoch_stats(str(p), [3])
    assert [e[1] for e in ep] == [
        10,
        10,
        7,
    ]  # 20..29: the 19-char row, 24.500Z and 25..29 — the four bad rows are not counted
    assert last == dt.datetime.fromisoformat("2026-09-23T23:00:24.500")


def test_epoch_stats_drops_an_epoch_under_half_the_median_fill_and_keeps_one_at_exactly_half(tmp_path):
    t0 = dt.datetime(2026, 9, 23, 23, 0, 0)

    def fill(counts):
        rows = []
        for j, c in enumerate(counts):
            rows += [(_st(t0, 10 * j + 0.1 * i), [0, float(i * i)]) for i in range(c)]
        p = tmp_path / f"f{'_'.join(map(str, counts))}_ECG.txt"
        _rows(str(p), rows)
        return [e[1] for e in loss_audit.epoch_stats(str(p), [3])[0]]

    assert fill([4, 4, 4, 2]) == [4, 4, 4, 2]  # 2 = exactly half of 4: kept
    assert fill([8, 8, 8, 3]) == [8, 8, 8]  # 3 < 4: dropped
    assert fill([2, 2, 2, 1]) == [2, 2, 2]  # one row is never an sd, however small the fill
    assert loss_audit.epoch_stats(str(_empty(tmp_path)), [3]) == ([], None)


def _empty(tmp_path):
    p = tmp_path / "empty_ECG.txt"
    p.write_text("Phone timestamp;x\n")
    return p


def test_the_acc_magnitude_of_the_final_epoch_is_read_from_the_file_tail_exactly(tmp_path):
    start = dt.datetime(2026, 9, 23, 23, 6, 0)
    xyz = [(3.0 * i, 2.0 * i + 1, 1000.0 - i) for i in range(51)]
    rows = [(_st(start, 0.1 * i), [x, y, z]) for i, (x, y, z) in enumerate(xyz)]
    p = tmp_path / "v_ACC.txt"
    _rows(str(p), rows, header=None)  # NO header: the first byte is a sample's
    want = statistics.pstdev([_m.sqrt(x * x + y * y + z * z) for x, y, z in xyz])
    assert abs(loss_audit._final_acc_sd(str(p), start) - want) < 1e-9  # 51 rows: measured
    _rows(str(p), rows[:50], header=None)
    assert loss_audit._final_acc_sd(str(p), start) is None  # 50: not a measurement
    # a torn row EARLY in the window is skipped, and the rows after it still count
    _rows(str(p), [rows[0], (_st(start, 0.05), ["x", 0, 0])] + rows[1:], header=None, raw_tail=b"")
    assert abs(loss_audit._final_acc_sd(str(p), start) - want) < 1e-9
    _rows(str(p), rows, header=None, raw_tail=(_st(start, 5.0) + ";0;\xff;0;0\n").encode("latin-1"))
    assert abs(loss_audit._final_acc_sd(str(p), start) - want) < 1e-9  # a non-UTF-8 row: skipped
    assert loss_audit._final_acc_sd(str(tmp_path / "absent_ACC.txt"), start) is None


def test_the_reconnect_search_window_and_its_folders(tmp_path):
    night = tmp_path / "captures" / "2026-09-23"
    night.mkdir(parents=True)
    end = dt.datetime(2026, 9, 23, 23, 15, 50)
    pat = "Polar_H10_*_ECG.txt"

    def only(stamp, folder=night):
        for f in list(night.glob("*")) + list((tmp_path / "captures").glob("2026-09-24/*")):
            f.unlink()
        folder.mkdir(exist_ok=True)
        (folder / f"Polar_H10_0284_{stamp}_ECG.txt").write_text("h\n")
        gap, unstamped = loss_audit._relink_gap(str(night), pat, end)
        assert unstamped == 0  # every name here carries a stamp, so the §∅ counter stays empty
        return gap

    assert only("20260923231545") is None  # exactly end - 5 s: the same session, not a reconnect
    assert only("20260923231546") == -4.0  # end - 4 s: inside the tolerance, counted
    assert only("20260923231600") == 10.0
    nxt = tmp_path / "captures" / "2026-09-24"
    assert only("20260924000500", nxt) == 2950.0  # tomorrow's folder is searched too
    assert loss_audit._relink_gap(str(night) + "/", pat, end) == (2950.0, 0)  # a trailing slash: the same night
    (night / "Polar_H10_0284_nostamp_ECG.txt").write_text("h\n")  # no start stamp: COUNTED, never ignored
    assert loss_audit._relink_gap(str(night), pat, end) == (2950.0, 1)
    # TWO unreadable names ACCUMULATE. The counter is a population, so a second one must raise it: a
    # count that stops at 1 says "some name was unreadable" where the row promises how many.
    (night / "Polar_H10_0284_alsonostamp_ECG.txt").write_text("h\n")
    assert loss_audit._relink_gap(str(night), pat, end) == (2950.0, 2)
    assert loss_audit._relink_gap(str(tmp_path / "not-a-date"), pat, end) == (None, 0)


def test_the_worn_end_is_the_LATEST_usable_end_and_each_end_names_its_file(tmp_path):
    d = tmp_path / "captures" / "2026-09-23"
    d.mkdir(parents=True)
    _wave(
        str(d / "Polar_H10_0284_20260923220000_ECG.txt"),
        700,
        20,
        lambda t: 110.0,
        t0=dt.datetime(2026, 9, 23, 22, 0, 0),
    )
    _wave(str(d / "Polar_H10_0284_20260923230000_ECG.txt"), 1200, 20, lambda t: 110.0 if t < 900 else 1600.0)
    w = loss_audit.wear_ends(str(d), "H10")
    assert w["available"] is True
    assert [e["file"] for e in w["ends"]] == [
        "Polar_H10_0284_20260923220000_ECG.txt",
        "Polar_H10_0284_20260923230000_ECG.txt",
    ]
    assert w["ends"][0]["reason"] == "quiet-end-unclassified"  # its "next file" starts 48 min later: not a reconnect
    assert w["worn_end"] == {
        "at": "2026-09-23T23:15:00",
        "reason": "doff",
        "file": "Polar_H10_0284_20260923230000_ECG.txt",
    }


def test_an_h10_file_of_exactly_the_minimum_length_is_judged(tmp_path):
    d = tmp_path / "captures" / "2026-09-23"
    d.mkdir(parents=True)
    _wave(str(d / "Polar_H10_0284_20260923230000_ECG.txt"), 600, 20, lambda t: 110.0)  # exactly 60 epochs
    e = loss_audit.wear_ends(str(d), "H10")["ends"][0]
    assert e["usable"] is True and e["epochs"] == 60 and e["reason"] == "quiet-end-unclassified"


def test_h10_tail_boundaries_the_survivors_named():
    assert loss_audit.h10_tail([80.0] * 60)["epochs"] == 60  # exactly the floor
    assert loss_audit.h10_tail([0.5] * 70 + [2.5] * 6)["tail_off"] is True  # a sub-1 median still judges
    assert loss_audit.h10_tail([80.0] * 70 + [400.0] * 3 + [80.0] * 10)["max_worn_run"] == 3  # exactly 5x counts


def test_verity_final_epoch_ratio_rounding_and_a_flat_ambient(tmp_path):
    d = tmp_path / "captures" / "2026-09-23"
    d.mkdir(parents=True)
    ppg = d / "Polar_VeritySense_0C30_20260923230000_PPG.txt"
    _ppg(str(ppg), 370, 20, lambda t: 37.0 if t < 360 else 41.0)  # 41/37 = 1.1081…
    e = loss_audit.wear_ends(str(d), "VeritySense")["ends"][0]
    assert e["final_amb_ratio"] == 1.11 and e["file"] == ppg.name
    _ppg(str(ppg), 370, 20, lambda t: 0.3 if t < 360 else 0.6)  # a median under 1 still yields a ratio
    assert loss_audit.wear_ends(str(d), "VeritySense")["ends"][0]["final_amb_ratio"] == 2.0
    _ppg(str(ppg), 370, 20, lambda t: 0.0)  # flat ambient: no ratio, not a division
    e = loss_audit.wear_ends(str(d), "VeritySense")["ends"][0]
    assert e["final_amb_ratio"] is None and e["reason"] == "quiet-end-unclassified"
    acc = d / "Polar_VeritySense_0C30_20260923230000_ACC.txt"
    _rows(
        str(acc),
        [(_st(dt.datetime(2026, 9, 23, 23, 6, 0), 0.1 * i), [float(i), 0, 1000.0]) for i in range(60)],
        header=None,
    )
    want = statistics.pstdev([_m.sqrt(i * i + 1000.0**2) for i in range(60)])
    assert loss_audit.wear_ends(str(d), "VeritySense")["ends"][0]["final_acc_sd"] == round(want, 1)


def test_the_acc_magnitude_path_and_an_underfilled_epoch_between_full_ones(tmp_path):
    t0 = dt.datetime(2026, 9, 23, 23, 0, 0)
    xyz = [(3.0 * k, (k % 5) * 2.0, 1000.0 - k) for k in range(20)]
    p = tmp_path / "a_ACC.txt"
    _rows(
        str(p),
        [(_st(t0, k), list(v)) for k, v in enumerate(xyz)],
        header="Phone timestamp;sensor timestamp [ns];X [mg];Y [mg];Z [mg]",
    )
    ep, _ = loss_audit.epoch_stats(str(p), [2, 3, 4])
    for j, (_s, n, sd) in enumerate(ep):
        want = statistics.pstdev([_m.sqrt(x * x + y * y + z * z) for x, y, z in xyz[10 * j : 10 * j + 10]])
        assert n == 10 and abs(sd - want) < 1e-9  # the vector magnitude, not the first axis
    rows = []
    for j, c in enumerate([4, 1, 4, 4]):  # an under-filled epoch BETWEEN full ones
        rows += [(_st(t0, 10 * j + 0.1 * i), [0, float(i * i)]) for i in range(c)]
    q = tmp_path / "u_ECG.txt"
    _rows(str(q), rows)
    assert [e[0] for e in loss_audit.epoch_stats(str(q), [3])[0]] == [
        t0,
        t0 + dt.timedelta(seconds=20),
        t0 + dt.timedelta(seconds=30),
    ]


def test_an_acc_row_at_the_next_epochs_first_millisecond_is_not_in_the_final_epoch(tmp_path):
    start = dt.datetime(2026, 9, 23, 23, 6, 0)
    xyz = [(3.0 * i, 2.0 * i + 1, 1000.0 - i) for i in range(51)]
    rows = [(_st(start, 0.1 * i), list(v)) for i, v in enumerate(xyz)] + [(_st(start, 10.0), [9000.0, 0, 0])]
    p = tmp_path / "v_ACC.txt"
    _rows(str(p), rows, header=None)
    want = statistics.pstdev([_m.sqrt(x * x + y * y + z * z) for x, y, z in xyz])
    assert abs(loss_audit._final_acc_sd(str(p), start) - want) < 1e-9


def test_the_published_gaps_are_exactly_what_by_cause_sums(tmp_path):
    d = _night(tmp_path, holes=((200, 320), (400, 430.5)))
    planted = [(T0 + dt.timedelta(seconds=199), "link:dbus busy")]
    v = loss_audit.audit_night(d, DEV, journal=lambda name, since, until: planted)["devices"]["Polar H10 0284"]
    assert [(g["at"], g["s"], g["cause"]) for g in v["gaps"]] == [
        ("2026-09-20T22:03:19", 121.0, "link:dbus busy"),
        ("2026-09-20T22:06:39", 32.0, "unattributed"),
    ]
    summed: dict = {}
    for g in v["gaps"]:
        summed[g["cause"]] = summed.get(g["cause"], 0.0) + g["s"] / 60
    assert {k: round(x, 1) for k, x in summed.items()} == v["by_cause"]
    assert v["fragments"] == len(v["gaps"]) + 1


def test_a_gap_is_published_as_a_float_of_whole_seconds_and_its_cause_window_is_inclusive(tmp_path):
    d = tmp_path / "captures" / "2026-09-20"
    d.mkdir(parents=True)
    # 4 rows a second, hole [200, 260): stamps resolve to the SECOND (nights_index.parse_stamp), so the gap runs
    # from 22:03:19 to 22:04:20 = 61 s — published as the FLOAT 61.0, never the int a bare round() returns
    _stream(str(d / "Polar_H10_0284_20260920220000_ECG.txt"), ((200, 260),), n=1200, step=0.25)
    gap_start = T0 + dt.timedelta(seconds=199)
    exactly_the_window = [(gap_start - dt.timedelta(seconds=loss_audit.ATTRIB_WINDOW_S), "link:dbus busy")]
    v = loss_audit.audit_night(str(d), DEV, journal=lambda name, since, until: exactly_the_window)
    (g,) = v["devices"]["Polar H10 0284"]["gaps"]
    assert g == {
        "at": "2026-09-20T22:03:19",
        "s": 61.0,
        "cause": "link:dbus busy",  # the window's edge still names it
        "cause_dir": "before",
        "backward_cause": "link:dbus busy",
        "in_gap_cause": None,
        "file": "Polar_H10_0284_20260920220000_ECG.txt",
    }
    assert isinstance(g["s"], float)


# ── the ring: two of the device's own witnesses — the PPG2W off-finger tail AND the SpO2 stream stopping there ──
R0 = dt.datetime(2026, 9, 22, 22, 39, 24)
RING_HDR = "Phone timestamp;sensor timestamp [ns];channel 0;channel 1;motion\n"


def _ring(d, start, worn_s, off_s, spo2_s, per_sec=199):
    """A ring session opened at `start`: PPG2W worn for `worn_s` then off-finger for `off_s` (per_sec rows each
    second), and an SpO2 file reading 1 Hz for `spo2_s` seconds from `start`."""
    stamp = start.strftime("%Y%m%d%H%M%S")
    with open(d / f"Wellue_O2Ring-S_S8AW2100_{stamp}_PPG2W.txt", "w") as fh:
        fh.write(RING_HDR)
        for sec in range(worn_s + off_s):
            a, b = (1_650_000, 1_500_000) if sec < worn_s else (3_400_000, 150)
            for k in range(per_sec):
                t = start + dt.timedelta(seconds=sec + k / per_sec)
                fh.write(f"{t.isoformat(timespec='milliseconds')};0;{a};{b};0\n")
    with open(d / f"Wellue_O2Ring-S_S8AW2100_{stamp}_SPO2.csv", "w") as fh:
        fh.write("Time,Oxygen Level,Pulse Rate,Motion\n")
        for sec in range(spo2_s):
            fh.write((start + dt.timedelta(seconds=sec)).strftime("%H:%M:%S %d/%m/%Y") + ",97,58,0\n")


def _ring_dir(tmp_path):
    d = tmp_path / "captures" / "2026-09-22"
    d.mkdir(parents=True)
    return d


def test_a_ring_doff_is_the_tails_first_second_when_the_spo2_stream_stopped_there(tmp_path):
    d = _ring_dir(tmp_path)
    _ring(d, R0, worn_s=120, off_s=40, spo2_s=119)  # SpO2's last row at +118 s; the tail starts at +120 s
    w = loss_audit.wear_ends(str(d), "O2Ring-S")
    (e,) = w["ends"]
    assert e["reason"] == "doff" and e["tail_off"] is True and e["ppg2w_contradicted"] is False
    assert e["doff_at"] == (R0 + dt.timedelta(seconds=120)).isoformat()
    # the worn interval ends at the EARLIER witness, here the SpO2 file's last row, so that file covers it
    assert e["worn_end_at"] == e["end_at"] == (R0 + dt.timedelta(seconds=118)).isoformat()
    assert e["ppg2w_file"] == "Wellue_O2Ring-S_S8AW2100_20260922223924_PPG2W.txt" and e["ppg2w_unusable"] is None
    assert w["worn_end"] == {"at": e["worn_end_at"], "reason": "doff", "file": e["file"]}


def test_a_ring_tail_the_spo2_stream_contradicts_is_published_and_is_not_a_doff(tmp_path):
    # 2026-09-11 20:15: the ratio drifted over the band with the finger IN — SpO2 kept reading 202 s past the "doff".
    d = _ring_dir(tmp_path)
    _ring(d, R0, worn_s=100, off_s=202, spo2_s=302)
    _ring(d, R0 + dt.timedelta(seconds=320), worn_s=70, off_s=0, spo2_s=70)  # the next file, 18 s later
    e = loss_audit.wear_ends(str(d), "O2Ring-S")["ends"][0]
    assert e["tail_off"] is True and e["ppg2w_contradicted"] is True
    assert e["reason"] == "link-loss" and e["relink_gap_s"] == 19
    assert e["worn_end_at"] == e["end_at"] == (R0 + dt.timedelta(seconds=301)).isoformat()


def test_a_ring_session_that_reconnected_after_midnight_keeps_its_ppg2w_witness(tmp_path):
    """2026-10-18 on vigil: the ring relinked at 03:46:22 and its second session landed in the NEXT
    day's folder. The SpO2 file was found there and its PPG2W file was not, so the end read
    `quiet-end-unclassified` and the ring's night went UNKNOWN."""
    night = tmp_path / "captures" / "2026-09-22"
    nxt = tmp_path / "captures" / "2026-09-23"
    night.mkdir(parents=True)
    nxt.mkdir()
    _ring(night, R0, worn_s=120, off_s=0, spo2_s=120)
    late = dt.datetime(2026, 9, 23, 3, 46, 22)
    _ring(nxt, late, worn_s=120, off_s=40, spo2_s=119)
    # A daytime session in the next folder, paired with no in-band SpO2 file of this night: never read.
    _ring(nxt, dt.datetime(2026, 9, 23, 13, 0, 0), worn_s=60, off_s=0, spo2_s=60)
    w = loss_audit.wear_ends(str(night), "O2Ring-S")
    ends = {e["file"]: e for e in w["ends"]}
    e2 = ends["Wellue_O2Ring-S_S8AW2100_20260923034622_SPO2.csv"]
    assert e2["ppg2w_file"] == "Wellue_O2Ring-S_S8AW2100_20260923034622_PPG2W.txt", e2
    assert e2["ppg2w_unusable"] is None and e2["reason"] == "doff", e2
    assert w["worn_end"]["reason"] == "doff", w["worn_end"]
    assert len(w["ends"]) == 2, sorted(ends)


def test_the_ring_contact_read_skips_a_next_day_ppg2w_file_no_spo2_file_of_the_night_pairs(tmp_path, monkeypatch):
    """The next folder holds the whole next day. Reading its unpaired PPG2W files costs ~4 M rows each."""
    night = tmp_path / "captures" / "2026-09-22"
    nxt = tmp_path / "captures" / "2026-09-23"
    night.mkdir(parents=True)
    nxt.mkdir()
    _ring(night, R0, worn_s=70, off_s=0, spo2_s=70)
    _ring(nxt, dt.datetime(2026, 9, 23, 3, 46, 22), worn_s=70, off_s=0, spo2_s=70)
    _ring(nxt, dt.datetime(2026, 9, 23, 13, 0, 0), worn_s=70, off_s=0, spo2_s=70)
    read = []
    real = nightqc.ppg2w_contact_quality

    def spy(d, **kw):
        out = real(d, **kw)
        read.extend(b["file"] for b in out)
        return out

    monkeypatch.setattr(nightqc, "ppg2w_contact_quality", spy)
    loss_audit.wear_ends(str(night), "O2Ring-S")
    assert sorted(read) == [
        "Wellue_O2Ring-S_S8AW2100_20260922223924_PPG2W.txt",
        "Wellue_O2Ring-S_S8AW2100_20260923034622_PPG2W.txt",
    ]


def test_a_strap_night_reads_no_ring_contact(tmp_path, monkeypatch):
    d, _ = _h10_night(tmp_path, 300)

    def boom(*a, **kw):
        raise AssertionError("an H10 night read PPG2W contact")

    monkeypatch.setattr(nightqc, "ppg2w_contact_quality", boom)
    assert loss_audit.wear_ends(str(d), "H10")["ends"][0]["reason"] == "doff"


def test_ppg2w_contact_quality_reads_only_the_named_files(tmp_path):
    d = _ring_dir(tmp_path)
    _ring(d, R0, worn_s=70, off_s=0, spo2_s=70)
    _ring(d, R0 + dt.timedelta(hours=1), worn_s=70, off_s=0, spo2_s=70)
    both = nightqc.ppg2w_contact_quality(str(d))
    one = nightqc.ppg2w_contact_quality(str(d), only=frozenset({"Wellue_O2Ring-S_S8AW2100_20260922233924_PPG2W.txt"}))
    assert [b["file"] for b in both] == [
        "Wellue_O2Ring-S_S8AW2100_20260922223924_PPG2W.txt",
        "Wellue_O2Ring-S_S8AW2100_20260922233924_PPG2W.txt",
    ]
    assert [b["file"] for b in one] == ["Wellue_O2Ring-S_S8AW2100_20260922233924_PPG2W.txt"]


def test_ring_end_doff_agreement_bound_is_inclusive_and_absence_is_none():
    last = dt.datetime(2026, 9, 23, 4, 22, 34)
    at = lambda s: last + dt.timedelta(seconds=s)  # noqa: E731
    assert loss_audit.ring_end_doff(True, at(-loss_audit.RING_DOFF_SPO2_AGREE_S), last) is True
    assert loss_audit.ring_end_doff(True, at(-loss_audit.RING_DOFF_SPO2_AGREE_S - 1), last) is False
    assert loss_audit.ring_end_doff(True, None, last) is False  # a tail whose second is not a time cannot place a doff
    assert loss_audit.ring_end_doff(False, at(0), last) is False
    assert loss_audit.ring_end_doff(None, None, last) is None


def test_a_ring_end_without_a_usable_ppg2w_witness_says_which_and_never_calls_a_doff(tmp_path):
    d = _ring_dir(tmp_path)
    _ring(d, R0, worn_s=30, off_s=10, spo2_s=40)  # 40 s of PPG2W: under the detector's minute
    os.remove(d / "Wellue_O2Ring-S_S8AW2100_20260922223924_PPG2W.txt")
    e = loss_audit.wear_ends(str(d), "O2Ring-S")["ends"][0]
    assert e["ppg2w_file"] is None and e["ppg2w_unusable"] == "no paired PPG2W file"
    assert e["tail_off"] is None and e["reason"] == "quiet-end-unclassified" and e["ppg2w_contradicted"] is False
    _ring(d, R0, worn_s=30, off_s=10, spo2_s=40)
    e = loss_audit.wear_ends(str(d), "O2Ring-S")["ends"][0]
    assert e["ppg2w_unusable"] == "under 60 s of rows" and e["tail_off"] is None and e["doff_at"] is None


def test_a_ring_end_whose_relink_search_hit_an_unstamped_name_says_so_and_counts_them(tmp_path):
    """The ring row carries the §∅ counter and the reason that names it.

    `_ring_end` reads the same relink witness as the H10 path, so a sibling SpO2 name with no start
    stamp in either layout leaves the search with nothing it can place. "No next file" is then not what
    it measured, and the row says `quiet-end-relink-undetermined` with the count beside it rather than
    borrowing the quiet end."""
    d = _ring_dir(tmp_path)
    _ring(d, R0, worn_s=30, off_s=10, spo2_s=40)  # 40 s of PPG2W: under the detector's minute, so no doff
    (d / "Wellue_O2Ring-S_S8AW2100_nostamp_SPO2.csv").write_text("Time,Oxygen Level,Pulse Rate,Motion\n")
    (e,) = [x for x in loss_audit.wear_ends(str(d), "O2Ring-S")["ends"] if x["usable"]]
    assert e["reason"] == "quiet-end-relink-undetermined", e
    assert e["relink_gap_s"] is None and e["relink_names_unstamped"] == 1


def test_an_spo2_file_with_no_stamped_row_is_not_an_end(tmp_path):
    d = _ring_dir(tmp_path)
    (d / "Wellue_O2Ring-S_S8AW2100_20260922223924_SPO2.csv").write_text("Time,Oxygen Level,Pulse Rate,Motion\n")
    w = loss_audit.wear_ends(str(d), "O2Ring-S")
    assert w["ends"] == [
        {"file": "Wellue_O2Ring-S_S8AW2100_20260922223924_SPO2.csv", "usable": False, "reason": "no stamped SpO2 row"}
    ]
    assert w["worn_end"] is None


def test_the_ring_last_row_is_read_from_the_tail_of_a_long_file(tmp_path):
    d = _ring_dir(tmp_path)
    _ring(d, R0, worn_s=0, off_s=0, spo2_s=3000)  # ~90 KB: the last stamp is beyond the first 4 KB
    assert loss_audit._last_stamp(str(d / "Wellue_O2Ring-S_S8AW2100_20260922223924_SPO2.csv")) == R0 + dt.timedelta(
        seconds=2999
    )


def test_a_ring_end_pairs_with_the_ppg2w_of_ITS_OWN_session(tmp_path):
    d = _ring_dir(tmp_path)
    _ring(d, R0, worn_s=120, off_s=40, spo2_s=119)  # session 1 ends doffed
    s2 = R0 + dt.timedelta(hours=1)
    _ring(d, s2, worn_s=90, off_s=0, spo2_s=90)  # session 2: no tail
    e1, e2 = loss_audit.wear_ends(str(d), "O2Ring-S")["ends"]
    assert e1["ppg2w_file"] == "Wellue_O2Ring-S_S8AW2100_20260922223924_PPG2W.txt" and e1["tail_off"] is True
    assert e2["ppg2w_file"] == "Wellue_O2Ring-S_S8AW2100_20260922233924_PPG2W.txt" and e2["tail_off"] is False


def test_only_the_ring_pays_for_the_ppg2w_pass(tmp_path, monkeypatch):
    monkeypatch.setattr(loss_audit.nightqc, "ppg2w_contact_quality", lambda d: pytest.fail("H10 read PPG2W"))
    assert loss_audit.wear_ends(str(tmp_path), "H10") == {"available": True, "ends": [], "worn_end": None}


def test_the_last_stamp_of_a_one_row_file_keeps_its_first_character(tmp_path):
    p = tmp_path / "one.csv"
    p.write_text("22:39:24 22/09/2026,97,58,0\n")
    assert loss_audit._last_stamp(str(p)) == dt.datetime(2026, 9, 22, 22, 39, 24)


def test_a_byte_that_is_not_utf8_in_the_tail_does_not_hide_the_last_stamp(tmp_path):
    p = tmp_path / "bad.csv"
    p.write_bytes(b"Time,Oxygen Level,Pulse Rate,Motion\n22:39:24 22/09/2026,97,58,\xff\n22:39:25 22/09/2026,97,58,0\n")
    assert loss_audit._last_stamp(str(p)) == dt.datetime(2026, 9, 22, 22, 39, 25)


# ── a DELAY is not a LOSS: the device clock decides (H10 2026-09-17 → 09-23: 16 host gaps, 0 samples missing) ──
PERIOD_NS = 8_000_000  # 125 Hz: an even period, so 1.5 periods is a whole number of ns and the edge is exact


def _polar(path, rows, host_jumps=(), dev_steps=None, torn_at=None, dev_last=False, extra_bytes=None):
    """A Polar-shaped stream at 125 Hz. `host_jumps` = {row: seconds} added to the HOST clock from that row on;
    `dev_steps` = {row: ns} replacing that row's DEVICE step (default one period); row `torn_at` has no device
    value; `dev_last` puts the device column LAST in the header; `extra_bytes` = {row: raw bytes appended}."""
    host = 0.0
    dev = 1_000_000_000_000_000_000
    hdr = (
        "Phone timestamp;ecg [uV];sensor timestamp [ns]"
        if dev_last
        else "Phone timestamp;sensor timestamp [ns];ecg [uV]"
    )
    with open(path, "wb") as fh:
        fh.write((hdr + "\n").encode())
        for i in range(rows):
            host += dict(host_jumps).get(i, 0.0) + (PERIOD_NS / 1e9 if i else 0.0)
            if i:
                dev += (dev_steps or {}).get(i, PERIOD_NS)
            h = (T0 + dt.timedelta(seconds=host)).isoformat(timespec="milliseconds")
            dv = "" if i == torn_at else str(dev)
            row = f"{h};100;{dv}" if dev_last else f"{h};{dv};100"
            fh.write(row.encode() + (extra_bytes or {}).get(i, b"") + b"\n")


def _split(path):
    """(gaps, delays, span, cut) — the tuple shorthand these tests read. It lived in `loss_audit` as
    `stream_gaps_split` until `audit_night` began calling `stream_scan` for each fragment's endpoints,
    at which point nothing in production called the projection and `find_unwired` said so."""
    sc = loss_audit.stream_scan(str(path))
    return sc["gaps"], sc["delays"], sc["span"], sc["cut"]


def test_a_host_gap_the_device_clock_does_not_see_is_a_delay_not_a_loss(tmp_path):
    p = tmp_path / "Polar_H10_0284_20260920220000_ECG.txt"
    _polar(p, 15000, host_jumps={6000: 5.0})  # the batch arrived 5 s late; every sample is still there
    gaps, delays, span, cut = _split(p)
    assert gaps == [] and len(delays) == 1 and delays[0][2] == PERIOD_NS


def test_a_host_gap_the_device_clock_also_jumps_is_a_loss(tmp_path):
    p = tmp_path / "loss.txt"
    _polar(p, 15000, host_jumps={6000: 43.5}, dev_steps={6000: int(43.5e9) + PERIOD_NS})  # samples missing
    gaps, delays, _, _ = _split(p)
    assert delays == [] and len(gaps) == 1 and gaps[0][1] >= 43.0


def test_the_delay_edge_is_one_and_a_half_periods_exclusive_and_a_zero_step_is_a_delay(tmp_path):
    cases = {"edge": int(1.5 * PERIOD_NS), "under": int(1.5 * PERIOD_NS) - 1, "zero": 0}
    got = {}
    for name, step in cases.items():
        p = tmp_path / f"{name}.txt"
        _polar(p, 15000, host_jumps={6000: 5.0}, dev_steps={6000: step})
        gaps, delays, _, _ = _split(p)
        got[name] = "delay" if delays and not gaps else "gap" if gaps and not delays else (gaps, delays)
    assert got == {"edge": "gap", "under": "delay", "zero": "delay"}


def test_the_period_is_learned_at_exactly_the_200th_positive_step(tmp_path):
    assert loss_audit._PERIOD_ROWS == 200
    at = tmp_path / "at.txt"
    _polar(at, 3000, host_jumps={200: 5.0})  # the 200th step is row 200: the period is known before its gap is judged
    before = tmp_path / "before.txt"
    _polar(before, 3000, host_jumps={199: 5.0})  # one row earlier: no period yet, so a host gap stays a gap
    assert (len(_split(at)[1]), len(_split(before)[0])) == (1, 1)


def test_the_period_is_the_MEDIAN_positive_step_and_zero_steps_are_not_counted(tmp_path):
    # Steps alternate 4 ms / 12 ms: the median of the positive steps is 12 ms (edge 18 ms), a lower quantile would
    # be 4 ms (edge 6 ms). Two of every three steps are ZERO (repeated device stamps): counted, they would make
    # the median 0 and nothing could ever be a delay. The gap's device step is 10 ms: a delay only under the median.
    steps = {}
    for i in range(1, 3000):
        steps[i] = 0 if i % 3 else (4_000_000 if (i // 3) % 2 else 12_000_000)
    steps[2500] = 10_000_000
    p = tmp_path / "median.txt"
    _polar(p, 3000, host_jumps={2500: 5.0}, dev_steps=steps)
    gaps, delays, _, _ = _split(p)
    assert gaps == [] and [d[2] for d in delays] == [10_000_000]


def test_a_host_gap_exactly_at_the_cut_is_not_a_gap(tmp_path):
    p = tmp_path / "1hz.txt"
    _stream(
        str(p), ((300, 304),)
    )  # 1 s rows, no device clock: the cut is 5 × the 1 s cadence, and rows 299 → 304 sit exactly on it
    gaps, delays, _, cut = _split(p)
    assert cut == 5.0 and gaps == [] and delays == []


def test_the_device_column_is_found_by_name_last_or_second_and_a_bad_byte_is_not_fatal(tmp_path):
    last = tmp_path / "last.txt"
    _polar(last, 15000, host_jumps={6000: 5.0}, dev_last=True, extra_bytes={100: b"\xff"})
    padded = tmp_path / "padded.txt"
    _polar(padded, 15000, host_jumps={6000: 5.0})
    raw = padded.read_bytes().replace(b"sensor timestamp [ns]", b"sensor timestamp [ns]  ", 1)
    padded.write_bytes(raw)  # a header column name with trailing spaces is still that column
    torn_first = tmp_path / "torn_first.txt"
    _polar(torn_first, 15000, host_jumps={6000: 5.0}, torn_at=0)  # the first row carries no device time
    for f in (last, torn_first, padded):
        gaps, delays, _, _ = _split(f)
        assert gaps == [] and len(delays) == 1, f.name


def test_the_audit_publishes_each_delay_exactly_and_never_counts_it_as_lost(tmp_path):
    d = tmp_path / "captures" / "2026-09-20"
    d.mkdir(parents=True)
    f = d / "Polar_H10_0284_20260920220000_ECG.txt"
    # 26.5 s lands the rows either side of the jump 27 whole seconds apart: 27/60 and 27/61 round apart at one
    # decimal (0.5 vs 0.4), so a wrong divisor cannot pass by rounding to the same number.
    _polar(f, 20000, host_jumps={6000: 26.5, 12000: 43.5}, dev_steps={12000: int(43.5e9) + PERIOD_NS})
    gaps, delays, _, _ = _split(f)
    assert round(delays[0][1] / 60.0, 1) != round(delays[0][1] / 61.0, 1), (
        "the plant no longer discriminates the divisor"
    )
    v = loss_audit.audit_night(str(d), DEV, journal=lambda *a: [])["devices"]["Polar H10 0284"]
    (t, g, step) = delays[0]
    assert v["delays"] == [{"at": t.isoformat(timespec="seconds"), "s": round(g, 1), "device_ns": PERIOD_NS}]
    assert isinstance(v["delays"][0]["s"], float) and v["delays"][0]["s"] >= 27.0
    assert v["delayed_min"] == round(g / 60.0, 1) and v["delayed_min"] != round(g / 60.0, 2)
    assert len(v["gaps"]) == 1 and v["lost_min"] == round(gaps[0][1] / 60.0, 1)
    assert v["fragments"] == 2  # a delay does not split the stream


def test_a_ring_tail_that_starts_before_the_spo2_stream_stops_ends_the_worn_interval_there(tmp_path):
    # Inside the 30 s agreement bound the off-finger tail can precede the SpO2 file's last row: -10 s here.
    d = _ring_dir(tmp_path)
    _ring(d, R0, worn_s=100, off_s=40, spo2_s=111)  # tail starts +100, SpO2 last row +110
    (e,) = loss_audit.wear_ends(str(d), "O2Ring-S")["ends"]
    assert e["reason"] == "doff" and e["doff_at"] == (R0 + dt.timedelta(seconds=100)).isoformat()
    assert e["worn_end_at"] == e["doff_at"] and e["end_at"] == (R0 + dt.timedelta(seconds=110)).isoformat()


# ── the operator's time sync is its own cause (2026-09-24 22:00:54: one press, two H10 FAILs) ─────────────────
_H10_ADDR = "AA:BB:CC:DD:E0:1A"


def _journal_lines(*lines):
    class R:
        returncode = 0
        stdout = "\n".join(lines) + "\n"

    return lambda *a, **k: R()


def _pause(hms):
    return f"2026-09-24T{hms}-04:00 vigil python[1]: 2026-09-24 {hms},000 INFO Polar {_H10_ADDR}: offline-recording op — live capture paused"


_POST = (
    "2026-09-24T22:01:17-04:00 vigil python[1]: 2026-09-24 22:01:17,076 INFO 127.0.0.1 [24/Sep/2026:22:00:54 -0400] "
    '"POST /api/timesync/all HTTP/1.1" 200 1022 "http://vigil.local/monitor" "Mozilla/5.0"'
)


def test_a_time_sync_is_dated_from_its_request_start_and_owns_the_pauses_it_causes():
    run = _journal_lines(
        _pause("22:00:54"),  # at the request start: inside
        _pause("22:01:09"),
        "-- Boot 0f3c9a7e1d2b4c5a --",  # journalctl marks a reboot MID-stream; the lines after it still count
        _POST,  # logged at completion 22:01:17; the window runs to 22:02:17
        _pause("22:02:17"),  # exactly at the edge: inside
        _pause("22:02:18"),  # one second past it: the daemon's again
        '2026-09-24T22:03:00-04:00 vigil python[1]: 127.0.0.1 "POST /api/timesync/all HTTP/1.1" 200 0',  # no brackets
        '2026-09-24T22:04:00-04:00 vigil python[1]: 127.0.0.1 [24/Xyz/2026:22:03:59 -0400] "POST /api/timesync/all"',
    )
    ev = loss_audit.read_journal(("Polar H10 02849638", _H10_ADDR), T0, T0 + dt.timedelta(hours=8), run=run)
    at = lambda hms: dt.datetime.fromisoformat(f"2026-09-24T{hms}")  # noqa: E731
    assert ev == [
        (at("22:00:54"), loss_audit.OPERATOR_TIMESYNC),
        (at("22:00:54"), loss_audit.OPERATOR_TIMESYNC),
        (at("22:01:09"), loss_audit.OPERATOR_TIMESYNC),
        (at("22:02:17"), loss_audit.OPERATOR_TIMESYNC),
        (at("22:02:18"), "daemon:pull paused live"),
    ]
    # the H10 gap that opened at 22:01:08 is the operator's, not the daemon's (nor unattributed)
    assert loss_audit.attribute_gaps([(at("22:01:08"), 20.6)], ev) == [
        (at("22:01:08"), 20.6, loss_audit.OPERATOR_TIMESYNC)
    ]


def test_the_access_start_parser_refuses_what_it_cannot_read():
    assert loss_audit._access_start("no brackets here") is None
    assert loss_audit._access_start("[24/Xyz/2026:22:00:54 -0400]") is None
    assert loss_audit._access_start("x [01/Jan/2027:00:00:05 +0100] y") == dt.datetime(2027, 1, 1, 0, 0, 5)
    assert loss_audit._access_start("[31/Dec/2026:23:59:59 -0400]") == dt.datetime(2026, 12, 31, 23, 59, 59)


# ---------------------------------------------------------------------------------------------------
# THE AUDIT'S OWN POPULATION — every fragment, and a cause the daemon logs AFTER the gap starts.
# residue 2026-09-24-loss-audit-audits-only-the-largest-file
#        2026-09-25-loss-audit-attribution-looks-only-backward
# ---------------------------------------------------------------------------------------------------


def _frag(path, rows, *, host0=0.0, dev0=1_000_000_000_000_000_000, period=PERIOD_NS):
    """One fragment of a Polar stream, its host clock and device counter both starting where told — so a
    caller can place two files a known distance apart on BOTH clocks and the boundary becomes judgeable."""
    with open(path, "w", encoding="utf-8") as fh:
        fh.write("Phone timestamp;sensor timestamp [ns];ecg [uV]\n")
        for i in range(rows):
            h = (T0 + dt.timedelta(seconds=host0 + i * period / 1e9)).isoformat(timespec="milliseconds")
            fh.write(f"{h};{dev0 + i * period};100\n")


def _two_fragment_night(tmp_path, *, boundary_s, dev_advance_s, name="2026-09-20"):
    """A night whose primary stream is TWO files. `boundary_s` is the host gap between the last row of the
    first and the first row of the second; `dev_advance_s` is what the DEVICE counter advanced across that
    boundary — equal to the host gap means real loss, ~0 means the second file resumed where the first
    stopped and the samples were merely late."""
    d = tmp_path / "captures" / name
    d.mkdir(parents=True)
    rows = 15000  # 120 s at 125 Hz
    span1 = (rows - 1) * PERIOD_NS / 1e9
    _frag(str(d / "Polar_H10_0284_20260920220000_ECG.txt"), rows)
    _frag(
        str(d / "Polar_H10_0284_20260920220400_ECG.txt"),
        rows,
        host0=span1 + boundary_s,
        dev0=1_000_000_000_000_000_000 + int((span1 + dev_advance_s) * 1e9),
    )
    (d / "Polar_H10_0284_20260920220000_HR.txt").write_text("Phone timestamp;HR [bpm]\n" + T0.isoformat() + ";62\n")
    return str(d)


def test_PLANT_a_cause_logged_AFTER_the_gap_start_is_attributed(tmp_path):
    """residue 2026-09-25. The gap's start is the stream's LAST DELIVERED ROW, and the daemon logs the
    action that caused it AFTER that row — measured on the H10 over 2026-09-17→23, all 39 real-loss gaps
    had the pause line 1-3 s after the start and NONE before it, so all 39 read `unattributed`. The
    geometry here is the recorded 2026-09-21T00:17:54 case: an 11.8 s step with the pause at 00:17:55.895.
    """
    t0 = dt.datetime(2026, 9, 21, 0, 17, 54)
    gaps = [(t0, 11.8)]
    events = [(t0 + dt.timedelta(seconds=1.895), "daemon:pull paused live")]
    got = loss_audit.attribute_gaps(gaps, events)
    assert got[0][2] == "daemon:pull paused live", (
        "a daemon-caused loss read as unattributed inflates SOLID-NIGHT's unattributed leg with the "
        "daemon's own designed behaviour",
        got,
    )


def test_PLANT_every_fragment_of_the_primary_stream_is_audited(tmp_path):
    """residue 2026-09-24. `audit_night` audited ONE file per device — the largest — so on a fragmented
    night the ledger read as the whole night while 18.7-55.2 % of the recorded span went unexamined
    (measured on vigil: 2026-09-10 H10 4 files 53.7 % unaudited; 2026-09-19 Verity 5 files 55.2 %;
    2026-09-05 ring 32 files 18.7 %). Two equal fragments here, so `max(getsize)` cannot pick 'the' one.
    """
    d = _two_fragment_night(tmp_path, boundary_s=60.0, dev_advance_s=60.0)
    a = loss_audit.audit_night(d, DEV, journal=lambda *a: [])
    dev = a["devices"]["Polar H10 0284"]
    assert [f["file"] for f in dev["files"]] == [
        "Polar_H10_0284_20260920220000_ECG.txt",
        "Polar_H10_0284_20260920220400_ECG.txt",
    ], dev
    assert dev["span_min"] == pytest.approx(2 * 119.992 / 60.0, abs=0.05), (
        "the span must be the sum over fragments, not one file's",
        dev["span_min"],
    )


def test_PLANT_the_gap_BETWEEN_two_fragments_is_itself_audited(tmp_path):
    """The row's own point: a fragment boundary is a delivery event, so the gap between two fragments is a
    loss that no per-file scan can see and 'sum the files' gaps' would miss. Judged like any other host
    gap — by the DEVICE counter (#3157): advancing across the boundary by the whole 60 s means the samples
    are gone."""
    d = _two_fragment_night(tmp_path, boundary_s=60.0, dev_advance_s=60.0)
    a = loss_audit.audit_night(d, DEV, journal=lambda *a: [])
    dev = a["devices"]["Polar H10 0284"]
    boundary = [g for g in dev["gaps"] if g.get("boundary")]
    assert len(boundary) == 1 and boundary[0]["s"] == pytest.approx(60.0, abs=0.1), dev["gaps"]
    assert dev["lost_min"] == pytest.approx(1.0, abs=0.05), dev["lost_min"]


def test_CONTROL_a_boundary_the_device_counter_did_not_advance_across_is_a_DELAY(tmp_path):
    """#3157 at the boundary, and the reason `boundary_gap` exists rather than "sum the files' gaps".

    The second fragment resumes where the first stopped ON THE DEVICE CLOCK: the samples were not lost, the
    delivery was. A 60 s host wait with a ~0 s counter advance must land in `delays` and leave `lost_min` at
    zero, exactly as the same shape inside one file does."""
    d = _two_fragment_night(tmp_path, boundary_s=60.0, dev_advance_s=0.0)
    a = loss_audit.audit_night(d, DEV, journal=lambda *a: [])
    dev = a["devices"]["Polar H10 0284"]
    assert dev["boundary_gaps"] == 0 and dev["lost_min"] == 0.0, dev
    assert dev["delayed_min"] == pytest.approx(1.0, abs=0.05), dev["delayed_min"]
    assert [g for g in dev["gaps"] if g.get("boundary")] == [], dev["gaps"]


def test_CONTROL_a_single_file_night_is_audited_exactly_as_before(tmp_path):
    """The population change must not move a night that was never fragmented. Every number the audit
    publishes for a one-file device is what a scan of that one file says, and no boundary is invented."""
    d = _night(tmp_path, holes=((200, 320),))
    a = loss_audit.audit_night(d, DEV, journal=lambda *a: [])
    dev = a["devices"]["Polar H10 0284"]
    sc = loss_audit.stream_scan(os.path.join(d, "Polar_H10_0284_20260920220000_ECG.txt"))
    assert dev["boundary_gaps"] == 0, dev
    assert [f["file"] for f in dev["files"]] == ["Polar_H10_0284_20260920220000_ECG.txt"], dev
    assert dev["span_min"] == round(sc["span"] / 60.0, 1), dev
    assert dev["fragments"] == len(sc["gaps"]) + 1, dev
    assert len(dev["gaps"]) == len(sc["gaps"]), dev


def test_CONTROL_the_verdict_object_shape_is_untouched_on_a_fragmented_night(tmp_path):
    """The audit body grew; the VERDICT must not. Its population still counts devices by `file`, which is
    why that key kept its old name and meaning even though `files` is now the audited population."""
    d = _two_fragment_night(tmp_path, boundary_s=60.0, dev_advance_s=60.0)
    v = loss_audit.night_verdict(loss_audit.audit_night(d, DEV, journal=lambda *a: []), night_dir=d)
    js_validate(v)
    assert set(v) >= {
        "schema",
        "gate",
        "status",
        "population",
        "criterion",
        "result",
        "evidence",
        "reason",
        "producedBy",
        "at",
    }, sorted(v)
    assert v["population"] == {"checked": 1, "eligible": 1, "excluded": 0}, v["population"]


def test_boundary_gap_REFUSES_to_call_a_wait_a_delay_without_the_counters_word(tmp_path):
    """Three ways the counter cannot answer, all of which must fall to `loss` — the direction that cannot
    silently forgive a real hole. A reconnect RESETS the counter (§🔒 §7: a resync is a change of clock),
    so a backwards step is not a small step; it is a different clock, and it bounds nothing."""
    t = dt.datetime(2026, 9, 20, 22, 0, 0)
    prev = {"last": t, "cut": 1.0, "period_ns": PERIOD_NS, "last_dev": 1_000_000_000_000_000_000}
    nxt_ok = {"first": t + dt.timedelta(seconds=60), "first_dev": 1_000_000_000_000_000_000}
    assert loss_audit.boundary_gap(prev, nxt_ok)[0] == "delay"  # the counter held its place
    assert loss_audit.boundary_gap({**prev, "last_dev": None}, nxt_ok)[0] == "loss"  # no counter here
    assert loss_audit.boundary_gap(prev, {**nxt_ok, "first_dev": None})[0] == "loss"  # none there
    assert loss_audit.boundary_gap({**prev, "period_ns": None}, nxt_ok)[0] == "loss"  # no period learnt
    back = {**nxt_ok, "first_dev": 1_000_000_000_000_000_000 - 10**9}  # counter RESET
    assert loss_audit.boundary_gap(prev, back)[0] == "loss"
    assert loss_audit.boundary_gap(prev, {**nxt_ok, "first": t + dt.timedelta(seconds=0.5)}) is None
    assert loss_audit.boundary_gap({**prev, "last": None}, nxt_ok) is None
    assert loss_audit.boundary_gap(prev, {**nxt_ok, "first": None}) is None


def test_an_event_deep_inside_the_outage_is_recorded_but_never_the_cause():
    """`in_gap_cause`. An event that merely happens during an outage is not its cause — the measurement is
    that the causing line lands 1-3 s after the start — so a `dbus busy` 100 s into a 121 s gap is published
    where a reader can see it and loses to a `not-worn drop` 1 s before the start."""
    t0 = T0 + dt.timedelta(seconds=199)
    ev = [(t0 - dt.timedelta(seconds=1), "daemon:not-worn drop"), (t0 + dt.timedelta(seconds=100), "link:dbus busy")]
    r = loss_audit.attribute_gaps_detail([(t0, 121.0)], ev)[0]
    assert r["cause"] == "daemon:not-worn drop" and r["cause_dir"] == "before", r
    assert r["in_gap_cause"] == "link:dbus busy", r


# ---------------------------------------------------------------------------------------------------
# THE RING'S STALLS — residue 2026-09-25-ring-stalls-count-as-loss-without-a-device-clock
#
# ⚠️ THAT ROW'S TITLE USES WORDING THE OWNER HAS REJECTED ON SIGHT ("o2 has crystal and time sync. how
# is that not clock?", 2026-08-17). The ring HAS a clock: an onboard RTC we deliberately discipline with
# `SET_UTC_TIME (0xC0)`. What its EXPORTED AXIS carries is no per-sample clock READINGS — the raw streams'
# `sensor timestamp [ns]` is drawn, `sample_index x 7,953,045 ns`, one delta value at 100.0 % across 16
# files — and the `_SPO2.csv` primary carries no device column at all (`Time,Oxygen Level,Pulse Rate,
# Motion`). So the delay test, which compares a host gap against a device-counter step, has nothing to
# read, and every event-loop stall fell to `loss` by default.
#
# The witness the ring DOES carry is `duration_s` in the 0x04 frames (`OXYFRAME.txt`): a counter of
# SECONDS OF SIGNAL PRODUCED, not seconds of time. That asymmetry is exactly what makes it usable here —
# a stall the ring produced signal across advanced it, a stall the ring was silent through did not — and
# it is also the limit: "advanced by 13" and "13 s of time passed" are different claims, and only the
# first is available.
# ---------------------------------------------------------------------------------------------------

_OXY_HDR = (
    "Phone timestamp;duration_s;pi_pct;motion;spo2;pr;contact;battery_pct;batt_state;flag;"
    "ppg_n;ppg_dur_step;ppg_offset;flag_raw;alarm_raw;run_status\n"
)


def _oxyframe(d, start, secs, *, stall_at=None, stall_s=0, freeze=False, dur0=0, late_s=0.0):
    """An `OXYFRAME.txt` for a ring session: one frame per second carrying `duration_s`.

    `stall_at`/`stall_s` cut the frames out for that window, as an event-loop stall does. `freeze` keeps
    the counter at its pre-stall value when delivery resumes — the ring produced NOTHING across the
    stall — where the default resumes at the value continuous production would have reached. `late_s`
    moves the stamp of each frame after the stall, as a slower delivery does.
    """
    stamp = start.strftime("%Y%m%d%H%M%S")
    with open(d / f"Wellue_O2Ring-S_S8AW2100_{stamp}_OXYFRAME.txt", "w") as fh:
        fh.write(_OXY_HDR)
        for sec in range(secs):
            if stall_at is not None and stall_at <= sec < stall_at + stall_s:
                continue
            dur = dur0 + (min(sec, stall_at) if (freeze and stall_at is not None and sec >= stall_at) else sec)
            late = late_s if stall_at is not None and sec >= stall_at else 0.0
            t = (start + dt.timedelta(seconds=sec + late)).isoformat(timespec="milliseconds")
            fh.write(f"{t};{dur};25.5;0;97;58;1;80;0;0;126;1;0;0;0;2\n")


def _ring_stall_night(tmp_path, *, witness="advancing", stall_at=100, stall_s=12):
    """A ring night whose SpO2 primary has one stall, with the 0x04 signal witness beside it (or not)."""
    d = tmp_path / "captures" / "2026-09-22"
    d.mkdir(parents=True)
    start = dt.datetime(2026, 9, 22, 22, 39, 24)
    with open(d / "Wellue_O2Ring-S_S8AW2100_20260922223924_SPO2.csv", "w") as fh:
        fh.write("Time,Oxygen Level,Pulse Rate,Motion\n")
        for sec in range(300):
            if stall_at <= sec < stall_at + stall_s:
                continue
            fh.write((start + dt.timedelta(seconds=sec)).strftime("%H:%M:%S %d/%m/%Y") + ",97,58,0\n")
    if witness != "absent":
        _oxyframe(d, start, 300, stall_at=stall_at, stall_s=stall_s, freeze=(witness == "frozen"))
    return str(d)


RING_DEV = [{"name": "Ring", "model": "O2Ring-S"}]


def test_PLANT_a_ring_stall_the_signal_counter_advanced_across_is_UNDELIVERED(tmp_path):
    """The ring kept producing signal through the stall — `duration_s` advanced by the stall's length — so
    those seconds EXIST and we do not hold them. #3168 read the same advance as "only the delivery was
    lost" and moved the span into `delays`, out of the number the night is judged on; that is a
    device-side claim standing in for a recording-side one, and a 13 s hole is worn-but-not-recorded
    whatever the ring was doing. The span stays in loss under its own name, and `by_cause` still carries
    the attribution #3168 wanted."""
    d = _ring_stall_night(tmp_path, witness="advancing")
    dev = loss_audit.audit_night(d, RING_DEV, journal=lambda *a: [])["devices"]["Ring"]
    # the ledger publishes minutes to one decimal, so 13 s is 0.2 — asserted as published, not as 13/60
    assert dev["lost_min"] == 0.2, ("a produced span we do not hold is still loss", dev)
    assert [g["witness"] for g in dev["gaps"]] == ["undelivered"], dev["gaps"]
    assert dev["gaps"][0]["witness_advance_s"] == 13.0, dev["gaps"]
    assert dev["delayed_min"] == 0.0, dev["delayed_min"]  # the witness moves nothing into `delays`
    assert dev["unwitnessed_min"] == 0.0, dev


def test_the_witness_advance_is_published_to_ONE_decimal(tmp_path):
    """The frame stamps carry milliseconds, so the advance does too. Frames that come 0.28 s later after
    the stall give 13 - 0.28 = 12.72 s: 12.7 at one decimal, 13 as an integer, 12.72 at two."""
    d = _ring_stall_night(tmp_path, witness="absent")
    night = tmp_path / "captures" / "2026-09-22"
    _oxyframe(night, dt.datetime(2026, 9, 22, 22, 39, 24), 300, stall_at=100, stall_s=12, late_s=0.28)
    dev = loss_audit.audit_night(d, RING_DEV, journal=lambda *a: [])["devices"]["Ring"]
    assert [(g["witness"], g["witness_advance_s"]) for g in dev["gaps"]] == [("undelivered", 12.7)], dev["gaps"]


def test_no_reported_gap_can_fit_the_rings_replay_ceiling(tmp_path):
    """THE TRIPWIRE for the sentence above. A gap is reported only above the stream's own cadence cut,
    whose floor is `nights_index.GAP_S`, and a late delivery could carry at most
    `RING_REPLAY_CEILING_S` seconds of backlog. While the floor is at or above the ceiling, no gap that
    reaches `witness_judges` could have been delivered late — which is why the witness has no
    delivered-late verdict at all. If either number moves this fails, and the next session knows the
    bucket means something again."""
    ceiling = loss_audit.RING_REPLAY_CEILING_S
    assert nights_index.GAP_S >= ceiling, (nights_index.GAP_S, ceiling)
    # and the ceiling reads its two inputs rather than restating either
    assert ceiling == oxyii.SAMPLES_A_CAP / loss_audit.RING_NOMINAL_FS


def test_PLANT_a_ring_stall_the_counter_did_NOT_advance_across_is_a_LOSS(tmp_path):
    """The mirror: the counter is frozen across the stall, so the ring produced nothing and those seconds
    of signal do not exist anywhere. That IS loss, and it must still read as loss."""
    d = _ring_stall_night(tmp_path, witness="frozen")
    dev = loss_audit.audit_night(d, RING_DEV, journal=lambda *a: [])["devices"]["Ring"]
    assert dev["lost_min"] == 0.2, dev
    assert [g["witness"] for g in dev["gaps"]] == ["silence"], dev["gaps"]
    # 1 s of the 13 was produced — under the gap minus one count, so the rest is signal that never was
    assert dev["gaps"][0]["witness_advance_s"] == 1.0, dev["gaps"]
    assert dev["unwitnessed_min"] == 0.0, dev


def test_PLANT_a_ring_stall_with_no_witness_is_UNKNOWN_and_never_loss_by_default(tmp_path):
    """No `OXYFRAME.txt` beside the primary: nothing on the device side can say whether those seconds were
    produced. The honest output is that the gap is unwitnessed, with its minutes reported under their own
    name — not folded into `lost_min`, which is a measurement of signal that demonstrably did not exist."""
    d = _ring_stall_night(tmp_path, witness="absent")
    dev = loss_audit.audit_night(d, RING_DEV, journal=lambda *a: [])["devices"]["Ring"]
    assert dev["lost_min"] == 0.0, ("loss by default is the defect", dev)
    assert dev["unwitnessed_min"] == 0.2, dev
    assert [g["witness"] for g in dev["gaps"]] == ["unwitnessed"], dev["gaps"]
    # the gap is still PUBLISHED with its length and cause — reported, just not claimed as lost signal
    assert dev["gaps"][0]["s"] == 13.0 and dev["gaps"][0]["witness_advance_s"] is None, dev["gaps"]


def test_CONTROL_a_POLAR_stream_with_no_device_column_does_not_borrow_the_rings_witness(tmp_path):
    """THE SCOPING CONTROL, and it caught a real error in the first draft of this change. Gating the
    witness on "this scan found no counter" fires for an H10 file that carries no device column — an older
    night, a torn header — and `duration_s` is the RING's production counter, which says nothing whatever
    about an H10. So the gate is the ring's own primary. A Polar stream keeps exactly the behaviour it had:
    its gaps are loss, and no witness key appears on them."""
    d = _night(tmp_path, holes=((200, 320),))  # `_stream` writes "Phone timestamp;x" — no counter
    (tmp_path / "captures" / "2026-09-20" / "Wellue_O2Ring-S_S8AW2100_20260920220000_OXYFRAME.txt").write_text(
        _OXY_HDR + "2026-09-20T22:03:19.000;0;25.5;0;97;58;1;80;0;0;126;1;0;0;0;2\n"
    )
    dev = loss_audit.audit_night(d, DEV, journal=lambda *a: [])["devices"]["Polar H10 0284"]
    assert dev["lost_min"] == pytest.approx(121 / 60.0, abs=0.05), dev
    assert dev["unwitnessed_min"] == 0.0, dev
    assert all("witness" not in g for g in dev["gaps"]), dev["gaps"]


def test_a_ring_counter_that_RESET_across_the_gap_is_unwitnessed_not_silence(tmp_path):
    """A new recording session zeroes `duration_s`, so a backwards step is not a small advance — it is a
    different count, and nothing about the old value bounds the new one. Reading that as silence would
    turn every ring session restart into invented signal loss (§🔒 §7, the same rule `boundary_gap` keeps
    for a device counter that goes backwards)."""
    d = tmp_path / "captures" / "2026-09-22"
    d.mkdir(parents=True)
    start = dt.datetime(2026, 9, 22, 22, 39, 24)
    with open(d / "Wellue_O2Ring-S_S8AW2100_20260922223924_SPO2.csv", "w") as fh:
        fh.write("Time,Oxygen Level,Pulse Rate,Motion\n")
        for sec in range(300):
            if 100 <= sec < 112:
                continue
            fh.write((start + dt.timedelta(seconds=sec)).strftime("%H:%M:%S %d/%m/%Y") + ",97,58,0\n")
    _oxyframe(d, start, 100, dur0=500)  # before: counting from 500
    _oxyframe(d, start + dt.timedelta(seconds=112), 188, dur0=0)  # after: a fresh session at 0
    dev = loss_audit.audit_night(str(d), RING_DEV, journal=lambda *a: [])["devices"]["Ring"]
    assert [g["witness"] for g in dev["gaps"]] == ["unwitnessed"], dev["gaps"]
    assert dev["lost_min"] == 0.0 and dev["unwitnessed_min"] == 0.2, dev


def test_the_signal_witness_survives_a_torn_row_and_an_unreadable_frame_file(tmp_path):
    """A torn row carries no counter and is skipped, not read as a zero (∅). An unreadable frame file is
    not the absence of a witness either — the others still answer."""
    d = tmp_path / "captures" / "2026-09-22"
    d.mkdir(parents=True)
    start = dt.datetime(2026, 9, 22, 22, 39, 24)
    with open(d / "Wellue_O2Ring-S_S8AW2100_20260922223924_OXYFRAME.txt", "w") as fh:
        fh.write(_OXY_HDR)
        fh.write(f"{start.isoformat(timespec='milliseconds')};0;25.5;0;97;58;1;80;0;0;126;1;0;0;0;2\n")
        fh.write(f"{(start + dt.timedelta(seconds=1)).isoformat(timespec='milliseconds')};;25.5\n")  # torn
        fh.write("\n")  # a blank line: no fields at all
        fh.write("# a comment the writer left;7\n")  # two fields, but no stamp to read
        fh.write(
            f"{(start + dt.timedelta(seconds=2)).isoformat(timespec='milliseconds')};2;25.5;0;97;58;1;80;0;0;126;1;0;0;0;2\n"
        )
    (d / "Wellue_O2Ring-S_S8AW2100_20260922224000_OXYFRAME.txt").mkdir()  # unreadable: a directory
    w = loss_audit.signal_witness(str(d))
    assert [v for _t, v in w] == [0, 2], w


def test_a_gap_the_witness_does_not_BRACKET_is_unwitnessed(tmp_path):
    """The counter can only speak about a span it has a reading on either side of. A gap before its first
    frame — or after its last — gets no verdict rather than a guess, which is the same refusal as a missing
    file and for the same reason: the audit may not invent the ring's production."""
    t = dt.datetime(2026, 9, 22, 22, 39, 24)
    w = [(t + dt.timedelta(seconds=k), k) for k in range(100, 200)]
    assert loss_audit.witness_judges(w, t, 13.0) == ("unwitnessed", None)  # before the first
    assert loss_audit.witness_judges(w, t + dt.timedelta(seconds=250), 13.0) == ("unwitnessed", None)
    # and the control: a gap it DOES bracket gets a verdict
    verdict_, advance = loss_audit.witness_judges(w, t + dt.timedelta(seconds=120), 13.0)
    assert (verdict_, advance) == ("undelivered", 13.0), (verdict_, advance)


# ── the witness's own edges ─────────────────────────────────────────────────────────────────────────
# Each of these pins one boundary of `witness_judges` or one refusal of `signal_witness`. They exist
# because the diff-scoped mutation gate found every one of them unobserved: the three plants above prove
# the mechanism works on the shapes the corpus shows, and say nothing about where its edges are.


def test_the_witness_can_answer_from_its_very_FIRST_reading(tmp_path):
    """`i < 0`, not `i <= 0` or `i < 1`. The reading at or before the gap start may BE the first row the
    witness has — a stall in the opening seconds of a session — and that reading is as good as any other.
    Refusing it would make the first gap of every night unwitnessed."""
    t = dt.datetime(2026, 9, 22, 22, 39, 24)
    w = [(t, 0)] + [(t + dt.timedelta(seconds=k), k) for k in range(20, 40)]
    verdict_, advance = loss_audit.witness_judges(w, t, 20.0)  # bracketed by index 0 and a later row
    assert (verdict_, advance) == ("undelivered", 20.0), (verdict_, advance)


def test_a_counter_that_did_not_move_at_all_is_SILENCE_not_unwitnessed(tmp_path):
    """`advance < 0`, not `<= 0` or `< 1`. Zero advance is the counter's clearest possible statement — the
    ring produced nothing across that span — and it is the whole reason this witness works. Only a
    NEGATIVE step is unjudgeable, because that is a new session's count rather than a small one."""
    t = dt.datetime(2026, 9, 22, 22, 39, 24)
    w = [(t + dt.timedelta(seconds=k), 500) for k in range(0, 40)]  # frozen at 500 throughout
    assert loss_audit.witness_judges(w, t + dt.timedelta(seconds=5), 20.0) == ("silence", 0.0)


def test_an_advance_EXACTLY_one_count_short_of_the_gap_is_still_ACCOUNTED_FOR(tmp_path):
    """`>=`, not `>`. The counter is 1 Hz, so it can only ever agree with a gap to within one count —
    `RING_WITNESS_TOL_S` is that quantum, and a gap it accounts for to exactly the quantum is accounted
    for. Which side the boundary falls on is a decision about the counter's resolution, not an accident."""
    t = dt.datetime(2026, 9, 22, 22, 39, 24)
    g = 13.0
    exact = g - loss_audit.RING_WITNESS_TOL_S  # 12.0 s of produced signal
    w = [(t, 100), (t + dt.timedelta(seconds=g), 100 + int(exact))]
    assert loss_audit.witness_judges(w, t, g) == ("undelivered", exact)
    # and one count less is not: the boundary is a decision, so it is asserted from both sides
    w2 = [(t, 100), (t + dt.timedelta(seconds=g), 100 + int(exact) - 1)]
    assert loss_audit.witness_judges(w2, t, g) == ("silence", exact - 1)


def test_the_witness_reads_a_row_of_EXACTLY_two_fields(tmp_path):
    """`len(parts) < 2`, not `<= 2` or `< 3`. The stamp and the counter are the only two fields this needs,
    so a row trimmed to exactly those two is usable — and a writer that ever emits a narrower frame row
    would otherwise have its counter silently dropped."""
    d = tmp_path / "captures" / "2026-09-22"
    d.mkdir(parents=True)
    t = dt.datetime(2026, 9, 22, 22, 39, 24)
    (d / "Wellue_O2Ring-S_S8AW2100_20260922223924_OXYFRAME.txt").write_text(
        _OXY_HDR + f"{t.isoformat(timespec='milliseconds')};7\n"
    )  # exactly two fields
    assert loss_audit.signal_witness(str(d)) == [(t, 7)]


# ── residue 2026-10-28-the-signal-witness-reads-the-ring-counter-by-position ────────────────────────


def test_the_signal_witness_reads_the_counter_BY_NAME_not_by_POSITION(tmp_path):
    """The counter is `duration_s`, named in the header, and the reader must find it there.

    Two layouts of this file are in the corpus already — the daemon's current 16 columns and a trimmed
    older one — so a column's index is not a property of the file, and the next writer change moves it
    again. The header below puts another number first: a positional reader returns THAT number as the
    ring's produced seconds, and every verdict built on it describes a different field."""
    d = tmp_path / "captures" / "2026-09-22"
    d.mkdir(parents=True)
    t = dt.datetime(2026, 9, 22, 22, 39, 24)
    with open(d / "Wellue_O2Ring-S_S8AW2100_20260922223924_OXYFRAME.txt", "w") as fh:
        fh.write("Phone timestamp;seq;duration_s;ppg_n\n")  # `seq` sits where `duration_s` used to
        for sec in range(3):
            stamp = (t + dt.timedelta(seconds=sec)).isoformat(timespec="milliseconds")
            fh.write(f"{stamp};{9000 + sec};{sec};126\n")
    assert [v for _s, v in loss_audit.signal_witness(str(d))] == [0, 1, 2], "the named cell, not cell 1"


def test_a_frame_file_with_NO_header_AT_ALL_yields_no_witness_row(tmp_path):
    """Without a header there is no column contract, so there is no counter to read — and a reader that
    guesses one on a layout it has never seen reports a number it cannot name. The honest result is an
    empty witness, which the audit then reports as `unwitnessed` rather than as silence."""
    d = tmp_path / "captures" / "2026-09-22"
    d.mkdir(parents=True)
    t = dt.datetime(2026, 9, 22, 22, 39, 24)
    (d / "Wellue_O2Ring-S_S8AW2100_20260922223924_OXYFRAME.txt").write_text(
        f"{t.isoformat(timespec='milliseconds')};7;25.5;0;97;58;1;80;0;0;126;1;0;0;0;2\n"
    )
    assert loss_audit.signal_witness(str(d)) == []


# ── residue 2026-10-28-the-signal-witness-lands-on-the-capped-first-reply-after-a-stall ─────────────


def test_the_witness_reads_the_SETTLED_count_not_the_CAPPED_first_reply(tmp_path):
    """The shape of the real 00:48 stall, in the three readings it produced.

    The first reply after a stall carries at most `SAMPLES_A_CAP` samples, so its counter can advance by
    at most `RING_REPLAY_CEILING_S` seconds however long the ring kept producing. Reading that reply is
    reading the TRANSPORT's cap, not the ring's production: here it says `+1` across a 13.7 s hole and
    the gap reads as silence the ring never had. The settled reading arrives 1.2 s later and says +15."""
    t = dt.datetime(2026, 9, 22, 22, 39, 24)
    g = 13.715
    w = [
        (t, 8465),  # the last reading before the stall
        (t + dt.timedelta(seconds=g), 8466),  # the first reply back: capped, +1
        (t + dt.timedelta(seconds=14.938), 8480),  # settled, 1.223 s later: +15
    ]
    verdict_, advance = loss_audit.witness_judges(w, t, g)
    assert verdict_ == "undelivered", (verdict_, advance)
    assert advance == pytest.approx(15.0 - 1.223, abs=0.001), advance
    # and the control: the capped reply ALONE is the old answer, which this test exists to refuse
    capped = [w[0], w[1]]
    assert loss_audit.witness_judges(capped, t, g) == ("silence", 1.0)


def test_a_reading_JUST_OUTSIDE_the_settle_window_is_not_read(tmp_path):
    """`RING_WITNESS_SETTLE_S` is a window, not a search for the file's largest number. A reading 3.001 s
    after delivery resumed is a later second's production, not the settling of this one, and folding it in
    would credit the gap with signal produced after it ended. The boundary is asserted from both sides:
    the test above reads a row 1.223 s in, this one refuses a row just past the edge."""
    t = dt.datetime(2026, 9, 22, 22, 39, 24)
    g = 13.0
    settle = loss_audit.RING_WITNESS_SETTLE_S
    w = [
        (t, 8465),
        (t + dt.timedelta(seconds=g), 8466),
        (t + dt.timedelta(seconds=g + settle + 0.001), 8480),  # one millisecond past the window
    ]
    assert loss_audit.witness_judges(w, t, g) == ("silence", 1.0)


def test_the_seconds_OUTSIDE_the_gap_are_SUBTRACTED_from_the_advance(tmp_path):
    """The two readings bracket the gap, so they also bracket seconds the gap does not cover, and the
    counter advanced across those too. A ring producing continuously through a 13 s hole that is read
    5 s early and 4 s late advances by 22 — and 22 s of production inside a 13 s hole is not a
    measurement, it is the bracket. What the gap is credited with is the advance minus the overhang."""
    t = dt.datetime(2026, 9, 22, 22, 39, 24)
    g = 13.0
    w = [
        (t - dt.timedelta(seconds=5), 500),  # 5 s before the gap starts
        (t + dt.timedelta(seconds=g + 4), 522),  # 4 s after it ends; 1 count per second throughout
    ]
    assert loss_audit.witness_judges(w, t, g) == ("undelivered", 13.0)


def test_a_NEGATIVE_step_reports_the_RAW_step_before_any_subtraction(tmp_path):
    """A backwards counter is a new session's count, and the overhang subtraction describes production.
    Subtracting wall seconds from a number that is not an advance at all produces a second wrong number
    beside the refusal, so the raw step travels out as the diagnostic it is."""
    t = dt.datetime(2026, 9, 22, 22, 39, 24)
    w = [(t - dt.timedelta(seconds=5), 500), (t + dt.timedelta(seconds=17), 0)]
    assert loss_audit.witness_judges(w, t, 13.0) == ("unwitnessed", -500.0)


def test_the_witness_replaces_an_undecodable_byte_rather_than_dying_on_it(tmp_path):
    """`errors="replace"`, kept. A frame file with a torn byte is a live-journal shape, and the rows either
    side of it still carry counters — a strict decode would raise inside the audit and take the whole
    night's witness with it."""
    d = tmp_path / "captures" / "2026-09-22"
    d.mkdir(parents=True)
    t = dt.datetime(2026, 9, 22, 22, 39, 24)
    p = d / "Wellue_O2Ring-S_S8AW2100_20260922223924_OXYFRAME.txt"
    with open(p, "wb") as fh:
        fh.write(_OXY_HDR.encode())
        fh.write(f"{t.isoformat(timespec='milliseconds')};1;25.5\n".encode())
        fh.write(b"\xff\xfe not a stamp;2\n")  # invalid UTF-8 mid-file
        fh.write(f"{(t + dt.timedelta(seconds=2)).isoformat(timespec='milliseconds')};3;25.5\n".encode())
    assert [v for _t, v in loss_audit.signal_witness(str(p.parent))] == [1, 3]


def test_one_unreadable_frame_file_does_not_stop_the_witness_reading_the_REST(tmp_path):
    """`continue`, never `break`. The unreadable file is named so it sorts FIRST — under `break` the
    readable session after it is never opened and the night reads as having no witness at all, which is
    the difference between "cannot say" and "did not look"."""
    d = tmp_path / "captures" / "2026-09-22"
    d.mkdir(parents=True)
    t = dt.datetime(2026, 9, 22, 22, 39, 24)
    (d / "Wellue_O2Ring-S_S8AW2100_20260922000000_OXYFRAME.txt").mkdir()  # sorts first
    (d / "Wellue_O2Ring-S_S8AW2100_20260922223924_OXYFRAME.txt").write_text(
        _OXY_HDR + f"{t.isoformat(timespec='milliseconds')};11;25.5;0;97;58;1;80;0;0;126;1;0;0;0;2\n"
    )
    assert [v for _t, v in loss_audit.signal_witness(str(d))] == [11]


# ── the audit's own arithmetic, at the precisions and boundaries it publishes ───────────────────────
# The diff-scoped gate surfaced these when #3168 touched `audit_night`: they are the function's whole
# accumulated backlog plus the lines this branch and #3163 added. Each one below is a number or an
# ordering a consumer reads and no assertion observed.


def _two_frag_named_backwards(tmp_path):
    """Two fragments whose NAME order is the reverse of their first-row order, and a third with rows but
    no parseable stamp in them. The sort must use each file's own first row, and must put the file that
    cannot say LAST rather than first."""
    d = tmp_path / "captures" / "2026-09-20"
    d.mkdir(parents=True)
    rows = 3376  # (3376-1) * 8 ms = 27.000 s exactly
    span1 = (rows - 1) * PERIOD_NS / 1e9
    # the LATER session is named earlier, so a name sort and a stamp sort disagree
    _frag(
        str(d / "Polar_H10_0284_20260920220000_ECG.txt"),
        rows,
        host0=span1 + 60.0,
        dev0=1_000_000_000_000_000_000 + int((span1 + 60.0) * 1e9),
    )
    _frag(str(d / "Polar_H10_0284_20260920225959_ECG.txt"), rows)
    (d / "Polar_H10_0284_20260920230000_ECG.txt").write_text(
        "Phone timestamp;sensor timestamp [ns];ecg [uV]\nnot-a-stamp;1;100\n"
    )
    (d / "Polar_H10_0284_20260920220000_HR.txt").write_text("Phone timestamp;HR [bpm]\n" + T0.isoformat() + ";62\n")
    return str(d)


def test_fragments_are_ordered_by_their_OWN_first_row_not_by_filename(tmp_path):
    """`scans.sort` on each file's first row. A name carries the session start the daemon MEANT to write;
    the rows carry when data actually began. Sorting by name — or collapsing the stamp key so the name
    decides — puts a boundary the wrong way round, and a boundary computed backwards reads as a negative
    host gap that the cut then discards, so the loss between two fragments silently disappears.

    The file whose rows carry no parseable stamp sorts LAST: it cannot state a position, and placing it
    first would make it the anchor every boundary is measured from.
    """
    a = loss_audit.audit_night(_two_frag_named_backwards(tmp_path), DEV, journal=lambda *a: [])
    dev = a["devices"]["Polar H10 0284"]
    assert [f["file"] for f in dev["files"]] == [
        "Polar_H10_0284_20260920225959_ECG.txt",  # earliest FIRST ROW, though its name sorts last
        "Polar_H10_0284_20260920220000_ECG.txt",
        "Polar_H10_0284_20260920230000_ECG.txt",  # no parseable row stamp: last
    ], [f["file"] for f in dev["files"]]
    assert dev["boundary_gaps"] == 1, dev
    # 27.000 s per fragment is 0.45 min, which distinguishes every rounding of it: 0.5 at one decimal,
    # 0.45 at two, 0 as an int, and 0.443 if the divisor were 61 rather than 60.
    assert dev["files"][0]["span_min"] == 0.5, dev["files"]
    assert dev["fragments"] == 3, dev  # three files, one boundary gap, no in-file gaps


def test_TWO_boundary_gaps_are_counted_as_two(tmp_path):
    """`n_boundary += 1`. With one boundary a count of 1 is indistinguishable from an assignment; with two
    it separates `+= 1` from `= 1`, from `-= 1` and from `+= 2`. `fragments` subtracts it, so the same
    fixture pins that sign too — a fragment after a boundary is already counted by its own file."""
    d = tmp_path / "captures" / "2026-09-20"
    d.mkdir(parents=True)
    rows = 3376
    span = (rows - 1) * PERIOD_NS / 1e9
    for k in range(3):  # three fragments, two boundaries
        off = k * (span + 60.0)
        _frag(
            str(d / f"Polar_H10_0284_2026092022{k:02d}00_ECG.txt"),
            rows,
            host0=off,
            dev0=1_000_000_000_000_000_000 + int(off * 1e9),
        )
    (d / "Polar_H10_0284_20260920220000_HR.txt").write_text("Phone timestamp;HR [bpm]\n" + T0.isoformat() + ";62\n")
    dev = loss_audit.audit_night(str(d), DEV, journal=lambda *a: [])["devices"]["Polar H10 0284"]
    assert dev["boundary_gaps"] == 2, dev
    assert dev["fragments"] == 3, dev  # 2 gaps - 2 boundaries + 3 files
    assert len([g for g in dev["gaps"] if g.get("boundary")]) == 2, dev["gaps"]


def test_a_gap_and_a_delay_are_published_AS_WHOLE_SECONDS(tmp_path):
    """Neither list is rounded, because both can only ever hold whole seconds — `nights_index.parse_stamp` is
    SECOND precision by design (its sibling `parse_host_stamp` is the one that keeps sub-second digits
    "for readers that measure with them"). So a 6.01 s host jump between rows 8 ms apart still reports a
    7.0 s gap. A rounding of these two fields had no observable effect, so the code carries none.
    Pinned here because the next reader will otherwise try, as I did, to plant a fractional one."""
    p = tmp_path / "captures" / "2026-09-20"
    p.mkdir(parents=True)
    f = p / "Polar_H10_0284_20260920220000_ECG.txt"
    _polar(
        f, 15000, host_jumps={6000: 6.01, 9000: 6.01}, dev_steps={6000: int(6.01e9) + PERIOD_NS}
    )  # first a loss, then a pure delay
    (p / "Polar_H10_0284_20260920220000_HR.txt").write_text("Phone timestamp;HR [bpm]\n" + T0.isoformat() + ";62\n")
    dev = loss_audit.audit_night(str(p), DEV, journal=lambda *a: [])["devices"]["Polar H10 0284"]
    assert [g["s"] for g in dev["gaps"]] == [7.0], dev["gaps"]
    assert [x["s"] for x in dev["delays"]] == [6.0], dev["delays"]  # a different sub-second phase
    assert all(float(g["s"]).is_integer() for g in dev["gaps"] + dev["delays"]), (
        "second-precision stamps cannot produce a fractional length",
        dev["gaps"],
        dev["delays"],
    )


def test_an_unreadable_primary_reports_the_ERROR_it_hit_not_just_the_word(tmp_path, monkeypatch):
    """`unreadable[0]["reason"]`, not the bare string. "unreadable" alone tells an operator nothing about
    whether it was a permission, a vanished mount or a torn file, and that is the whole value of the
    field — the night continues either way."""
    d = _night(tmp_path, holes=())
    monkeypatch.setattr(loss_audit, "stream_scan", lambda p: (_ for _ in ()).throw(OSError("eio: the mount went away")))
    dev = loss_audit.audit_night(d, DEV, journal=lambda *a: [])["devices"]["Polar H10 0284"]
    assert "eio: the mount went away" in dev["reason"], dev["reason"]


def test_a_ring_stall_JUDGED_UNDELIVERED_does_not_stop_the_next_stall_being_judged(tmp_path):
    """`continue`, never `break`, in the witness loop. Two stalls: the first the ring produced signal
    across, the second it was silent through. Breaking out at the first leaves the second unjudged — it
    keeps no witness key, so it is neither counted as silence nor reported as unwitnessed, and the night
    under-reports the one hole that was real."""
    d = tmp_path / "captures" / "2026-09-22"
    d.mkdir(parents=True)
    start = dt.datetime(2026, 9, 22, 22, 39, 24)
    with open(d / "Wellue_O2Ring-S_S8AW2100_20260922223924_SPO2.csv", "w") as fh:
        fh.write("Time,Oxygen Level,Pulse Rate,Motion\n")
        for sec in range(400):
            if 100 <= sec < 112 or 200 <= sec < 212:
                continue
            fh.write((start + dt.timedelta(seconds=sec)).strftime("%H:%M:%S %d/%m/%Y") + ",97,58,0\n")
    with open(d / "Wellue_O2Ring-S_S8AW2100_20260922223924_OXYFRAME.txt", "w") as fh:
        fh.write(_OXY_HDR)
        for sec in range(400):
            if 100 <= sec < 112 or 200 <= sec < 212:
                continue
            dur = sec if sec < 200 else 199  # produced through the first stall, silent in the second
            t = (start + dt.timedelta(seconds=sec)).isoformat(timespec="milliseconds")
            fh.write(f"{t};{dur};25.5;0;97;58;1;80;0;0;126;1;0;0;0;2\n")
    dev = loss_audit.audit_night(str(d), RING_DEV, journal=lambda *a: [])["devices"]["Ring"]
    assert [g["witness"] for g in dev["gaps"]] == ["undelivered", "silence"], dev["gaps"]
    assert dev["delayed_min"] == 0.0 and dev["lost_min"] == 0.4, dev
    # advance 0 across the second stall — and 0 is not 1, which is what `round(1)` would publish
    assert [g["witness_advance_s"] for g in dev["gaps"]] == [13.0, 0.0], dev["gaps"]


def test_a_boundary_with_NO_gap_does_not_stop_the_search_for_later_ones(tmp_path):
    """`continue`, never `break`, in the boundary loop. Two files can meet inside the cadence — a
    rollover, a writer reopening its file — and that boundary reports nothing. Breaking there abandons
    every LATER boundary, so a real outage two fragments on vanishes from the night entirely."""
    d = tmp_path / "captures" / "2026-09-20"
    d.mkdir(parents=True)
    rows = 3376
    span = (rows - 1) * PERIOD_NS / 1e9
    offs = [0.0, span + 0.5, 2 * span + 0.5 + 60.0]  # rollover first, then a real 60 s outage
    for k, off in enumerate(offs):
        _frag(
            str(d / f"Polar_H10_0284_2026092022{k:02d}00_ECG.txt"),
            rows,
            host0=off,
            dev0=1_000_000_000_000_000_000 + int(off * 1e9),
        )
    (d / "Polar_H10_0284_20260920220000_HR.txt").write_text("Phone timestamp;HR [bpm]\n" + T0.isoformat() + ";62\n")
    dev = loss_audit.audit_night(str(d), DEV, journal=lambda *a: [])["devices"]["Polar H10 0284"]
    assert dev["boundary_gaps"] == 1, (
        "the rollover reports nothing; the outage after it must not be skipped with it",
        dev,
    )
    assert [g["s"] for g in dev["gaps"] if g.get("boundary")] == [60.0], dev["gaps"]


def test_unwitnessed_minutes_are_published_in_MINUTES(tmp_path):
    """`/ 60.0`. A 27 s unwitnessed gap is 0.5 min at one decimal and 0.4 if the divisor were 61 — the
    only arithmetic in this field, and it is the field a consumer subtracts from a night's loss."""
    d = _ring_stall_night(tmp_path, witness="absent", stall_s=26)
    dev = loss_audit.audit_night(d, RING_DEV, journal=lambda *a: [])["devices"]["Ring"]
    assert [g["s"] for g in dev["gaps"]] == [27.0], dev["gaps"]
    assert dev["unwitnessed_min"] == 0.5, dev["unwitnessed_min"]
    assert dev["lost_min"] == 0.0, dev


# ── the twelve unanswered survivors on `_has_worn_evidence` (#3022, ledger-tracked) ──────────────────
# Reported by the gate on #3022, four days unanswered because an advisory finding used to die with its
# PR. Now in `mutation-survivors.json`; these are the five a test can see. The precedence they exercise
# is the RULED one (CAPTURE-LOSS-PRECEDENCE-AUDIT-2026-09-22 §17: worn = the device's own beat/contact
# evidence in the same night, H10 HR rows > 0) plus this function's own tri-state rule — no new rule is
# derived here, and none of these plants invents a threshold.
_H10_HDR = "Phone timestamp;HR [bpm]"


def test_a_header_without_the_column_does_not_END_the_search(tmp_path, monkeypatch):
    """`continue` → `break`. "A header that does not name the column cannot vouch either way" — the
    NEXT file may, and the night's evidence is routinely in a later file. Order is pinned through
    `glob` for the reason the empty-file sibling above gives: the filesystem promises none, so left
    alone this case only arises when the directory happens to enumerate the useless file first."""
    d = tmp_path / "captures" / "2026-09-20"
    d.mkdir(parents=True)
    nameless = d / "Polar_H10_0284_20260920000001_HR.txt"
    beats = d / "Polar_H10_0284_20260920220000_HR.txt"
    nameless.write_text("Phone timestamp;something else\nx;72\n")
    beats.write_text(f"{_H10_HDR}\nx;72\n")
    monkeypatch.setattr(loss_audit.glob, "glob", lambda _pat: [str(nameless), str(beats)])
    assert loss_audit._has_worn_evidence(str(d), "H10") is True


def test_an_UNREADABLE_file_does_not_END_the_search_either(tmp_path, monkeypatch):
    """The other `continue` → `break`, and the comment is the contract: "an unreadable evidence file
    cannot vouch for wear; the next file may". A permissions slip on one file must not turn a worn
    night into an unanswered one."""
    d = tmp_path / "captures" / "2026-09-20"
    d.mkdir(parents=True)
    locked = d / "Polar_H10_0284_20260920000001_HR.txt"
    beats = d / "Polar_H10_0284_20260920220000_HR.txt"
    locked.write_text(f"{_H10_HDR}\nx;72\n")
    beats.write_text(f"{_H10_HDR}\nx;72\n")
    os.chmod(locked, 0)
    monkeypatch.setattr(loss_audit.glob, "glob", lambda _pat: [str(locked), str(beats)])
    try:
        assert loss_audit._has_worn_evidence(str(d), "H10") is True
    finally:
        os.chmod(locked, 0o644)


def test_a_TORN_value_is_not_evidence_even_when_its_digits_look_worn(tmp_path):
    """`line.rstrip("\\n")` → `rstrip("XX\\nXX")`, which also eats a trailing `X`. A torn tail row like
    `72X` then parses as 72 and the night reads WORN on a value no device wrote — the opposite of the
    code's own rule ("a torn row … is not evidence either way"). The column is last here because that
    is where the H10's own `_HR.txt` puts it, which is also the only position where a trailing-character
    strip can reach the value."""
    d = tmp_path / "captures" / "2026-09-20"
    d.mkdir(parents=True)
    (d / "Polar_H10_0284_20260920220000_HR.txt").write_text(f"{_H10_HDR}\nx;72X\n")
    got = loss_audit._has_worn_evidence(str(d), "H10")
    assert got is False, (
        f"a torn row was read as a measured beat: {got!r} — the column WAS read, so False is the "
        "verdict ('every measured value this device wrote was absent'), never True"
    )


def test_the_evidence_read_NAMES_its_encoding(tmp_path):
    """`encoding="utf-8"` → `None` / dropped. These files are device CSVs whose bytes are not ours, and
    `errors="replace"` means a wrong codec does NOT raise — it silently substitutes, which is the §∅
    shape (a value manufactured where one was absent) rather than a crash anyone would notice.

    CPython resolves the default encoding in C, so no in-process patch reaches it; `-X
    warn_default_encoding -W error::EncodingWarning` is the supported lever and holds on a UTF-8 box
    and a C-locale one alike. Same two rules as the sibling in test_solid_night_inputs.py:
    IN-PROCESS FIRST (mutmut selects a mutant's tests from coverage and a subprocess is invisible to
    the tracer), and NO `env=` (the child must inherit `MUTANT_UNDER_TEST`, or it runs the original
    function however the parent was mutated)."""
    import subprocess
    import sys

    d = tmp_path / "captures" / "2026-09-20"
    d.mkdir(parents=True)
    (d / "Polar_H10_0284_20260920220000_HR.txt").write_text(f"{_H10_HDR}\nx;72\n")

    assert loss_audit._has_worn_evidence(str(d), "H10") is True

    src = f"import loss_audit\ngot = loss_audit._has_worn_evidence({str(d)!r}, 'H10')\nassert got is True, got\n"
    r = subprocess.run(
        [sys.executable, "-X", "warn_default_encoding", "-W", "error::EncodingWarning", "-c", src],
        capture_output=True,
        text=True,
        cwd=os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    )
    assert r.returncode == 0, r.stderr[-600:]


# ── THE OWNER'S 1 % BAR (2026-09-29) ───────────────────────────────────────────────────────────────
# `worn_but_not_recorded_fraction <= 0.01`, pre-stated with its source before any night is judged by it.
# Three plants: a real night that passes, a synthetic night that fails, and the BOUNDARY — because `lte`
# is the entire content of a bar and an off-by-one on that comparison is the defect a bar ships with.
# Corpus-free: the real night's numbers are transcribed from its own committed audit output, named below,
# rather than read from a path a test cannot see.


def _audit(devices, journal="read"):
    """The minimum `night_verdict` reads: per device `file`, `span_min`, `worn_span_min`, `worn_evidence`,
    `worn_lost_min`, `lost_min`, `fragments`, `by_cause`, `daemon_caused_min`.

    `worn_span_min` is the DENOMINATOR the fraction is judged on. It was missing here, and the helper
    still produced PASS/FAIL numbers because `night_verdict` substituted `span_min` — the substitution
    removed on 2026-11-18, so the fixture now models the key the code reads.
    """
    out = {}
    for name, (span, lost, worn) in devices.items():
        out[name] = {
            "file": f"{name}.txt" if span is not None else None,
            "span_min": span or 0.0,
            "worn_evidence": worn,
            "worn_span_min": span or 0.0,
            "worn_lost_min": lost,
            "lost_min": lost or 0.0,
            "fragments": 2 if lost else 1,
            "by_cause": {"link:disconnected": lost} if lost else {},
            "daemon_caused_min": 0.0,
        }
    return {"devices": out, "journal": journal, "night": "2026-09-28"}


def test_PLANT_the_real_2026_09_28_night_PASSES_the_owner_s_bar(tmp_path):
    """🔴 A REAL NIGHT, from its own audit output. `LOSS-AUDIT.json` / `LOSS-VERDICT.json` for
    2026-09-28 in the captures mirror recorded `worn_lost_min 0.0` over `worn_span_min 1214.2` across
    three devices with a primary stream and one configured device that produced none (COOSPO) — and
    `status: UNKNOWN`, "no bar has been set by the owner", which is the state this change ends.

    The three spans below sum to 1214.2 and lose nothing, so the fraction is 0.0 and the night passes.
    A PASS must carry `reason: null` under the verdict contract, and that is asserted rather than
    assumed: a PASS that needs explaining is not a PASS."""
    a = _audit(
        {
            "Wellue O2Ring-S": (404.7, 0.0, True),
            "Polar Sense 0C301E3F": (404.7, 0.0, True),
            "Polar H10 02849638": (404.8, 0.0, True),
            "COOSPO 808S 0022265": (None, None, None),  # configured, no primary stream ⇒ excluded
        }
    )
    o = loss_audit.night_verdict(a, night_dir=str(tmp_path), commit="abc1234")
    verdict.validate(o)
    assert js_validate(o)["ok"]
    assert o["status"] == "PASS" and o["reason"] is None
    assert o["result"]["worn_but_not_recorded_fraction"] == 0.0
    assert o["result"]["worn_span_min"] == 1214.2, "the plant must reproduce the night's own worn span"
    assert o["population"] == {"checked": 3, "eligible": 4, "excluded": 1}
    assert o["criterion"] == {
        "name": "worn_but_not_recorded_fraction",
        "threshold": 0.01,
        "unit": "fraction",
        "direction": "lte",
    }, "the criterion is the owner's, pre-stated, and its NAME is the metric's published identity"


def test_PLANT_one_and_a_half_percent_of_the_worn_span_FAILS_and_names_the_worst_device():
    """A synthetic night 50 % over the bar. A FAIL must carry both a result and a reason, and the reason
    must be actionable — which device and which cause, not just the number."""
    # 30.0 lost over a 2000.0 min worn span = 1.5 %. ⚠️ Written first as 15.0 over two 1000-min devices,
    # which is 0.75 % and PASSED — the plant caught my own arithmetic, which is the point of asserting the
    # fraction as well as the status: a test that only checked the status word would have "passed" while
    # measuring the wrong thing, and a bar plant that cannot fail is not a plant.
    a = _audit({"Polar H10": (1000.0, 30.0, True), "Wellue O2Ring-S": (1000.0, 0.0, True)})
    o = loss_audit.night_verdict(a, night_dir="/n", commit="abc1234")
    verdict.validate(o)
    assert o["status"] == "FAIL"
    assert o["result"]["worn_but_not_recorded_fraction"] == 0.015
    assert "1.5% of the worn span unrecorded (bar 1.0%)" in o["reason"]
    assert "Polar H10" in o["reason"] and "link:disconnected" in o["reason"], o["reason"]


def test_CONTROL_exactly_one_percent_PASSES_because_the_direction_is_lte():
    """🔴 THE BOUNDARY, and the only assertion that distinguishes `lte` from `lt`. The owner's bar is
    "at most 1 %", so a night at exactly 1.000 % passes; `<` instead of `<=` would fail it, and no other
    test in this file can see the difference. A hair above the bar must fail, or the control proves only
    that some number passes."""
    at = loss_audit.night_verdict(_audit({"Polar H10": (1000.0, 10.0, True)}), night_dir="/n")
    assert at["result"]["worn_but_not_recorded_fraction"] == 0.01
    assert at["status"] == "PASS" and at["reason"] is None, "exactly at the bar is inside it: direction is lte"
    over = loss_audit.night_verdict(_audit({"Polar H10": (1000.0, 10.1, True)}), night_dir="/n")
    assert over["result"]["worn_but_not_recorded_fraction"] == 0.0101
    assert over["status"] == "FAIL", "one tenth of a minute past the bar is outside it"


def test_the_verdict_s_PUBLISHED_PRECISION_and_PROVENANCE_are_asserted_not_assumed():
    """🔴 THE DRAIN of the 20 survivors `mutation (diff-scoped)` reported on #3244, every one of them on a
    line this branch did not touch — setting the bar pulled all of `night_verdict` into scope, and the
    gate's own words are "the unit is the FUNCTION, not the line".

    My other plants could not see any of them because I chose ROUND numbers: 1000.0 spans, 0.0 and 30.0
    lost. Nothing in `1000.0` distinguishes one decimal place from two, and `worn_span_min` is a number
    that reaches the owner's report. So the numbers here are chosen per family to differ under each
    mutation, and each assertion says which:

      · `round(x, 1)` → `round(x, 2)` / `round(x, None)` / a dropped argument — 10.06 is 10.1 at one
        place, 10.06 at two and 10 bare; 1000.04 is 1000.0 at one and 1000.04 at two;
      · `round(frac, 4)` → 5 places — 10.06/1000.04 is 0.0101 at four and 0.01006 at five;
      · `v.get("daemon_caused_min") or 0.0` → `or 1.0` — a second device that omits the key contributes
        0.0, or 1.0 under the mutant, moving the sum from 2.1 to 3.1;
      · `os.path.join(night_dir, AUDIT_NAME)` losing either argument — asserted as the whole path;
      · `audit.get("journal")` → `audit.get(None)`; `commit=commit` → `None` or dropped — provenance is
        not decoration, it is how a reader re-derives the verdict."""
    a = {
        "devices": {
            "Polar H10": {
                "file": "h10.txt",
                "span_min": 1000.04,
                # the DENOMINATOR, published to one decimal as `worn_span_min`; omitted here until
                # 2026-11-18, when the `span_min` substitution this fixture relied on was removed.
                "worn_span_min": 1000.04,
                "worn_evidence": True,
                "worn_lost_min": 10.06,
                "lost_min": 10.06,
                "fragments": 2,
                "by_cause": {"link:disconnected": 10.06},
                "daemon_caused_min": 2.06,
            },
            # Worn, contributes nothing to span or loss, and OMITS `daemon_caused_min` — the input that
            # separates `or 0.0` from `or 1.0`.
            "Wellue O2Ring-S": {
                "file": "ring.txt",
                "span_min": 0.0,
                "worn_span_min": 0.0,
                "worn_evidence": True,
                "worn_lost_min": 0.0,
                "lost_min": 0.0,
                "fragments": 1,
                "by_cause": {},
            },
        },
        "journal": "read",
        "night": "2026-09-28",
    }
    o = loss_audit.night_verdict(a, night_dir="/n/2026-09-28", commit="abc1234")
    verdict.validate(o)
    r = o["result"]
    assert r["worn_span_min"] == 1000.0, f"the span is published to ONE decimal; got {r['worn_span_min']}"
    assert r["worn_lost_min"] == 10.1, f"the loss is published to ONE decimal; got {r['worn_lost_min']}"
    assert r["worn_but_not_recorded_fraction"] == 0.0101, (
        f"the fraction is FOUR places; got {r['worn_but_not_recorded_fraction']}"
    )
    assert r["daemon_caused_min"] == 2.1, (
        f"a device that omits `daemon_caused_min` contributes NOTHING, not one minute; got {r['daemon_caused_min']}"
    )
    assert r["journal"] == "read", "the journal STATUS is read from the audit's own key"
    assert o["evidence"] == [
        loss_audit.TOOL,
        "/n/2026-09-28/LOSS-AUDIT.json",
        "journalctl -u tepna-capture",
    ], f"evidence must name the night's own audit file, whole; got {o['evidence']}"
    assert o["producedBy"]["commit"] == "abc1234", "the commit is provenance of the run, not a default"
    # `by_device` is the per-device breakdown a reader opens after the headline number; its KEYS are the
    # published shape, so `"lost_min"` → `"LOST_MIN"` is a consumer break that no status assertion sees.
    assert r["by_device"]["Polar H10"] == {"lost_min": 10.06, "fragments": 2, "top_cause": "link:disconnected"}
    # 0.0101 is above the 1 % bar, so this is a FAIL, and the reason must name the DEVICE — `worst[0]` —
    # not the device's record. The record's repr contains the filename, so "Polar H10" appears either way:
    # the position is what distinguishes them.
    assert o["status"] == "FAIL"
    assert "worst Polar H10: " in o["reason"], o["reason"]

    # `worn_span > 0` → `> 1`: a worn span of EXACTLY one minute is a measurable span, and under the
    # mutant it becomes an unmeasurable one — PASS turns into NOT_APPLICABLE.
    one = loss_audit.night_verdict(_audit({"Polar H10": (1.0, 0.0, True)}), night_dir="/n")
    assert one["status"] == "PASS" and one["result"]["worn_but_not_recorded_fraction"] == 0.0, one

    # `next(iter(by_cause), "none")` → None / dropped / "NONE": the worst device must have NO cause for the
    # default to be visible at all — a gap the journal could not explain.
    b = {
        "devices": {
            "Polar H10": {
                "file": "h10.txt",
                "span_min": 100.0,
                "worn_span_min": 100.0,
                "worn_evidence": True,
                "worn_lost_min": 5.0,
                "lost_min": 5.0,
                "fragments": 2,
                "by_cause": {},
                "daemon_caused_min": 0.0,
            }
        },
        "journal": "read",
        "night": "2026-09-28",
    }
    nc = loss_audit.night_verdict(b, night_dir="/n", commit="abc1234")
    assert nc["status"] == "FAIL"
    assert "top cause none" in nc["reason"], f"an unexplained gap reads `none`, lower-case, not None: {nc['reason']}"


def test_every_EARLY_RETURN_carries_its_own_reason_and_the_commit():
    """The rest of the #3244 drain. `night_verdict` has four returns besides FAIL, and each one builds its
    own `_verdict.make(...)` call — so `commit=commit` and the reason string are written FOUR times and were
    asserted in none of them. A dropped `commit=` leaves the verdict unattributable to a revision; a mangled
    reason leaves the only human-readable half of an examined-nothing verdict saying nothing.

    Each case is the input that reaches exactly one of those returns."""
    # No devices configured at all ⇒ NOT_RUN. Nothing was examined, so there is no result (§🧾).
    nr = loss_audit.night_verdict({"devices": {}, "journal": "read"}, night_dir="/n", commit="abc1234")
    verdict.validate(nr)
    assert nr["status"] == "NOT_RUN" and nr["result"] is None
    assert nr["reason"] == "no device is configured — nothing to audit"
    assert nr["producedBy"]["commit"] == "abc1234"

    # Devices configured, none left a primary stream ⇒ every one EXCLUDED, so again nothing examined.
    ns = loss_audit.night_verdict(
        {"devices": {"COOSPO 808S": {"file": None, "span_min": 0.0, "worn_evidence": None}}, "journal": "read"},
        night_dir="/n",
        commit="abc1234",
    )
    verdict.validate(ns)
    assert ns["status"] == "NOT_RUN" and ns["population"] == {"checked": 0, "eligible": 1, "excluded": 1}
    assert ns["reason"] == "no configured device left a primary stream this night"
    assert ns["producedBy"]["commit"] == "abc1234"

    # A stream, but no worn evidence anywhere ⇒ the fraction is undefined and the criterion cannot bind.
    na = loss_audit.night_verdict(_audit({"Polar H10": (100.0, 0.0, False)}), night_dir="/n", commit="abc1234")
    verdict.validate(na)
    assert na["status"] == "NOT_APPLICABLE" and na["result"] is None
    assert na["reason"] == "no device carried worn evidence this night — the criterion does not bind"
    assert na["producedBy"]["commit"] == "abc1234"

    # And the PASS return, whose commit was never asserted either — a green verdict nobody can pin to a
    # revision is the one most likely to be quoted later.
    ok = loss_audit.night_verdict(_audit({"Polar H10": (1000.0, 0.0, True)}), night_dir="/n", commit="abc1234")
    assert ok["status"] == "PASS" and ok["reason"] is None
    assert ok["producedBy"]["commit"] == "abc1234"


# ── SOLID-NIGHT §A5's record set: the journal's clock events, persisted beside the night ────────────


def _clock_run(stdout, rc=0):
    class R:
        returncode = rc

    R.stdout = stdout
    return lambda *a, **k: R()


def test_every_one_of_the_four_clock_event_phrases_is_a_record(tmp_path):
    """The brief names all four and says why: matching `off host` alone missed the `device clock JUMPED`
    line that recorded 2026-08-18, and the first cut of the detector then flagged a night the daemon had
    logged. A FAILED re-sync is still a record that a clock event happened."""
    lines = "\n".join(
        f"2026-09-20T23:0{i}:00 vigil python[1]: Polar H10 02849638 {p}"
        for i, p in enumerate(loss_audit.CLOCK_EVENT_PHRASES)
    )
    ev = loss_audit.read_clock_events(T0, T0 + dt.timedelta(hours=8), run=_clock_run(lines))
    assert [p for _t, p, _ln in ev] == list(loss_audit.CLOCK_EVENT_PHRASES)


def test_the_audit_records_each_devices_ADDRESS_so_the_A5_consumer_can_claim_a_record(tmp_path):
    """🔴 A CLOCK-EVENT LINE USUALLY NAMES ONLY THE ADDRESS and the A5 consumer holds a NAME, so 113
    of 115 in-window records over 70 audits reached neither A5 arm for want of this binding — measured
    2026-10-28 on the capture host, and the owner ruled the same day that a record matches by name or by
    address. The verdict side reads no config and no journal, so the binding travels with the night. A
    device the config gives no address keeps a null, which leaves absence readable as absence (∅)."""
    d = _night(tmp_path)
    devs = [
        {"name": "Polar H10 0284", "model": "H10", "address": "AA:BB:CC:DD:EE:FF"},
        {"name": "Polar Sense SPARE", "model": "VERITY"},
        {"model": "O2RING", "address": "11:22:33:44:55:66"},
        {"name": "Nameplate only", "address": "66:55:44:33:22:11"},
        "not-a-device",
    ]
    a = loss_audit.audit_night(d, devs, journal=lambda *a: [], clock_events=lambda *a, **k: [])
    assert a["device_addresses"] == {
        "Polar H10 0284": "AA:BB:CC:DD:EE:FF",
        "Polar Sense SPARE": None,
        "O2RING": "11:22:33:44:55:66",
        "Nameplate only": "66:55:44:33:22:11",
    }, "a bare string is not a device, and a device with no name is keyed by the model the rest keys on"
    # THE NAME-ONLY DEVICE IS WHAT MAKES THE `name` LOOKUP LOAD-BEARING. Every other entry here carries a
    # `model`, so the filter admitted them whatever it asked for first, and mutant 98 of the diff-scoped
    # gate on #4094 survived by dropping the `name` clause. A config device needs neither key by schema.


def test_a_clock_event_record_is_NOT_a_loss_cause_bin(tmp_path):
    """`KINDS` bins a line as the CAUSE of a gap; these phrases record that a clock event happened at all,
    whether or not a gap followed. Folding them together would change loss attribution."""
    assert set(loss_audit.CLOCK_EVENT_PHRASES) - {n for _c, n in loss_audit.KINDS} == {
        "device clock JUMPED",
        "re-sync busy",
        "device clock unreadable",
    }


def test_an_unavailable_journal_yields_None_and_never_an_empty_record_set(tmp_path):
    """§∅: `[]` means read, and no clock event happened — which LICENSES the tripwire to fire. "could not
    be read" must stop it, so the two absences stay distinct all the way to the verdict."""

    def boom(*a, **k):
        raise OSError("no journalctl here")

    assert loss_audit.read_clock_events(T0, T0, run=boom) is None
    assert loss_audit.read_clock_events(T0, T0, run=_clock_run("", rc=1)) is None
    assert loss_audit.read_clock_events(T0, T0, run=_clock_run("nothing matched here\n")) == []


def test_the_audit_writes_the_clock_events_beside_the_night(tmp_path):
    """`journal: "read"` has always been a STATUS. The lines themselves were never persisted, and journald
    rotates, so after the audit ran "did the box record a clock event at 04:08?" was unanswerable from the
    night's own files — which is exactly what A5's no-record check has to ask."""
    d = tmp_path / "2026-09-20"
    d.mkdir()
    line = "2026-09-20T23:05:00 vigil python[1]: Polar H10 02849638 device clock JUMPED -41.0s — re-syncing"
    out2 = loss_audit.audit_night(
        str(d),
        [{"name": "Polar H10 02849638", "address": "AA:BB:CC:DD:E0:1A", "model": "H10"}],
        journal=lambda *a, **k: [],
        clock_events=lambda since, until: [(T0, "device clock JUMPED", line)],
    )
    assert out2["clock_events"] == [
        {"at": T0.isoformat(timespec="seconds"), "phrase": "device clock JUMPED", "devices": ["Polar H10 02849638"]}
    ]
    assert out2["clock_events_source"] == "journalctl -u tepna-capture"


def test_an_unavailable_journal_is_recorded_as_such_not_as_no_events(tmp_path):
    d = tmp_path / "2026-09-20"
    d.mkdir()
    out = loss_audit.audit_night(str(d), [], journal=lambda *a, **k: [], clock_events=lambda *a, **k: None)
    assert out["clock_events"] is None and out["clock_events_source"] == "unavailable"


def test_a_clock_line_naming_no_device_keeps_an_empty_device_list_not_a_drop(tmp_path):
    """An event the box recorded is a record even when the line does not say whose clock it was, and a
    tripwire must not fire through it. Dropping the line would do exactly that."""
    d = tmp_path / "2026-09-20"
    d.mkdir()
    out = loss_audit.audit_night(
        str(d),
        [{"name": "Polar H10 02849638", "address": "AA:BB:CC:DD:E0:1A", "model": "H10"}],
        journal=lambda *a, **k: [],
        clock_events=lambda *a, **k: [(T0, "re-sync busy", "2026-09-20T23:00:00 vigil python[1]: re-sync busy")],
    )
    assert out["clock_events"][0]["devices"] == []


def test_a_journal_line_with_a_stamp_but_no_clock_phrase_is_not_a_record(tmp_path):
    lines = "2026-09-20T23:00:00 vigil python[1]: Polar H10 02849638 link error: TimeoutError\nno stamp here\n"
    assert loss_audit.read_clock_events(T0, T0 + dt.timedelta(hours=8), run=_clock_run(lines)) == []


def test_a_non_dict_device_entry_contributes_no_key(tmp_path):
    d = tmp_path / "2026-09-20"
    d.mkdir()
    out = loss_audit.audit_night(
        str(d),
        ["not a dict", {"name": "Polar H10 02849638", "model": "H10"}],
        journal=lambda *a, **k: [],
        clock_events=lambda *a, **k: [(T0, "re-sync busy", "x Polar H10 02849638 re-sync busy")],
    )
    assert out["clock_events"][0]["devices"] == ["Polar H10 02849638"]


# ── what the mutation gate could not see: the arguments, the ORDER, and where the file is written ────


def _recording_run(stdout=""):
    """A `run` stand-in that keeps the kwargs it was called with.

    THE ARGUMENT, NOT THE ELAPSED TIME. A wall-clock assertion cannot separate `timeout=120` from
    `timeout=121` without flaking, and `timeout=None` only shows up on a journal that actually hangs —
    so a timing test leaves all three alive (`ext:memory/a-slow-mutant-is-undecided-not-killed`). The
    deadline IS the observable, and here it is exact and instant."""
    seen: dict = {}

    class R:
        returncode = 0

    R.stdout = stdout

    def run(cmd, **kw):
        seen.update(kw)
        seen["cmd"] = cmd
        return R()

    return run, seen


def test_the_journal_read_is_given_a_DEADLINE_and_the_deadline_is_the_observable():
    run, seen = _recording_run("")
    assert loss_audit.read_clock_events(T0, T0 + dt.timedelta(hours=8), run=run) == []
    assert seen["timeout"] == 120, "a bounded read: journald on a busy box must not hold the audit open"
    assert seen["capture_output"] is True and seen["text"] is True
    assert "--since" in seen["cmd"] and "-u" in seen["cmd"] and "tepna-capture" in seen["cmd"]


def test_a_line_without_a_stamp_is_SKIPPED_and_never_ends_the_scan():
    """`continue` and `break` read alike on a file whose first unstamped line is also its last. journald
    interleaves multi-line output, so a `break` here would silently truncate the record set at the first
    continuation line — and a truncated record set is what lets a consumer conclude nothing was recorded."""
    lines = "a continuation line with no stamp\n2026-09-20T23:05:00 vigil python[1]: H10 re-sync busy\n"
    ev = loss_audit.read_clock_events(T0, T0 + dt.timedelta(hours=8), run=_recording_run(lines)[0])
    assert [p for _t, p, _ln in ev] == ["re-sync busy"], "the line after the unstamped one is still read"


def test_events_at_the_SAME_stamp_keep_the_order_the_journal_wrote_them_in():
    """Sorted by the STAMP ONLY, so equal stamps keep journald's own order (Python's sort is stable). A
    whole-tuple sort would fall through to comparing the PHRASE, reordering two events the box logged in a
    definite sequence — and the sequence is the evidence when a jump and its re-sync land in one second."""
    # ⚠️ THE PLANT MUST NOT BE IN PHRASE ORDER. A first cut of this test listed the three events
    # alphabetically, which is exactly what a whole-tuple sort produces — the assertion passed under the
    # mutant and the gate said so. Journald's order here is deliberately the REVERSE of the phrase order.
    lines = (
        "2026-09-20T23:05:00 vigil python[1]: H10 off host (tolerance 2s)\n"
        "2026-09-20T23:05:00 vigil python[1]: H10 device clock JUMPED -41.0s\n"
    )
    ev = loss_audit.read_clock_events(T0, T0 + dt.timedelta(hours=8), run=_recording_run(lines)[0])
    assert [p for _t, p, _ln in ev] == ["off host (tolerance", "device clock JUMPED"]


def test_write_night_FORWARDS_the_clock_event_reader_it_was_given(tmp_path):
    """Otherwise the daemon's audit would carry whatever the default reader found and the caller's
    injection would be silently ignored — which is also why no test could see the forward before this one."""
    d = _night(tmp_path)
    called: list = []

    def fake(since, until):
        called.append((since, until))
        return [(T0, "re-sync busy", "x H10 re-sync busy")]

    loss_audit.write_night(d, DEV, journal=lambda *a: [], clock_events=fake)
    audit = json.load(open(os.path.join(d, "LOSS-AUDIT.json")))
    assert called, "the injected reader was never called"
    assert audit["clock_events"] == [{"at": T0.isoformat(timespec="seconds"), "phrase": "re-sync busy", "devices": []}]


def test_the_audit_is_written_BESIDE_THE_NIGHT_and_never_into_the_working_directory(tmp_path, monkeypatch):
    """The temp file is joined to the night dir. Dropping that join writes it into whatever directory the
    daemon happens to be running in, and `os.replace` still succeeds on the same filesystem — so the audit
    lands correctly and a stray file accumulates in the process's cwd, invisibly, once per night."""
    d = _night(tmp_path)
    monkeypatch.setattr(os, "replace", lambda a, b: (_ for _ in ()).throw(OSError("held")))
    o = loss_audit.write_night(d, DEV, journal=lambda *a: [], clock_events=lambda *a: [])
    assert o["status"] == "UNKNOWN", "the replace failed, so the audit decided nothing"
    assert os.path.exists(os.path.join(d, "LOSS-AUDIT.json.tmp")), "the temp file belongs beside the night"


def test_the_audit_json_is_written_to_be_READ_by_a_person(tmp_path):
    """`indent=1` is the choice, and it is not cosmetic: these files are opened by hand every morning. A
    compact dump puts a night on one line, and a wider indent changes every byte of a file whose diff is
    read during a triage."""
    d = _night(tmp_path)
    loss_audit.write_night(d, DEV, journal=lambda *a: [], clock_events=lambda *a: [])
    text = open(os.path.join(d, "LOSS-AUDIT.json"), encoding="utf-8").read()
    # EXACTLY one space. `text.startswith("{\n ")` is true of a two-space indent as well — that first cut
    # of this assertion left `indent=1` → `indent=2` alive, and the gate named it.
    first_key = text.split("\n")[1]
    assert first_key.startswith(' "') and not first_key.startswith("  "), repr(first_key)


def test_the_verdict_names_the_COMMIT_it_was_produced_at(tmp_path):
    """Dropping the commit forward leaves every verdict claiming to come from an unknown revision, which
    is the one field that makes a stored verdict re-derivable."""
    d = _night(tmp_path)
    o = loss_audit.write_night(d, DEV, commit="abc1234", journal=lambda *a: [], clock_events=lambda *a: [])
    assert o["producedBy"]["commit"] == "abc1234"
    # With no commit given the verdict resolves the CHECKOUT's own sha — so the forward is what makes a
    # caller-supplied commit reach the file at all, and a dropped forward is indistinguishable from the
    # default only if nobody ever passes one.
    o = loss_audit.write_night(d, DEV, journal=lambda *a: [], clock_events=lambda *a: [])
    assert o["producedBy"]["commit"] != "abc1234"


def test_a_CRASHED_audit_still_names_the_file_it_was_reaching_for(tmp_path, monkeypatch):
    """The UNKNOWN a crash produces is only useful if it says WHERE. Without the evidence list a reader
    gets an exception and no path, on the one code path where the audit itself is unavailable."""
    d = _night(tmp_path)
    monkeypatch.setattr(loss_audit, "audit_night", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("disk gone")))
    o = loss_audit.write_night(d, DEV, journal=lambda *a: [], clock_events=lambda *a: [])
    assert o["status"] == "UNKNOWN" and "RuntimeError: disk gone" in o["reason"]
    assert o["evidence"][:2] == [loss_audit.TOOL, os.path.join(d, loss_audit.AUDIT_NAME)]


# ══ THE AUDIT FOLLOWS THE RECORDING, NOT THE FOLDER (owner report 2026-10-09→10) ═══════════════════


def _cross_folder_night(tmp_path):
    """Last night's real layout: the ring opens the night in folder D, the Polar wearables start after
    midnight and land in D+1. ONE recording, two folders."""
    c = tmp_path / "captures"
    d9, d10 = c / "2026-10-09", c / "2026-10-10"
    d9.mkdir(parents=True)
    d10.mkdir(parents=True)
    _stream(str(d9 / "Wellue_O2Ring-S_ABC_20261009212546_SPO2.csv"), ())
    _stream(str(d10 / "Polar_H10_0284_20261010015024_ECG.txt"), ())
    _stream(str(d10 / "Polar_VeritySense_0C30_20261010014748_PPG.txt"), ())
    return str(d9)


def test_the_audit_EXAMINES_the_wearables_that_started_after_midnight(tmp_path):
    """🔴 THE PLANT, and on main it is the owner's bug verbatim. The judge spans a recording across
    folders (`recording_scope`, #3297/#3337) but this audit globbed ONE folder — so for the night of
    2026-10-09, whose Verity started 01:47 and H10 01:50 in the NEXT day's folder, the primary glob found
    nothing and the audit wrote `"no primary file this night"` for both. The judge then said "the loss
    audit examined None, which does not cover the worn interval" and the verdict was STRUCTURALLY
    UNKNOWN: no re-run could fix it, and the 18:51 re-audit on a current daemon reproduced it
    byte-identically.

    What is asserted is the audit's own population — that it EXAMINED the files — not the downstream
    verdict, which is the judge's to compute."""
    d9 = _cross_folder_night(tmp_path)
    devs = [
        {"name": "Polar H10 0284", "model": "H10"},
        {"name": "Polar Verity 0C30", "model": "VeritySense"},
        {"name": "O2Ring ABC", "model": "O2Ring-S"},
    ]
    audit = loss_audit.audit_night(d9, devs)
    for name in ("Polar H10 0284", "Polar Verity 0C30"):
        dev = audit["devices"][name]
        assert dev.get("reason") != "no primary file this night", (name, dev)
        assert dev.get("file"), (name, dev)
    # and the ring that opened the night in THIS folder is still examined
    assert audit["devices"]["O2Ring ABC"].get("file")


def test_a_SINGLE_FOLDER_night_is_audited_exactly_as_before(tmp_path):
    """THE CONTROL, and the one that keeps this from being a widening. A night whose sessions all live in
    its own folder must be judged over exactly the same file set as before — the scope reaches into D+1,
    but `in_band` admits nothing from there unless a session STARTED in this band."""
    d = _night(tmp_path)
    audit = loss_audit.audit_night(d, DEV)
    dev = audit["devices"]["Polar H10 0284"]
    assert dev["file"].endswith("Polar_H10_0284_20260920220000_ECG.txt"), dev
    assert len(dev.get("files") or [{}]) == 1, dev


def test_a_NEXT_DAY_session_of_its_OWN_band_is_not_adopted_into_this_night(tmp_path):
    """The other half of membership: a session that STARTS in the next evening's band belongs to that
    night, not this one. The scope reaches the folder; `in_band` decides, which is what stops this change
    from merging two nights into one audit."""
    c = tmp_path / "captures"
    d9, d10 = c / "2026-10-09", c / "2026-10-10"
    d9.mkdir(parents=True)
    d10.mkdir(parents=True)
    _stream(str(d9 / "Polar_H10_0284_20261009220000_ECG.txt"), ())
    _stream(str(d10 / "Polar_H10_0284_20261010220000_ECG.txt"), ())  # the NEXT night, 22:00 on 10-10
    audit = loss_audit.audit_night(str(d9), DEV)
    files = audit["devices"]["Polar H10 0284"].get("files") or []
    names = [f.get("file") for f in files if isinstance(f, dict)]
    assert names == ["Polar_H10_0284_20261009220000_ECG.txt"], names


def test_the_WEAR_half_of_the_audit_follows_the_recording_too(tmp_path):
    """🔴 THE PLANT THAT SURVIVED MY FIRST TEST SET, which is why this exists. Five globs carried the
    per-folder assumption, and fixing only the PRIMARY left `wear_ends` folder-scoped — all 125 tests
    stayed green, so nothing would have caught it.

    It is not cosmetic: `wear_ends` publishes `worn_end`, which is the judge's own worn interval. Scoped
    to one folder, a cross-folder night's H10 contributes NO wear end at all (`ends: []`,
    `worn_end: None`), so the audit's two halves describe different nights — the same split this file's
    `max(getsize)` comment already records one layer down, and exactly what makes a verdict compare
    coverage against the wrong interval."""
    d9 = _cross_folder_night(tmp_path)
    devs = [{"name": "Polar H10 0284", "model": "H10"}]
    wear = loss_audit.audit_night(d9, devs)["devices"]["Polar H10 0284"]["wear"]
    assert wear["available"] is True, wear
    named = [e.get("file") for e in wear["ends"]]
    assert named == ["Polar_H10_0284_20261010015024_ECG.txt"], (
        f"the wear half must examine the session that started after midnight in the NEXT day's folder: {named}"
    )


def _hr(night_dir, stamp, body):
    """One H10 wear-evidence file at an explicit session stamp, so a test can control SORT ORDER."""
    p = os.path.join(night_dir, f"Polar_H10_0284_{stamp}_HR.txt")
    with open(p, "w", encoding="utf-8") as fh:
        fh.write(body)
    return p


def test_a_file_that_cannot_vouch_does_not_STOP_the_wear_scan(tmp_path):
    """🔴 FOUR `continue` → `break` MUTANTS SURVIVED THE GATE HERE, and the reason is the fixture, not
    the code: every existing wear test writes ONE file, and with one element `continue` and `break` end
    the loop identically. The loop's whole promise is in its comments — "the next file may" — so the
    fixture has to have a next file.

    Each case puts the file that cannot vouch FIRST in sort order and a file that CAN vouch after it.
    Under `break` the scan stops at the first and reports None (nothing read); under `continue` it reads
    on and reports the wear it found."""
    d = os.path.join(str(tmp_path), "captures", "2026-09-20")
    os.makedirs(d, exist_ok=True)
    good = "Phone timestamp;HR [bpm]\n2026-09-20T23:00:00;62\n"
    # ① an EMPTY file first
    _hr(d, "20260920220000", "")
    _hr(d, "20260920230000", good)
    assert loss_audit._has_worn_evidence(d, "H10") is True, (
        "an empty first file must not end the scan — the second file carries the wear evidence"
    )
    # ② a header that names no such column, first
    _hr(d, "20260920220000", "nosuchcolumn\n1;2\n")
    assert loss_audit._has_worn_evidence(d, "H10") is True, "a useless header must not end the scan"
    # ③ a file that cannot be OPENED, first
    bad = _hr(d, "20260920220000", good)
    os.chmod(bad, 0)
    try:
        assert loss_audit._has_worn_evidence(d, "H10") is True, "an unreadable file must not end the scan"
    finally:
        os.chmod(bad, 0o644)


def test_relink_gap_looks_OUTSIDE_the_band_and_only_relink_does(tmp_path):
    """`_relink_gap` is the one caller that passes `membership=False`: a re-link is judged against the
    neighbouring session whether or not that session belongs to this band, which is the point of the
    parameter. Three mutants lived on that one argument — dropped (defaulting True), written `True`, and
    written `None` (which aliased False under a truth test until `is not False`) — and all three were
    invisible because no fixture had a file the band EXCLUDES.

    So this asserts the asymmetry directly: the same tree, the same pattern, one call that must see the
    out-of-band file and one that must not."""
    c = os.path.join(str(tmp_path), "captures")
    d9 = os.path.join(c, "2026-09-20")
    os.makedirs(d9, exist_ok=True)
    _hr(d9, "20260920220000", "Phone timestamp;HR [bpm]\n2026-09-20T22:00:00;60\n")
    # a 14:00 session in the same FOLDER: its own band is the previous evening's, so membership excludes it
    _hr(d9, "20260920140000", "Phone timestamp;HR [bpm]\n2026-09-20T14:00:00;61\n")
    # 🔴 AND THE KILL HAS TO GO THROUGH `_relink_gap`, not through the helper. Three mutants live on
    # ITS call line, so asserting `_recording_glob`'s own behaviour leaves every one of them alive — I
    # made exactly that mistake first and the plants all survived. A relink gap whose next appearance is
    # out of band is the case the parameter exists for: with membership ON it reads as "no next file",
    # which turns a measured gap into a silent None.
    end = dt.datetime(2026, 9, 20, 13, 0, 0)
    gap, _unstamped = loss_audit._relink_gap(d9, "Polar_H10_*_HR.txt", end)
    assert gap == 3600.0, (
        "the 14:00 session is the next appearance of this stream and sits OUTSIDE this night's band; "
        f"membership must be off here or the gap vanishes: {gap}"
    )
    with_band = loss_audit._recording_glob(d9, "Polar_H10_*_HR.txt")
    without = loss_audit._recording_glob(d9, "Polar_H10_*_HR.txt", membership=False)
    assert len(without) == 2, f"membership=False must see both sessions: {without}"
    assert len(with_band) == 1, f"the default must exclude the 14:00 session: {with_band}"
    assert "20260920220000" in with_band[0]
    # and None must NOT quietly behave like False — anything but an explicit False filters
    assert loss_audit._recording_glob(d9, "Polar_H10_*_HR.txt", membership=None) == with_band, (
        "membership=None aliased False under a truth test; it must filter like the default"
    )


def test_an_unreadable_frame_file_does_not_STOP_the_witness(tmp_path):
    """The same `continue` → `break` family in `signal_witness`, and the same fixture gap: its comment
    says "one unreadable frame file is not the absence of a witness", which needs a SECOND frame file to
    be observable at all. Under `break` the scan stops at the unreadable first file and returns an empty
    witness; under `continue` it reads on and returns the second session's frames."""
    d = tmp_path / "captures" / "2026-09-20"
    d.mkdir(parents=True)
    _oxyframe(d, dt.datetime(2026, 9, 20, 22, 0, 0), 5, dur0=0)
    _oxyframe(d, dt.datetime(2026, 9, 20, 23, 0, 0), 5, dur0=100)
    first = sorted(d.glob("Wellue_O2Ring-S_*_OXYFRAME.txt"))[0]
    os.chmod(first, 0)
    try:
        got = loss_audit.signal_witness(str(d))
        assert got, "an unreadable FIRST frame file must not empty the witness"
        assert all(dur >= 100 for _t, dur in got), (
            "the surviving rows must be the second session's, read after the skip: " + str(got[:3])
        )
    finally:
        os.chmod(first, 0o644)


def test_a_night_dir_with_a_TRAILING_SLASH_is_normalised(tmp_path):
    """`night_dir.rstrip("/")` → `rstrip(None)` survived because no fixture ever passed a trailing
    slash: with none present the two strip nothing and agree exactly. `rstrip(None)` strips WHITESPACE,
    so the slash would be carried into the folder set and `os.path.basename` of it is the empty string —
    which is how a path that merely ends in `/` stops naming a night at all."""
    c = os.path.join(str(tmp_path), "captures")
    d9 = os.path.join(c, "2026-09-20")
    os.makedirs(d9, exist_ok=True)
    _hr(d9, "20260920220000", "Phone timestamp;HR [bpm]\n2026-09-20T22:00:00;60\n")
    # 🔴 AND IT HAS TO REACH THE FALLBACK. The `rstrip` is inside `sc.get("dirs") or [night_dir...]`,
    # so a folder with a real recording scope never executes it — my first fixture had one and the
    # mutant survived untouched. A folder that does not name a date gets a REFUSED scope, which carries
    # no `dirs`, and only then is the fallback (and its normalisation) the thing under test.
    nodate = os.path.join(c, "not-a-date")
    os.makedirs(nodate, exist_ok=True)
    fb_plain = loss_audit._recording_dirs_and_band(nodate)
    fb_slashed = loss_audit._recording_dirs_and_band(nodate + "/")
    assert fb_plain[0] == [nodate], fb_plain
    assert fb_slashed == fb_plain, (
        "the fallback must normalise a trailing slash — `rstrip(None)` strips whitespace, not the "
        f"slash, and a path ending in / has an empty basename: {fb_slashed} vs {fb_plain}"
    )
    plain = loss_audit._recording_dirs_and_band(d9)
    slashed = loss_audit._recording_dirs_and_band(d9 + "/")
    assert slashed == plain, f"a trailing slash must not change the scope: {slashed} vs {plain}"
    assert all(not p.endswith("/") for p in slashed[0]), slashed[0]
    # and the files found are the same either way
    assert loss_audit._recording_glob(d9 + "/", "Polar_H10_*_HR.txt") == loss_audit._recording_glob(
        d9, "Polar_H10_*_HR.txt"
    )


def test_a_FOLDER_THAT_IS_NOT_A_DATE_anchors_the_window_at_MIDNIGHT(tmp_path, monkeypatch):
    """🔴 `now().replace(hour=0, minute=0, second=0, microsecond=0)` → the mutant drops `minute=0`, and
    no test observed that the fallback anchor sits on the minute boundary. With `hour=0` still applied
    the anchor becomes 00:MM, so the whole [−6 h, +30 h] window slides by however many minutes past the
    hour the audit happened to run — a night's journal and clock-event window that depends on the clock
    when the audit ran rather than on the night.

    It is only reachable for a folder whose name is NOT a date (a real night folder parses), and the
    window is observable because `clock_events` is injected: the spy records the two bounds."""
    nodate = tmp_path / "captures" / "not-a-night"
    nodate.mkdir(parents=True)

    class _At1437(dt.datetime):
        @classmethod
        def now(cls, tz=None):
            # a deliberately awkward wall clock: every component the `replace` zeroes is non-zero
            return dt.datetime(2026, 10, 11, 14, 37, 42, 123456)

    monkeypatch.setattr(loss_audit._dt, "datetime", _At1437)
    seen = {}

    def _spy(since, until):
        seen["since"], seen["until"] = since, until
        return []

    a = loss_audit.audit_night(str(nodate), [], journal=lambda *a, **k: [], clock_events=_spy)
    # API-sweep finding loss-audit-now-anchor (board #15499): the now() fallback is GONE (Clock Contract §2.6). Under a
    # frozen awkward wall clock the window is not built at all, so nothing can depend on when it ran.
    assert seen == {}, f"an undated folder must not be given a window from the wall clock: {seen}"
    assert a["clock_events"] is None and a["journal"] == loss_audit.NO_ANCHOR


# ───────── THE JOURNAL'S SHAPE (residue 2026-09-23-a-journal-that-is-almost-entirely-one-line-is-reported-by-nothing)


def _flooded_night():
    """The row's own night, at FULL scale and generated rather than built: 206,800 ERROR lines, 206,800
    `NoneType: None` tracebacks and 1,561 lines of real signal = 415,161 over 30,600 s.

    Scale is load-bearing here. The first draft of this test used a 1/100 sample, which came out at
    0.14 lines/s and 0.50 share — UNDER both bars — and read as a passing quiet night. A rate fixture
    that is not at the measured rate tests a different night."""
    for i in range(206_800):
        yield (
            f"2026-09-19T02:00:0{i % 10} vigil tepna-capture[1]: "
            "ERROR CPAP durable sink failed - counted (sink_errors=0), stream continues"
        )
        yield "2026-09-19T02:00:00 vigil tepna-capture[1]: NoneType: None"
    for i in range(1_561):
        yield f"2026-09-19T0{i % 10}:{i % 60:02d}:00 vigil tepna-capture[1]: INFO Polar_H10 link epoch {i} opened"


def test_the_journal_shape_fires_on_the_night_that_motivated_it_and_a_TOP_ONE_bar_could_not_have():
    sh = loss_audit.journal_shape(_flooded_night(), 30600.0)
    assert sh["lines"] == 415_161, sh["lines"]
    assert sh["findings"] == ["uniform", "flooded", "error-rate"], sh["findings"]
    assert sh["top_share"] == 1.0 and sh["templates"] == 3, sh
    assert sh["lines_per_s"] == 13.5674 and sh["error_per_s"] == 6.7582, sh
    # 🔴 THE POINT OF THE TOP-N SHARE. A failure logs a message AND its traceback, so the repeated unit
    # is two lines and the single biggest template is only 49.8 % — under a 50 % bar. A top-1 criterion
    # would have examined this exact night and reported nothing.
    assert sh["dominant_share"] < 0.5, (
        f"the calibration night's biggest single template must be under half, or the top-N share is "
        f"not what makes this fire: {sh['dominant_share']}"
    )
    assert sh["dominant_share"] == 0.4981, sh["dominant_share"]
    # the repeating LINE is published, so the morning's reader sees the message and not a severity
    assert "CPAP durable sink failed" in sh["top"][0]["template"], sh["top"]
    assert sh["top"][1]["template"].endswith("NoneType: None"), sh["top"]
    # and the digits are blanked, which is why an incrementing counter cannot hide a flood as 206,800
    # distinct messages
    assert "sink_errors=#" in sh["top"][0]["template"], sh["top"][0]["template"]


def test_a_quiet_night_is_nine_tenths_three_templates_and_the_volume_floor_keeps_it_OK():
    """1,561 lines is what the flooded night left of its real signal, and a normal night is that size.
    A share bar with no volume floor convicts every one of them."""
    quiet = (
        f"2026-09-20T0{i % 10}:{i % 60:02d}:00 vigil tepna-capture[1]: INFO window flushed dev{i % 4} n={i}"
        for i in range(1_561)
    )
    sh = loss_audit.journal_shape(quiet, 30600.0)
    assert sh["top_share"] == 1.0, "the fixture IS uniform — that is the trap the floor exists for"
    assert sh["lines"] < loss_audit.JOURNAL_MIN_LINES, sh["lines"]
    assert sh["findings"] == [], sh
    # and the same journal at the flood's RATE still fires, because the rate finding needs no floor
    quiet2 = (
        f"2026-09-20T0{i % 10}:{i % 60:02d}:00 vigil tepna-capture[1]: INFO window flushed dev{i % 4} n={i}"
        for i in range(1_561)
    )
    # 1,561 lines in 60 s is 26 lines/s, and no ERROR among them — one finding, named for what it is
    assert loss_audit.journal_shape(quiet2, 60.0)["findings"] == ["flooded"]


def test_an_unread_journal_is_None_and_a_read_empty_one_is_not_the_same_fact():
    assert loss_audit.journal_shape(None, 30600.0) is None, "nobody looked — never a zeroed record (§∅)"
    sh = loss_audit.journal_shape(["", "   ", "\t"], 30600.0)
    assert sh is not None and sh["lines"] == 0 and sh["findings"] == ["empty"], sh
    assert sh["dominant_share"] is None and sh["top"] == [] and sh["top_share"] is None, sh
    # 🔴 THE WHOLE RECORD, BY EQUALITY. Ten mutations lived in the fields this assertion did not name —
    # `error_lines` seeded at 1, `templates` at 1, and every key renamed — and the empty record is the
    # one a consumer reads to tell "read, and silent" from "nobody looked". A field-by-field check can
    # only pin the fields someone thought to list; the record IS the contract, so it is compared whole.
    assert sh == {
        "lines": 0,
        "templates": 0,
        "span_s": 30600.0,
        "top": [],
        "dominant_share": None,
        "top_share": None,
        "lines_per_s": None,
        "error_lines": 0,
        "error_per_s": None,
        "findings": ["empty"],
    }, sh
    # a share needs no clock, so a missing span nulls the two RATES and leaves the share standing
    noclock = loss_audit.journal_shape([f"a vigil x[1]: ERROR boom {i}" for i in range(12_000)], None)
    assert noclock["lines_per_s"] is None and noclock["error_per_s"] is None, noclock
    assert noclock["findings"] == ["uniform"], noclock
    # ERROR is counted at the head of a line as well as inside one
    assert loss_audit.journal_shape(["ERROR at the head", "x y ERROR inside"], 10.0)["error_lines"] == 2


# ───────── THE BARS ARE INCLUSIVE, AND THE DIGITS ARE PUBLISHED
# (residue 2026-10-13-sixty-three-mutants-survive-the-sidecar-note-and-the-journal-shape)


def _letters(i: int) -> str:
    """A distinct template per index, in LETTERS. `_JOURNAL_NUM` blanks every digit before templating, so
    a counter in the message body makes ONE template rather than `i` of them — which is the property the
    flood test leans on, and the one that makes a one-off line hard to write by accident."""
    s = ""
    while True:
        s = chr(ord("a") + i % 26) + s
        i //= 26
        if not i:
            return s


def _night_exactly_on_every_bar():
    """10,000 lines over 10,000 s: three templates of 3,000 INFO lines (top share exactly 0.9000) plus
    1,000 one-off ERROR lines (exactly 0.1 ERROR/s). All four bars are met EXACTLY and none is exceeded."""
    for t in ("alpha", "beta", "gamma"):
        for _ in range(3_000):
            yield f"2026-09-20T02:00:00 vigil tepna-capture[1]: INFO window flushed {t}"
    for i in range(1_000):
        yield f"2026-09-20T03:00:00 vigil tepna-capture[1]: ERROR {_letters(i)} fell over"


def test_every_journal_BAR_is_inclusive_so_a_night_exactly_on_one_still_fires():
    """`>=` relaxed to `>` survived on all four bars — `JOURNAL_MIN_LINES`, `JOURNAL_TOP_SHARE`,
    `JOURNAL_LINES_PER_S` and `JOURNAL_ERROR_PER_S`. Every fixture above sits orders of magnitude clear
    of them, so nothing observed the boundary itself, and each bar is a threshold a night verdict reads.

    The fixture lands on all four at once, which is the only reason this is one test and not four."""
    sh = loss_audit.journal_shape(_night_exactly_on_every_bar(), 10_000.0)
    assert sh["lines"] == loss_audit.JOURNAL_MIN_LINES, sh["lines"]
    assert sh["top_share"] == loss_audit.JOURNAL_TOP_SHARE, sh["top_share"]
    assert sh["lines_per_s"] == loss_audit.JOURNAL_LINES_PER_S, sh["lines_per_s"]
    assert sh["error_per_s"] == loss_audit.JOURNAL_ERROR_PER_S, sh["error_per_s"]
    assert sh["findings"] == ["uniform", "flooded", "error-rate"], (
        f"a bar met exactly is a bar met, and all four are: {sh['findings']}"
    )
    # ...and the control that keeps that from being vacuous. ONE line fewer and all three findings drop,
    # because every bar was met exactly rather than cleared: 9,999 lines is under the floor, 0.9999
    # lines/s is under the rate and 999 errors is 0.0999/s. The share alone RISES, to 0.9001.
    sh2 = loss_audit.journal_shape(list(_night_exactly_on_every_bar())[:-1], 10_000.0)
    assert sh2["lines"] == loss_audit.JOURNAL_MIN_LINES - 1, sh2["lines"]
    assert sh2["top_share"] > loss_audit.JOURNAL_TOP_SHARE, sh2["top_share"]
    assert sh2["findings"] == [], f"one line short of every bar is a night with no finding: {sh2}"


def test_the_shape_is_rounded_at_the_digit_it_PUBLISHES_and_an_exact_tie_ranks_by_template():
    """A changed rounding digit survived in all five rounded fields, because every fixture above had a
    value whose 4th and 5th decimals agree (1.0, 0.4981, 13.5674 at a 30,600.0 span). Seven one-off
    lines over 2.37 s give each field a digit to lose.

    Seven EQUAL counts also make the tie-break visible: `sorted(key=(-count, template))` ranks a tie
    alphabetically, so `top` is stable across runs instead of following dict insertion order. Dropping
    the `kv[0]` half leaves the four INFO lines first, which is what this pins."""
    lines = [f"2026-09-20T04:00:00 vigil tepna-capture[1]: INFO {_letters(i)} happened" for i in range(4)]
    lines += [f"2026-09-20T04:00:00 vigil tepna-capture[1]: ERROR {_letters(i)} fell over" for i in range(3)]
    sh = loss_audit.journal_shape(lines, 2.37)
    assert sh["lines"] == 7 and sh["templates"] == 7 and sh["error_lines"] == 3, sh
    assert sh["span_s"] == 2.4, sh["span_s"]
    assert sh["dominant_share"] == 0.1429, sh["dominant_share"]
    assert sh["top_share"] == 0.4286, sh["top_share"]
    assert sh["lines_per_s"] == 2.9536, sh["lines_per_s"]
    assert sh["error_per_s"] == 1.2658, sh["error_per_s"]
    assert [t["share"] for t in sh["top"]] == [0.1429, 0.1429, 0.1429], sh["top"]
    # the template is compared WHOLE, not by substring: `_JOURNAL_STAMP.sub("XXXX", ...)` survived every
    # `in`-style check above, because a prefix on a template is invisible to one. Stamp and host out,
    # digits blanked, nothing else touched — and `count` is a published field, so it is read too.
    first = sh["top"][0]
    assert first == {"template": "tepna-capture[#]: ERROR a fell over", "count": 1, "share": 0.1429}, first
    # the tie-break: "ERROR a/b/c" sort before every "INFO", and they are the three published
    assert [t["template"].split("ERROR ")[-1].split(" ")[0] for t in sh["top"]] == ["a", "b", "c"], sh["top"]
    assert all("ERROR" in t["template"] for t in sh["top"]), (
        f"an exact tie ranks by TEMPLATE, not by the order the lines arrived: {sh['top']}"
    )
    assert sh["findings"] == ["flooded", "error-rate"], sh["findings"]


def test_a_blank_line_is_SKIPPED_and_does_not_END_the_journal():
    """`continue` → `break` survived: the only fixture with blank lines was blank THROUGHOUT, where
    stopping early and skipping along both read `lines: 0`. journald emits an empty line between boot
    sections, so a `break` would silently truncate the denominator every share is taken over — the night
    would read as a handful of lines, uniform, with the flood behind the blank never counted."""
    sh = loss_audit.journal_shape(
        [
            "2026-09-20T05:00:00 vigil tepna-capture[1]: INFO before the blank",
            "",
            "   ",
            "2026-09-20T05:00:01 vigil tepna-capture[1]: ERROR after the blank",
        ],
        10.0,
    )
    assert sh["lines"] == 2, f"both real lines counted, neither blank: {sh}"
    assert sh["templates"] == 2, sh
    assert sh["error_lines"] == 1, "the line AFTER the blank is the ERROR, so this is what a break loses"


def test_read_journal_shape_asks_for_the_WHOLE_window_and_hands_on_its_span():
    """The argv, the `timeout` and the span all survived, because every existing test here drives `run`
    to a failure and so observes nothing about what was asked for. A share's denominator is every line
    the unit wrote, so this read must stay UNFILTERED over the night's own span — the filtered reader is
    a second, deliberate call."""
    seen: dict = {}

    class R:
        returncode = 0
        stdout = (
            "2026-09-20T22:00:00 vigil tepna-capture[1]: INFO one\n"
            "\n"
            "2026-09-20T22:00:01 vigil tepna-capture[1]: ERROR two"
        )

    def spy(argv, **kw):
        seen["argv"] = argv
        seen["kw"] = kw
        return R()

    since = dt.datetime(2026, 9, 20, 22, 0, 0)
    sh = loss_audit.read_journal_shape(since, since + dt.timedelta(hours=8, seconds=30), run=spy)
    assert seen["argv"] == [
        "journalctl",
        "-u",
        "tepna-capture",
        "--no-pager",
        "-o",
        "short-iso",
        "--since",
        "2026-09-20 22:00:00",
        "--until",
        "2026-09-21 06:00:30",
    ], seen["argv"]
    assert seen["kw"]["timeout"] == 120, seen["kw"]
    assert seen["kw"]["capture_output"] is True and seen["kw"]["text"] is True, seen["kw"]
    # the SPAN is the window that was asked for, and it is what both rate findings divide by
    assert sh["span_s"] == 28830.0, sh["span_s"]
    assert sh["lines"] == 2 and sh["error_lines"] == 1, "journald's blank line between them is not a line"


def test_read_journal_shape_returns_None_when_journalctl_cannot_answer():
    class R:
        returncode = 0
        stdout = "2026-09-19T02:00:00 vigil tepna-capture[1]: INFO connected\n-- no entries --\n"

    sh = loss_audit.read_journal_shape(T0, T0 + dt.timedelta(hours=8), run=lambda *a, **k: R())
    assert sh["lines"] == 2 and sh["span_s"] == 28800.0, sh
    assert sh["findings"] == [], sh

    def boom(*a, **k):
        raise OSError("no journalctl")

    assert loss_audit.read_journal_shape(T0, T0, run=boom) is None

    def slow(*a, **k):
        raise __import__("subprocess").TimeoutExpired(cmd="journalctl", timeout=120)

    assert loss_audit.read_journal_shape(T0, T0, run=slow) is None

    class Bad:
        returncode = 1
        stdout = ""

    assert loss_audit.read_journal_shape(T0, T0, run=lambda *a, **k: Bad()) is None


def test_the_audit_record_and_the_night_verdict_both_carry_the_journal_shape(tmp_path):
    """The row's defect is that NOTHING reported the shape. Both artifacts the morning is read from now
    do: the record beside the night, and the `night-loss` verdict."""
    d = _night(tmp_path)
    shape = {"lines": 415_161, "findings": ["uniform", "flooded", "error-rate"], "top": [{"template": "x"}]}
    seen = {}

    def _spy(since, until):
        seen["window"] = (since, until)
        return shape

    a = loss_audit.audit_night(
        d, DEV, journal=lambda *_a, **_k: [], clock_events=lambda *_a, **_k: [], journal_shape_of=_spy
    )
    assert seen["window"] == (dt.datetime(2026, 9, 19, 18, 0), dt.datetime(2026, 9, 21, 10, 0, 3)), seen
    assert a["journal_shape"] == shape, "the record beside the night must carry it — it is written every night"
    v = loss_audit.night_verdict(a, night_dir=d, commit="deadbeef")
    js_validate(v)
    assert v["result"]["journal_shape"] == shape, v["result"]
    # it does NOT move the status: the criterion is pre-stated and single
    assert v["criterion"]["name"] == "worn_but_not_recorded_fraction", v["criterion"]
    assert v["status"] in {"PASS", "FAIL", "NOT_APPLICABLE"}, v["status"]
    # and an unreadable journal reaches the same two places as None, not as a zeroed shape
    a2 = loss_audit.audit_night(
        d, DEV, journal=lambda *_a, **_k: [], clock_events=lambda *_a, **_k: [], journal_shape_of=lambda *_a: None
    )
    assert a2["journal_shape"] is None
    assert loss_audit.night_verdict(a2, night_dir=d)["result"]["journal_shape"] is None


def test_write_night_FORWARDS_the_journal_shape_reader_it_was_given(tmp_path):
    """The sibling of the clock-event forward above, and the mutant that found it dropped the keyword
    from the `audit_night` call. `audit_night` then falls back to `read_journal_shape`, which reads THIS
    box's journald — so the daemon's record would carry the host's shape, the caller's injection would
    vanish, and the test above could not see it because it calls `audit_night` directly."""
    d = _night(tmp_path)
    called: list = []
    shape = {"lines": 7, "findings": ["uniform"], "top": [{"template": "y"}]}

    def fake(since, until):
        called.append((since, until))
        return shape

    loss_audit.write_night(d, DEV, journal=lambda *a: [], clock_events=lambda *a: [], journal_shape_of=fake)
    audit = json.load(open(os.path.join(d, "LOSS-AUDIT.json")))
    assert called, "the injected shape reader was never called"
    assert audit["journal_shape"] == shape, audit.get("journal_shape")


def test_a_REPLACED_loss_verdict_is_recorded_before_the_overwrite(tmp_path):
    """`2026-10-05-the-loss-audit-replaces-its-own-verdict-with-no-withdrawal-record`. The poller
    re-runs this audit whenever the night's data is newer than the verdict, so a night whose files keep
    arriving had each prior claim replaced by `os.replace` — atomic and lossy. #3292 fixed this shape one
    layer up in `solid_night` and did not widen into the audit, which has its own verdict and its own
    re-run trigger. The mechanism is now `verdict.withdraw`, used by both."""
    d = _night(tmp_path)
    wpath = os.path.join(d, "LOSS-VERDICT-WITHDRAWN.jsonl")

    first = loss_audit.write_night(d, DEV, commit="abc1234", journal=lambda *a: [], clock_events=lambda *a: [])
    assert not os.path.exists(wpath), "a FIRST verdict withdraws nothing"

    second = loss_audit.write_night(d, DEV, commit="def5678", journal=lambda *a: [], clock_events=lambda *a: [])
    rows = [json.loads(ln) for ln in open(wpath, encoding="utf-8") if ln.strip()]
    assert len(rows) == 1, rows
    assert rows[0]["withdrawn"]["status"] == first["status"]
    assert rows[0]["withdrawn"]["commit"] == "abc1234", "the claim that was published, not the one replacing it"
    assert rows[0]["replaced_by"]["commit"] == "def5678" and rows[0]["replaced_by"]["status"] == second["status"]
    # `recorded` is the RETURN value's report of whether the append succeeded, not part of the record
    # on disk — the row on disk IS the withdrawal, so a flag there would be a claim about itself.
    assert "re-audited" in rows[0]["reason"] and "recorded" not in rows[0]
    assert json.load(open(os.path.join(d, "LOSS-VERDICT.json")))["producedBy"]["commit"] == "def5678"


def test_the_PUBLISHED_verdict_carries_the_withdrawal_it_made(tmp_path):
    """`2026-11-07-write-night-discards-the-withdrawal-outcome`. `verdict.withdraw` is append-only and
    never fatal, so the entry it returns is the only report of whether the record reached disk. This
    call threw that entry away. `solid_night` keeps it in `result.withdrew` one layer up, and this
    audit now does the same."""
    d = _night(tmp_path)
    first = loss_audit.write_night(d, DEV, commit="abc1234", journal=lambda *a: [], clock_events=lambda *a: [])
    assert "withdrew" not in (first["result"] or {}), "a first verdict withdraws nothing"

    second = loss_audit.write_night(d, DEV, commit="def5678", journal=lambda *a: [], clock_events=lambda *a: [])
    published = json.load(open(os.path.join(d, "LOSS-VERDICT.json"), encoding="utf-8"))
    w = published["result"]["withdrew"]
    assert w["recorded"] is True and "record_error" not in w
    assert w["withdrawn"]["commit"] == "abc1234" and w["replaced_by"]["commit"] == "def5678"
    assert second["result"]["withdrew"] == w, "the caller's object and the file say the same thing"


def test_an_UNWRITABLE_WITHDRAWAL_RECORD_REACHES_THE_PUBLISHED_VERDICT(tmp_path):
    """The whole point of the return value. A FOLDER named `LOSS-VERDICT-WITHDRAWN.jsonl` fails the
    append, so `withdraw` reports `recorded: False` with its `record_error`, and the replacement still
    publishes. Before this, a superseded claim could vanish with no trace of either fact."""
    d = _night(tmp_path)
    wpath = os.path.join(d, "LOSS-VERDICT-WITHDRAWN.jsonl")
    loss_audit.write_night(d, DEV, commit="abc1234", journal=lambda *a: [], clock_events=lambda *a: [])
    os.mkdir(wpath)  # the record cannot take an append, and the replacement must proceed anyway

    second = loss_audit.write_night(d, DEV, commit="def5678", journal=lambda *a: [], clock_events=lambda *a: [])
    published = json.load(open(os.path.join(d, "LOSS-VERDICT.json"), encoding="utf-8"))
    w = published["result"]["withdrew"]
    assert w["recorded"] is False, "a bare `recorded: True` would claim a record that is not there"
    assert w["record_error"] and w["withdrawn"]["commit"] == "abc1234"
    assert second["producedBy"]["commit"] == "def5678", "the night still gets its correct verdict"
    assert os.path.isdir(wpath), "nothing reached the folder"


def test_a_CRASH_VERDICT_NAMES_THE_WITHDRAWAL_IT_COULD_NOT_RECORD(tmp_path, monkeypatch):
    """A crash carries `result: null`, so the entry has nowhere to sit. A result invented to hold it
    would publish a measurement nobody made (§∅), so the failure joins the reason — the one free-text
    field such a verdict owns. `validate` demands `reason: null` on a PASS, and a PASS always carries a
    result, so this branch never reaches one."""
    d = _night(tmp_path)
    wpath = os.path.join(d, "LOSS-VERDICT-WITHDRAWN.jsonl")
    loss_audit.write_night(d, DEV, commit="abc1234", journal=lambda *a: [], clock_events=lambda *a: [])
    os.mkdir(wpath)

    def boom(*a, **k):
        raise RuntimeError("the audit fell over")

    monkeypatch.setattr(loss_audit, "audit_night", boom)
    obj = loss_audit.write_night(d, DEV, commit="def5678", journal=lambda *a: [], clock_events=lambda *a: [])

    assert obj["status"] == "UNKNOWN" and obj["result"] is None
    assert "the audit fell over" in obj["reason"], "the crash still names itself"
    assert "withdrawal record did not reach disk" in obj["reason"]
    published = json.load(open(os.path.join(d, "LOSS-VERDICT.json"), encoding="utf-8"))
    assert published["reason"] == obj["reason"], "the file says what the caller was told"


def test_a_FAILED_PUBLISH_TAKES_THE_SUPERSEDED_CLAIM_OFF_DISK(tmp_path):
    """`2026-11-07-loss-audit-swallows-a-failed-verdict-write`. The withdrawal above runs BEFORE the
    replace, so a failed write left the night holding a claim it had already retracted, and `pass` said
    nothing about it. `stitch_31d._verdict_status` reads exactly this file.

    The `.tmp` path is a FOLDER here, so the real `verdict.write` fails on its own rather than under a
    patch. `sealbox` and `nightqc.write_verdicts` log this failure and this module cannot — it holds no
    logger and `qc_child` spawns it — so it takes the retracted claim off disk instead."""
    d = _night(tmp_path)
    vpath = os.path.join(d, "LOSS-VERDICT.json")
    loss_audit.write_night(d, DEV, commit="abc1234", journal=lambda *a: [], clock_events=lambda *a: [])
    assert json.load(open(vpath, encoding="utf-8"))["producedBy"]["commit"] == "abc1234"

    os.mkdir(vpath + ".tmp")  # the writer cannot open its own temporary file
    second = loss_audit.write_night(d, DEV, commit="def5678", journal=lambda *a: [], clock_events=lambda *a: [])

    assert not os.path.exists(vpath), "the retracted claim still reads as this night's current verdict"
    assert second["producedBy"]["commit"] == "def5678", "the caller still gets the verdict it asked for"
    wpath = os.path.join(d, "LOSS-VERDICT-WITHDRAWN.jsonl")
    assert os.path.exists(wpath), "the withdrawal record is the only trail left, so it must survive"


def test_a_FIRST_PUBLISH_THAT_FAILS_LEAVES_NO_VERDICT_AND_DOES_NOT_RAISE(tmp_path):
    """A first verdict published nothing, so no retracted claim sits on disk and `os.remove` raises
    `FileNotFoundError`. `write_night` still hands its verdict back: an unwritable file is not a crash,
    and this function's own promise is that nothing raises past one."""
    d = _night(tmp_path)
    vpath = os.path.join(d, "LOSS-VERDICT.json")
    os.mkdir(vpath + ".tmp")

    obj = loss_audit.write_night(d, DEV, commit="abc1234", journal=lambda *a: [], clock_events=lambda *a: [])

    assert obj["gate"] == "night-loss" and not os.path.exists(vpath)


def test_WHEN_THE_CLAIM_CANNOT_COME_OFF_DISK_THE_VERDICT_STILL_REACHES_THE_CALLER(tmp_path):
    """A FOLDER named `LOSS-VERDICT.json` fails both halves at once: `os.replace` cannot put the new
    verdict there, and `os.remove` cannot take the folder away. The audit reports its verdict anyway,
    because the return value is then the one place this night is described.

    🔴 THIS TEST USED TO ASSERT only that the verdict reaches the caller and that the folder stands.
    So it passed while the returned object described a publish that never happened, and `qc_child`
    and a disk reader disagreed with nothing to tell them apart. Row
    `2026-11-08-a-double-fault-unpublish-leaves-the-old-verdict-on-disk-unreported`. It now reads the
    `unpublished` entry, which is the only report of the double fault."""
    d = _night(tmp_path)
    vpath = os.path.join(d, "LOSS-VERDICT.json")
    os.mkdir(vpath)

    obj = loss_audit.write_night(d, DEV, commit="abc1234", journal=lambda *a: [], clock_events=lambda *a: [])

    assert obj["producedBy"]["commit"] == "abc1234"
    assert os.path.isdir(vpath), "the folder the audit could not remove is still standing"
    stale = obj["result"]["unpublished"]
    assert stale["published"] is False, "a publish that did not happen cannot read as one"
    assert stale["file"] == "LOSS-VERDICT.json", "the entry names the file a reader would open"
    assert "Error" in stale["write_error"], f"the write failure names itself: {stale}"
    assert "Error" in stale["remove_error"], f"the remove failure names itself too: {stale}"
    assert stale["write_error"] != stale["remove_error"], "two faults, two texts"


def test_A_CRASH_VERDICT_WHOSE_STALE_CLAIM_STAYS_ON_DISK_SAYS_SO_IN_ITS_REASON(tmp_path, monkeypatch):
    """A crash carries `result: null`, so the `unpublished` entry has nowhere to sit. A result invented
    to hold it would publish a measurement nobody made (§∅), so the double fault joins the reason — the
    one free-text field such a verdict owns, as the withdrawal entry does on the same shape."""
    d = _night(tmp_path)
    vpath = os.path.join(d, "LOSS-VERDICT.json")
    os.mkdir(vpath)

    def boom(*a, **k):
        raise RuntimeError("the audit fell over")

    monkeypatch.setattr(loss_audit, "audit_night", boom)
    obj = loss_audit.write_night(d, DEV, commit="abc1234", journal=lambda *a: [], clock_events=lambda *a: [])

    assert obj["status"] == "UNKNOWN" and obj["result"] is None
    assert "the audit fell over" in obj["reason"], "the crash still names itself"
    assert "did not reach LOSS-VERDICT.json" in obj["reason"]
    assert "stayed on disk" in obj["reason"], f"the reason states the stale claim: {obj['reason']}"
    assert os.path.isdir(vpath), "the folder the audit could not remove is still standing"


def test_a_VERDICT_THE_WRITER_REFUSES_ALSO_COMES_OFF_DISK(tmp_path, monkeypatch):
    """The handler catches `ValueError` beside `OSError`, because `verdict.write` validates before it
    writes a byte. No folder fixture reaches that arm — only an object the writer refuses does — so this
    is the one leg here that patches the writer."""
    d = _night(tmp_path)
    vpath = os.path.join(d, "LOSS-VERDICT.json")
    loss_audit.write_night(d, DEV, commit="abc1234", journal=lambda *a: [], clock_events=lambda *a: [])
    assert os.path.exists(vpath)

    def refuse(path, obj):
        raise ValueError("a verdict this writer refuses")

    monkeypatch.setattr(loss_audit._verdict, "write", refuse)
    obj = loss_audit.write_night(d, DEV, commit="def5678", journal=lambda *a: [], clock_events=lambda *a: [])

    assert obj["producedBy"]["commit"] == "def5678"
    assert not os.path.exists(vpath), "a refused verdict left the retracted claim reading as current"


# ---------------------------------------------------------------------------------------------------
# SAMPLES, NOT SECONDS — residue `2026-09-27-sample-shortfall-without-a-time-gap-is-unmeasured`.
#
# On 2026-09-07 the time-based witness read -1.2, -0.9, -1.0 and -0.5 s across hours 23-02 while about
# 4,600 PPG samples an hour were absent. Both readings are right: no time passed without signal, AND
# the seconds that carried signal carried fewer samples than the ring's own rate. One measure cannot
# state the other, so `sample_completeness` publishes the pair and grades NOTHING — a shortfall is not
# loss until something says those samples ever existed.
# ---------------------------------------------------------------------------------------------------


def _oxy_night(tmp_path, day="2026-09-22"):
    d = tmp_path / "captures" / day
    d.mkdir(parents=True)
    return d


def test_a_full_rate_run_reads_no_shortfall_and_a_ratio_at_the_nominal_rate(tmp_path):
    """126 samples a second against a 125.000 nominal rate: the ratio is the measurement and the
    shortfall is NEGATIVE, which is the honest reading of a ring that delivers slightly fast."""
    d = _oxy_night(tmp_path)
    _oxyframe(d, dt.datetime(2026, 9, 22, 22, 39, 24), 300)
    out = loss_audit.sample_completeness(str(d))
    assert out["nominal_fs"] == 125.000
    assert out["files"] == 1 and out["unreadable"] == [] and out["reason"] is None
    assert len(out["runs"]) == 1, out["runs"]
    r = out["runs"][0]
    # 300 frames stamped 0..299 carry duration_s 0..299: 300 device-seconds covered, 299 of advance.
    assert (r["frames"], r["device_seconds"], r["device_advance_s"]) == (300, 300, 299)
    assert r["delivered"] == 300 * 126
    assert r["samples_per_device_second"] == 126.0
    assert r["shortfall_at_nominal"] == round(125.0 * 300) - 300 * 126 == -300
    assert r["host_minus_device_s"] == 0.0, "no time passed without signal"
    assert (r["frames_without_counter"], r["frames_without_samples"]) == (0, 0)


def test_a_SAMPLE_shortfall_is_reported_while_the_TIME_measure_reads_zero(tmp_path):
    """🔴 THE ROW ITSELF. Every second of the run carried signal, so `host_minus_device_s` is 0.0 and
    no gap exists to attribute — and 100 of the 125 samples in each of those seconds are absent."""
    d = _oxy_night(tmp_path)
    start = dt.datetime(2026, 9, 22, 23, 0, 0)
    with open(d / "Wellue_O2Ring-S_S8AW2100_20260922230000_OXYFRAME.txt", "w") as fh:
        fh.write(_OXY_HDR)
        for sec in range(600):
            t = (start + dt.timedelta(seconds=sec)).isoformat(timespec="milliseconds")
            fh.write(f"{t};{sec};25.5;0;97;58;1;80;0;0;25;1;0;0;0;2\n")
    r = loss_audit.sample_completeness(str(d))["runs"][0]
    assert r["host_minus_device_s"] == 0.0, "the TIME measure sees nothing, which is why the row exists"
    assert r["delivered"] == 600 * 25
    assert r["samples_per_device_second"] == 25.0
    assert r["shortfall_at_nominal"] == round(125.0 * 600) - 600 * 25 == 60000


def test_a_BACKWARD_counter_step_starts_a_SECOND_run_and_neither_bounds_the_other(tmp_path):
    """The ring closed one session and opened another, so nothing about the old counter bounds the new
    one — the same rule `witness_judges` reads a step by. One run per session, never one fused run whose
    device_seconds spans the reset."""
    d = _oxy_night(tmp_path)
    _oxyframe(d, dt.datetime(2026, 9, 22, 22, 0, 0), 120, dur0=1000)
    _oxyframe(d, dt.datetime(2026, 9, 22, 23, 0, 0), 60, dur0=0)
    out = loss_audit.sample_completeness(str(d))
    assert out["files"] == 2
    assert len(out["runs"]) == 2, out["runs"]
    assert [r["frames"] for r in out["runs"]] == [120, 60]
    assert [r["device_seconds"] for r in out["runs"]] == [120, 60]
    assert out["runs"][0]["first"].startswith("2026-09-22T22:00:00")
    assert out["runs"][1]["first"].startswith("2026-09-22T23:00:00")


def test_a_run_of_ONE_frame_states_its_one_device_second_and_NO_advance(tmp_path):
    """One frame covers one device-second and advances the counter by nothing. Reading the inclusive
    span as the advance is a 50 % error here and a one-second error in an hour, which is why the two
    are separate fields."""
    d = _oxy_night(tmp_path)
    _oxyframe(d, dt.datetime(2026, 9, 22, 22, 0, 0), 1)
    r = loss_audit.sample_completeness(str(d))["runs"][0]
    assert (r["frames"], r["device_seconds"], r["device_advance_s"]) == (1, 1, None)
    assert r["host_minus_device_s"] is None, "no advance, so no time measure — never a 0 standing in"
    assert r["samples_per_device_second"] == 126.0


def test_a_BLANK_counter_cell_is_COUNTED_and_never_read_as_a_zero(tmp_path):
    """§∅: `duration_s` reads 0 on a ring with no session open, so a blank cell cannot become one. The
    frame is counted in `frames_without_counter` and the readable counters still bound the run."""
    d = _oxy_night(tmp_path)
    start = dt.datetime(2026, 9, 22, 22, 0, 0)
    with open(d / "Wellue_O2Ring-S_S8AW2100_20260922220000_OXYFRAME.txt", "w") as fh:
        fh.write(_OXY_HDR)
        for sec in range(10):
            t = (start + dt.timedelta(seconds=sec)).isoformat(timespec="milliseconds")
            dur = "" if sec in (4, 5) else str(100 + sec)
            fh.write(f"{t};{dur};25.5;0;97;58;1;80;0;0;126;1;0;0;0;2\n")
    r = loss_audit.sample_completeness(str(d))["runs"][0]
    assert r["frames"] == 10 and r["frames_without_counter"] == 2
    # 100..109 with two cells unreadable: the ENDS are readable, so the span is unchanged
    assert (r["device_seconds"], r["device_advance_s"]) == (10, 9)
    assert r["delivered"] == 10 * 126, "a blank counter does not drop the frame's samples"


def test_a_run_with_NO_readable_counter_reports_NO_ratio_rather_than_a_number(tmp_path):
    """Samples arrived and nothing says across how many device-seconds. The delivered count is a
    measurement and the ratio is not, so one is published and the other is `None` (§∅)."""
    d = _oxy_night(tmp_path)
    start = dt.datetime(2026, 9, 22, 22, 0, 0)
    with open(d / "Wellue_O2Ring-S_S8AW2100_20260922220000_OXYFRAME.txt", "w") as fh:
        fh.write(_OXY_HDR)
        for sec in range(5):
            t = (start + dt.timedelta(seconds=sec)).isoformat(timespec="milliseconds")
            fh.write(f"{t};;25.5;0;97;58;1;80;0;0;126;1;0;0;0;2\n")
    r = loss_audit.sample_completeness(str(d))["runs"][0]
    assert r["frames_without_counter"] == 5
    assert (r["device_seconds"], r["device_advance_s"], r["host_minus_device_s"]) == (None, None, None)
    assert r["delivered"] == 5 * 126
    assert r["samples_per_device_second"] is None and r["shortfall_at_nominal"] is None


def test_frames_that_carried_NO_samples_read_delivered_ZERO_which_is_a_measurement(tmp_path):
    """`delivered == 0` says the frames arrived and carried no PPG samples at all. That is the reading
    the whole row is about, so the code tests `is None` and never falsiness: a zero here must survive
    into the ratio and the shortfall."""
    d = _oxy_night(tmp_path)
    start = dt.datetime(2026, 9, 22, 22, 0, 0)
    with open(d / "Wellue_O2Ring-S_S8AW2100_20260922220000_OXYFRAME.txt", "w") as fh:
        fh.write(_OXY_HDR)
        for sec in range(60):
            t = (start + dt.timedelta(seconds=sec)).isoformat(timespec="milliseconds")
            fh.write(f"{t};{sec};25.5;0;97;58;1;80;0;0;0;1;0;0;0;2\n")
    r = loss_audit.sample_completeness(str(d))["runs"][0]
    assert r["delivered"] == 0 and r["frames_without_samples"] == 0
    assert r["samples_per_device_second"] == 0.0, "a zero ratio, not an absent one"
    assert r["shortfall_at_nominal"] == 7500


def test_an_ABSENT_ppg_n_COLUMN_says_it_cannot_answer_rather_than_saying_nothing_arrived(tmp_path):
    """An older layout with no `ppg_n` header reads `frames_without_samples == frames` and a `None`
    delivered count. Addressing the column by NAME is what makes that distinguishable from a layout
    that carries the column and reports zero."""
    d = _oxy_night(tmp_path)
    start = dt.datetime(2026, 9, 22, 22, 0, 0)
    with open(d / "Wellue_O2Ring-S_S8AW2100_20260922220000_OXYFRAME.txt", "w") as fh:
        fh.write("Phone timestamp;duration_s;pi_pct;motion;spo2;pr;contact;battery_pct\n")
        for sec in range(30):
            t = (start + dt.timedelta(seconds=sec)).isoformat(timespec="milliseconds")
            fh.write(f"{t};{sec};25.5;0;97;58;1;80\n")
    r = loss_audit.sample_completeness(str(d))["runs"][0]
    assert r["frames"] == 30 and r["frames_without_samples"] == 30
    assert r["delivered"] is None
    assert r["samples_per_device_second"] is None and r["shortfall_at_nominal"] is None
    assert r["device_seconds"] == 30, "the counter still answers; only the sample column is absent"


def test_a_TORN_row_and_a_row_BEFORE_the_header_are_both_skipped_rather_than_guessed(tmp_path):
    """A row cut short mid-write has no cell at the sample index, and a row ahead of the header has no
    column contract at all. Neither becomes a zero and neither is read positionally."""
    d = _oxy_night(tmp_path)
    start = dt.datetime(2026, 9, 22, 22, 0, 0)
    with open(d / "Wellue_O2Ring-S_S8AW2100_20260922220000_OXYFRAME.txt", "w") as fh:
        fh.write(f"{start.isoformat(timespec='milliseconds')};0;25.5;0;97;58;1;80;0;0;126;1;0;0;0;2\n")
        fh.write(_OXY_HDR)
        for sec in range(1, 4):
            t = (start + dt.timedelta(seconds=sec)).isoformat(timespec="milliseconds")
            fh.write(f"{t};{sec};25.5;0;97;58;1;80;0;0;126;1;0;0;0;2\n")
        fh.write((start + dt.timedelta(seconds=4)).isoformat(timespec="milliseconds") + ";4;25.5\n")
        fh.write("not a stamp at all;9;9\n")
        fh.write(
            (start + dt.timedelta(seconds=5)).isoformat(timespec="milliseconds")
            + ";5;25.5;0;97;58;1;80;0;0;126;1;0;0;0;2\n"
        )
    rows = loss_audit.oxyframe_samples(str(d / "Wellue_O2Ring-S_S8AW2100_20260922220000_OXYFRAME.txt"))
    assert len(rows) == 5, "four whole rows and the torn one; the pre-header row is not among them"
    assert [r[1] for r in rows] == [1, 2, 3, 4, 5]
    assert [r[2] for r in rows] == [126, 126, 126, None, 126], "the torn row's sample cell is absent, not 0"
    # The LAST row sits after the stamp-less one on purpose: a reader that STOPS at an unparseable row
    # ends the file at the first torn write, and reports a short night that is nothing of the kind.
    r = loss_audit.sample_completeness(str(d))["runs"][0]
    assert r["frames"] == 5 and r["frames_without_samples"] == 1
    assert r["delivered"] == 4 * 126


def test_a_NON_NUMERIC_cell_is_absent_rather_than_a_zero(tmp_path):
    """`int()` raises on the cell and the reading is `None`. A `0` here would read as a frame that
    delivered nothing, which is a different claim from a frame nobody can read."""
    cols = ["Phone timestamp", "duration_s", "ppg_n"]
    assert loss_audit._cell_int(cols, ["t", "7", "126"], "ppg_n") == 126
    assert loss_audit._cell_int(cols, ["t", "7", "nan"], "ppg_n") is None
    assert loss_audit._cell_int(cols, ["t", "7", " 126 "], "ppg_n") == 126
    assert loss_audit._cell_int(cols, ["t", "7"], "ppg_n") is None, "torn: no cell at that index"
    assert loss_audit._cell_int(cols, ["t", "7", "126"], "battery_pct") is None, "no such column"


def test_a_night_with_NO_frame_file_states_its_REASON_and_no_runs(tmp_path):
    """Nothing to measure is not a measurement of zero: `runs` is empty and `reason` names why."""
    d = _oxy_night(tmp_path)
    out = loss_audit.sample_completeness(str(d))
    assert out == {
        "nominal_fs": 125.000,
        "files": 0,
        "unreadable": [],
        "runs": [],
        "reason": "no readable 0x04 frame row this night",
    }


def test_a_frame_file_with_a_HEADER_and_no_rows_reads_as_no_runs(tmp_path):
    """The file is readable and carries nothing. `files` counts it, `runs` stays empty, and the reason
    says the rows are what is absent."""
    d = _oxy_night(tmp_path)
    (d / "Wellue_O2Ring-S_S8AW2100_20260922220000_OXYFRAME.txt").write_text(_OXY_HDR)
    out = loss_audit.sample_completeness(str(d))
    assert out["files"] == 1 and out["runs"] == []
    assert out["reason"] == "no readable 0x04 frame row this night"


def test_ONE_unreadable_frame_file_is_NAMED_and_the_others_are_still_measured(tmp_path, monkeypatch):
    """A file the reader cannot open is reported in `unreadable` beside the runs it could read — the
    same rule the rest of the audit follows one level down. A refusal would discard a whole night over
    one file."""
    d = _oxy_night(tmp_path)
    _oxyframe(d, dt.datetime(2026, 9, 22, 22, 0, 0), 30)
    _oxyframe(d, dt.datetime(2026, 9, 22, 23, 0, 0), 30, dur0=5000)
    real = loss_audit.oxyframe_samples

    def _one_fails(path):
        if "20260922230000" in path:
            raise OSError(5, "Input/output error")
        return real(path)

    monkeypatch.setattr(loss_audit, "oxyframe_samples", _one_fails)
    out = loss_audit.sample_completeness(str(d))
    assert out["files"] == 2
    assert len(out["unreadable"]) == 1, out["unreadable"]
    assert out["unreadable"][0]["file"].endswith("20260922230000_OXYFRAME.txt")
    assert "Input/output error" in out["unreadable"][0]["reason"]
    assert len(out["runs"]) == 1 and out["runs"][0]["frames"] == 30
    assert out["reason"] is None


def test_the_night_audit_CARRIES_the_sample_measure_beside_the_time_based_one(tmp_path):
    """Wired, not merely written: `audit_night` publishes `ring_samples` and the grid is untouched by
    it. A measure nothing surfaces is one nobody reads."""
    d = _oxy_night(tmp_path)
    _oxyframe(d, dt.datetime(2026, 9, 22, 22, 0, 0), 120)
    out = loss_audit.audit_night(str(d), [], journal=lambda *a, **k: [], clock_events=lambda *a, **k: [])
    assert "ring_samples" in out, "the measure must reach the night object"
    assert out["ring_samples"]["runs"][0]["samples_per_device_second"] == 126.0
    assert out["ring_samples"]["nominal_fs"] == 125.000


def test_a_TWO_frame_run_reads_its_span_to_the_MILLISECOND_the_writer_STAMPED(tmp_path):
    """Every published decimal of this run is one the file carries, and each field states its own unit.

    `O2PpgGrid` stamps the 0x04 rows to the millisecond, so the span is read with the sub-second
    reader and `host_span_s`'s three decimals mean something. Two readable counters are the FEWEST
    that bound an advance, and the inclusive device-second count is one more than that advance —
    reading either as the other is a 50 % error at this length.
    """
    d = _oxy_night(tmp_path)
    f = d / "Wellue_O2Ring-S_S8AW2100_20260922220000_OXYFRAME.txt"
    with open(f, "w") as fh:
        fh.write(_OXY_HDR)
        fh.write("2026-09-22T22:00:00.000;10;25.5;0;97;58;1;80;0;0;500;1;0;0;0;2\n")
        fh.write("2026-09-22T22:00:01.234;16;25.5;0;97;58;1;80;0;0;500;1;0;0;0;2\n")
    r = loss_audit.sample_completeness(str(d))["runs"][0]
    assert r["first"] == "2026-09-22T22:00:00"
    assert r["last"] == "2026-09-22T22:00:01.234000", "the LAST frame's stamp, read to the millisecond"
    assert r["host_span_s"] == 1.234, "1.234 s of host time, not 1 s and not 1.2340"
    assert (r["device_advance_s"], r["device_seconds"]) == (6, 7), "two counters DO bound an advance"
    assert r["host_minus_device_s"] == -4.766
    assert r["delivered"] == 1000
    assert r["samples_per_device_second"] == 142.857, "1000 over 7, to the published three decimals"
    assert r["shortfall_at_nominal"] == round(125.0 * 7) - 1000 == -125
    assert (r["frames"], r["frames_without_counter"], r["frames_without_samples"]) == (2, 0, 0)


def test_a_frame_row_with_an_UNDECODABLE_BYTE_does_not_end_the_file(tmp_path):
    """One torn byte is one damaged cell, never the end of the night.

    The ring's frames arrive over BLE and land in a file the daemon appends to, so a half-written
    multi-byte sequence is a real event. Decoding with a replacement keeps the row's other cells
    readable; a strict decode raises and takes every later row with it.
    """
    d = _oxy_night(tmp_path)
    f = d / "Wellue_O2Ring-S_S8AW2100_20260922220000_OXYFRAME.txt"
    with open(f, "wb") as fh:
        fh.write(_OXY_HDR.encode())
        fh.write(b"2026-09-22T22:00:00.000;10;25.5;0;97;58;1;80;0;0;126;1;0;0;0;2\n")
        fh.write(b"2026-09-22T22:00:01.000;11;2\xff.5;0;97;58;1;80;0;0;126;1;0;0;0;2\n")
        fh.write(b"2026-09-22T22:00:02.000;12;25.5;0;97;58;1;80;0;0;126;1;0;0;0;2\n")
    rows = loss_audit.oxyframe_samples(str(f))
    assert [r[1] for r in rows] == [10, 11, 12], "the damaged cell is not the counter"
    assert [r[2] for r in rows] == [126, 126, 126]


def test_two_frames_at_the_SAME_second_sort_without_comparing_an_ABSENT_counter(tmp_path):
    """Two frame files can both carry a row for one second, and one of those rows can be unreadable.

    The sort key is the stamp alone for that reason: ordering whole rows asks Python to compare an
    absent counter with a number as a tie-break, which raises rather than ordering anything.
    """
    d = _oxy_night(tmp_path)
    with open(d / "Wellue_O2Ring-S_S8AW2100_20260922220000_OXYFRAME.txt", "w") as fh:
        fh.write(_OXY_HDR)
        fh.write("2026-09-22T22:00:00.000;;25.5;0;97;58;1;80;0;0;126;1;0;0;0;2\n")
    with open(d / "Wellue_O2Ring-S_S8AW2100_20260922220001_OXYFRAME.txt", "w") as fh:
        fh.write(_OXY_HDR)
        fh.write("2026-09-22T22:00:00.000;10;25.5;0;97;58;1;80;0;0;126;1;0;0;0;2\n")
    out = loss_audit.sample_completeness(str(d))
    assert out["files"] == 2 and len(out["runs"]) == 1, out["runs"]
    assert out["runs"][0]["frames"] == 2
    assert out["runs"][0]["frames_without_counter"] == 1


def test_a_FIRST_frame_with_no_counter_leaves_the_carried_value_ABSENT(tmp_path):
    """The carried counter starts as absent, and absent is not a value a later row can be below.

    The first row of a night is exactly where an unreadable cell is likely: the daemon opens the file
    and the ring's first frame is the one that races the header write. A sentinel there is compared
    against the next readable counter, and a comparison between a number and a sentinel raises.
    """
    d = _oxy_night(tmp_path)
    with open(d / "Wellue_O2Ring-S_S8AW2100_20260922220000_OXYFRAME.txt", "w") as fh:
        fh.write(_OXY_HDR)
        fh.write("2026-09-22T22:00:00.000;;25.5;0;97;58;1;80;0;0;126;1;0;0;0;2\n")
        fh.write("2026-09-22T22:00:01.000;10;25.5;0;97;58;1;80;0;0;126;1;0;0;0;2\n")
        fh.write("2026-09-22T22:00:02.000;11;25.5;0;97;58;1;80;0;0;126;1;0;0;0;2\n")
    out = loss_audit.sample_completeness(str(d))
    assert len(out["runs"]) == 1, out["runs"]
    r = out["runs"][0]
    assert (r["frames"], r["frames_without_counter"]) == (3, 1)
    assert (r["device_seconds"], r["device_advance_s"]) == (2, 1)


def test_a_REPEATED_counter_stays_in_ONE_run_because_only_a_BACKWARD_step_is_a_session(tmp_path):
    """Two frames stamped a second apart can carry the same `duration_s`, and that is not a restart.

    The counter is seconds of signal PRODUCED, so it stands still across a second the ring was
    silent through. Only a step BACKWARD says the ring closed one session and opened another.
    """
    d = _oxy_night(tmp_path)
    with open(d / "Wellue_O2Ring-S_S8AW2100_20260922220000_OXYFRAME.txt", "w") as fh:
        fh.write(_OXY_HDR)
        for sec, dur in ((0, 10), (1, 10), (2, 11)):
            fh.write(f"2026-09-22T22:00:0{sec}.000;{dur};25.5;0;97;58;1;80;0;0;126;1;0;0;0;2\n")
    out = loss_audit.sample_completeness(str(d))
    assert len(out["runs"]) == 1, "a counter standing still is a silent second, never a new session"
    assert out["runs"][0]["frames"] == 3
    assert (out["runs"][0]["device_seconds"], out["runs"][0]["device_advance_s"]) == (2, 1)


def test_the_carried_counter_follows_the_COUNTER_column_and_not_the_SAMPLE_column(tmp_path):
    """A frame whose sample cell is unreadable still carries a counter, and that counter is what bounds
    the next row.

    The two columns are absent independently: `ppg_n` is blank on a night captured with the PPG
    stream switched off, while `duration_s` keeps counting. Carrying the sample column's presence
    instead splits the run at the NEXT rise, which reads as a session the ring never opened.
    """
    d = _oxy_night(tmp_path)
    with open(d / "Wellue_O2Ring-S_S8AW2100_20260922220000_OXYFRAME.txt", "w") as fh:
        fh.write(_OXY_HDR)
        fh.write("2026-09-22T22:00:00.000;100;25.5;0;97;58;1;80;0;0;126;1;0;0;0;2\n")
        fh.write("2026-09-22T22:00:01.000;50;25.5;0;97;58;1;80;0;0;;1;0;0;0;2\n")
        fh.write("2026-09-22T22:00:02.000;60;25.5;0;97;58;1;80;0;0;126;1;0;0;0;2\n")
    out = loss_audit.sample_completeness(str(d))
    assert len(out["runs"]) == 2, out["runs"]
    assert [r["frames"] for r in out["runs"]] == [1, 2]
    assert out["runs"][1]["device_advance_s"] == 10, "50 to 60 inside the second run"
    assert out["runs"][1]["frames_without_samples"] == 1


def test_a_header_NAME_padded_on_EITHER_side_still_finds_its_column(tmp_path):
    """The columns are addressed by name, so the name has to match after the padding comes off BOTH
    ends.

    The daemon's own header is a fixed join with no padding, and the layout also reaches this reader
    as a hand-written fixture and as the trimmed older layout a 2026-06 night carries. A reader that
    trims one end finds the column on one kind of padding and silently reports an absent cell on the
    other — and the last name on the line always carries the newline.
    """
    d = _oxy_night(tmp_path)
    f = d / "Wellue_O2Ring-S_S8AW2100_20260922220000_OXYFRAME.txt"
    with open(f, "w") as fh:
        fh.write("Phone timestamp; duration_s ;ppg_n\n")
        fh.write("2026-09-22T22:00:00.000;10;126\n")
        fh.write("2026-09-22T22:00:01.000;11;126\n")
    rows = loss_audit.oxyframe_samples(str(f))
    assert [r[1] for r in rows] == [10, 11], "the padded counter name matched"
    assert [r[2] for r in rows] == [126, 126], "the LAST name matched with its newline off"


# ── residue 2026-09-23-loss-audit-cannot-attribute-a-night-with-no-file ───────────────────────────────
# `lost_min` is measured inside a recorded span, so a device with NO span contributed nothing and the
# night-loss verdict scored a night that recorded one device of three as PASS. §∅: absence is its own
# class, keyed on an EXPECTED device having no primary file — not inferred from missing rows.

_THREE = [
    {"name": "Polar H10 0284", "model": "H10"},
    {"name": "O2Ring ABC", "model": "O2Ring-S"},
    {"name": "Polar Verity 0C30", "model": "VeritySense"},
]


def test_a_night_with_an_expected_device_that_left_no_file_is_not_a_PASS(tmp_path):
    """THE PLANT is the 2026-09-18 shape: the H10 recorded, the ring and the Verity left no primary file.
    The audit must say, per device, that an EXPECTED device is absent; the verdict must name it and must
    not PASS. An OPTIONAL backup that left no file, and a model with no primary stream, are NOT expected
    and must not make a night UNKNOWN by construction (SOLID-NIGHT §3.2)."""
    d = _night(tmp_path, holes=())  # the H10 is clean: 0 lost minutes, worn
    devs = _THREE + [
        {"name": "Backup", "model": "O2Ring-S", "optional": True},
        {"name": "Muse", "model": "Athena"},
    ]
    a = loss_audit.audit_night(d, devs, journal=lambda *a: [])
    assert a["devices"]["O2Ring ABC"]["night_absent"] is True
    assert a["devices"]["Polar Verity 0C30"]["night_absent"] is True
    assert a["devices"]["Backup"]["night_absent"] is False  # optional: not expected
    assert "night_absent" not in a["devices"]["Muse"]  # no primary stream known: not a missing file
    assert "night_absent" not in a["devices"]["Polar H10 0284"]
    o = loss_audit.night_verdict(a, night_dir=d, commit="abc1234")
    verdict.validate(o)
    assert js_validate(o)["ok"]
    assert o["status"] == "UNKNOWN", o["status"]
    assert "night absent" in o["reason"] and "O2Ring ABC" in o["reason"] and "Polar Verity 0C30" in o["reason"]
    assert "Backup" not in o["reason"] and "Muse" not in o["reason"]
    assert o["result"]["night_absent"] == ["O2Ring ABC", "Polar Verity 0C30"]
    assert o["result"]["worn_but_not_recorded_fraction"] == 0.0  # the number is still published beside it
    assert o["population"] == {"checked": 1, "eligible": 5, "excluded": 4}


def test_a_FAIL_is_not_hidden_behind_a_night_absent_device(tmp_path):
    """A clear failure on a device that did record outranks the absence (SOLID-NIGHT §3.1 precedence) and
    still names the absent device in the object."""
    d = _night(tmp_path)  # a 2 min hole in 10 min: far over the 1 % bar
    planted = [(T0 + dt.timedelta(seconds=199), "daemon:not-worn drop")]
    a = loss_audit.audit_night(d, _THREE, journal=lambda *a: planted)
    o = loss_audit.night_verdict(a, night_dir=d, commit="abc1234")
    verdict.validate(o)
    assert o["status"] == "FAIL"
    assert o["result"]["night_absent"] == ["O2Ring ABC", "Polar Verity 0C30"]


def test_a_night_where_every_device_recorded_reports_no_night_absent_and_still_PASSES(tmp_path):
    d = _night(tmp_path, holes=())
    a = loss_audit.audit_night(d, DEV, journal=lambda *a: [])
    o = loss_audit.night_verdict(a, night_dir=d, commit="abc1234")
    assert o["status"] == "PASS" and o["reason"] is None
    assert o["result"]["night_absent"] == []


def test_an_absent_device_beside_a_night_with_no_worn_evidence_is_UNKNOWN_not_NOT_APPLICABLE(tmp_path):
    """`NOT_APPLICABLE` says the criterion does not bind because nobody wore anything. With an expected
    device missing that is not known, so the absence wins over the no-worn-evidence reading."""
    d = _night(tmp_path, hr=0)  # the H10's HR file carries no beat: not worn
    a = loss_audit.audit_night(d, _THREE, journal=lambda *a: [])
    o = loss_audit.night_verdict(a, night_dir=d, commit="abc1234")
    assert o["status"] == "UNKNOWN" and "night absent" in o["reason"]


def test_the_night_absent_UNKNOWN_carries_the_commit_and_yields_only_to_a_loss_OVER_the_bar(tmp_path):
    """Two mutants no test could see (local diff-scoped gate, 2026-10-13). (1) The UNKNOWN object is
    provenance too: its `producedBy.commit` is the commit passed in, never a default. (2) A loss EXACTLY at
    the bar is not a FAIL (the FAIL criterion is strictly over it), so with an expected device absent the
    night still reads UNKNOWN — only a loss strictly over the bar outranks the absence."""
    d = _night(tmp_path, holes=())
    a = loss_audit.audit_night(d, _THREE, journal=lambda *a: [])
    o = loss_audit.night_verdict(a, night_dir=d, commit="abc1234")
    assert o["status"] == "UNKNOWN"
    assert o["producedBy"]["commit"] == "abc1234", "the commit is provenance of the run, not a default"
    # a 5-row hole is a 6 s gap over the 5 s cadence cut, 6 / 599 s rounds to exactly the 1 % bar
    d2 = _night(tmp_path / "at-the-bar", holes=((200, 205),))
    a2 = loss_audit.audit_night(d2, _THREE, journal=lambda *a: [])
    o2 = loss_audit.night_verdict(a2, night_dir=d2, commit="abc1234")
    assert o2["result"]["worn_but_not_recorded_fraction"] == loss_audit.THRESHOLD, o2["result"]
    assert o2["status"] == "UNKNOWN", o2["status"]
    assert o2["producedBy"]["commit"] == "abc1234"


# ---------------------------------------------------------------------------------------------------
# THE BOX'S OWN JOB AS A SPAN — residue 2026-10-13-the-stall-that-tore-the-ring-is-invisible-to-the-attribution
#
# The measurement and its trap live over `loss_audit.JOB_SPANS`. In one line: on 2026-10-12 to 13 five of
# the ring's six gaps start 33 to 60 s inside a `solid-night ... re-judged` bracket, the `event loop
# stalled` warning in the same bracket sits 5 to 26 s before each gap, and both reaches that attribution
# has are 3 s forward and 15 s backward. So the bin is keyed on the JOB the box declares, never on the
# stall, and it reaches only a gap whose START falls inside the bracket.
# ---------------------------------------------------------------------------------------------------

_REJUDGE = "daemon:solid-night re-judge"


def _jrun(stdout, rc=0):
    class R:
        returncode = rc

    R.stdout = stdout
    return lambda *a, **k: R()


# ── AN EVENT-LOOP STALL names no device (residue 2026-10-13-the-stall-that-tore-the-ring-is-invisible-…) ──
_STALL_LINE = (
    "2026-10-19T03:46:14-04:00 vigil python[1]: 2026-10-19 03:46:14,000 WARNING event loop stalled 15682 ms — "
    "every live stream's host stamps waited behind whatever held it (stalls so far: 1, max 15682 ms)\n"
)


def _journal(stdout):
    class R:
        returncode = 0

    R.stdout = stdout
    return lambda *a, **k: R()


def test_the_TUPLE_PROJECTION_carries_the_job_span_so_it_cannot_disagree_with_the_detail():
    """🔴 Found by merging #3714, which landed a second answer to this same residue row. `attribute_gaps`
    and `attribute` took no `spans`, so each returned the attribution the detail function gave BEFORE job
    spans existed, under a docstring promising the two can never disagree.

    The shape is a 10-12 gap: a stall whose START precedes it (#3714 dates a stall at its start, so it is
    the BACKWARD candidate) inside a declared re-judge bracket. A job span outranks a backward line, so
    the two surfaces disagreed by one cause string."""
    start = dt.datetime(2026, 10, 13, 3, 22, 57)
    spans = [(start, start + dt.timedelta(seconds=52), _REJUDGE)]
    gap_at = start + dt.timedelta(seconds=33)
    gaps = [(gap_at, 40.0)]
    events = [(gap_at - dt.timedelta(seconds=12), loss_audit.LOOP_STALL)]

    (bare,) = loss_audit.attribute_gaps_detail(gaps, events)
    assert (bare["cause"], bare["cause_dir"]) == (loss_audit.LOOP_STALL, "before"), "the state on main"

    (detail,) = loss_audit.attribute_gaps_detail(gaps, events, spans=spans)
    assert (detail["cause"], detail["cause_dir"]) == (_REJUDGE, "in_job")
    assert loss_audit.attribute_gaps(gaps, events, spans=spans) == [(gap_at, 40.0, _REJUDGE)], (
        "the projection dropped the span and reported the stall"
    )
    assert loss_audit.attribute(gaps, events, spans=spans) == {_REJUDGE: 40.0 / 60.0}
    # the bound: no span given, and all three agree on the stall again
    assert loss_audit.attribute_gaps(gaps, events) == [(gap_at, 40.0, loss_audit.LOOP_STALL)]
    assert loss_audit.attribute(gaps, events) == {loss_audit.LOOP_STALL: 40.0 / 60.0}


def test_a_job_the_box_declares_is_read_as_a_SPAN_not_a_line():
    """Two lines bracket the job, and the span is what they bracket. The stall warning between them is a
    SAMPLE of the job's occupancy: it is read as no span of its own and ends nothing."""
    lines = "\n".join(
        [
            "2026-10-13T03:22:57-04:00 vigil python[1]: solid-night: 2026-10-11 — re-judged: the code moved",
            "2026-10-13T03:23:09-04:00 vigil python[1]: WARNING event loop stalled 1112 ms — host stamps waited",
            "2026-10-13T03:23:49-04:00 vigil python[1]: solid-night: 2026-10-11 PASS — 6 solid of 6 nights",
        ]
    )
    spans = loss_audit.read_job_spans(T0, T0 + dt.timedelta(hours=8), run=_jrun(lines))
    assert spans == [(dt.datetime(2026, 10, 13, 3, 22, 57), dt.datetime(2026, 10, 13, 3, 23, 49), _REJUDGE)], spans


def test_a_bracket_whose_END_never_arrives_is_DROPPED_not_widened():
    """Measured without the cap, one bracket read 87,982 s wide, because the next night's verdict line
    closed a start whose own verdict was never written. An open span would reach every later gap, so the
    cap drops it — and the verdict line that follows opens nothing."""
    start = dt.datetime(2026, 10, 13, 3, 22, 57)
    late = start + dt.timedelta(seconds=loss_audit.JOB_SPAN_CAP_S + 1)
    lines = "\n".join(
        [
            f"{start.isoformat()}-04:00 vigil python[1]: solid-night: 2026-10-11 — re-judged: the code moved",
            f"{late.isoformat()}-04:00 vigil python[1]: solid-night: 2026-10-11 PASS — 6 solid of 6 nights",
        ]
    )
    assert loss_audit.read_job_spans(T0, T0 + dt.timedelta(hours=8), run=_jrun(lines)) == []


def test_an_unreadable_journal_yields_None_job_spans_and_never_an_empty_list():
    """§∅: `[]` means read, and the window holds no such job — which LICENSES attributing a gap to the
    radio or to nobody. "could not be read" must leave the gap unattributed, so the two stay distinct."""

    def boom(*a, **k):
        raise OSError("no journalctl here")

    assert loss_audit.read_job_spans(T0, T0, run=boom) is None
    assert loss_audit.read_job_spans(T0, T0, run=_jrun("", rc=1)) is None
    assert loss_audit.read_job_spans(T0, T0, run=_jrun("nothing matched here\n")) == []
    # a verdict line with no start before it brackets nothing
    unpaired = "2026-10-13T03:23:49-04:00 vigil python[1]: solid-night: 2026-10-11 PASS — 6 solid of 6\n"
    assert loss_audit.read_job_spans(T0, T0, run=_jrun(unpaired)) == []


def test_a_gap_that_starts_inside_the_box_s_own_job_is_attributed_to_the_job():
    """The job is the cause the journal states and the old attribution could not reach: 38 s is past the
    3 s forward window, and the bracket's own first line is what names it."""
    t0 = T0 + dt.timedelta(seconds=38)
    spans = [(T0, T0 + dt.timedelta(seconds=52), _REJUDGE)]
    r = loss_audit.attribute_gaps_detail([(t0, 11.0)], [], spans)[0]
    assert r["cause"] == _REJUDGE and r["cause_dir"] == "in_job", r
    assert r["cause_at"] == T0, r  # the job's own first line, not the gap's start
    assert r["job_cause"] == _REJUDGE, r


def test_a_device_named_line_in_the_forward_window_BEATS_the_job_span():
    """A line naming the device is the stronger evidence and keeps the attribution. The containing job is
    still published, so learning the box was inside its own job costs nothing."""
    t0 = T0 + dt.timedelta(seconds=38)
    spans = [(T0, T0 + dt.timedelta(seconds=52), _REJUDGE)]
    ev = [(t0 + dt.timedelta(seconds=2), "daemon:pull paused live")]
    r = loss_audit.attribute_gaps_detail([(t0, 11.0)], ev, spans)[0]
    assert r["cause"] == "daemon:pull paused live" and r["cause_dir"] == "after", r
    assert r["job_cause"] == _REJUDGE, r


def test_the_job_span_BEATS_a_backward_line_and_a_gap_outside_every_bracket_keeps_its_own_cause():
    """The backward search is the audit's weaker evidence — an event that merely PRECEDES a gap may have
    nothing to do with it — while the box was inside its own job for the whole span. And a gap outside
    every bracket is untouched by this bin, which is the half that keeps it honest."""
    t0 = T0 + dt.timedelta(seconds=38)
    spans = [(T0, T0 + dt.timedelta(seconds=52), _REJUDGE)]
    ev = [(t0 - dt.timedelta(seconds=9), "link:dbus busy")]
    r = loss_audit.attribute_gaps_detail([(t0, 11.0)], ev, spans)[0]
    assert r["cause"] == _REJUDGE and r["cause_dir"] == "in_job", r
    assert r["backward_cause"] == "link:dbus busy", r  # kept, and not the attribution
    far = T0 + dt.timedelta(seconds=900)
    r2 = loss_audit.attribute_gaps_detail([(far, 11.0)], [(far - dt.timedelta(seconds=9), "link:dbus busy")], spans)[0]
    assert r2["cause"] == "link:dbus busy" and r2["job_cause"] is None, r2
    # and with no spans at all the per-gap record still carries the key
    r3 = loss_audit.attribute_gaps_detail([(t0, 11.0)], ev)[0]
    assert r3["cause"] == "link:dbus busy" and r3["job_cause"] is None, r3
    r4 = loss_audit.attribute_gaps_detail([(t0, 11.0)], None)[0]
    assert r4["cause"] == "unattributed (no journal)" and r4["job_cause"] is None, r4


def test_PLANT_the_ring_gap_the_stall_tore_reads_the_JOB_and_not_nobody(tmp_path):
    """The night of 2026-10-12 in one gap. The ring produced nothing across the stall (`witness="frozen"`,
    so the seconds are real loss), the stall line names no device, and before this bin the gap read
    `unattributed` with `daemon_caused_min: 0` — the figure that would name the program reading zero while
    the program was inside its own job. The geometry is the measured one: the bracket opens 38 s before
    the gap and closes 14 s after it."""
    d = _ring_stall_night(tmp_path, witness="frozen")
    gap_at = dt.datetime(2026, 9, 22, 22, 39, 24) + dt.timedelta(seconds=99)  # the last row before the stall
    span = (gap_at - dt.timedelta(seconds=38), gap_at + dt.timedelta(seconds=14), _REJUDGE)
    blind = loss_audit.audit_night(d, RING_DEV, journal=lambda *a: [], job_spans=lambda *a: [])["devices"]["Ring"]
    assert [g["at"] for g in blind["gaps"]] == [gap_at.isoformat()], blind["gaps"]
    assert blind["gaps"][0]["cause"] == "unattributed" and blind["daemon_caused_min"] == 0, blind
    seeing = loss_audit.audit_night(d, RING_DEV, journal=lambda *a: [], job_spans=lambda *a: [span])["devices"]["Ring"]
    assert seeing["gaps"][0]["cause"] == _REJUDGE, seeing["gaps"]
    assert seeing["daemon_caused_min"] > 0, seeing["daemon_caused_min"]
    assert seeing["lost_min"] == blind["lost_min"], "attribution moves no seconds, only their name"


def test_the_audit_writes_the_job_spans_beside_the_night(tmp_path):
    """Written beside the night for the reason `clock_events` is: the verdict side has no journal and
    journald rotates, so after the audit ran "was the box inside its own job at 03:23?" has to be
    answerable from the night's own files. `None` (unread) stays distinct from `[]` (read, no job ran)."""
    d = tmp_path / "2026-09-20"
    d.mkdir()
    span = (T0, T0 + dt.timedelta(seconds=52), _REJUDGE)
    out = loss_audit.audit_night(
        str(d),
        [{"name": "Polar H10 02849638", "address": "AA:BB:CC:DD:E0:1A", "model": "H10"}],
        journal=lambda *a, **k: [],
        clock_events=lambda since, until: [],
        job_spans=lambda since, until: [span],
    )
    assert out["job_spans"] == [
        {
            "at": T0.isoformat(timespec="seconds"),
            "until": (T0 + dt.timedelta(seconds=52)).isoformat(timespec="seconds"),
            "cause": _REJUDGE,
        }
    ], out["job_spans"]
    unread = loss_audit.audit_night(
        str(d),
        [{"name": "Polar H10 02849638", "model": "H10"}],
        journal=lambda *a, **k: [],
        clock_events=lambda since, until: [],
        job_spans=lambda since, until: None,
    )
    assert unread["job_spans"] is None, unread["job_spans"]


# ── THE EDGES OF THE FOUR WINDOWS THIS BIN ADDS (mutation gate on #3750: ten survivors, no test observed
# them). Every one is a closed interval, and a flip to the open form loses exactly the sample ON the edge —
# which is the sample the journal is most likely to carry, because journald stamps to the second and the
# bracket's own two lines are the stamps being compared. ──
def test_the_forward_window_INCLUDES_the_event_on_its_own_edge():
    """3 s is the whole forward reach, so an event at t0+3.000 s is the last one the audit may NAME. Under
    the open form it names nobody: there is no backward event and no span, so the gap reads
    `unattributed` while the journal holds the line that explains it."""
    edge = [(T0 + dt.timedelta(seconds=loss_audit.ATTRIB_FORWARD_S), "daemon:pull paused live")]
    r = loss_audit.attribute_gaps_detail([(T0, 11.0)], edge)[0]
    assert (r["cause"], r["cause_dir"]) == ("daemon:pull paused live", "after"), r


def test_the_in_gap_record_INCLUDES_an_event_on_the_gap_s_LAST_second():
    """`in_gap_cause` is never the attribution — it is what the journal held further into the outage, and
    an event at t0+g is still inside the gap it describes. The attribution stays `unattributed`, which is
    the half that keeps the record from becoming a cause."""
    deep = [(T0 + dt.timedelta(seconds=11.0), "link:dbus busy")]
    r = loss_audit.attribute_gaps_detail([(T0, 11.0)], deep)[0]
    assert r["in_gap_cause"] == "link:dbus busy", r
    assert (r["cause"], r["cause_dir"]) == ("unattributed", None), r


def test_a_job_span_is_CLOSED_at_both_ends():
    """A gap that starts in the second the bracket opens, or in the second it closes, was inside the job.
    Either edge excluded hands the gap that the job's own first line explains to nobody — and the opening
    line is exactly where a job that tears a stream does its tearing."""
    opens_at_the_gap = [(T0, T0 + dt.timedelta(seconds=52), _REJUDGE)]
    r = loss_audit.attribute_gaps_detail([(T0, 11.0)], [], opens_at_the_gap)[0]
    assert (r["cause"], r["cause_dir"], r["job_cause"]) == (_REJUDGE, "in_job", _REJUDGE), r
    closes_at_the_gap = [(T0 - dt.timedelta(seconds=52), T0, _REJUDGE)]
    r2 = loss_audit.attribute_gaps_detail([(T0, 11.0)], [], closes_at_the_gap)[0]
    assert (r2["cause"], r2["cause_dir"], r2["job_cause"]) == (_REJUDGE, "in_job", _REJUDGE), r2


def test_a_bracket_EXACTLY_as_wide_as_the_cap_is_KEPT():
    """The complement of the dropped 87,982 s bracket above: the cap is the widest span the measurement
    bounds, so 300 s is a job that ran and closed, not a start whose end never came. Under `>=` the start
    is forgotten one line before its own verdict arrives, and the verdict then brackets nothing."""
    start = dt.datetime(2026, 10, 13, 3, 22, 57)
    end = start + dt.timedelta(seconds=loss_audit.JOB_SPAN_CAP_S)
    lines = "\n".join(
        [
            f"{start.isoformat()}-04:00 vigil python[1]: solid-night: 2026-10-11 — re-judged: the code moved",
            f"{end.isoformat()}-04:00 vigil python[1]: solid-night: 2026-10-11 PASS — 6 solid of 6 nights",
        ]
    )
    spans = loss_audit.read_job_spans(T0, T0 + dt.timedelta(hours=8), run=_jrun(lines))
    assert spans == [(start, end, _REJUDGE)], spans


def test_a_line_with_no_stamp_is_SKIPPED_and_does_not_end_the_read():
    """journalctl opens with `-- Journal begins at … --`, and a rotated read carries more such lines
    mid-stream. A stampless line is one line to skip: stopping at it would read the whole night as "no
    job ran" — a `[]` that §∅ licenses attributing elsewhere — whenever the first line is not a log line."""
    start = dt.datetime(2026, 10, 13, 3, 22, 57)
    end = start + dt.timedelta(seconds=52)
    lines = "\n".join(
        [
            "-- Journal begins at Mon 2026-09-01 00:00:00 EDT, ends at Tue 2026-10-13 03:30:00 EDT. --",
            f"{start.isoformat()}-04:00 vigil python[1]: solid-night: 2026-10-11 — re-judged: the code moved",
            f"{end.isoformat()}-04:00 vigil python[1]: solid-night: 2026-10-11 PASS — 6 solid of 6 nights",
        ]
    )
    spans = loss_audit.read_job_spans(T0, T0 + dt.timedelta(hours=8), run=_jrun(lines))
    assert spans == [(start, end, _REJUDGE)], spans


def test_the_journal_read_is_time_BOUNDED_and_the_bound_is_the_asserted_number():
    """The audit runs on the capture box between captures, so journalctl against a large or rotating
    journal must not be able to hold it open. `timeout=None` and no `timeout` at all are both unbounded,
    and no assertion weaker than the number separates 120 s from forever."""
    seen = []

    def rec(argv, **kw):
        seen.append(kw)

        class R:
            returncode = 0
            stdout = ""

        return R()

    assert loss_audit.read_job_spans(T0, T0 + dt.timedelta(hours=8), run=rec) == []
    assert len(seen) == 1 and seen[0].get("timeout") == 120, seen


def test_write_night_FORWARDS_the_job_span_reader_it_was_GIVEN(tmp_path):
    """The injected reader is how a caller with no journal of its own audits a night — a replay, a test, a
    night pulled back off the NAS. Dropping the keyword does not fail: `audit_night`'s default reads THIS
    machine's journal, so the night would be audited against what some other machine was doing. The
    recorder is what makes that fall-through visible, since a silent default returns a plausible `[]`."""
    d = _night(tmp_path)
    span = (T0 + dt.timedelta(seconds=180), T0 + dt.timedelta(seconds=260), _REJUDGE)
    calls = []

    def spans(since, until):
        calls.append((since, until))
        return [span]

    loss_audit.write_night(d, DEV, journal=lambda *a: [], clock_events=lambda *a: [], job_spans=spans)
    assert len(calls) == 1, calls
    audit = json.load(open(os.path.join(d, "LOSS-AUDIT.json")))
    assert audit["job_spans"] == [
        {
            "at": span[0].isoformat(timespec="seconds"),
            "until": span[1].isoformat(timespec="seconds"),
            "cause": _REJUDGE,
        }
    ], audit["job_spans"]


def test_a_loop_stall_line_names_no_device_and_is_still_a_cause_dated_at_the_stall_START():
    ev = loss_audit.read_journal("Test Ring TR-01", T0, T0 + dt.timedelta(days=2), run=_journal(_STALL_LINE))
    # logged when the loop woke (03:46:14); 15682 ms earlier is when the cause began
    assert ev == [(dt.datetime(2026, 10, 19, 3, 45, 58, 318000), loss_audit.LOOP_STALL)]
    assert loss_audit.LOOP_STALL == "daemon:event-loop stall"


def test_a_loop_stall_line_does_not_end_the_read_so_a_later_line_still_counts():
    # a stall line moves on to the NEXT line; it never stops the scan (survivor `continue` -> `break`)
    later = _STALL_LINE.replace("03:46:14", "04:10:00").replace("15682 ms", "2000 ms")
    ev = loss_audit.read_journal("Test Ring TR-01", T0, T0 + dt.timedelta(days=2), run=_journal(_STALL_LINE + later))
    assert ev == [
        (dt.datetime(2026, 10, 19, 3, 45, 58, 318000), loss_audit.LOOP_STALL),
        (dt.datetime(2026, 10, 19, 4, 9, 58), loss_audit.LOOP_STALL),
    ]


def test_a_stall_line_without_a_length_is_dropped_not_dated_at_its_log_time():
    line = _STALL_LINE.replace("stalled 15682 ms", "stalled ? ms")
    assert loss_audit.read_journal("Test Ring TR-01", T0, T0, run=_journal(line)) == []


def test_the_ring_gap_a_stall_opened_is_the_daemons_and_not_unattributed():
    # vigil 10-18: a 17 s ring gap from 03:45:57, the stall began 1.3 s later
    ev = loss_audit.read_journal("Test Ring TR-01", T0, T0, run=_journal(_STALL_LINE))
    (row,) = loss_audit.attribute_gaps_detail([(dt.datetime(2026, 10, 19, 3, 45, 57), 17.0)], ev)
    assert (row["cause"], row["cause_dir"]) == ("daemon:event-loop stall", "after")
    # a stall that ended before the gap is the backward candidate, as any other cause (vigil 10-12, 01:50)
    early = _STALL_LINE.replace("03:46:14", "01:50:22").replace("15682", "4630")
    ev = loss_audit.read_journal("Test Ring TR-01", T0, T0, run=_journal(early))
    (row,) = loss_audit.attribute_gaps_detail([(dt.datetime(2026, 10, 19, 1, 50, 28), 12.0)], ev)
    assert (row["cause"], row["cause_dir"]) == ("daemon:event-loop stall", "before")
    # and it counts as the daemon's minutes, which read 0 while the stall was invisible
    assert loss_audit.by_cause_of(loss_audit.attribute_gaps([(dt.datetime(2026, 10, 19, 1, 50, 28), 12.0)], ev)) == {
        "daemon:event-loop stall": 0.2
    }


def test_the_stall_bins_own_coverage_reaches_both_artifacts_and_counts_no_suppression(tmp_path):
    """The row's defect: `daemon:event-loop stall` events are a SAMPLE, and the caveat lived only in a
    source comment. Both artifacts the morning is read from now state what the bin covers."""
    d = _night(tmp_path)
    a = loss_audit.audit_night(
        d, DEV, journal=lambda *_a, **_k: [], clock_events=lambda *_a, **_k: [], journal_shape_of=lambda *_a: None
    )
    s = a["stall_sample"]
    assert set(s) == {
        "cause",
        "logged_at_or_over_ms",
        "counted_at_or_over_ms",
        "at_most_one_line_per_period_s",
        "suppressed",
        "suppressed_reason",
    }, s
    assert s["cause"] == loss_audit.LOOP_STALL, "it names the bin it describes, not a borrowed one"
    # §∅: the suppression is NOT measured, so it is null WITH a named reason — never a derived count
    assert s["suppressed"] is None and s["suppressed_reason"], s
    v = loss_audit.night_verdict(a, night_dir=d, commit="deadbeef")
    js_validate(v)
    assert v["result"]["stall_sample"] == s, v["result"]
    # and it moves no status: the criterion is pre-stated and single
    assert v["criterion"]["name"] == "worn_but_not_recorded_fraction", v["criterion"]


def test_who_held_the_loop_reaches_BOTH_artifacts_from_the_reader_the_night_ran(tmp_path):
    """The attribution is READ once per night and written to the night's own file and to the verdict's
    `result`. A wiring that dropped either would publish `daemon:event-loop stall` with no holder, which
    is the defect the reader was built for."""
    d = _night(tmp_path)
    planted = {
        "callback_watch": {"armed": True, "events": {"task:qc": {"n": 1, "worst_ms": 900.0}}, "reason": None},
        "stall_sampler": {"armed": False, "rows": None, "reason": "planted"},
    }
    a = loss_audit.audit_night(
        d,
        DEV,
        journal=lambda *_a, **_k: [],
        clock_events=lambda *_a, **_k: [],
        journal_shape_of=lambda *_a: None,
        stall_attr=lambda _since, _until, _night_dir: planted,
    )
    assert a["stall_attribution"] == planted, a["stall_attribution"]
    v = loss_audit.night_verdict(a, night_dir=d, commit="deadbeef")
    js_validate(v)
    assert v["result"]["stall_attribution"] == planted, v["result"]


def test_the_published_stall_thresholds_are_the_daemons_OWN_and_a_drift_reds_this_test():
    """Two modules now state the same three numbers, so the pair is a drift surface. `capture` is the
    producer; this module only republishes. A change on either side must fail here, not in a morning."""
    import capture

    assert loss_audit.LOOP_STALL_COUNTED_MS == capture._LOOP_LAG_STALL_MS
    assert loss_audit.LOOP_STALL_LOGGED_MS == capture._LOOP_LAG_WARN_MS
    assert loss_audit.LOOP_STALL_WARN_EVERY_S == capture._LOOP_LAG_WARN_EVERY_S
    s = loss_audit.stall_sample()
    assert s["counted_at_or_over_ms"] == capture._LOOP_LAG_STALL_MS
    assert s["logged_at_or_over_ms"] == capture._LOOP_LAG_WARN_MS
    assert s["at_most_one_line_per_period_s"] == capture._LOOP_LAG_WARN_EVERY_S
    # the two thresholds differ, which is the whole reason the count cannot be subtracted
    assert s["counted_at_or_over_ms"] < s["logged_at_or_over_ms"], s


def test_the_reason_is_BUILT_from_the_numbers_so_the_prose_cannot_drift_from_them():
    """A reason typed by hand goes stale the day a threshold moves, and then the artifact lies in prose
    while its own numbers are right."""
    r = loss_audit.LOOP_STALL_SUPPRESSED_REASON
    assert "100 ms" in r and "1000 ms" in r and "300 s" in r, r
    assert "two populations" in r, r
    # and it names WHERE the record is, so a reader is pointed at the live counter rather than stopped
    assert "loop status block" in r, r


# --- the charger witness (2026-11-03 04:22: finger straight onto the charger, no tail, no relink) -------------
LINK_HDR = "Phone timestamp;device;connected;rssi_dbm;battery_pct;frames_dropped;frames_duplicated;link_epoch;address\n"


def _link(d, rows, name="Tepna_20260922223900_LINK.csv", hdr=LINK_HDR, device="Wellue O2Ring-S"):
    """A LINK sidecar with one ring row per `(seconds after R0, battery)`; battery None writes an empty field."""
    with open(d / name, "w") as fh:
        fh.write("# adapter=00:00:00:00:00:02 hci=hci0\n# a second provenance line\n" + hdr)
        for s, b in rows:
            t = (R0 + dt.timedelta(seconds=s)).isoformat(timespec="milliseconds")
            fh.write(f"{t};{device};1;-60;{'' if b is None else b};0;0;1;00:00:00:00:00:01\n")


def _docked(tmp_path, rows, **kw):
    d = _ring_dir(tmp_path)
    _ring(d, R0, worn_s=120, off_s=0, spo2_s=120)  # no off-finger tail: SpO2's last row at +119 s
    _link(d, rows, **kw)
    return loss_audit.wear_ends(str(d), "O2Ring-S")


def test_a_ring_that_went_onto_its_charger_is_a_doff_by_the_charger_witness(tmp_path):
    w = _docked(tmp_path, [(10, 52), (60, 53), (137, 55), (300, 66), (420, 70)])
    (e,) = w["ends"]
    assert e["tail_off"] is False and e["ppg2w_contradicted"] is False
    assert e["reason"] == "doff" and e["doff_witness"] == "charger"
    assert e["dock_witness"] == {"base_pct": 53, "rise_pct": 17, "first_rise_s": 181, "docked": True}
    # the worn end stays the SpO2 file's last row: the charger gives no doff second of its own
    assert e["worn_end_at"] == (R0 + dt.timedelta(seconds=119)).isoformat()
    assert w["worn_end"]["reason"] == "doff" and "link_unreadable" not in w


def test_a_worn_size_battery_rise_is_no_dock_and_the_bound_is_inclusive(tmp_path):
    e = _docked(tmp_path, [(60, 53), (300, 58)])["ends"][0]
    assert e["reason"] == "quiet-end-unclassified" and e["doff_witness"] is None
    assert e["dock_witness"] == {"base_pct": 53, "rise_pct": 5, "first_rise_s": None, "docked": False}
    f = loss_audit.ring_dock_witness
    end = R0 + dt.timedelta(seconds=119)
    at = lambda s, b: (end + dt.timedelta(seconds=s), b)  # noqa: E731
    assert f([at(0, 50), at(600, 56)], end)["docked"] is True  # +6 at exactly the window edge
    assert f([at(0, 50), at(601, 99)], end) is None  # past the window: nothing after the end
    assert f([at(-600, 50), at(30, 56)], end)["docked"] is True  # the baseline at exactly the look-back edge
    assert f([at(-601, 50), at(30, 99)], end) is None  # no baseline: absent, never "not docked"
    assert f([at(-300, 40), at(-10, 50), at(30, 56)], end)["base_pct"] == 50  # the LAST row before the end
    assert f([], end) is None
    assert f([at(-10, 50), at(30, 56), at(200, 70)], end)["first_rise_s"] == 30  # the first step that reaches +6


def test_a_ppg2w_doff_keeps_its_own_witness_and_doff_second_when_the_ring_also_docked(tmp_path):
    d = _ring_dir(tmp_path)
    _ring(d, R0, worn_s=120, off_s=40, spo2_s=119)
    _link(d, [(60, 53), (300, 70)])
    (e,) = loss_audit.wear_ends(str(d), "O2Ring-S")["ends"]
    assert e["reason"] == "doff" and e["doff_witness"] == "ppg2w-tail" and e["dock_witness"]["docked"] is True
    assert e["worn_end_at"] == (R0 + dt.timedelta(seconds=118)).isoformat()


def test_the_charger_witness_reads_only_ring_rows_with_a_battery_value_and_skips_bad_rows(tmp_path):
    d = _ring_dir(tmp_path)
    _ring(d, R0, worn_s=120, off_s=0, spo2_s=120)
    _link(d, [(60, 53), (200, None)])  # an absent battery value is skipped, never read as 0
    _link(d, [(300, 99)], name="Tepna_20260922223901_LINK.csv", device="Polar H10 TEST0001")
    _link(d, [(300, 99)], name="Tepna_20260922223902_LINK.csv", hdr="Phone timestamp;device;connected\n")
    with open(d / "Tepna_20260922223903_LINK.csv", "w") as fh:
        fh.write(LINK_HDR + "2026-09-22T22:44:00;Wellue O2Ring-S\n" + "not-a-stamp;Wellue O2Ring-S;1;-60;90\n")
        fh.write("2026-09-22T22:46:00.000;Wellue O2Ring-S;1;-60;70;0;0;1;00:00:00:00:00:01\n")  # read past the bad rows
    (e,) = loss_audit.wear_ends(str(d), "O2Ring-S")["ends"]
    assert e["dock_witness"] == {"base_pct": 53, "rise_pct": 17, "first_rise_s": 277, "docked": True}


def test_an_unreadable_link_sidecar_is_named_and_the_other_ends_are_still_judged(tmp_path):
    d = _ring_dir(tmp_path)
    _ring(d, R0, worn_s=120, off_s=0, spo2_s=120)
    _link(d, [(60, 53), (300, 70)])
    (d / "Tepna_20260922223959_LINK.csv").mkdir()  # a sidecar that cannot be opened as a file
    w = loss_audit.wear_ends(str(d), "O2Ring-S")
    assert w["ends"][0]["doff_witness"] == "charger"
    (bad,) = w["link_unreadable"]
    assert bad.startswith("Tepna_20260922223959_LINK.csv: IsADirectoryError")


def _at(s):
    return (R0 + dt.timedelta(seconds=s)).isoformat(timespec="milliseconds")


def test_the_charger_witness_reads_a_link_file_opened_before_the_band_and_columns_in_any_order(tmp_path):
    d = _ring_dir(tmp_path)
    _ring(d, R0, worn_s=120, off_s=0, spo2_s=120)
    # the LINK sidecar opened at noon: its session starts outside the night band, and its rows still cover the end
    _link(d, [(60, 53)], name="Tepna_20260922120000_LINK.csv")
    # the stamp is the LAST column, so a reader that keeps the line end in the name or the value loses the row
    with open(d / "Tepna_20260922223900_LINK.csv", "wb") as fh:
        fh.write(b"# adapter note \xff not UTF-8\n")  # a stray byte is replaced, never a crash
        fh.write(f"device;battery_pct;Phone timestamp\nWellue O2Ring-S;70;{_at(300)}\n".encode())
    (e,) = loss_audit.wear_ends(str(d), "O2Ring-S")["ends"]
    assert e["dock_witness"] == {"base_pct": 53, "rise_pct": 17, "first_rise_s": 181, "docked": True}


def test_the_charger_witness_skips_short_rows_and_headers_without_its_three_columns(tmp_path):
    d = _ring_dir(tmp_path)
    _ring(d, R0, worn_s=120, off_s=0, spo2_s=120)
    _link(d, [(60, 53)])
    files = {
        "01": f"Phone timestamp;connected;battery_pct\n{_at(300)};1;99\n",  # no device column
        "02": "device;connected;battery_pct\nWellue O2Ring-S;1;99\n",  # no stamp column
        "03": f"Phone timestamp;device;battery_pct \n{_at(300)};Wellue O2Ring-S;99\n",  # the name is not battery_pct
        "04": LINK_HDR + f"{_at(300)};Wellue O2Ring-S;1;-60\n",  # one field short of the battery column
        "05": "battery_pct;device;Phone timestamp\n99;Wellue O2Ring-S\n",  # short of the stamp column
        "06": f"Phone timestamp;battery_pct;device\n{_at(300)};99\n",  # short of the device column
        "07": f"device;battery_pct;Phone timestamp\nWellue O2Ring-S;99;{_at(300)} \n",  # a stamp with a tail
    }
    for k, body in files.items():
        (d / f"Tepna_202609222239{k}_LINK.csv").write_text(body)
    (e,) = loss_audit.wear_ends(str(d), "O2Ring-S")["ends"]
    assert e["dock_witness"] is None and e["doff_witness"] is None


def test_a_model_other_than_the_ring_never_reads_the_link_sidecars(tmp_path):
    d, _ = _h10_night(tmp_path, 300)
    (d / "Tepna_20260923230000_LINK.csv").mkdir()  # unreadable, but no H10 rule reads it
    w = loss_audit.wear_ends(str(d), "H10")
    assert w["ends"][0]["reason"] == "doff" and "link_unreadable" not in w


def test_a_contradicted_tail_stays_published_when_the_charger_calls_the_doff(tmp_path):
    d = _ring_dir(tmp_path)
    _ring(d, R0, worn_s=100, off_s=202, spo2_s=302)  # the tail the SpO2 stream contradicts (2026-09-11 shape)
    _link(d, [(60, 53), (400, 70)])
    (e,) = loss_audit.wear_ends(str(d), "O2Ring-S")["ends"]
    assert e["ppg2w_contradicted"] is True and e["reason"] == "doff" and e["doff_witness"] == "charger"


def _ppi(path, hrs, t0=W0):
    """A Verity-shaped PPI file: one row per second carrying the given `hr [bpm]` values ("" = blank)."""
    with open(path, "w", encoding="utf-8") as fh:
        fh.write("Phone Data RX timestamp;PP-interval [ms];error estimate [ms];blocker;contact;contact;hr [bpm]\n")
        for k, hr in enumerate(hrs):
            fh.write(f"{(t0 + dt.timedelta(seconds=k)).isoformat(timespec='milliseconds')};900;30;0;1;1;{hr}\n")


def test_AN_UNWORN_VERITY_FILE_AFTER_A_DOFF_DOES_NOT_SET_THE_WORN_END(tmp_path):
    """Residue `2026-11-05-an-unworn-verity-file-sets-the-worn-end`. A witnessed doff, then a relink 20 s
    later and a file streamed off the body: its PPI reports hr 0 on every row, so its quiet end is not the
    worn end and the night keeps the doff."""
    d = tmp_path / "captures" / "2026-09-23"
    d.mkdir(parents=True)
    worn = d / "Polar_VeritySense_0C30_20260923230000_PPG.txt"
    _ppg(str(worn), 370, 20, lambda t: 37.0 if t < 360 else 111.0)  # ends with the removal signature
    _ppi(str(d / "Polar_VeritySense_0C30_20260923230000_PPI.txt"), [60] * 300)
    t1 = W0 + dt.timedelta(seconds=390)
    off = d / "Polar_VeritySense_0C30_20260923230630_PPG.txt"
    _ppg(str(off), 400, 20, lambda t: 37.0, t0=t1)  # flat to its end: no removal signature, a quiet end
    off_ppi = d / "Polar_VeritySense_0C30_20260923230630_PPI.txt"
    _ppi(str(off_ppi), [0] * 30, t0=t1)
    w = loss_audit.wear_ends(str(d), "VeritySense")
    first, second = w["ends"]
    assert first["reason"] == "doff" and first["usable"] is True
    assert second == {
        "file": off.name,
        "usable": False,
        "reason": "not worn: the device reports a pulse on 0 of its 30 PPI rows, under 1 in 20",
        "ppi_rows": 30,
        "ppi_pulse_rows": 0,
    }
    assert w["worn_end"] == {"at": first["worn_end_at"], "reason": "doff", "file": worn.name}
    # THE BOUND IS 1 ROW IN 20: 2 pulse rows of 40 (5 %) keep the file, 1 of 40 does not
    _ppi(str(off_ppi), [0] * 38 + [58, 61], t0=t1)
    assert loss_audit.wear_ends(str(d), "VeritySense")["worn_end"]["file"] == off.name
    _ppi(str(off_ppi), [0] * 39 + [58], t0=t1)
    assert loss_audit.wear_ends(str(d), "VeritySense")["worn_end"]["file"] == worn.name
    # under the floor, blank hrs and torn rows are no witness: the end is judged as before
    _ppi(str(off_ppi), [0] * 29 + ["", "x"], t0=t1)
    assert loss_audit.verity_ppi_pulse(str(off_ppi)) == (29, 0)
    assert loss_audit.wear_ends(str(d), "VeritySense")["worn_end"]["reason"] == "quiet-end-unclassified"
    with open(off_ppi, "a", encoding="utf-8") as fh:
        fh.write("2026-09-23T23:07:00.000;900\n")  # a row too short to hold an hr
    assert loss_audit.verity_ppi_pulse(str(off_ppi)) == (29, 0)
    # a header-only file and one without the hr column say nothing; an absent one neither
    off_ppi.write_text(
        "Phone Data RX timestamp;PP-interval [ms];error estimate [ms];blocker;contact;contact;hr [bpm]\n"
    )
    assert loss_audit.verity_ppi_pulse(str(off_ppi)) == (0, 0)
    off_ppi.write_text("Phone Data RX timestamp;PP-interval [ms]\n2026-09-23T23:06:30.000;900\n")
    assert loss_audit.verity_ppi_pulse(str(off_ppi)) is None
    off_ppi.unlink()
    assert loss_audit.verity_ppi_pulse(str(off_ppi)) is None
    assert loss_audit.wear_ends(str(d), "VeritySense")["worn_end"]["file"] == off.name


def test_A_FEW_STRAY_PULSE_ROWS_DO_NOT_KEEP_AN_UNWORN_VERITY_FILE(tmp_path):
    """Residue `2026-11-06-a-few-stray-pulse-rows-keep-an-unworn-verity-file`. MEASURED on the capture box
    2026-11-06: an off-body Verity file reported a pulse on 15 of 2782 PPI rows (0.54 %). The first rule
    took the 0, so the file stayed usable and set a false worn end. Its shape here: 2 of 400 rows."""
    d = tmp_path / "captures" / "2026-09-23"
    d.mkdir(parents=True)
    worn = d / "Polar_VeritySense_0C30_20260923230000_PPG.txt"
    _ppg(str(worn), 370, 20, lambda t: 37.0 if t < 360 else 111.0)  # ends with the removal signature
    _ppi(str(d / "Polar_VeritySense_0C30_20260923230000_PPI.txt"), [60] * 300)
    t1 = W0 + dt.timedelta(seconds=390)
    off = d / "Polar_VeritySense_0C30_20260923230630_PPG.txt"
    _ppg(str(off), 400, 20, lambda t: 37.0, t0=t1)
    _ppi(str(d / "Polar_VeritySense_0C30_20260923230630_PPI.txt"), [0] * 200 + [64] + [0] * 198 + [70], t0=t1)
    w = loss_audit.wear_ends(str(d), "VeritySense")
    second = w["ends"][1]
    assert second["usable"] is False and second["ppi_rows"] == 400 and second["ppi_pulse_rows"] == 2
    assert second["reason"] == "not worn: the device reports a pulse on 2 of its 400 PPI rows, under 1 in 20"
    assert w["worn_end"] == {"at": w["ends"][0]["worn_end_at"], "reason": "doff", "file": worn.name}


def test_A_LINK_LOSS_FOLLOWED_BY_AN_UNWORN_RELINK_IS_A_DOFF(tmp_path):
    """OWNER RULING 2026-11-06. MEASURED on the capture box: night 2026-11-05's Verity link dropped at
    04:22:55, and the file of the relink 55 s later reported a pulse on 0 of its 3156 PPI rows. The end read
    `link-loss` and the solid verdict went UNKNOWN. Its shape here: a flat file, then an unworn relink."""
    d = tmp_path / "captures" / "2026-09-23"
    d.mkdir(parents=True)
    worn = d / "Polar_VeritySense_0C30_20260923230000_PPG.txt"
    _ppg(str(worn), 370, 20, lambda t: 37.0)  # flat to its end: no removal signature
    _ppi(str(d / "Polar_VeritySense_0C30_20260923230000_PPI.txt"), [60] * 300)
    t1 = W0 + dt.timedelta(seconds=390)
    off = d / "Polar_VeritySense_0C30_20260923230630_PPG.txt"
    _ppg(str(off), 400, 20, lambda t: 37.0, t0=t1)
    off_ppi = d / "Polar_VeritySense_0C30_20260923230630_PPI.txt"
    _ppi(str(off_ppi), [0] * 400, t0=t1)
    w = loss_audit.wear_ends(str(d), "VeritySense")
    first = w["ends"][0]
    assert first["reason"] == "doff" and first["doff_witness"] == f"relink-not-worn: {off.name}", first
    assert w["worn_end"] == {"at": first["worn_end_at"], "reason": "doff", "file": worn.name}
    # a WORN relink keeps the link loss: the device came back on the body
    _ppi(str(off_ppi), [60] * 400, t0=t1)
    w = loss_audit.wear_ends(str(d), "VeritySense")
    assert [e["reason"] for e in w["ends"]] == ["link-loss", "quiet-end-unclassified"], w["ends"]
    assert "doff_witness" not in w["ends"][0]


# ── ONE WEAR RULE (owner 2026-11-09): the daemon's decisions decide which files hold a wear ──────────
_WT = dt.datetime(2026, 9, 23, 23, 0, 0)


def _dw(sec, worn, charging=None):
    """One daemon decision row `(stamp, worn, why, charging)`, `sec` seconds after 23:00:00."""
    return (_WT + dt.timedelta(seconds=sec), worn, "why", charging)


def _wear(rows, end_s):
    return loss_audit.daemon_wear_in_file(rows, _WT, _WT + dt.timedelta(seconds=end_s))


def test_a_wear_starts_only_after_five_minutes_of_worn_decisions():
    """CENSUS 2026-11-09: a Verity on the desk or the charger read worn for 2.0 min at most. The
    rule needs 300 s. Exactly 300 s is a wear; 299 s is not."""
    assert loss_audit.WEAR_SUSTAIN_S == 300.0
    assert _wear([_dw(0, True), _dw(300, False)], 900)["wear"] is True
    assert _wear([_dw(0, True), _dw(299, False)], 900) == {
        "wear": False,
        "decisions": 2,
        "ended_at": None,
        "ended_by": None,
    }
    # each decision holds to the next one: two short worn runs split by a not-worn decision are no wear
    assert _wear([_dw(0, True), _dw(200, False), _dw(260, True), _dw(500, False)], 900)["wear"] is False
    # the last decision holds to the file end
    assert _wear([_dw(0, False), _dw(600, True)], 900)["wear"] is True
    assert _wear([_dw(0, False), _dw(601, True)], 900)["wear"] is False


def test_a_decision_on_the_charger_is_never_a_wear_and_ends_one_at_once():
    """OWNER 2026-11-09: a sensor on the charger is not judged, whatever the link does."""
    assert _wear([_dw(0, True, True)], 3600)["wear"] is False
    assert _wear([_dw(0, None, True)], 3600) == {"wear": False, "decisions": 1, "ended_at": None, "ended_by": None}
    # a short worn read between two charger reads does not reopen the wear
    w = _wear([_dw(0, True), _dw(400, True, True), _dw(420, True), _dw(480, False, True)], 3600)
    assert (w["wear"], w["ended_at"], w["ended_by"]) == (True, "2026-09-23T23:06:40", "charger")
    # a full wear after the charger is the last wear, and the charger before it ends nothing
    w = _wear([_dw(0, True), _dw(400, True, True), _dw(420, True)], 3600)
    assert (w["wear"], w["ended_at"]) == (True, None)
    w = _wear([_dw(0, True, False)], 3600)
    assert (w["wear"], w["ended_by"]) == (True, None)


def test_five_minutes_of_not_worn_decisions_end_a_wear_at_their_first_stamp():
    w = _wear([_dw(0, True), _dw(400, False), _dw(700, True)], 900)
    assert (w["ended_at"], w["ended_by"]) == ("2026-09-23T23:06:40", "not-worn")
    w = _wear([_dw(0, True), _dw(400, False), _dw(699, True)], 900)
    assert (w["ended_at"], w["ended_by"]) == (None, None)
    # two short not-worn runs split by a worn decision do not add up
    w = _wear([_dw(0, True), _dw(400, False), _dw(600, True), _dw(610, False), _dw(800, True)], 900)
    assert w["ended_at"] is None
    # a not-worn run BEFORE the wear started ends nothing
    w = _wear([_dw(0, False), _dw(400, True)], 900)
    assert (w["wear"], w["ended_at"]) == (True, None)
    w = _wear([_dw(0, False), _dw(100, False, True), _dw(110, True), _dw(500, False)], 900)
    assert (w["ended_at"], w["ended_by"]) == ("2026-09-23T23:08:20", "not-worn"), "skipped rows come first"
    # a run of several decisions starts at its first one
    w = _wear([_dw(0, True), _dw(200, True), _dw(400, False), _dw(500, False)], 900)
    assert (w["wear"], w["ended_at"], w["ended_by"]) == (True, "2026-09-23T23:06:40", "not-worn"), w
    # a decision on the span start is in the span
    assert _wear([_dw(0, True)], 300)["wear"] is True
    # a decision on the span end is in the span, and so is its count
    assert _wear([_dw(0, True), _dw(400, False), _dw(900, False)], 900)["decisions"] == 3


def test_a_not_worn_run_that_holds_to_the_file_end_ends_the_wear_at_its_first_stamp():
    """NIGHT 2026-12-02: the Verity left the skin and its stream stopped 1 s after one not-worn
    decision. A run that holds to the file end ends the wear, however short. A run that a worn
    decision breaks ends nothing."""
    w = _wear([_dw(0, True), _dw(400, False)], 401)
    assert (w["wear"], w["ended_at"], w["ended_by"]) == (True, "2026-09-23T23:06:40", "not-worn-at-end"), w
    # a run of several decisions starts at its first one
    w = _wear([_dw(0, True), _dw(400, False), _dw(450, False)], 500)
    assert (w["ended_at"], w["ended_by"]) == ("2026-09-23T23:06:40", "not-worn-at-end"), w
    # a lone not-worn blip that a worn decision follows ends nothing
    w = _wear([_dw(0, True), _dw(400, False), _dw(405, True)], 900)
    assert (w["ended_at"], w["ended_by"]) == (None, None), w
    # a last decision of worn ends nothing: the link-loss shape
    assert _wear([_dw(0, True), _dw(400, True)], 401)["ended_by"] is None
    # a run that reaches the sustain is the plain not-worn end
    w = _wear([_dw(0, True), _dw(400, False)], 700)
    assert (w["ended_at"], w["ended_by"]) == ("2026-09-23T23:06:40", "not-worn"), w


def test_apply_daemon_wear_makes_a_quiet_end_a_doff_on_a_not_worn_run_at_the_file_end():
    rows = [(_WT, True, "w", False), (_WT + dt.timedelta(seconds=3600), False, "n", False)]
    name = "Polar_VeritySense_ABCD0001_20260923230000_PPG.txt"
    quiet = _end(name, "2026-09-24T00:00:01")
    loss_audit.apply_daemon_wear([quiet], rows)
    assert (quiet["usable"], quiet["worn_end_at"], quiet["reason"], quiet["doff_witness"]) == (
        True,
        "2026-09-24T00:00:00",
        "doff",
        "daemon-not-worn-at-end",
    ), quiet
    # control: a last decision of worn keeps the quiet end as it was
    held = _end(name, "2026-09-24T00:00:01")
    loss_audit.apply_daemon_wear([held], rows[:1] + [(rows[1][0], True, "w", False)])
    assert held == _end(name, "2026-09-24T00:00:01"), held
    # control: an existing doff keeps its worn end and its witness, though the run is earlier
    kept = _end(name, "2026-09-24T00:00:01", "doff")
    kept["doff_witness"] = "verity-final-epoch"
    loss_audit.apply_daemon_wear([kept], rows)
    assert (kept["worn_end_at"], kept["doff_witness"]) == ("2026-09-24T00:00:01", "verity-final-epoch"), kept
    # a doff it skips never stops the ends after it
    first = _end(name, "2026-09-24T00:00:01", "doff")
    later = _end("Polar_VeritySense_ABCD0001_20260924010000_PPG.txt", "2026-09-24T02:00:01")
    two = [(_WT + dt.timedelta(hours=2), True, "w", False), (_WT + dt.timedelta(hours=3), False, "n", False)]
    loss_audit.apply_daemon_wear([first, later], rows + two)
    assert (later["worn_end_at"], later["reason"], later["doff_witness"]) == (
        "2026-09-24T02:00:00",
        "doff",
        "daemon-not-worn-at-end",
    ), later


def test_an_abstention_is_no_decision():
    """176 Hz has no worn detector in domain, and the daemon abstains. An abstention neither starts,
    breaks nor ends a wear: the decision before it holds. A span of abstentions alone is unchanged."""
    assert _wear([_dw(0, None), _dw(100, None)], 900) is None
    assert _wear([], 900) is None
    assert _wear([_dw(0, True), _dw(100, None)], 900)["wear"] is True
    w = _wear([_dw(0, True), _dw(400, None), _dw(500, False), _dw(600, None)], 799)
    assert (w["decisions"], w["ended_at"], w["ended_by"]) == (2, "2026-09-23T23:08:20", "not-worn-at-end")
    w = _wear([_dw(0, True), _dw(400, None), _dw(500, False), _dw(600, None)], 800)
    assert w["ended_at"] == "2026-09-23T23:08:20", "the not-worn decision holds through the abstention"
    # rows outside the span are not read
    out = [_dw(-10, True), _dw(1000, False)]
    assert _wear(out, 900) is None


def _end(name, end_at, reason="quiet-end-unclassified", usable=True):
    return {"file": name, "end_at": end_at, "worn_end_at": end_at, "usable": usable, "reason": reason}


def test_apply_daemon_wear_excludes_a_file_with_no_wear_and_moves_an_ended_wear():
    night = _end("Polar_VeritySense_ABCD0001_20260923230000_PPG.txt", "2026-09-24T04:00:00", "link-loss")
    desk = _end("Polar_VeritySense_ABCD0001_20260924070000_PPG.txt", "2026-09-24T08:00:00", "link-loss")
    bare = _end("Polar_VeritySense_ABCD0001_20260924090000_PPG.txt", "2026-09-24T09:30:00")
    gone = _end("Polar_VeritySense_ABCD0001_20260924100000_PPG.txt", "2026-09-24T10:30:00", "link-loss", False)
    odd = _end("not-a-capture.txt", "2026-09-24T11:00:00")
    d = dt.datetime(2026, 9, 24)
    rows = [
        (_WT, True, "w", False),
        (d.replace(hour=3, minute=30), False, "n", False),
        (d.replace(hour=7, minute=0, second=5), False, "n", True),
        (d.replace(hour=7, minute=1), True, "w", None),  # one short worn read on the desk
        (d.replace(hour=7, minute=2), False, "n", None),
        (d.replace(hour=10, minute=5), False, "n", None),
    ]
    ends = [gone, odd, bare, desk, night]  # every skipped end before the changed one
    loss_audit.apply_daemon_wear(ends, rows)
    assert (night["usable"], night["worn_end_at"], night["reason"], night["doff_witness"]) == (
        True,
        "2026-09-24T03:30:00",
        "doff",
        "daemon-not-worn",
    )
    assert desk["usable"] is False and desk["daemon_no_wear"] is True, desk
    assert desk["reason"] == "not worn: no 300 s worn run in the daemon's 3 decisions"
    assert bare == _end(bare["file"], "2026-09-24T09:30:00"), "no decision in its span: unchanged"
    assert "daemon_no_wear" not in gone and gone["reason"] == "link-loss", "an unusable end is not read"
    assert odd == _end("not-a-capture.txt", "2026-09-24T11:00:00")
    # a daemon end on the worn end itself changes nothing
    same = _end("Polar_VeritySense_ABCD0001_20260923230000_PPG.txt", "2026-09-24T04:00:00", "link-loss")
    same["worn_end_at"] = "2026-09-24T03:30:00"
    loss_audit.apply_daemon_wear([same], rows)
    assert (same["reason"], "doff_witness" in same) == ("link-loss", False), same
    # an existing doff keeps its own witness, and a later daemon end never moves the end later
    kept = _end("Polar_VeritySense_ABCD0001_20260923230000_PPG.txt", "2026-09-24T04:00:00", "doff")
    kept["worn_end_at"] = "2026-09-24T02:00:00"
    kept["doff_witness"] = "pulse-tail"
    loss_audit.apply_daemon_wear([kept], rows)
    assert (kept["worn_end_at"], kept["doff_witness"]) == ("2026-09-24T02:00:00", "pulse-tail")
    early = _end("Polar_VeritySense_ABCD0001_20260923230000_PPG.txt", "2026-09-24T04:00:00", "doff")
    early["doff_witness"] = "pulse-tail"
    loss_audit.apply_daemon_wear([early], rows)
    assert (early["worn_end_at"], early["reason"], early["doff_witness"]) == (
        "2026-09-24T03:30:00",
        "doff",
        "pulse-tail",
    )


def _wear_csv(d, rows):
    """`WORN.csv` with the votes column: `rows` = (stamp, address, worn cell, why, votes)."""
    with open(d / "WORN.csv", "w", encoding="utf-8") as fh:
        fh.write("Phone timestamp;device;address;worn;why;trigger;votes\n")
        for t, addr, cell, why, votes in rows:
            fh.write(f"{t};Polar Sense ABCD0001;{addr};{cell};{why};change;{votes}\n")


def test_daemon_wear_rows_read_the_charging_vote(tmp_path):
    me = "AA:BB:CC:DD:EE:01"
    d = tmp_path / "captures" / "2026-09-23"
    d.mkdir(parents=True)
    _wear_csv(
        d,
        [
            ("2026-09-23T23:00:00", me, "1", "w", "charging=False,fs=176"),
            ("2026-09-23T23:01:00", me, "0", "n", "fs=176,charging=True"),
            ("2026-09-23T23:02:00", me, "", "a", "fs=176"),
            ("2026-09-23T23:03:00", me, "0", "n", "charging=maybe"),
            ("2026-09-23T23:04:00", me, "0", "n", "charging=True=x, charging=True\r"),
        ],
    )
    with open(d / "WORN.csv", "a", encoding="utf-8") as fh:
        fh.write(f"2026-09-23T23:05:00;Polar Sense ABCD0001;{me};1;w;change\n")  # no votes cell at all
    rows = loss_audit.daemon_worn_rows(str(d), me)
    assert [r[3] for r in rows] == [False, True, None, None, True, None]
    assert loss_audit.daemon_worn_rows(str(tmp_path), me) is None
    # a file without the votes column still reads, with no charging vote
    with open(d / "WORN.csv", "w", encoding="utf-8") as fh:
        fh.write("Phone timestamp;address;worn;why\n2026-09-23T23:00:00;" + me + ";1;w\n")
    assert loss_audit.daemon_worn_rows(str(d), me) == [(dt.datetime(2026, 9, 23, 23), True, "w", None)]


def test_A_DESK_FILE_WITH_NO_WEAR_CANNOT_SET_THE_WORN_END(tmp_path):
    """MEASURED on the capture box, night 2026-11-08: the Verity came off at 04:15. Seven charger and desk
    files followed it, in SDK mode with no PPI, and the latest one, a link-loss at 10:54, set the worn end:
    the night went UNKNOWN. The daemon read each of them not worn. Its shape here: a worn file, then an
    unworn file on the charger with no PPI."""
    me = "AA:BB:CC:DD:EE:01"
    d = tmp_path / "captures" / "2026-09-23"
    d.mkdir(parents=True)
    worn = d / "Polar_VeritySense_0C30_20260923230000_PPG.txt"
    _ppg(str(worn), 370, 20, lambda t: 37.0)  # flat to its end: no removal signature
    off = d / "Polar_VeritySense_0C30_20260923230630_PPG.txt"
    _ppg(str(off), 400, 20, lambda t: 37.0, t0=W0 + dt.timedelta(seconds=390))
    _wear_csv(
        d,
        [
            ("2026-09-23T23:00:00", me, "1", "worn", "charging=False"),
            ("2026-09-23T23:06:31", me, "0", "not worn — on charger", "charging=True"),
        ],
    )
    before = loss_audit.wear_ends(str(d), "VeritySense")
    assert before["worn_end"]["file"] == off.name, "without the address the rule does not run"
    w = loss_audit.wear_ends(str(d), "VeritySense", me)
    first, second = w["ends"]
    assert second["usable"] is False and second["daemon_no_wear"] is True, second
    assert (first["reason"], first["doff_witness"]) == ("doff", f"relink-not-worn: {off.name}"), first
    assert w["worn_end"] == {"at": first["worn_end_at"], "reason": "doff", "file": worn.name}
    assert first["daemon_worn"]["worn"] is True


def test_only_the_next_file_witnesses_a_link_loss():
    """A worn file between the link loss and the unworn file keeps the link loss; an unusable end is
    never relabelled, and the reason text alone is no witness."""
    ll = {"file": "a", "usable": True, "reason": "link-loss"}
    worn = {"file": "b", "usable": True, "reason": "link-loss"}
    off = {"file": "c", "usable": False, "reason": "not worn", "ppi_rows": 40, "ppi_pulse_rows": 0}
    ends = [ll, worn, off]
    loss_audit.relink_off_body(ends)
    assert [e["reason"] for e in ends] == ["link-loss", "doff", "not worn"] and "doff_witness" not in ll
    short = {"file": "d", "usable": False, "reason": "link-loss"}
    text_only = {"file": "e", "usable": False, "reason": "not worn: no key"}
    ends = [short, dict(off), dict(ll), text_only]
    loss_audit.relink_off_body(ends)
    assert [e["reason"] for e in ends] == ["link-loss", "not worn", "link-loss", "not worn: no key"]


# ── the Verity end: removal like the H10, charger like the ring, power-off by the final epoch (owner 2026-11-07)
def _sense_link(d, rows, device="Polar Sense ABCD0001"):
    """A LINK sidecar with one row per `(seconds after W0, battery)` for the named device."""
    with open(d / "Tepna_20260923225900_LINK.csv", "w") as fh:
        fh.write("# adapter=00:00:00:00:00:02 hci=hci0\n" + LINK_HDR)
        for s, b in rows:
            t = (W0 + dt.timedelta(seconds=s)).isoformat(timespec="milliseconds")
            fh.write(f"{t};{device};1;-60;{b};0;0;1;AA:BB:CC:DD:EE:01\n")


def test_A_VERITY_TAKEN_OFF_AND_LEFT_STREAMING_ENDS_AT_ITS_LAST_WORN_PULSE(tmp_path):
    """OWNER 2026-11-07: "Verity should be handled in same way for removing like h10". MEASURED on the
    capture box: night 2026-11-06's Verity streamed on for 3 min off the body. Its PPI rows carry no pulse
    after 05:59:48, except a 16-row blip while the armband was handled. The final epoch lay still, so the
    end read `link-loss`. Its shape here: 300 s worn, 100 s off, a 16-row blip, 150 s off."""
    d = tmp_path / "captures" / "2026-09-23"
    d.mkdir(parents=True)
    _ppg(str(d / "Polar_VeritySense_0C30_20260923230000_PPG.txt"), 570, 20, lambda t: 37.0)  # a still final epoch
    ppi = d / "Polar_VeritySense_0C30_20260923230000_PPI.txt"
    _ppi(str(ppi), [70] * 300 + [0] * 100 + [55] * 16 + [0] * 150)
    w = loss_audit.wear_ends(str(d), "VeritySense")
    (e,) = w["ends"]
    assert e["reason"] == "doff" and e["doff_witness"] == "pulse-tail", e
    assert e["worn_end_at"] == "2026-09-23T23:04:59" and e["end_at"] > e["worn_end_at"], e
    assert e["pulse_tail"]["worn_until"] == "2026-09-23T23:04:59" and e["pulse_tail"]["tail_rows"] == 266
    assert w["worn_end"]["at"] == "2026-09-23T23:04:59" and w["worn_end"]["reason"] == "doff"
    # a blip of 30 pulse rows IS a worn stretch: the worn end moves to its last row
    _ppi(str(ppi), [70] * 300 + [0] * 100 + [55] * 30 + [0] * 136)
    assert loss_audit.wear_ends(str(d), "VeritySense")["ends"][0]["worn_end_at"] == "2026-09-23T23:07:09"
    # worn to the file's end: no tail, no witness, and the end is judged as before
    _ppi(str(ppi), [70] * 566)
    (e,) = loss_audit.wear_ends(str(d), "VeritySense")["ends"]
    assert e["reason"] == "quiet-end-unclassified" and "doff_witness" not in e, e
    assert e["pulse_tail"]["tail_off"] is False and e["worn_end_at"] == e["end_at"]
    # no PPI file: no tail record, and the end is judged as before
    ppi.unlink()
    (e,) = loss_audit.wear_ends(str(d), "VeritySense")["ends"]
    assert e["pulse_tail"] is None and e["reason"] == "quiet-end-unclassified"


def test_the_verity_tail_needs_a_30_row_worn_run_and_30_rows_over_60_s_after_it():
    def t(k):
        return W0 + dt.timedelta(seconds=k)

    worn = [(t(k), True) for k in range(30)]
    off = [(t(30 + k), False) for k in range(30)]
    assert loss_audit.verity_tail(worn + off, t(89)) == {
        "worn_until": "2026-09-23T23:00:29",
        "tail_rows": 30,
        "tail_off_s": 60,
        "tail_off": True,
    }
    assert loss_audit.verity_tail(worn + off[:29], t(89))["tail_off"] is False  # 29 rows after the run
    assert loss_audit.verity_tail(worn + off, t(88))["tail_off"] is False  # 59 s after the run
    assert loss_audit.verity_tail(worn[1:] + off, t(89)) is None  # a run of 29 is no worn stretch
    assert loss_audit.verity_tail([(t(k), k != 29) for k in range(59)], t(89)) is None  # 29, a gap, 29
    assert loss_audit.verity_tail([], t(0)) is None


def test_verity_ppi_rows_reads_each_stamp_and_pulse_and_skips_what_it_cannot_read(tmp_path):
    f = tmp_path / "Polar_VeritySense_ABCD0001_20261105000000_PPI.txt"
    f.write_bytes(
        b"Phone timestamp;hr [bpm]\r\n2026-11-05T00:00:00.000;72\r\nx;60\r\n2026-11-05T00:00:01.000;\r\n"
        b"2026-11-05T00:00:02.000\r\n2026-11-05T00:00:03.000;0\r\n2026-11-05T00:00:04.000;1\r\n"
    )
    assert loss_audit.verity_ppi_rows(str(f)) == [
        (dt.datetime(2026, 11, 5, 0, 0, 0), True),
        (dt.datetime(2026, 11, 5, 0, 0, 3), False),
        (dt.datetime(2026, 11, 5, 0, 0, 4), True),
    ]
    # a byte that is not UTF-8 tears its own row only: the rows around it still read
    f.write_bytes(b"Phone timestamp;hr [bpm]\n2026-11-05T00:00:00.000;72\n\xff\xfe;9\n2026-11-05T00:00:01.000;0\n")
    assert loss_audit.verity_ppi_rows(str(f)) == [
        (dt.datetime(2026, 11, 5, 0, 0, 0), True),
        (dt.datetime(2026, 11, 5, 0, 0, 1), False),
    ]
    f.write_text("Phone timestamp;PP-interval [ms]\n2026-11-05T00:00:00.000;900\n")
    assert loss_audit.verity_ppi_rows(str(f)) is None
    f.unlink()
    assert loss_audit.verity_ppi_rows(str(f)) is None


def test_A_VERITY_PUT_ON_ITS_CHARGER_IS_A_DOFF_LIKE_THE_RING(tmp_path):
    """OWNER 2026-11-07: "for charging like O2ring". The ring's charger rule, read off the Verity's own
    LINK battery rows: a rise of 6 points within 600 s of the end is the dock."""
    d = tmp_path / "captures" / "2026-09-23"
    d.mkdir(parents=True)
    _ppg(str(d / "Polar_VeritySense_0C30_20260923230000_PPG.txt"), 370, 20, lambda t: 37.0)
    ppi = d / "Polar_VeritySense_0C30_20260923230000_PPI.txt"
    _ppi(str(ppi), [60] * 370)  # worn to its end: no pulse tail
    _sense_link(d, [(300, 55), (600, 61)])
    (e,) = loss_audit.wear_ends(str(d), "VeritySense")["ends"]
    assert e["reason"] == "doff" and e["doff_witness"] == "charger" and e["dock"]["docked"] is True, e
    assert e["worn_end_at"] == e["end_at"]
    # no battery series at all: no dock read, so no dock record (a caller may pass None)
    ppg = str(d / "Polar_VeritySense_0C30_20260923230000_PPG.txt")
    e = loss_audit._wear_end(ppg, str(d), "VeritySense", None)
    assert e["dock"] is None and e["reason"] == "quiet-end-unclassified", e
    # 5 points is no dock
    _sense_link(d, [(300, 55), (600, 60)])
    (e,) = loss_audit.wear_ends(str(d), "VeritySense")["ends"]
    assert e["reason"] == "quiet-end-unclassified" and "doff_witness" not in e, e
    # the ring's battery rows are not the Verity's
    _sense_link(d, [(300, 55), (600, 61)], device="Wellue O2Ring-S")
    (e,) = loss_audit.wear_ends(str(d), "VeritySense")["ends"]
    assert e["reason"] == "quiet-end-unclassified" and e["dock"] is None, e
    # a pulse tail outranks the charger: it also moves the worn end back
    _sense_link(d, [(300, 55), (600, 61)])
    _ppi(str(ppi), [60] * 200 + [0] * 170)
    (e,) = loss_audit.wear_ends(str(d), "VeritySense")["ends"]
    assert e["doff_witness"] == "pulse-tail" and e["dock"]["docked"] is True
    assert e["worn_end_at"] == "2026-09-23T23:03:19"


def test_A_SHORT_UNWORN_RELINK_FILE_STILL_WITNESSES_THE_DOFF(tmp_path):
    """The PPI not-worn rule runs before the epoch floor. A relink file under 30 epochs whose PPI rows
    carry no pulse is an unworn file, so the link loss before it is a doff."""
    d = tmp_path / "captures" / "2026-09-23"
    d.mkdir(parents=True)
    worn = d / "Polar_VeritySense_0C30_20260923230000_PPG.txt"
    _ppg(str(worn), 370, 20, lambda t: 37.0)  # flat to its end: no removal signature
    _ppi(str(d / "Polar_VeritySense_0C30_20260923230000_PPI.txt"), [60] * 370)
    t1 = W0 + dt.timedelta(seconds=390)
    off = d / "Polar_VeritySense_0C30_20260923230630_PPG.txt"
    _ppg(str(off), 120, 20, lambda t: 37.0, t0=t1)  # 12 epochs: under the floor
    _ppi(str(d / "Polar_VeritySense_0C30_20260923230630_PPI.txt"), [0] * 40, t0=t1)
    w = loss_audit.wear_ends(str(d), "VeritySense")
    first, second = w["ends"]
    assert second["usable"] is False and second["ppi_rows"] == 40 and second["ppi_pulse_rows"] == 0, second
    assert first["reason"] == "doff" and first["doff_witness"] == f"relink-not-worn: {off.name}", first


# ── verity_ppi_pulse: the row and pulse counts, one case per kind of row (mutate-diff on #4401) ────────
def test_verity_ppi_pulse_counts_every_row_and_each_pulse_above_zero(tmp_path):
    """A bad row in the middle is skipped, and the rows after it still count. An hr of 1 is a pulse."""
    f = tmp_path / "Polar_VeritySense_ABCD0001_20261105000000_PPI.txt"
    f.write_text("Phone timestamp;hr [bpm];PP-Interval [ms]\nt;120;500\nt;;0\nt;0;0\nt;1;900\nt;80;750\n")
    assert loss_audit.verity_ppi_pulse(str(f)) == (4, 3)


def test_verity_ppi_pulse_reads_a_crlf_file_with_hr_in_the_last_column(tmp_path):
    f = tmp_path / "Polar_VeritySense_ABCD0001_20261105000000_PPI.txt"
    f.write_bytes(b"Phone timestamp;hr [bpm]\r\nt;72\r\nt;0\r\n")
    assert loss_audit.verity_ppi_pulse(str(f)) == (2, 1)


def test_verity_ppi_pulse_reads_past_a_byte_that_is_not_utf_8(tmp_path):
    """A torn byte in another column costs nothing: the reader replaces it and reads on."""
    f = tmp_path / "Polar_VeritySense_ABCD0001_20261105000000_PPI.txt"
    f.write_bytes(b"Phone timestamp;hr [bpm]\n\xff\xfe;64\nt;66\n")
    assert loss_audit.verity_ppi_pulse(str(f)) == (2, 2)


# ── the worn loss stops at the worn end ─────────────────────────────────────────────────────────────────
def test_A_GAP_AFTER_THE_WORN_END_IS_NOT_WORN_LOSS(tmp_path):
    """MEASURED on the capture box 2026-11-06: night 2026-11-05's Verity came off at 04:22:55 with 0 gaps
    in its main file. The gaps of two later files, both judged not worn, read as 30.1 worn minutes lost
    and FAILED the night. Its shape here: a 61 s boundary gap starts exactly at the worn end."""
    d = tmp_path / "captures" / "2026-09-23"
    d.mkdir(parents=True)
    _ppg(str(d / "Polar_VeritySense_0C30_20260923230000_PPG.txt"), 370, 20, lambda t: 37.0 if t < 360 else 111.0)
    _ppi(str(d / "Polar_VeritySense_0C30_20260923230000_PPI.txt"), [60] * 300)
    t1 = W0 + dt.timedelta(seconds=430)
    _ppg(str(d / "Polar_VeritySense_0C30_20260923230710_PPG.txt"), 400, 20, lambda t: 37.0, t0=t1)
    _ppi(str(d / "Polar_VeritySense_0C30_20260923230710_PPI.txt"), [0] * 400, t0=t1)
    a = loss_audit.audit_night(str(d), [{"name": "Sense", "model": "VeritySense"}], journal=lambda *x: [])
    v = a["devices"]["Sense"]
    assert v["wear"]["worn_end"]["at"] == "2026-09-23T23:06:09" and v["wear"]["worn_end"]["reason"] == "doff"
    assert v["lost_min"] == 1.0 and [g["at"] for g in v["gaps"]] == ["2026-09-23T23:06:09"]
    assert v["worn_lost_min"] == 0.0 and v["after_worn_end_min"] == 1.0
    assert v["worn_by_cause"] == {}, "the one gap starts at the worn end, so no cause has a worn minute"
    assert v["span_min"] == 12.8 and v["worn_span_min"] == 6.2, "the unworn file adds no worn span"
    r = loss_audit.night_verdict(a, night_dir=str(d))["result"]
    assert r["worn_lost_min"] == 0.0 and r["worn_span_min"] == 6.2 and r["worn_but_not_recorded_fraction"] == 0.0


def test_A_GAP_BEFORE_THE_WORN_START_IS_NOT_WORN_LOSS(tmp_path):
    """MEASURED on the capture box 2026-11-10: night 2026-11-09's Verity streamed on its charger before the
    wearer put it on. Both charger files read not worn, yet their gaps and the gap up to the first worn
    row read as 137.1 worn minutes lost and FAILED the night. Its shape here: a desk file, a 631 s gap,
    then the worn file. Its 10.5 min differ from s / 61 and from a whole-minute round."""
    d = tmp_path / "captures" / "2026-09-23"
    d.mkdir(parents=True)
    _ppg(str(d / "Polar_VeritySense_0C30_20260923230000_PPG.txt"), 400, 20, lambda t: 37.0)
    _ppi(str(d / "Polar_VeritySense_0C30_20260923230000_PPI.txt"), [0] * 400)
    t1 = W0 + dt.timedelta(seconds=1030)
    _ppg(str(d / "Polar_VeritySense_0C30_20260923231710_PPG.txt"), 370, 20, lambda t: 37.0 if t < 360 else 111.0, t0=t1)
    _ppi(str(d / "Polar_VeritySense_0C30_20260923231710_PPI.txt"), [60] * 300, t0=t1)
    a = loss_audit.audit_night(str(d), [{"name": "Sense", "model": "VeritySense"}], journal=lambda *x: [])
    v = a["devices"]["Sense"]
    first, second = v["wear"]["ends"]
    assert first["usable"] is False and second["usable"] is True, v["wear"]
    assert v["worn_start_at"] == "2026-09-23T23:17:10", v["worn_start_at"]
    assert [g["boundary"] for g in v["gaps"]] == [True], v["gaps"]
    assert [g["s"] for g in v["gaps"]] == [631.0], v["gaps"]
    assert v["lost_min"] == v["before_worn_start_min"] == 10.5 and v["worn_lost_min"] == 0.0, v
    assert v["worn_by_cause"] == {}, "the one gap ends at the worn start, so no cause has a worn minute"
    assert v["worn_span_min"] < v["span_min"], "the desk file adds no worn span"
    r = loss_audit.night_verdict(a, night_dir=str(d))["result"]
    assert r["worn_lost_min"] == 0.0 and r["worn_but_not_recorded_fraction"] == 0.0, r


def test_before_worn_start_s_takes_the_head_of_a_gap_across_the_start():
    start = dt.datetime(2026, 9, 23, 22, 0, 0)
    early = (start - dt.timedelta(seconds=100), 30.0)  # ends 70 s before the start: all before
    across = (start - dt.timedelta(seconds=20), 50.0)  # 20 s before, 30 s worn
    at_start = (start, 40.0)  # starts at the start: all worn
    assert loss_audit.before_worn_start_s([early, across, at_start], start) == 50.0
    assert loss_audit.before_worn_start_s([at_start], start) == 0.0
    assert loss_audit.before_worn_start_s([early, across], None) == 0.0


def test_worn_start_of_skips_only_the_files_judged_not_worn():
    t = dt.datetime(2026, 9, 23, 22, 0, 0)
    scans = [
        ("X_0000_PPG.txt", {"first": None}),
        ("X_0001_PPG.txt", {"first": t}),
        ("X_0002_PPG.txt", {"first": t + dt.timedelta(seconds=600)}),
        ("X_0003_PPG.txt", {"first": t + dt.timedelta(seconds=900)}),
    ]
    off = {"file": "X_0001_SPO2.csv", "usable": False, "reason": "not worn: no 300 s worn run in 4 decisions"}
    short = {"file": "X_0001_SPO2.csv", "usable": False, "reason": "under 60 epochs of 10 s"}
    on = {"file": "X_0003_SPO2.csv", "usable": True, "reason": "doff"}
    assert loss_audit.worn_start_of([off, on], scans) == t + dt.timedelta(seconds=600), "X_0002 has no end"
    assert loss_audit.worn_start_of([short, on], scans) == t, "a file too short to judge keeps the start"
    assert loss_audit.worn_start_of([off], scans) is None, "no usable end: nothing to clip"
    assert loss_audit.worn_start_of([on], scans[:1]) is None, "no stamped file: no start"


def test_span_before_s_clips_each_file_at_the_worn_start():
    t = dt.datetime(2026, 9, 23, 4, 0, 0)
    scans = [
        ("a", {"first": t, "last": t + dt.timedelta(seconds=600), "span": 600.0}),
        ("b", {"first": t + dt.timedelta(seconds=700), "last": t + dt.timedelta(seconds=900), "span": 200.0}),
    ]
    assert loss_audit.span_before_s(scans, None, t + dt.timedelta(seconds=650)) == 200.0
    assert loss_audit.span_before_s(scans, None, t + dt.timedelta(seconds=500)) == 300.0
    assert loss_audit.span_before_s(scans, t + dt.timedelta(seconds=800), t + dt.timedelta(seconds=500)) == 200.0


def test_after_worn_end_s_takes_the_tail_of_a_gap_across_the_end():
    end = dt.datetime(2026, 9, 23, 4, 0, 0)
    before = (end - dt.timedelta(seconds=100), 30.0)  # ends 70 s before the end: all worn
    across = (end - dt.timedelta(seconds=20), 50.0)  # 20 s worn, 30 s after
    at_end = (end, 40.0)  # starts at the end: all after
    assert loss_audit.after_worn_end_s([before, across, at_end], end) == 70.0
    assert loss_audit.after_worn_end_s([before], end) == 0.0
    assert loss_audit.after_worn_end_s([across, at_end], None) == 0.0


def test_span_before_s_clips_each_file_at_the_worn_end_and_skips_an_unstamped_one():
    t = dt.datetime(2026, 9, 23, 4, 0, 0)
    scans = [
        ("a", {"first": t, "last": t + dt.timedelta(seconds=600), "span": 600.0}),
        ("b", {"first": t + dt.timedelta(seconds=700), "last": t + dt.timedelta(seconds=900), "span": 200.0}),
        ("c", {"first": None, "last": None, "span": 0.0}),
    ]
    assert loss_audit.span_before_s(scans, t + dt.timedelta(seconds=750)) == 650.0
    assert loss_audit.span_before_s(scans, t + dt.timedelta(seconds=300)) == 300.0
    assert loss_audit.span_before_s(scans, None) == 800.0


def _worn_end_before_the_night(monkeypatch, at="2026-09-20T00:00:00"):
    """Every gap of the night then lies after the worn end, so `after_worn_end_min` reads them all."""
    monkeypatch.setattr(loss_audit, "wear_ends", lambda *a, **k: {"worn_end": {"at": at, "reason": "doff"}})


def test_after_worn_end_min_is_the_gap_minutes_at_one_decimal(tmp_path, monkeypatch):
    """A 401 s gap after the worn end reads 6.7 min: seconds over 60, rounded to one decimal (mutate-diff, #4478)."""
    _worn_end_before_the_night(monkeypatch)
    d = _night(tmp_path, holes=((100, 500),))
    dev = loss_audit.audit_night(d, DEV, journal=lambda *a: [])["devices"]["Polar H10 0284"]
    assert [g["s"] for g in dev["gaps"]] == [401.0], dev["gaps"]
    assert dev["after_worn_end_min"] == 6.7 and dev["worn_span_min"] == 0.0, dev


def test_an_unwitnessed_gap_after_the_worn_end_is_not_subtracted_twice(tmp_path, monkeypatch):
    """`lost_min` already leaves an unwitnessed gap out, so the minutes after the worn end leave it out too.
    Otherwise the worn loss would go below zero (mutate-diff, #4478)."""
    _worn_end_before_the_night(monkeypatch)
    d = _ring_stall_night(tmp_path, witness="absent")
    dev = loss_audit.audit_night(d, RING_DEV, journal=lambda *a: [])["devices"]["Ring"]
    assert [g["witness"] for g in dev["gaps"]] == ["unwitnessed"], dev["gaps"]
    assert dev["unwitnessed_min"] == 0.2 and dev["after_worn_end_min"] == 0.0, dev


# ── N3-1 · AN UNREADABLE PRIMARY IS AN ABSENCE, NEVER A MEASUREMENT ─────────────────────────────────
# `audit_night` writes `{primary, file, reason}` for a device whose every fragment raised. That entry
# carries a truthy `file` and NO `lost_min`, so the verdict's measured population used to admit it on
# `file` alone and the `by_device` comprehension raised `KeyError: 'lost_min'`. `write_night` caught the
# raise, so the night read UNKNOWN with `result: null` — and every OTHER device's measurement went with
# it, while the reason named a crash instead of the absence. A direct `night_verdict` caller still raised.


def _eio_for(monkeypatch, token):
    """`stream_scan` raises for a primary whose basename holds `token`, and reads every other one."""
    real = loss_audit.stream_scan

    def scan(p):
        if token in os.path.basename(p):
            raise OSError("eio")
        return real(p)

    monkeypatch.setattr(loss_audit, "stream_scan", scan)


def test_a_night_whose_only_primary_is_unreadable_is_UNKNOWN_and_names_the_device(tmp_path, monkeypatch):
    """The call on the second line used to raise `KeyError: 'lost_min'`. NOT_RUN is the wrong answer too:
    a primary stream DID exist, so the night is undecided rather than empty."""
    d = _night(tmp_path, holes=())
    _eio_for(monkeypatch, "H10")
    a = loss_audit.audit_night(d, DEV, journal=lambda *a: [])
    assert "unreadable" in a["devices"]["Polar H10 0284"]["reason"]
    o = loss_audit.night_verdict(a, night_dir=d, commit="abc1234")
    verdict.validate(o)
    assert js_validate(o)["ok"]
    assert o["status"] == "UNKNOWN", o["status"]
    assert "unreadable" in o["reason"] and "Polar H10 0284" in o["reason"]
    # `result` is None for the reason the NOT_RUN arms pass None: over an empty `checked` every figure in
    # it is a 0.0 nobody measured, so the device names ride the reason instead (§∅).
    assert o["result"] is None
    assert o["population"] == {"checked": 0, "eligible": 1, "excluded": 1}


def test_a_readable_device_keeps_its_measurement_beside_an_unreadable_primary(tmp_path, monkeypatch):
    """THE DEFECT'S REAL COST. One unreadable primary voided the whole night, so the ring's clean
    measurement was thrown away. It is published now, under an UNKNOWN that names what it cannot cover."""
    d = _night(tmp_path, holes=())
    _stream(os.path.join(d, "Wellue_O2Ring-S_S8_20260920220000_SPO2.csv"), ())
    _eio_for(monkeypatch, "H10")
    a = loss_audit.audit_night(d, DEV + [{"name": "Ring", "model": "O2Ring-S"}], journal=lambda *a: [])
    o = loss_audit.night_verdict(a, night_dir=d, commit="abc1234")
    verdict.validate(o)
    assert o["status"] == "UNKNOWN", o["status"]
    assert "unreadable" in o["reason"] and "Polar H10 0284" in o["reason"]
    assert o["result"]["unreadable"] == ["Polar H10 0284"]
    assert "Ring" in o["result"]["by_device"] and "Polar H10 0284" not in o["result"]["by_device"]
    # VRD-loss-audit-1: Ring is readable but carries no worn evidence, so the fraction does not cover it.
    assert o["population"] == {"checked": 0, "eligible": 2, "excluded": 2}
    assert o["result"]["excluded_reasons"] == {"Polar H10 0284": "unreadable-primary", "Ring": "no-worn-evidence"}


def test_a_FAIL_is_not_hidden_behind_an_unreadable_primary(tmp_path, monkeypatch):
    """The `night_absent` precedence, applied to the other absence class: a device that DID record and
    lost minutes over the bar decides the night, and the object still names the unreadable one."""
    d = _night(tmp_path)  # a 2 min hole in 10 min on the H10: far over the 1 % bar
    _stream(os.path.join(d, "Wellue_O2Ring-S_S8_20260920220000_SPO2.csv"), ())
    _eio_for(monkeypatch, "O2Ring")
    a = loss_audit.audit_night(d, DEV + [{"name": "Ring", "model": "O2Ring-S"}], journal=lambda *a: [])
    o = loss_audit.night_verdict(a, night_dir=d, commit="abc1234")
    verdict.validate(o)
    assert o["status"] == "FAIL", o["status"]
    assert o["result"]["unreadable"] == ["Ring"]


def test_a_night_where_every_primary_was_read_publishes_an_empty_unreadable_list(tmp_path):
    """The complement, and the control for the two above: the key is always present, so a consumer never
    reads an absent key as an empty one."""
    o = loss_audit.night_verdict(
        loss_audit.audit_night(_night(tmp_path, holes=()), DEV, journal=lambda *a: []),
        night_dir=str(tmp_path),
        commit="abc1234",
    )
    assert o["status"] == "PASS" and o["result"]["unreadable"] == []


def test_both_unreadable_UNKNOWN_arms_carry_the_commit_rather_than_a_default(tmp_path, monkeypatch):
    """Four mutants no test could see (CI diff-scoped gate, 2026-11-15), the twin of the night-absent case
    above. An UNKNOWN object is provenance too, and BOTH arms owe it: the one over an empty `checked`,
    where the names ride the reason, and the one that still publishes the readable device's measurement.
    Each leg below passed a commit already and asserted nothing about it, so dropping the argument read
    as green."""
    d = _night(tmp_path, holes=())
    _eio_for(monkeypatch, "H10")
    only = loss_audit.night_verdict(
        loss_audit.audit_night(d, DEV, journal=lambda *a: []), night_dir=d, commit="abc1234"
    )
    assert only["status"] == "UNKNOWN" and only["result"] is None
    assert only["producedBy"]["commit"] == "abc1234", "the commit is provenance of the run, not a default"
    d2 = _night(tmp_path / "beside", holes=())
    _stream(os.path.join(d2, "Wellue_O2Ring-S_S8_20260920220000_SPO2.csv"), ())
    beside = loss_audit.night_verdict(
        loss_audit.audit_night(d2, DEV + [{"name": "Ring", "model": "O2Ring-S"}], journal=lambda *a: []),
        night_dir=d2,
        commit="abc1234",
    )
    assert beside["status"] == "UNKNOWN" and beside["result"]["unreadable"] == ["Polar H10 0284"]
    assert beside["producedBy"]["commit"] == "abc1234", "the arm that publishes a measurement owes it too"


def test_a_loss_EXACTLY_at_the_bar_beside_an_unreadable_primary_is_UNKNOWN_not_a_PASS(tmp_path, monkeypatch):
    """The boundary the night-absent twin already pins, on the other absence class. The FAIL criterion is
    STRICTLY over the bar, so a night exactly ON it cannot PASS while another primary went unread — the
    arm's own test is `not (frac > THRESHOLD)`, and `>=` there would hand this night a PASS."""
    # a 5-row hole is a 6 s gap over the 5 s cadence cut, 6 / 599 s rounds to exactly the 1 % bar
    d = _night(tmp_path, holes=((200, 205),))
    _stream(os.path.join(d, "Wellue_O2Ring-S_S8_20260920220000_SPO2.csv"), ())
    _eio_for(monkeypatch, "O2Ring")
    o = loss_audit.night_verdict(
        loss_audit.audit_night(d, DEV + [{"name": "Ring", "model": "O2Ring-S"}], journal=lambda *a: []),
        night_dir=d,
        commit="abc1234",
    )
    assert o["result"]["worn_but_not_recorded_fraction"] == loss_audit.THRESHOLD, o["result"]
    assert o["status"] == "UNKNOWN", o["status"]
    assert o["result"]["unreadable"] == ["Ring"]


def test_an_audit_without_a_worn_span_is_not_judged_on_the_whole_file_span(tmp_path):
    """§∅ — `span_min` is the FILE's extent, never the WORN one, so substituting it understates the one
    number the night is judged on and sends the verdict the wrong way.

    Plant: 6 h worn inside a 20 h file, 30 min lost. The worn fraction is 30/360 = 8.3 %, far above the
    1 % bar (FAIL); the old fallback read 30/1200 = 2.5 % and called it a failure too, but a smaller loss
    reads as PASS. Here the denominator is absent, so the honest answer is NOT_APPLICABLE naming the
    device — not a number computed from a different quantity. Red on `origin/main`: status FAIL and a
    fraction computed from `span_min`.
    """
    a = {
        "devices": {
            "Polar H10": {
                "file": "Polar_H10_x_ECG.txt",
                "span_min": 1200.0,
                # NO `worn_span_min`: this is the older audit the row is about.
                "worn_evidence": True,
                "worn_lost_min": 30.0,
                "lost_min": 30.0,
                "fragments": 2,
                "by_cause": {"link:disconnected": 30.0},
                "daemon_caused_min": 0.0,
            }
        },
        "journal": "read",
        "night": "2026-11-18",
    }
    o = loss_audit.night_verdict(a, night_dir="/n", commit="abc1234")
    assert o["status"] == "NOT_APPLICABLE", o["reason"]
    assert o["result"] is None, "an unmeasured denominator publishes no figure over the population"
    assert "Polar H10" in o["reason"] and "worn_span_min" in o["reason"], o["reason"]


def test_the_fraction_covers_the_measured_devices_and_NAMES_the_one_it_left_out(tmp_path):
    """The MIXED population: one worn device measured its span, the other did not.

    The ratio must read the devices that could answer it — 30 min lost over a 360 min worn span, 8.3 % —
    and `worn_lost_min` must still publish every worn device's loss, 80 min. The two numbers therefore do
    NOT divide into each other, so `worn_span_unmeasured` names the device that is in the numerator's
    population and not in the denominator's. Without this leg nothing pins which devices each half covers:
    summing the unmeasured device's loss into the fraction reads 80/360 = 22.2 %, and dropping it from
    `worn_lost_min` hides 50 min of real loss. Both stay red here.
    """
    a = {
        "devices": {
            "Polar H10": {
                "file": "h10.txt",
                "span_min": 1200.0,
                "worn_span_min": 360.0,
                "worn_evidence": True,
                "worn_lost_min": 30.0,
                "lost_min": 30.0,
                "fragments": 2,
                "by_cause": {"link:disconnected": 30.0},
                "daemon_caused_min": 0.0,
            },
            "Ring": {
                "file": "ring.txt",
                "span_min": 900.0,
                # NO `worn_span_min`: the older audit shape, so this device carries no denominator.
                "worn_evidence": True,
                "worn_lost_min": 50.0,
                "lost_min": 50.0,
                "fragments": 3,
                "by_cause": {"link:disconnected": 50.0},
                "daemon_caused_min": 0.0,
            },
        },
        "journal": "read",
        "night": "2026-11-18",
    }
    o = loss_audit.night_verdict(a, night_dir="/n", commit="abc1234")
    r = o["result"]
    assert r["worn_but_not_recorded_fraction"] == 0.0833, r
    assert r["worn_span_min"] == 360.0, "only a measured worn span enters the denominator"
    assert r["worn_lost_min"] == 80.0, "the published loss still covers every worn device"
    assert r["worn_span_unmeasured"] == ["Ring"], r
    assert o["status"] == "FAIL", o["reason"]


# ── a ring gap the ring's own frames declare empty: `device:no reading` ─────────────────────────────────
#
# MEASURED on the capture box, night 2026-11-17: two ring gaps, 48 s and 66 s, in the first three minutes
# of wear. The ring sent one frame a second across each with `spo2` blank, and the link stayed up. The
# judge read both as `unattributed` and FAILed the night on 114 s the device itself declared empty.


def _noread_night(tmp_path, *, value_at=None, hole=None, gap_at=100, gap_s=40):
    """A ring night: SpO2 rows each second except `[gap_at, gap_at + gap_s)`, and a frame each second.

    Frames inside the gap carry a blank `spo2`, except at second `value_at`. `hole` is a `(sec, n)` pair
    that cuts `n` frames out from second `sec`, as an event-loop stall does."""
    d = tmp_path / "captures" / "2026-11-17"
    d.mkdir(parents=True)
    start = dt.datetime(2026, 11, 17, 22, 50, 0)
    with open(d / "Wellue_O2Ring-S_S8AW2100_20261117225000_SPO2.csv", "w") as fh:
        fh.write("Time,Oxygen Level,Pulse Rate,Motion\n")
        for sec in range(300):
            if not gap_at <= sec < gap_at + gap_s:
                fh.write((start + dt.timedelta(seconds=sec)).strftime("%H:%M:%S %d/%m/%Y") + ",97,58,0\n")
    with open(d / "Wellue_O2Ring-S_S8AW2100_20261117225000_OXYFRAME.txt", "w") as fh:
        fh.write(_OXY_HDR)
        for sec in range(300):
            if hole and hole[0] <= sec < hole[0] + hole[1]:
                continue
            empty = gap_at <= sec < gap_at + gap_s and sec != value_at
            cells = ";;" if empty else "97;58"
            t = (start + dt.timedelta(milliseconds=1000 * sec + 900)).isoformat(timespec="milliseconds")
            fh.write(f"{t};{0 if empty else sec};25.5;0;{cells};1;80;0;0;126;1;0;0;0;2\n")
    return str(d)


def _noread_gap(tmp_path, journal=lambda *a: [], **kw):
    dev = loss_audit.audit_night(_noread_night(tmp_path, **kw), RING_DEV, journal=journal)["devices"]["Ring"]
    assert len(dev["gaps"]) == 1, dev["gaps"]
    return dev, dev["gaps"][0]


def test_PLANT_a_ring_gap_its_own_frames_declare_empty_is_DEVICE_NO_READING_and_still_LOSS(tmp_path):
    """The 2026-11-17 shape: frames arrive each second across the gap, every one with no value."""
    dev, g = _noread_gap(tmp_path)
    assert g["cause"] == loss_audit.DEVICE_NO_READING == "device:no reading", g
    assert g["no_reading_frames"] == 40, g
    # the SpO2 values across the gap do not exist anywhere: the seconds stay in loss (§∅)
    assert dev["by_cause"] == {"device:no reading": 0.7}, dev["by_cause"]
    assert dev["lost_min"] == 0.7, dev


def test_PLANT_one_frame_WITH_a_value_inside_the_gap_keeps_it_UNATTRIBUTED(tmp_path):
    """A value in the window means the ring held a reading there, and the box did not record it."""
    _dev, g = _noread_gap(tmp_path, value_at=120)
    assert g["cause"] == "unattributed", g
    assert "no_reading_frames" not in g, g


def test_PLANT_a_frame_HOLE_inside_the_gap_keeps_it_UNATTRIBUTED(tmp_path):
    """Three frames absent mid-gap is a delivery hole, and the frames cannot speak for it."""
    _dev, g = _noread_gap(tmp_path, hole=(118, 3))
    assert g["cause"] == "unattributed", g


def test_PLANT_a_journal_cause_OUTRANKS_the_frames(tmp_path):
    """The frames say what the ring reported, not why the box acted. A journal line keeps its cause."""
    at = dt.datetime(2026, 11, 17, 22, 51, 39)  # the last SpO2 row before the gap

    def journal(*_a):
        return [(at + dt.timedelta(seconds=1), "link:timeout / not found")]

    _dev, g = _noread_gap(tmp_path, journal=journal)
    assert g["cause"] == "link:timeout / not found", g
    assert "no_reading_frames" not in g, g


def _fr(*pairs):
    t0 = dt.datetime(2026, 11, 17, 22, 0, 0)
    return [(t0 + dt.timedelta(seconds=s), v) for s, v in pairs]


T_NR = dt.datetime(2026, 11, 17, 22, 0, 0)


def test_no_reading_frames_skips_the_frame_of_the_last_row_and_counts_from_one_second_on():
    """`t0` is the last SpO2 row, stamped to the second, and its frame at +0.9 s carries that row's value.
    The window starts at +1 s, so that frame never speaks for the gap."""
    frames = _fr((0.9, 97), (1.9, None), (2.9, None), (3.9, None), (4.9, 97))
    assert loss_audit.no_reading_frames(frames, T_NR, 4.0) == 3
    # the first row after the gap holds a value: it sits at the window end and stays out of it
    assert loss_audit.no_reading_frames(frames, T_NR, 4.9) == 3
    assert loss_audit.no_reading_frames(frames, T_NR, 5.0) is None


def test_no_reading_frames_refuses_an_empty_window_and_a_late_or_early_edge():
    assert loss_audit.no_reading_frames([], T_NR, 10.0) is None
    # a frame that reads 0 carries a value: 0 is a number, and only a blank cell is absence (§∅)
    assert loss_audit.no_reading_frames(_fr((1.5, None), (2.5, 0), (3.5, None)), T_NR, 4.0) is None
    assert loss_audit.no_reading_frames(_fr((0.5, 97), (11.0, 97)), T_NR, 10.0) is None
    # the first frame 2.5 s after the window start: the frames cannot speak for that edge
    assert loss_audit.no_reading_frames(_fr((3.5, None), (4.5, None), (5.5, None)), T_NR, 6.0) is None
    # the last frame 2.5 s before the window end
    assert loss_audit.no_reading_frames(_fr((1.5, None), (2.5, None), (3.5, None)), T_NR, 6.0) is None


def test_no_reading_frames_takes_a_step_of_exactly_the_bound_and_refuses_one_above_it():
    ok = _fr((1.0, None), (3.0, None), (5.0, None), (7.0, None))
    assert loss_audit.RING_FRAME_STEP_MAX_S == 2.0
    assert loss_audit.no_reading_frames(ok, T_NR, 9.0) == 4
    over = _fr((1.0, None), (3.0, None), (5.01, None), (7.0, None))
    assert loss_audit.no_reading_frames(over, T_NR, 9.0) is None


def test_oxyframe_readings_reads_spo2_by_name_and_a_blank_cell_is_None_never_0(tmp_path):
    p = tmp_path / "x_OXYFRAME.txt"
    p.write_text(
        "2026-11-17T22:00:00.900;0;25.5;0;;;1;80;0;0;126;1;0;0;0;2\n"  # before the header: skipped
        + _OXY_HDR
        + "2026-11-17T22:00:01.900;0;25.5;0;;;0;80;0;0;126;1;0;0;0;2\n"
        + "2026-11-17T22:00:02.900;1;9.0;0;0;58;1;80;0;0;126;1;0;0;0;2\n"
        + "torn line\n"
    )
    rows = loss_audit.oxyframe_readings(str(p))
    assert rows == [
        (dt.datetime(2026, 11, 17, 22, 0, 1, 900000), None),
        (dt.datetime(2026, 11, 17, 22, 0, 2, 900000), 0),
    ], rows


def test_oxyframe_readings_reads_past_a_torn_line_and_a_non_utf8_byte(tmp_path):
    # A torn line in the MIDDLE must not end the read, and one bad byte must not raise.
    p = tmp_path / "x_OXYFRAME.txt"
    p.write_bytes(
        _OXY_HDR.encode()
        + b"2026-11-17T22:00:01.900;0;25.5;0;97;58;1;80;0;0;126;1;0;0;0;2\n"
        + b"torn \xff line\n"
        + b"2026-11-17T22:00:02.900;0;25.5;0;96;58;1;80;0;0;126;1;0;0;0;\xfe\n"
    )
    rows = loss_audit.oxyframe_readings(str(p))
    assert rows == [
        (dt.datetime(2026, 11, 17, 22, 0, 1, 900000), 97),
        (dt.datetime(2026, 11, 17, 22, 0, 2, 900000), 96),
    ], rows


def test_ring_readings_joins_every_frame_file_sorted_and_skips_an_unreadable_one(tmp_path, monkeypatch):
    d = _noread_night(tmp_path)
    second = os.path.join(d, "Wellue_O2Ring-S_S8AW2100_20261117224000_OXYFRAME.txt")
    with open(second, "w") as fh:
        fh.write(_OXY_HDR + "2026-11-17T22:49:00.000;5;9.0;0;95;60;1;80;0;0;126;1;0;0;0;2\n")
    rows = loss_audit.ring_readings(d)
    assert len(rows) == 301 and rows == sorted(rows), len(rows)
    assert rows[0] == (dt.datetime(2026, 11, 17, 22, 49, 0), 95)
    real = loss_audit.oxyframe_readings

    def flaky(path):
        if path == second:
            raise OSError("unreadable")
        return real(path)

    monkeypatch.setattr(loss_audit, "oxyframe_readings", flaky)
    assert len(loss_audit.ring_readings(d)) == 300


def test_checked_is_the_population_the_fraction_is_measured_over():
    """VRD-loss-audit-1: a readable device with no worn evidence is EXCLUDED, with a named reason."""
    dev = {"file": "f", "lost_min": 0.0, "fragments": 0, "by_cause": {}, "daemon_caused_min": 0.0}
    a = {
        "devices": {
            "A": dict(dev, worn_evidence=True, worn_span_min=100.0, worn_lost_min=5.0),
            "B": dict(dev, worn_evidence=False),
            "C": dict(dev, worn_evidence=True, worn_lost_min=1.0),
            "D": {"night_absent": True},
        }
    }
    o = loss_audit.night_verdict(a, night_dir="/n", commit="abc1234")
    assert o["population"] == {"checked": 1, "eligible": 4, "excluded": 3}
    assert o["result"]["excluded_reasons"] == {
        "B": "no-worn-evidence",
        "C": "worn-span-unmeasured",
        "D": "night-absent",
    }


_VRD_DEV = {"file": "f", "lost_min": 0.0, "fragments": 0, "by_cause": {}, "daemon_caused_min": 0.0}


def test_a_device_with_no_file_is_night_absent_only_when_it_says_so():
    """VRD-loss-audit-1: `night_absent` must be True, and a bare dict or a non-dict is `no-primary-file`."""
    ok_dev = dict(_VRD_DEV, worn_evidence=True, worn_span_min=100.0, worn_lost_min=0.0)
    a = {"devices": {"E": ok_dev, "A": {"night_absent": False}, "B": {}, "C": None, "D": {"night_absent": True}}}
    o = loss_audit.night_verdict(a, night_dir="/n", commit="abc1234")
    assert o["result"]["excluded_reasons"] == {
        "A": "no-primary-file",
        "B": "no-primary-file",
        "C": "no-primary-file",
        "D": "night-absent",
    }


def test_the_unreadable_and_unmeasured_reasons_join_their_names_with_a_comma_and_a_space():
    """Kills the `", ".join` string mutants in the three UNKNOWN reasons."""
    only = {"devices": {"U1": {"file": "f"}, "U2": {"file": "f"}}}
    o = loss_audit.night_verdict(only, night_dir="/n", commit="abc1234")
    assert "U1, U2" in o["reason"]
    mixed = {
        "devices": {
            "A": dict(_VRD_DEV, worn_evidence=True, worn_span_min=100.0, worn_lost_min=0.0),
            "U1": {"file": "f"},
            "U2": {"file": "f"},
        }
    }
    o = loss_audit.night_verdict(mixed, night_dir="/n", commit="abc1234")
    assert "U1, U2" in o["reason"]
    span = {
        "devices": {
            "S1": dict(_VRD_DEV, worn_evidence=True, worn_lost_min=1.0),
            "S2": dict(_VRD_DEV, worn_evidence=True, worn_lost_min=1.0),
        }
    }
    o = loss_audit.night_verdict(span, night_dir="/n", commit="abc1234")
    assert "S1, S2" in o["reason"]


def test_a_night_name_that_is_not_a_date_reads_NO_journal_and_says_so_never_anchoring_to_now(tmp_path):
    """API-sweep finding loss-audit-now-anchor (board #15499). A folder name that is not a date used to anchor the
    journal window to TODAY's midnight, so clock events, job spans, journal shape, probe declarations,
    stall attribution and every gap's cause came from a window the data never named. With no anchor no
    reader is called, every journal-derived field is null / "unavailable", and the reason is named."""
    odd = tmp_path / "captures" / "not-a-date"
    odd.mkdir(parents=True)
    _stream(str(odd / "Polar_H10_0284_20260920220000_ECG.txt"), ((200, 320),))
    # the sampler's own file needs no window, so its half still answers for an undated night
    (odd / loss_audit.STALLS_FILE).write_text('{"lag_ms": 612.0}\n', encoding="utf-8")
    calls = []

    def rec(tag, value):
        return lambda *a: calls.append(tag) or value

    a = loss_audit.audit_night(
        str(odd),
        DEV,
        journal=rec("journal", []),
        clock_events=rec("clock_events", []),
        job_spans=rec("job_spans", []),
        journal_shape_of=rec("journal_shape", {"lines": 0}),
        probe_armed=rec("probe_armed", []),
        stall_attr=rec("stall_attr", {"callback_watch": {}, "stall_sampler": {}}),
    )
    assert calls == []
    assert a["journal"].startswith("unavailable") and "not a date" in a["journal"]
    assert a["clock_events"] is None and a["clock_events_source"] == "unavailable"
    assert a["job_spans"] is None and a["journal_shape"] is None
    assert a["probe_armed"] is None and a["probe_armed_source"] == "unavailable"
    assert a["stall_attribution"]["callback_watch"]["armed"] is None
    sampler = a["stall_attribution"]["stall_sampler"]
    assert (sampler["present"], sampler["rows"], sampler["armed"]) == (True, 1, True), sampler
    gaps = a["devices"]["Polar H10 0284"]["gaps"]
    assert gaps and {g["cause"] for g in gaps} == {"unattributed (no journal)"}


# ───────── #7802's diff-scoped run mutated audit_night WHOLE and found these sites unobserved. Each test
# names the survivors it kills.


def test_PLANT_an_undated_folder_keeps_its_whole_name_as_the_night(tmp_path):
    # kills: rstrip("/") → rstrip("XX/XX"), which also strips a trailing X from the folder name
    odd = tmp_path / "captures" / "spare-X"
    odd.mkdir(parents=True)
    a = loss_audit.audit_night(str(odd) + "/", [], journal=lambda *a: [])
    assert a["night"] == "spare-X", a["night"]


def test_PLANT_a_model_with_no_primary_stream_names_why_under_reason(tmp_path):
    # kills: the "reason" key → "XXreasonXX" / "REASON"
    a = loss_audit.audit_night(_night(tmp_path), [{"name": "Muse", "model": "Athena"}], journal=lambda *a: [])
    assert a["devices"]["Muse"] == {"primary": None, "reason": "no primary stream known for model 'Athena'"}


def test_PLANT_an_unreadable_fragment_is_listed_under_files_by_its_name(tmp_path, monkeypatch):
    # kills: the "file" key of an unreadable fragment → "XXfileXX" / "FILE"
    d = _night(tmp_path, holes=())
    bad = "Polar_H10_0284_20260920230000_ECG.txt"
    _stream(os.path.join(d, bad), ())
    real = loss_audit.stream_scan

    def scan(path, *a, **k):
        if os.path.basename(path) == bad:
            raise OSError(5, "Input/output error")
        return real(path, *a, **k)

    monkeypatch.setattr(loss_audit, "stream_scan", scan)
    dev = loss_audit.audit_night(d, DEV, journal=lambda *a: [])["devices"]["Polar H10 0284"]
    listed = [e for e in dev["files"] if "reason" in e]
    assert listed == [{"file": bad, "reason": "unreadable: OSError(5, 'Input/output error')"}], dev["files"]


def test_PLANT_a_ring_stream_with_its_own_counter_asks_no_signal_witness(tmp_path):
    """The witness answers only for a ring stream whose own axis cannot. A ring file that carries the
    device counter, with a learned period and a last counter value, judges its gaps itself.
    kills: sc["last_dev"] → sc["XXlast_devXX"] / sc["LAST_DEV"], unread until a scan has a period."""
    d = tmp_path / "captures" / "2026-09-22"
    d.mkdir(parents=True)
    start = dt.datetime(2026, 9, 22, 22, 39, 24)
    with open(d / "Wellue_O2Ring-S_S8AW2100_20260922223924_SPO2.csv", "w", encoding="utf-8") as fh:
        fh.write("Phone timestamp;sensor timestamp [ns];SpO2\n")
        for sec in range(300):
            if 100 <= sec < 112:
                continue
            stamp = (start + dt.timedelta(seconds=sec)).isoformat(timespec="milliseconds")
            fh.write(f"{stamp};{(sec + 1) * 1_000_000_000};97\n")
    _oxyframe(d, start, 300, stall_at=100, stall_s=12, freeze=False)
    dev = loss_audit.audit_night(str(d), RING_DEV, journal=lambda *a: [])["devices"]["Ring"]
    assert dev["files"][0]["period_ns"] == 1_000_000_000 and dev["files"][0]["last_dev"] == 300_000_000_000
    assert len(dev["gaps"]) == 1 and "witness" not in dev["gaps"][0], dev["gaps"]


# ── Shrike 850 F2: a seam counted as loss is counted as span ────────────────────────────────────────────
def test_A_SEAM_BETWEEN_TWO_WORN_FILES_JOINS_THE_WORN_SPAN(tmp_path):
    """Two worn files, 7 min and 5 min, with a 30.3 min seam between them. Before the fix the night lost
    31.3 worn minutes (the seam plus a 1 min in-file hole) over a 12.0 min worn span: a fraction of 2.6083.
    The seam now joins the span too, and the in-file hole stays only in the file's own extent:
    31.3 / 42.3 = 0.74, and the fraction can never pass 1. The seam is not a whole minute, so its
    one-decimal rounding is visible: `round(x)` reads 30, not 30.3."""
    d = tmp_path / "captures" / "2026-09-23"
    d.mkdir(parents=True)
    # the first file holds a 60 s IN-FILE hole: inside the file's extent, so it must not join the seams
    f0 = d / "Polar_VeritySense_0C30_20260923230000_PPG.txt"
    _ppg(str(f0), 300, 20, lambda t: 37.0)
    _ppg(str(tmp_path / "tail.txt"), 60, 20, lambda t: 37.0, t0=W0 + dt.timedelta(seconds=360))
    with open(f0, "a", encoding="utf-8") as fh:
        fh.writelines((tmp_path / "tail.txt").read_text(encoding="utf-8").splitlines(keepends=True)[1:])
    _ppi(str(d / "Polar_VeritySense_0C30_20260923230000_PPI.txt"), [60] * 300)
    t1 = W0 + dt.timedelta(seconds=420 + 1818)
    _ppg(str(d / "Polar_VeritySense_0C30_20260923233500_PPG.txt"), 300, 20, lambda t: 37.0, t0=t1)
    _ppi(str(d / "Polar_VeritySense_0C30_20260923233500_PPI.txt"), [60] * 300, t0=t1)
    a = loss_audit.audit_night(str(d), [{"name": "Sense", "model": "VeritySense"}], journal=lambda *x: [])
    v = a["devices"]["Sense"]
    assert v["boundary_gaps"] == 1 and v["worn_evidence"], v
    assert v["worn_lost_min"] == 31.3 and v["worn_seam_min"] == 30.3, v
    assert v["worn_span_min"] == 42.3, "the 12.0 min of files plus the 30.3 min seam"
    r = loss_audit.night_verdict(a, night_dir=str(d))["result"]
    assert r["worn_but_not_recorded_fraction"] == 0.74, r
    assert r["worn_but_not_recorded_fraction"] <= 1.0


def test_inside_worn_s_clips_each_gap_to_the_worn_window():
    """One gap per case, so each arm of the clip is seen alone. No window keeps the whole gap; a worn end
    trims the tail, a worn start trims the head, and a worn end BEFORE the worn start adds 0, not -1 h."""
    at = dt.datetime(2026, 9, 23, 23, 0, 0)
    h = dt.timedelta(hours=1)
    g = [(at, 3 * 3600.0)]
    assert loss_audit.inside_worn_s(g, None, None) == 3 * 3600.0
    assert loss_audit.inside_worn_s(g, None, at + h) == 3600.0
    assert loss_audit.inside_worn_s(g, at + 2 * h, None) == 3600.0
    assert loss_audit.inside_worn_s(g, at + h, at + 2 * h) == 3600.0
    assert loss_audit.inside_worn_s(g, at + 2 * h, at + h) == 0.0
    assert loss_audit.inside_worn_s(g + [(at + 4 * h, 60.0)], None, None) == 3 * 3600.0 + 60.0
    assert loss_audit.inside_worn_s([], None, None) == 0


def test_an_UNWITNESSED_ring_seam_joins_neither_the_loss_nor_the_span(tmp_path):
    """No `OXYFRAME.txt`, so the 10 min seam between two ring files is unwitnessed. `lost` leaves it out,
    so the worn span must leave it out too, or the denominator grows by a seam the numerator never held."""
    d = tmp_path / "captures" / "2026-09-22"
    d.mkdir(parents=True)
    start = dt.datetime(2026, 9, 22, 22, 39, 24)
    for k, off in enumerate((0, 900)):
        t0 = start + dt.timedelta(seconds=off)
        with open(d / f"Wellue_O2Ring-S_S8AW2100_{t0:%Y%m%d%H%M%S}_SPO2.csv", "w") as fh:
            fh.write("Time,Oxygen Level,Pulse Rate,Motion\n")
            for sec in range(300):
                fh.write((t0 + dt.timedelta(seconds=sec)).strftime("%H:%M:%S %d/%m/%Y") + ",97,58,0\n")
    dev = loss_audit.audit_night(str(d), RING_DEV, journal=lambda *a: [])["devices"]["Ring"]
    assert dev["boundary_gaps"] == 1 and [g["witness"] for g in dev["gaps"]] == ["unwitnessed"], dev["gaps"]
    assert dev["unwitnessed_min"] == 10.0 and dev["lost_min"] == 0.0, dev
    assert dev["worn_seam_min"] == 0.0, dev


# ── `contributions`: which device and which cause (VERDICT-CONTRIBUTIONS-2026-10-04 §2) ──────────────
def _worn_dev(lost, causes, **kw):
    return {
        "file": "x.txt",
        "fragments": 1,
        "lost_min": lost,
        "by_cause": causes,
        "worn_evidence": True,
        "worn_lost_min": lost,
        "worn_by_cause": causes,
        "worn_span_min": 400.0,
        **kw,
    }


def _judge(devs):
    v = loss_audit.night_verdict({"devices": devs}, night_dir="/n", commit="abc1234")
    assert js_validate(v)["ok"], js_validate(v)["errors"]
    return v


def test_the_fraction_is_taken_apart_by_device_and_cause():
    v = _judge({"Ring": _worn_dev(0.0, {}), "Strap": _worn_dev(12.0, {"link:lost": 9.0, "unattributed": 3.0})})
    assert v["status"] == "FAIL"
    assert v["contributions"] == {
        "of": "worn_but_not_recorded_fraction",
        "unit": "fraction",
        "method": "decomposition",
        "inputs": [
            {"key": "Ring", "share": 0.0, "delta": 0.0},
            {"key": "Strap · link:lost", "share": 0.75, "delta": 9.0 / 800.0},
            {"key": "Strap · unattributed", "share": 0.25, "delta": 3.0 / 800.0},
        ],
        "dominant": "Strap · link:lost",
    }
    total = sum(i["delta"] for i in v["contributions"]["inputs"])
    assert total == pytest.approx(v["result"]["worn_but_not_recorded_fraction"])


def test_an_audit_older_than_the_worn_causes_gives_one_term_per_device():
    old = _worn_dev(2.0, {"unattributed": 2.0})
    del old["worn_by_cause"]
    v = _judge({"Ring": _worn_dev(0.0, {}), "Strap": old})
    assert v["status"] == "PASS" and v["contributions"]["dominant"] == "Strap"
    assert v["contributions"]["inputs"][1]["delta"] == 2.0 / 800.0


def test_a_device_nobody_could_measure_is_an_unknown_input_and_an_unexpected_one_is_none():
    unread = {"file": "y.txt", "unreadable": True}
    devs = {
        "Ring": _worn_dev(0.0, {}),
        "Arm": _worn_dev(None, {}, worn_evidence=None, lost_min=5.0),
        "Desk": _worn_dev(0.0, {}, worn_evidence=False),
        "Band": {"file": None, "night_absent": False},
        "Strap": {"file": None, "night_absent": True},
        "Old": unread,
    }
    v = _judge(devs)
    assert v["status"] == "UNKNOWN" and v["contributions"]["dominant"] is None
    got = {i["key"]: (i["delta"], i.get("reason")) for i in v["contributions"]["inputs"]}
    assert got == {
        "Ring": (0.0, None),
        "Arm": (None, "no-worn-evidence"),
        "Strap": (None, "night-absent"),
        "Old": (None, "unreadable-primary"),
    }


def test_an_unreadable_night_and_a_passing_night_both_carry_the_block_and_a_night_with_no_fraction_none():
    two = {"Ring": _worn_dev(0.0, {}), "Strap": _worn_dev(0.0, {})}
    assert _judge(two)["contributions"]["dominant"] is None
    unreadable = _judge({**two, "Old": {"file": "y.txt"}})
    assert unreadable["reason"].startswith("unreadable") and len(unreadable["contributions"]["inputs"]) == 3
    assert "contributions" not in _judge({"Ring": _worn_dev(0.0, {}, worn_evidence=None)})


def test_worn_by_cause_keeps_the_witnessed_minutes_inside_the_wear_largest_first():
    t = dt.datetime(2026, 9, 20, 23, 0, 0)
    at = [t + dt.timedelta(minutes=m) for m in (0, 60, 120, 180, 300)]
    causes = ["early", "a", "b", "a", "late"]
    detail = [{"at": a, "s": s, "cause": c} for a, s, c in zip(at, (60, 60, 90, 61, 60), causes)]
    recs = [{}, {"witness": "silence"}, {}, {"witness": "unwitnessed"}, {}]
    start, end = t + dt.timedelta(minutes=30), t + dt.timedelta(minutes=240)
    got = loss_audit.worn_by_cause(detail, recs, start, end)
    assert list(got.items()) == [("b", 1.5), ("a", 1.0)]
    assert loss_audit.worn_by_cause(detail[3:4], recs[:1], None, None) == {"a": 1.017}
    one = [{"at": t, "s": 1.0, "cause": "a"}]
    assert loss_audit.worn_by_cause(one, [{}], None, None) == {"a": 0.017}, "a 1 s gap inside the wear counts"


def test_the_audit_publishes_the_worn_causes_and_their_sum_is_the_worn_loss(tmp_path):
    d = _night(tmp_path, holes=((100, 500),))
    dev = loss_audit.audit_night(d, DEV, journal=lambda *a: [])["devices"]["Polar H10 0284"]
    assert dev["worn_evidence"] is True and dev["worn_lost_min"] == 6.7
    assert dev["worn_by_cause"] == {"unattributed": 6.683}


def test_a_device_with_no_worn_evidence_publishes_no_worn_causes(tmp_path, monkeypatch):
    monkeypatch.setattr(loss_audit, "_has_worn_evidence", lambda *a: None)
    d = _night(tmp_path, holes=((100, 500),))
    assert loss_audit.audit_night(d, DEV, journal=lambda *a: [])["devices"]["Polar H10 0284"]["worn_by_cause"] is None


def test_a_measured_loss_term_carries_no_reason_with_and_without_causes():
    devs = {"New": {"worn_by_cause": {"link": 4.0}, "worn_lost_min": 4.0}, "Old": {"worn_lost_min": 10.0}}
    assert loss_audit.loss_terms(devs, 400.0, {}) == [("New · link", 0.01, None), ("Old", 0.025, None)]


def test_a_night_with_no_fraction_publishes_no_contributions():
    """Two inputs of unknown size and no figure: one strap with no worn evidence, one file nobody could read.
    There is nothing to take apart, so the block is absent and not a list of nulls."""
    worn = {"file": loss_audit.SAMPLE_BASE, "fragments": 1, "lost_min": 0.0, "by_cause": {}, "worn_evidence": None}
    devs = {"Ring": worn, "Strap": {"file": loss_audit.SAMPLE_BASE}}
    v = loss_audit.night_verdict({"devices": devs}, night_dir=loss_audit.SAMPLE_NIGHT)
    assert v["status"] == "UNKNOWN" and v["result"]["worn_but_not_recorded_fraction"] is None
    assert len(v["result"]["excluded_reasons"]) == 2 and "contributions" not in v


def test_the_contributions_sample_is_a_real_verdict_with_a_dominant_cause():
    v = loss_audit.contributions_sample()
    assert js_validate(v)["ok"] and v["status"] == "FAIL"
    assert v["contributions"]["dominant"] == "Strap · link:disconnected"
    assert v["result"]["worn_span_min"] == 800.0 and v["result"]["worn_but_not_recorded_fraction"] == 0.015
    assert v["result"]["by_device"] == {
        "Ring": {"lost_min": 0.0, "fragments": 1, "top_cause": None},
        "Strap": {"lost_min": 12.0, "fragments": 1, "top_cause": "link:disconnected"},
    }
    assert [(i["key"], i["share"]) for i in v["contributions"]["inputs"]] == [
        ("Ring", 0.0),
        ("Strap · link:disconnected", 0.75),
        ("Strap · unattributed", 0.25),
    ]


def test_a_primary_with_no_readable_stamp_has_no_span_and_the_night_names_it_unmeasured(tmp_path):
    """A header-only primary beside a stamped device. The scan used to give the stampless file a span of
    0.0, so the device carried `worn_span_min: 0.0`, entered `measured_worn`, and the night counted it as
    checked over zero minutes with no reason. The span is now null, the worn span absent, and the device
    is excluded by name as `worn-span-unmeasured`."""
    d = _night(tmp_path)
    ppg = os.path.join(d, "Polar_VeritySense_0C30_20260920220000_PPG.txt")
    with open(ppg, "w", encoding="utf-8") as fh:
        fh.write("Phone timestamp;sensor timestamp [ns];channel 0;channel 1;channel 2;ambient\n")
    with open(os.path.join(d, "Polar_VeritySense_0C30_20260920220000_PPI.txt"), "w", encoding="utf-8") as fh:
        fh.write("Phone timestamp;sensor timestamp [ns];PP-interval [ms];error estimate [ms]\n")
        fh.write(T0.isoformat(timespec="milliseconds") + ";1;980;10\n")
    sc = loss_audit.stream_scan(ppg)
    assert sc["span"] is None and sc["first"] is None, sc
    devs = DEV + [{"name": "Verity", "model": "VeritySense"}]
    a = loss_audit.audit_night(d, devs, journal=lambda *a: [])
    v = a["devices"]["Verity"]
    assert v["worn_evidence"] is True, v
    assert v["span_min"] is None and v["files"][0]["span_min"] is None, v
    assert "worn_span_min" not in v, v
    # the stamped device keeps its measured span
    assert a["devices"]["Polar H10 0284"]["worn_span_min"] > 0
    o = loss_audit.night_verdict(a, night_dir=d)
    verdict.validate(o)
    assert o["population"] == {"checked": 1, "eligible": 2, "excluded": 1}, o["population"]
    assert o["result"]["excluded_reasons"] == {"Verity": "worn-span-unmeasured"}, o["result"]
    assert o["result"]["worn_span_unmeasured"] == ["Verity"], o["result"]


def test_a_device_alone_with_no_readable_stamp_refuses_with_a_reason_that_names_it(tmp_path):
    """With no other device the fraction has no denominator. The reason names the stampless device
    rather than saying no device carried worn evidence."""
    d = tmp_path / "captures" / "2026-09-20"
    d.mkdir(parents=True)
    (d / "Polar_H10_0284_20260920220000_ECG.txt").write_text("Phone timestamp;ecg [uV]\n")
    (d / "Polar_H10_0284_20260920220000_HR.txt").write_text("Phone timestamp;HR [bpm]\n" + T0.isoformat() + ";62\n")
    a = loss_audit.audit_night(str(d), DEV, journal=lambda *a: [])
    assert "worn_span_min" not in a["devices"]["Polar H10 0284"]
    o = loss_audit.night_verdict(a, night_dir=str(d))
    verdict.validate(o)
    assert o["population"]["checked"] == 0, o["population"]
    assert "Polar H10 0284" in o["reason"] and "no readable stamp" in o["reason"], o["reason"]


def test_a_span_of_one_stamp_or_of_a_clock_that_steps_back_is_zero(tmp_path):
    """One readable stamp is a measured span of zero, not one second and not null. A host clock that steps
    back also reads zero, never a negative span."""
    path = tmp_path / "Polar_H10_0284_20260920220000_HR.txt"
    row = "Phone timestamp;HR [bpm]\n" + T0.isoformat() + ";62\n"
    path.write_text(row)
    assert loss_audit.stream_scan(str(path))["span"] == 0.0
    path.write_text(row + (T0 - dt.timedelta(seconds=5)).isoformat() + ";62\n")
    assert loss_audit.stream_scan(str(path))["span"] == 0.0


def test_a_column_that_only_BEGINS_with_the_named_column_is_not_worn_evidence(tmp_path):
    """The header is cut at its line end and nothing else. A last column `HR [bpm]X` is not `HR [bpm]`,
    so the file names no evidence column and the answer is null. A header cut that also eats letters
    makes the two names equal, and the file then reads as worn."""
    d = _night(tmp_path, hr=0)
    hr = tmp_path / "captures" / "2026-09-20" / "Polar_H10_0284_20260920220000_HR.txt"
    hr.write_text("Phone timestamp;HR [bpm]X\n1;80\n")
    assert loss_audit._has_worn_evidence(d, "H10") is None


# ── the minutes that no witness judged, and the device that the reason names (Tern #23726, read 28) ─────


def _unseen_audit(lost, unseen, seam=0.0, span=1000.0):
    a = _audit({"Ring": (span, lost, True), "Polar H10": (0.0, 0.0, False)})
    a["devices"]["Ring"].update(worn_unwitnessed_min=unseen, worn_unwitnessed_seam_min=seam)
    return a


def test_UNWITNESSED_minutes_that_could_pass_the_bar_make_the_night_UNKNOWN():
    """4 min lost of 1000 is a PASS. 20 more that no witness judged could make it 2.4 %, so nobody knows."""
    o = loss_audit.night_verdict(_unseen_audit(4.0, 20.0), night_dir="/n")
    assert o["status"] == "UNKNOWN", o
    assert o["reason"] == (
        "gap minutes that no witness could judge decide this night — Ring 20.0 min; "
        "the worn loss is 0.4% without them and 2.4% with them (bar 1.0%)"
    ), o["reason"]
    assert o["result"]["worn_unwitnessed_min"] == {"Ring": 20.0}
    assert o["result"]["worn_but_not_recorded_fraction"] == 0.004
    assert o["result"]["worn_but_not_recorded_fraction_at_most"] == 0.024
    assert o["population"] == {"checked": 1, "eligible": 2, "excluded": 1}
    assert o["criterion"] == loss_audit.CRITERION and o["evidence"][0] == loss_audit.TOOL
    assert o["gate"] == loss_audit.GATE and o["producedBy"]["tool"] == loss_audit.TOOL


def test_UNWITNESSED_minutes_that_cannot_move_the_status_leave_it_and_are_named():
    """ONE CASE ONLY is UNKNOWN. At the bar with them is still a PASS, and over it without them is a FAIL."""
    under = loss_audit.night_verdict(_unseen_audit(4.0, 6.0), night_dir="/n")
    assert under["status"] == "PASS" and under["reason"] is None, under
    assert under["result"]["worn_unwitnessed_min"] == {"Ring": 6.0}
    assert under["result"]["worn_but_not_recorded_fraction_at_most"] == 0.01
    over = loss_audit.night_verdict(_unseen_audit(30.0, 20.0), night_dir="/n")
    assert over["status"] == "FAIL" and over["result"]["worn_unwitnessed_min"] == {"Ring": 20.0}, over


def test_the_UNWITNESSED_minutes_between_two_files_join_the_span_as_well():
    """They are in no file's extent. 11 min of 1000 is over the bar and 11 of 1100 is on it."""
    assert loss_audit.night_verdict(_unseen_audit(0.0, 11.0), night_dir="/n")["status"] == "UNKNOWN"
    o = loss_audit.night_verdict(_unseen_audit(0.0, 11.0, seam=100.0), night_dir="/n")
    assert o["status"] == "PASS" and o["result"]["worn_but_not_recorded_fraction_at_most"] == 0.01, o


def test_an_audit_from_before_the_UNWITNESSED_key_keeps_its_status():
    o = loss_audit.night_verdict(_audit({"Ring": (1000.0, 4.0, True)}), night_dir="/n")
    assert o["status"] == "PASS" and o["result"]["worn_unwitnessed_min"] == {}, o
    assert o["result"]["worn_but_not_recorded_fraction_at_most"] == 0.004


def test_a_night_with_no_fraction_states_no_upper_limit_for_it():
    a = _audit({"Ring": (0.0, 0.0, True)})
    a["devices"]["Gone"] = {"file": None, "night_absent": True}
    o = loss_audit.night_verdict(a, night_dir="/n")
    assert o["status"] == "UNKNOWN" and o["result"]["worn_but_not_recorded_fraction_at_most"] is None, o


def test_a_FAIL_names_the_device_and_the_cause_of_the_WORN_loss():
    """A device on its charger lost more minutes, and none of them are in the fraction that failed."""
    a = _audit({"Verity": (400.0, 1.0, True), "Polar H10": (400.0, 20.0, True)})
    a["devices"]["Verity"].update(lost_min=300.0, by_cause={"daemon:not-worn drop": 299.0})
    a["devices"]["Polar H10"].update(
        lost_min=90.0,
        by_cause={"unattributed": 70.0, "link:disconnected": 20.0},
        worn_by_cause={"link:disconnected": 20.0},
    )
    o = loss_audit.night_verdict(a, night_dir="/n")
    assert o["status"] == "FAIL"
    assert o["reason"].endswith("worst Polar H10: 20.0 min, top cause link:disconnected"), o["reason"]
    del a["devices"]["Polar H10"]["worn_by_cause"]  # an audit from before the key has only the causes of all gaps
    assert loss_audit.night_verdict(a, night_dir="/n")["reason"].endswith("20.0 min, top cause unattributed")


def test_the_audit_counts_the_UNWITNESSED_minutes_INSIDE_the_wear_only(tmp_path, monkeypatch):
    """The night has a 30 s gap that no witness judged. The part of it inside the wear is what the bar needs."""
    d = _ring_stall_night(tmp_path, witness="absent", stall_at=100, stall_s=29)
    t0 = dt.datetime(2026, 9, 22, 22, 39, 24)

    def dev(end_s, worn=True):
        end = {"at": (t0 + dt.timedelta(seconds=end_s)).isoformat()}
        monkeypatch.setattr(loss_audit, "wear_ends", lambda *_a: {"worn_end": end, "ends": []})
        monkeypatch.setattr(loss_audit, "_has_worn_evidence", lambda *_a: worn)
        return loss_audit.audit_night(d, RING_DEV, journal=lambda *a: [])["devices"]["Ring"]

    whole = dev(299)
    assert (whole["unwitnessed_min"], whole["worn_unwitnessed_min"], whole["worn_unwitnessed_seam_min"]) == (
        0.5,
        0.5,
        0.0,
    )
    cut = dev(111)
    assert (cut["unwitnessed_min"], cut["worn_unwitnessed_min"]) == (0.5, 0.2), cut
    off = dev(299, worn=False)
    assert off["worn_unwitnessed_min"] is None and off["worn_unwitnessed_seam_min"] is None


def _spied_night(tmp_path, monkeypatch, seconds):
    """A ring night of two files with 24 s between them, and no witness. `seconds` holds the answers of the
    worn cut for (the seams, all unwitnessed gaps, the unwitnessed gaps between two files)."""
    d = _ring_stall_night(tmp_path, witness="absent", stall_at=100, stall_s=29)
    first = os.path.join(d, "Wellue_O2Ring-S_S8AW2100_20260922223924_SPO2.csv")
    lines = open(first, encoding="utf-8").read().splitlines(keepends=True)
    second = os.path.join(d, "Wellue_O2Ring-S_S8AW2100_20260922224424_SPO2.csv")
    t1 = dt.datetime(2026, 9, 22, 22, 44, 47)
    with open(second, "w", encoding="utf-8") as fh:
        fh.write(lines[0])
        for sec in range(120):
            fh.write((t1 + dt.timedelta(seconds=sec)).strftime("%H:%M:%S %d/%m/%Y") + ",97,58,0\n")
    start, end = dt.datetime(2026, 9, 22, 22, 40), dt.datetime(2026, 9, 22, 22, 46)
    calls = []

    def cut(gaps, a, b):
        calls.append((len(gaps), a, b))
        return seconds[len(calls) - 1] if len(calls) <= 3 else 0.0

    monkeypatch.setattr(loss_audit, "wear_ends", lambda *_a: {"worn_end": {"at": end.isoformat()}, "ends": []})
    monkeypatch.setattr(loss_audit, "worn_start_of", lambda *_a: start)
    monkeypatch.setattr(loss_audit, "_has_worn_evidence", lambda *_a: True)
    monkeypatch.setattr(loss_audit, "inside_worn_s", cut)
    dev = loss_audit.audit_night(d, RING_DEV, journal=lambda *a: [])["devices"]["Ring"]
    return dev, calls[:3], start, end


def test_the_worn_cut_gets_BOTH_ends_and_the_gap_between_two_files_apart(tmp_path, monkeypatch):
    dev, calls, start, end = _spied_night(tmp_path, monkeypatch, [0.0, 735.0, 694.0])
    assert [g["witness"] for g in dev["gaps"]] == ["unwitnessed"] * 2, dev["gaps"]
    assert calls == [(0, start, end), (2, start, end), (1, start, end)]
    # 735 s is 12.25 min and 694 s is 11.57 min. One decimal, and 60 s in a minute.
    assert (dev["worn_unwitnessed_min"], dev["worn_unwitnessed_seam_min"]) == (12.2, 11.6)


def test_the_upper_limit_has_FOUR_decimals_and_two_devices_are_named_apart():
    a = _audit({"Ring": (700.0, 3.0, True), "Strap": (300.0, 1.0, True)})
    a["devices"]["Ring"].update(worn_unwitnessed_min=8.0, worn_unwitnessed_seam_min=0.0)
    a["devices"]["Strap"].update(worn_unwitnessed_min=4.34, worn_unwitnessed_seam_min=0.0)
    o = loss_audit.night_verdict(a, night_dir="/n", commit="abc1234")
    assert o["status"] == "UNKNOWN" and "— Ring 8.0 min, Strap 4.34 min;" in o["reason"], o["reason"]
    assert o["result"]["worn_but_not_recorded_fraction_at_most"] == 0.0163
    assert o["producedBy"]["commit"] == "abc1234"
    assert o["contributions"] == loss_audit._verdict.decomposition(
        loss_audit.CRITERION["name"], loss_audit.CRITERION["unit"], loss_audit.loss_terms(a["devices"], 1000.0, {})
    )


def test_a_loss_AT_the_bar_with_unjudged_minutes_is_UNKNOWN():
    o = loss_audit.night_verdict(_unseen_audit(10.0, 5.0), night_dir="/n")
    assert o["result"]["worn_but_not_recorded_fraction"] == loss_audit.THRESHOLD and o["status"] == "UNKNOWN", o
