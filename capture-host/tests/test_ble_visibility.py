# tepna-capture — tests/test_ble_visibility.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# The invariant under test is the one the journal violates: a count is never recorded without its
# denominator, and "could not look" is never merged into "looked and found nothing".

import json

import ble_visibility as bv

CPAP = "AA:BB:CC:DD:E0:29"
OTHER = "AA:BB:CC:DD:EE:FF"


def _rec(when, **adapters):
    return bv.make_record(when, adapters, [CPAP])


def _ok(devices):
    return {"devices": devices}


def test_a_seen_target_records_its_rssi():
    r = _rec("t0", hci0=_ok({CPAP: -40, OTHER: -70}))
    assert r["adapters"]["hci0"]["targets"][CPAP] == -40
    assert r["adapters"]["hci0"]["devices_seen"] == 2


def test_an_unseen_target_is_recorded_as_an_explicit_none():
    """An absent key and a device that was not seen must not read identically."""
    r = _rec("t0", hci0=_ok({OTHER: -70}))
    assert CPAP in r["adapters"]["hci0"]["targets"]
    assert r["adapters"]["hci0"]["targets"][CPAP] is None


def test_the_denominator_is_recorded_even_when_the_target_is_absent():
    """The whole point: 'saw nothing' and 'scanned nothing' must be distinguishable later."""
    r = _rec("t0", hci0=_ok({}), hci2=_ok({OTHER: -70}))
    assert r["adapters"]["hci0"]["devices_seen"] == 0
    assert r["adapters"]["hci2"]["devices_seen"] == 1


def test_target_matching_is_case_insensitive():
    r = bv.make_record("t0", {"hci0": _ok({CPAP.lower(): -40})}, [CPAP.lower()])
    assert r["adapters"]["hci0"]["targets"][CPAP] == -40


def test_a_failed_scan_records_the_error_and_no_denominator():
    r = _rec("t0", hci0={"error": "adapter down"})
    assert r["adapters"]["hci0"]["error"] == "adapter down"
    assert r["adapters"]["hci0"]["devices_seen"] is None
    assert r["adapters"]["hci0"]["targets"] == {}


def test_record_carries_a_version_and_a_timestamp():
    r = _rec("2026-09-04T21:00:00Z", hci0=_ok({}))
    assert r["v"] == bv.RECORD_VERSION
    assert r["t"] == "2026-09-04T21:00:00Z"


def test_round_trip_through_a_file(tmp_path):
    p = tmp_path / "vis.jsonl"
    bv.append_record(str(p), _rec("t0", hci0=_ok({CPAP: -40})))
    bv.append_record(str(p), _rec("t1", hci0=_ok({})))
    assert [r["t"] for r in bv.read_records(str(p))] == ["t0", "t1"]


def test_a_truncated_final_line_does_not_lose_the_history(tmp_path, capsys):
    """A killed process leaves a partial line; that must cost one record, not all of them."""
    p = tmp_path / "vis.jsonl"
    bv.append_record(str(p), _rec("t0", hci0=_ok({CPAP: -40})))
    with open(p, "a", encoding="utf-8") as fh:
        fh.write('{"v": 1, "t": "t1", "adap')
    assert [r["t"] for r in bv.read_records(str(p))] == ["t0"]
    err = capsys.readouterr().err
    assert "line 2 is not JSON" in err  # says WHAT it hid, never drops it silently
    assert "SKIPPED" in err


def test_blank_lines_are_ignored(tmp_path, capsys):
    p = tmp_path / "vis.jsonl"
    bv.append_record(str(p), _rec("t0", hci0=_ok({})))
    with open(p, "a", encoding="utf-8") as fh:
        fh.write("\n\n")
    assert len(bv.read_records(str(p))) == 1
    assert capsys.readouterr().err == ""  # a blank line hides nothing, so it warns nothing


def test_visibility_reports_a_rate_over_completed_scans():
    recs = [_rec("t0", hci0=_ok({CPAP: -40})), _rec("t1", hci0=_ok({OTHER: -70})), _rec("t2", hci0=_ok({CPAP: -44}))]
    st = bv.visibility(recs, CPAP)["hci0"]
    assert st["scans_ok"] == 3
    assert st["seen"] == 2
    assert st["rate"] == 2 / 3
    assert st["median_rssi"] == -42


def test_failed_scans_are_excluded_from_the_rate_not_counted_as_misses():
    """'Could not look' merged into 'looked and found nothing' is how a blind gate reads clean."""
    recs = [_rec("t0", hci0=_ok({CPAP: -40})), _rec("t1", hci0={"error": "busy"}), _rec("t2", hci0={"error": "busy"})]
    st = bv.visibility(recs, CPAP)["hci0"]
    assert st["scans_ok"] == 1
    assert st["scans_failed"] == 2
    assert st["seen"] == 1
    assert st["rate"] == 1.0


def test_an_adapter_with_only_failed_scans_has_no_rate_at_all():
    st = bv.visibility([_rec("t0", hci0={"error": "down"})], CPAP)["hci0"]
    assert st["scans_ok"] == 0
    assert st["rate"] is None
    assert st["median_rssi"] is None
    assert st["median_devices_seen"] is None


def test_the_2026_09_04_shape_is_recoverable_from_the_log():
    """hci0 completes scans, enumerates plenty of devices, and never sees the CPAP.

    This is exactly the state that took an hour and three wrong hypotheses to reach live.
    """
    recs = [_rec("t%d" % i, hci0=_ok({OTHER: -70}), hci2=_ok({CPAP: -40, OTHER: -70})) for i in range(20)]
    stats = bv.visibility(recs, CPAP)
    assert stats["hci0"]["seen"] == 0 and stats["hci0"]["scans_ok"] == 20
    assert stats["hci0"]["median_devices_seen"] == 1
    assert stats["hci2"]["rate"] == 1.0
    report = bv.format_visibility(stats, CPAP)
    assert "0/20 (0%)" in report
    assert "BLIND: hci0" in report
    assert "tepna-btreset.sh" in report


def test_a_healthy_adapter_is_not_called_blind():
    recs = [_rec("t0", hci0=_ok({CPAP: -40}))]
    report = bv.format_visibility(bv.visibility(recs, CPAP), CPAP)
    assert "BLIND" not in report
    assert "1/1 (100%)" in report


def test_an_adapter_that_never_completed_a_scan_is_not_called_blind():
    """Never looked is not the same as looked and never saw — it must not trip the BLIND banner."""
    recs = [_rec("t0", hci0={"error": "down"})]
    report = bv.format_visibility(bv.visibility(recs, CPAP), CPAP)
    assert "BLIND" not in report
    assert "no completed scan" in report
    assert "1 scan(s) FAILED" in report


# ── the wedge diagnosis reads the device count (API sweep, 2026-12-13) ──────────────────────────────
def _blind(median_devices_seen):
    """One adapter that completed 3 scans and never saw the target, with the given device-count median."""
    return {
        "scans_ok": 3,
        "scans_failed": 0,
        "seen": 0,
        "rate": 0.0,
        "median_rssi": None,
        "median_devices_seen": median_devices_seen,
        "devices_seen_unreported": 3 if median_devices_seen is None else 0,
    }


def test_a_blind_radio_that_found_NOTHING_is_not_called_a_per_device_wedge():
    report = bv.format_visibility(bv.visibility([_rec("t%d" % i, hci0=_ok({})) for i in range(3)], CPAP), CPAP)
    assert "BLIND: hci0" in report
    assert "hci0 found no device at all" in report
    assert "wedge, not range" not in report and "tepna-btreset.sh" not in report


def test_a_blind_radio_with_NO_device_count_claims_no_diagnosis():
    report = bv.format_visibility({"hci0": _blind(None)}, CPAP)
    assert "BLIND: hci0" in report
    assert "hci0 reported no device count" in report
    assert "tepna-btreset.sh" not in report and "found no device at all" not in report


def test_each_blind_radio_takes_the_diagnosis_its_own_count_supports():
    report = bv.format_visibility({"hci0": _blind(2), "hci1": _blind(0), "hci2": _blind(None)}, CPAP)
    assert "BLIND: hci0, hci1, hci2 completed scans" in report
    assert "  hci0 enumerate(s) other devices but never this one." in report
    assert "  hci1 found no device at all" in report
    assert "  hci2 reported no device count" in report


def test_empty_history_says_so_rather_than_printing_a_clean_table():
    assert "nothing has been collected" in bv.format_visibility({}, CPAP)


def test_report_shows_rssi_and_device_counts_when_known():
    recs = [_rec("t0", hci0=_ok({CPAP: -40, OTHER: -70}))]
    report = bv.format_visibility(bv.visibility(recs, CPAP), CPAP)
    assert "-40" in report
    assert "2" in report.split("\n")[2]


# ── cases the mutation gate named, each one an input the fixtures could not produce ────────────


def test_records_are_written_with_sorted_keys(tmp_path):
    """Stable key order keeps a diff of the log readable and its lines comparable."""
    p = tmp_path / "vis.jsonl"
    bv.append_record(str(p), {"v": 1, "t": "t0", "adapters": {}, "a": 1})
    line = p.read_text(encoding="utf-8").strip()
    keys = [seg.split('"')[1] for seg in line.split(": ")[:-1]]
    assert keys == sorted(keys)


def test_an_errored_adapter_does_not_stop_the_others_in_the_same_record():
    rec = bv.make_record("t0", {"hci0": {"error": "down"}, "hci2": _ok({CPAP: -40})}, [CPAP])
    stats = bv.visibility([rec], CPAP)
    assert stats["hci0"]["scans_failed"] == 1
    assert stats["hci2"]["seen"] == 1


def test_a_result_with_neither_devices_nor_error_is_an_empty_scan():
    r = bv.make_record("t0", {"hci0": {}}, [CPAP])
    assert r["adapters"]["hci0"]["devices_seen"] == 0
    assert r["adapters"]["hci0"]["targets"] == {CPAP: None}


def test_a_record_without_adapters_is_skipped_not_crashed():
    assert bv.visibility([{"v": 1, "t": "t0"}], CPAP) == {}


def test_an_adapter_entry_without_targets_counts_as_a_completed_blind_scan():
    stats = bv.visibility([{"adapters": {"hci0": {"devices_seen": 3}}}], CPAP)
    assert stats["hci0"]["scans_ok"] == 1
    assert stats["hci0"]["seen"] == 0


def test_a_scan_that_saw_zero_devices_is_recorded_as_zero_not_one():
    """`or 0` vs `or 1`: an empty scan must not be inflated into a device."""
    stats = bv.visibility([{"adapters": {"hci0": {"devices_seen": 0, "targets": {}}}}], CPAP)
    assert stats["hci0"]["median_devices_seen"] == 0


def test_a_bad_line_in_the_MIDDLE_does_not_discard_the_rest(tmp_path, capsys):
    """The truncation test puts the bad line last, so it cannot tell `continue` from `break`."""
    p = tmp_path / "vis.jsonl"
    bv.append_record(str(p), _rec("t0", hci0=_ok({CPAP: -40})))
    with open(p, "a", encoding="utf-8") as fh:
        fh.write("{not json\n")
    bv.append_record(str(p), _rec("t2", hci0=_ok({CPAP: -41})))
    assert [r["t"] for r in bv.read_records(str(p))] == ["t0", "t2"]
    assert "line 2 is not JSON" in capsys.readouterr().err


def test_a_blank_line_in_the_MIDDLE_does_not_discard_the_rest(tmp_path):
    """Same trap as the bad-line case, one branch over: a trailing blank cannot tell
    `continue` from `break`, because there is nothing after it to lose."""
    p = tmp_path / "vis.jsonl"
    bv.append_record(str(p), _rec("t0", hci0=_ok({CPAP: -40})))
    with open(p, "a", encoding="utf-8") as fh:
        fh.write("\n")
    bv.append_record(str(p), _rec("t2", hci0=_ok({CPAP: -41})))
    assert [r["t"] for r in bv.read_records(str(p))] == ["t0", "t2"]


def test_cli_prints_the_digest(tmp_path, capsys):
    p = tmp_path / "vis.jsonl"
    bv.append_record(str(p), _rec("t0", hci0=_ok({OTHER: -70}), hci2=_ok({CPAP: -40})))
    assert bv.main([str(p), CPAP]) == 0
    out = capsys.readouterr().out
    assert "BLIND: hci0" in out
    assert "1/1 (100%)" in out
    assert CPAP in out  # the target must reach the digest, not just the stats


def test_cli_usage_names_both_arguments(capsys):
    assert bv.main([]) == 2
    assert bv.main(["only-one-arg"]) == 2
    assert "usage: ble_visibility.py <records.jsonl> <MAC>" in capsys.readouterr().err


def test_cli_is_loud_when_the_log_cannot_be_read(tmp_path, capsys):
    rc = bv.main([str(tmp_path / "absent.jsonl"), CPAP])
    assert rc == 1
    err = capsys.readouterr().err
    assert "cannot read" in err
    assert "absent.jsonl" in err  # names the PATH it could not read, not the MAC
    assert CPAP not in err
    assert "visibility of" not in err


def test_a_scan_that_REPORTED_NO_COUNT_is_not_a_scan_that_saw_nothing():
    """🔴 `st["devices_seen"].append(info.get("devices_seen") or 0)` turned a scan with no reported count
    into a scan that SAW NOTHING — and "0 devices in range" is a real, alarming observation about an
    adapter, which is exactly the reading a fabricated 0 steals. A 0 dragged into the median also pulls it
    toward an adapter being blind.

    ⚠️ REACHABLE ONLY ACROSS THE STORAGE BOUNDARY, which is the point. `make_record` sets `devices_seen`
    unconditionally (`len(seen)`, or an explicit None on the error path that `continue`s before the
    append), so today's writer cannot produce this. But `summarize` reads records back with `json.loads`
    from the JSONL, and a file holds whatever the code that wrote it wrote — an older version, or a torn
    line. A single-writer guarantee holds in memory and expires at the file.

    The absence is now None in the series, the median is over the MEASURED scans only, and the count of
    unreported scans travels beside it (§∅: reduced coverage annotates, with its n)."""
    recs = [
        {"adapters": {"hci0": {"targets": {CPAP: -40}, "devices_seen": 10}}},
        {"adapters": {"hci0": {"targets": {CPAP: -41}, "devices_seen": 12}}},
        {"adapters": {"hci0": {"targets": {CPAP: -42}}}},  # NO count reported — an older/torn record
    ]
    stats = bv.visibility(recs, CPAP)
    st = stats["hci0"]
    assert st["scans_ok"] == 3, st
    assert st["median_devices_seen"] == 11, (
        f"the median must be over the two MEASURED scans (10, 12) — a fabricated 0 drags it to 10: "
        f"{st['median_devices_seen']}"
    )
    assert st["devices_seen_unreported"] == 1, st
    text = bv.format_visibility(stats, CPAP)
    assert "reported NO device count" in text, text


def test_a_CLEAN_adapter_carries_NEITHER_exclusion_suffix():
    """🔴 THE TWO SURVIVORS THIS KILLS, both in `format_visibility` and both the same shape: a conditional
    suffix forced on. CI's diff-scoped gate named them as
    `(st["scans_failed"]) or True` and `(st["devices_seen_unreported"]) or True`.

    Every render test above feeds a stats dict where at least one suffix SHOULD appear, or asserts only
    what is present — so nothing observed the suffixes being ABSENT, and a clause emitted unconditionally
    passed them all. The distinguishing input is therefore the boring one: a clean adapter, zero failed
    scans and zero unreported counts, where both clauses must stay silent.

    ⚠️ AND IT IS AN ABSENCE ASSERTION ON PURPOSE. "(0 scan(s) FAILED — excluded)" on a healthy adapter is
    not cosmetic: the whole point of the suffix is that it names a DENOMINATOR the median excluded, so a
    line claiming an exclusion that did not happen misreports the basis of the number beside it."""
    stats = {
        "hci0": {
            "scans_ok": 10,
            "scans_failed": 0,
            "seen": 10,
            "rate": 1.0,
            "median_rssi": -40,
            "median_devices_seen": 3,
            "devices_seen_unreported": 0,
        }
    }
    line = bv.format_visibility(stats, CPAP)
    assert "FAILED" not in line, f"no scan failed, so no exclusion may be claimed: {line}"
    assert "reported NO device count" not in line, f"every scan reported a count: {line}"


def test_a_parseable_NON_OBJECT_history_line_is_skipped_AND_reported(tmp_path, capsys):
    """🔴 `read_records`'s docstring promised to "skip unparseable lines rather than failing the whole
    history on one bad write" — and a line that PARSES but is not an object slipped past it: `42` was
    appended, and `visibility()` then raised `AttributeError: 'int' object has no attribute 'get'`.
    Measured on main before the gate.

    ⚠️ THE WORST PART WAS THE DIVISION OF LABOUR: the reader survived the bad line and the CONSUMER
    died on it, so the function that could name the offending file and line number is not the one that
    fails. The traceback pointed at `.get` on an int, two modules away from the line that caused it.

    AND IT IS REPORTED, not dropped, because this module already decided that question for the
    unparseable case: skipping quietly makes the history under-report by an unknown amount. A record
    that is JSON but not an object is exactly as missing from the digest as one that would not parse."""
    p = tmp_path / "h.jsonl"
    p.write_text(
        "42\n" + json.dumps({"adapter": "hci0", "scan_ok": True, "devices_seen": 3, "seen": []}) + "\n",
        encoding="utf-8",
    )
    recs = bv.read_records(str(p))
    assert [type(r).__name__ for r in recs] == ["dict"], f"the non-object was read: {recs}"
    err = capsys.readouterr().err
    assert "line 1" in err and "not an object" in err, f"the skip must name the line: {err!r}"
    assert "(int)" in err, f"and the type it actually found, so the writer can be fixed: {err!r}"
    # the consumer that used to die now runs
    bv.visibility(recs, "Lumis")


def test_the_records_AROUND_a_foreign_line_survive_it(tmp_path, capsys):
    """The ordering half: a foreign line between two real records must not cost the records around it.
    Losing the history to one bad write is the failure the docstring exists to prevent, and a type gate
    must not reintroduce it from the other side."""
    p = tmp_path / "h.jsonl"
    rows = [
        json.dumps({"adapter": "hci0", "scan_ok": True, "devices_seen": 1, "seen": []}),
        '"a string record"',
        json.dumps({"adapter": "hci1", "scan_ok": True, "devices_seen": 2, "seen": []}),
    ]
    p.write_text("\n".join(rows) + "\n", encoding="utf-8")
    recs = bv.read_records(str(p))
    assert [r["adapter"] for r in recs] == ["hci0", "hci1"], recs
    assert "(str)" in capsys.readouterr().err


def test_the_blind_digest_reads_whole_with_two_radios_in_each_diagnosis():
    """Each diagnosis line names its radios with ", " and the digest joins its lines with a bare newline.
    One radio per diagnosis cannot see the separator, so two radios sit in each."""
    stats = {
        a: _blind(n) for a, n in (("hci0", 2), ("hci1", 3), ("hci2", 0), ("hci3", 0), ("hci4", None), ("hci5", None))
    }
    lines = bv.format_visibility(stats, "TARGET").split("\n")
    assert lines[0] == "visibility of TARGET"
    assert "  hci0, hci1 enumerate(s) other devices but never this one. That is a bluez" in lines
    assert "  hci2, hci3 found no device at all, so this is no per-device wedge." in lines
    assert "  hci4, hci5 reported no device count, so this digest cannot tell a" in lines


def test_an_error_with_an_EMPTY_message_is_a_failed_scan_and_never_a_blind_one():
    """U27-2 (Dipper #19466): `str(asyncio.TimeoutError())` is "", so the failure read as 0 devices seen."""
    recs = [_rec("t%d" % i, hci0={"error": str(TimeoutError())}, hci1=_ok({CPAP: -60})) for i in range(3)]
    assert recs[0]["adapters"]["hci0"] == {"error": bv.NO_ERROR_TEXT, "devices_seen": None, "targets": {}}
    assert bv.NO_ERROR_TEXT == "the scan failed and gave no error text"
    st = bv.visibility(recs, CPAP)
    assert (st["hci0"]["scans_ok"], st["hci0"]["scans_failed"], st["hci0"]["rate"]) == (0, 3, None)
    assert (st["hci1"]["scans_ok"], st["hci1"]["scans_failed"]) == (3, 0)


def test_a_PERSISTED_empty_error_is_read_as_a_failure():
    """The history holds records that an older writer wrote, so the reader tests the same thing."""
    old = {"adapters": {"hci0": {"error": "", "devices_seen": None, "targets": {}}}}
    st = bv.visibility([old, old], CPAP)["hci0"]
    assert (st["scans_ok"], st["scans_failed"]) == (0, 2)
