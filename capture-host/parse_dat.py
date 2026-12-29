#!/usr/bin/env python3
# tepna-capture — parse_dat.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""
parse_dat.py - decode a Wellue O2Ring S recording (.dat, OXY Format-A) to CSV.

Layout (byte-exact; ported from OxyDex oxydex-dsp.js decodeO2RingBinToCSV +
oxyii.parse_oxy_trailer, and VERIFIED against a real USB 0xF3 pull):
  HEADER   : 10 bytes, skipped (real header 01 03 00 00 00 00 00 00 04 00). Carries NO absolute
             time -> start instant comes from the 14-digit filename stamp YYYYMMDDhhmmss; if absent,
             the recording stays UNDATED (no fabricated time, per house rule #2).
  SAMPLES  : 3 bytes each at 1 Hz from offset 10: [spo2 u8][pulse u8][motion u8].
  NO READING: a record with spo2==0xFF AND pulse==0xFF. A finished file ends with a run of about 10 of
             them, and total_seconds counts that run (measured, `oxy_transfer` geometry). The run ends the
             sample stream. The same record EARLIER is one second with no reading, and it keeps its place.
  TRAILER  : last 48 bytes, valid only if data[-48:][4:8] == 48 12 5a da. A CLEAN USB pull (stopped
             at the FILE_START size) DOES include it; only an over-read pull scrambles it. Optional.

The built-in self-consistency check (mean valid spo2 ~= trailer avg_spo2 +/-1; n_samples ~=
trailer total_seconds within a small margin) is the regression: passing it on a real file proves the
header offset + record layout end to end (no golden fixture needed; real .dat are not committed).

Usage:
  python parse_dat.py RECORDING.dat [-o out.csv]   # decode -> CSV + stats
  python parse_dat.py --selftest                    # offline: synthetic round-trip
"""

import argparse
import csv
import datetime
import json
import os
import sys

import oxyii
import verdict as VD
import writers

HEADER_LEN = 10
_TRAILER_LEN = 48
_SUBMAGIC = b"\x48\x12\x5a\xda"


_NO_READING = b"\xff\xff"


def _end_of_data(records: list, has_trailer: bool) -> "tuple[int, int]":
    """(index of the first record that is not data, count of SpO₂ readings behind it).

    The first no-reading record used to end every file, so one of them at 01:00 cut the rest of the night.
    With a trailer the data has a known last byte, so the end is the first no-reading record with no SpO₂
    reading behind it. WITHOUT a trailer the bytes behind that record can be a trailer that an over-read
    scrambled, and some of them look like readings. Nothing in the file separates the two cases. The first
    no-reading record then ends the data as before, and the count says what stays unread."""
    marks = [i for i, r in enumerate(records) if r[:2] == _NO_READING]
    readings = [i for i, r in enumerate(records) if 50 <= r[0] <= 100]
    if has_trailer and readings:
        marks = [i for i in marks if i > readings[-1]]
    stop = marks[0] if marks else len(records)
    return stop, sum(i > stop for i in readings)


def parse_oxy_dat(data: bytes):
    """Raw Format-A .dat -> (meta, samples, trailer). samples are 1 Hz."""
    samples: list = []
    n = len(data)
    has_trailer = n >= _TRAILER_LEN and data[-_TRAILER_LEN:][4:8] == _SUBMAGIC
    # The trailer is not samples. A file with a trailer and no end-of-data marker gave 16 false ones,
    # and the 2 % band of the count check hid them in a recording of more than 800 s.
    end = n - _TRAILER_LEN if has_trailer else n
    records = [data[off : off + 3] for off in range(HEADER_LEN, end - 2, 3)]
    stop, unread = _end_of_data(records, has_trailer)
    for s, h, mo in records[:stop]:
        gap = s == 0xFF and h == 0xFF
        samples.append(
            {
                "sec": len(samples),  # 1 Hz: seconds from start
                "spo2": s if 50 <= s <= 100 else None,  # 0/<50 = finger off / invalid
                "pulse": h if 0 < h < 0xFF else None,
                # OxyDex CSV scaling (raw byte = mo). Nobody knows what the third byte of a no-reading
                # record means, so it is not a motion.
                "motion": None if gap else mo * 2,
            }
        )
    trailer = None
    if has_trailer:
        t = data[-_TRAILER_LEN:]
        score = t[42]
        trailer = {
            "finalized": True,
            "total_seconds": t[12] | (t[13] << 8),
            "avg_spo2": oxyii.trailer_vital(t[34]),
            "min_spo2": oxyii.trailer_vital(t[35]),
            "desat_ge3": t[36],
            "desat_ge4": t[37],
            "seconds_below_90": t[39] | (t[40] << 8),
            "episodes_below_90": t[41],
            "o2_score_x10": None if score == 0xFF else score,
            "avg_hr": oxyii.trailer_vital(t[47]),
        }
    meta = {
        "header_len": HEADER_LEN,
        "sample_hz": 1,
        "n_samples": len(samples),
        "finalized": trailer is not None,
        "no_reading": sum(r[:2] == _NO_READING for r in records[:stop]),
        "readings_after_end": unread,
    }
    return meta, samples, trailer


def end_notes(meta: dict) -> list:
    """What a reader of the CSV must know about its end and its holes; empty for an ordinary file."""
    notes = []
    if meta["no_reading"]:
        notes.append(f"note: {meta['no_reading']} s inside the recording have no reading (blank in the CSV)")
    if meta["readings_after_end"]:
        notes.append(
            f"WARNING: {meta['readings_after_end']} record(s) after the end marker look like SpO₂ readings, "
            "and the file has no trailer to say whether they are. They are NOT in the CSV."
        )
    return notes


def oxy_start_dt(fname):
    """Absolute start from the 14-digit filename stamp (local civil), else None.

    THE STAMP COMES FROM `writers.file_start_stamp`, the one owner of "which digits in a capture
    filename are the stamp". The `re.search(r"(\\d{14})")` that stood here was unbounded on both
    ends, and the two readings it manufactured were measured on 2026-10-27: a fifteen-digit run
    answered with its first fourteen digits, and a date-shaped id ahead of the real stamp answered
    eighteen months early. The owner bounds the run and reads the fields from the RIGHT; its only
    year bound is `_DATE14`'s `(?:19|20)` century prefix, NOT the 1990 floor `DexClock.fileStamp`
    carries, because it never has to tell a stamp from a serial by plausibility. `strptime` below
    decides calendar validity, which is why a digit run that is not a date stays None rather than
    rolling onto a real one."""
    stamp = writers.file_start_stamp(os.path.basename(fname or ""))
    if not stamp:
        return None
    try:
        # naive datetime is intentional: device stores LOCAL CIVIL time, no TZ (house rule #2)
        return datetime.datetime.strptime(stamp, "%Y%m%d%H%M%S")  # noqa: DTZ007
    except ValueError:
        return None


def self_consistency(samples, trailer):
    """Returns (ok, list_of_notes). Validates header offset + layout on real files.

    `ok` is None when nothing was compared: no trailer, or a trailer that states no average SpO₂ while
    the sample count agrees. A count that does not agree is a finding by itself, so `ok` is then False."""
    notes = []
    if not trailer:
        return None, ["no valid trailer (unfinalized file, or wrong trailer offset)"]
    valid = [s["spo2"] for s in samples if s["spo2"] is not None]
    ok: bool | None
    if trailer["avg_spo2"] is None:
        notes.append("the trailer states no average SpO₂ (0 or 255), so the mean was not compared")
        ok = None
    elif valid:
        body_mean = sum(valid) / len(valid)
        d = abs(body_mean - trailer["avg_spo2"])
        notes.append(f"mean valid spo2 {body_mean:.1f} vs trailer avg {trailer['avg_spo2']} (|d|={d:.1f}, want <=1)")
        ok = d <= 1
    else:
        notes.append("no valid spo2 samples to compare")
        ok = False
    dn = abs(len(samples) - trailer["total_seconds"])
    # A real recording can drop a few 1 Hz samples (a 6.2 h night: 22462 stored vs 22472 s), so the
    # count check is a small percentage, not a fixed +-2 that would false-flag long files.
    tol = max(2, round(0.02 * trailer["total_seconds"]))
    notes.append(
        f"n_samples {len(samples)} vs trailer total_seconds {trailer['total_seconds']} (|d|={dn}, want <={tol})"
    )
    if dn > tol:
        ok = False
    if dn > tol and looks_like_interval(implied_interval_s(samples, trailer)):
        # Before blaming a shifted header offset, check the cheaper explanation: a sample count that
        # is a clean 1/N of total_seconds is a ring recording at an N-second `storage_interval`, not
        # a misparsed file. Reporting "header offset" for that sends a reader to the wrong place.
        n = round(implied_interval_s(samples, trailer))
        notes.append(
            f"the sample count is 1/{n} of total_seconds — this reads as a ring set to "
            f"storage_interval={n}s, NOT a shifted header offset"
        )
    return ok, notes


# ── tepna.verdict/1 — self-consistency as ONE object (VERDICT-CONTRACT wave 2) ───────────────────
# `self_consistency` applies two pre-stated bands (|mean SpO₂ − trailer avg| ≤ 1 %, |n − total_seconds|
# ≤ max(2, 2 %)); the object's criterion is the COUNT of bands violated, ≤ 0, with each band and its
# measured value in `result` — one criterion cannot carry two thresholds, and picking one would hide
# the other. Population: the samples the mean was taken over (a `None` SpO₂ is excluded, §∅). No
# trailer ⇒ NOT_RUN: there is no witness to compare against, which is not a disagreement.
VERDICT_GATE = "parse-dat-self-consistency"
VERDICT_CRITERION = {"name": "bands_violated", "threshold": 0, "unit": "bands", "direction": "lte"}
SPO2_MEAN_TOL = 1  # % SpO₂ — the band `self_consistency` applies to |mean − trailer avg|


def _count_tol(total_seconds: int) -> int:
    return max(2, round(0.02 * total_seconds))


def consistency_verdict(samples, trailer, path: str = "<dat>") -> dict:
    """PURE over what `parse_oxy_dat` returned: PASS both bands hold · FAIL a band is violated (the
    consistency notes are the reason) · UNKNOWN the count band holds and the trailer states no average
    SpO₂ to compare with · NOT_RUN no valid trailer."""
    n = len(samples)
    valid = [x["spo2"] for x in samples if x["spo2"] is not None]
    pop = {"checked": len(valid), "eligible": n, "excluded": n - len(valid)}
    ev = ["capture-host/parse_dat.py", path]
    if not trailer:
        # VRD-parse-dat-2: nothing was compared against anything, so nothing was checked.
        return VD.make(
            gate=VERDICT_GATE,
            status="NOT_RUN",
            population={"checked": 0, "eligible": n, "excluded": n},
            criterion=VERDICT_CRITERION,
            result=None,
            evidence=ev,
            tool="capture-host/parse_dat.py",
            reason="no valid 48-byte trailer — nothing to compare the samples against",
        )
    _ok, notes = self_consistency(samples, trailer)
    # ONE VALUE decides the band and is reported: `ok` (self_consistency) tests the unrounded mean, and a
    # rounded mean can land on the other side of the tolerance, so a FAIL could show `bands_violated` 0.
    raw_mean = sum(valid) / len(valid) if valid else None
    mean = round(raw_mean, 2) if raw_mean is not None else None
    avg = trailer["avg_spo2"]
    mean_ok = avg is None or (raw_mean is not None and abs(raw_mean - avg) <= SPO2_MEAN_TOL)
    result = {
        "spo2_mean": mean,
        "trailer_avg_spo2": avg,
        "spo2_mean_tol": SPO2_MEAN_TOL,
        "n_samples": n,
        "trailer_total_seconds": trailer["total_seconds"],
        "n_tol": _count_tol(trailer["total_seconds"]),
        "bands_violated": (0 if mean_ok else 1)
        + (0 if abs(n - trailer["total_seconds"]) <= _count_tol(trailer["total_seconds"]) else 1),
    }
    # A band with nothing to compare is not a band that holds, so it cannot give a PASS.
    status = "FAIL" if result["bands_violated"] else "UNKNOWN" if avg is None else "PASS"
    return VD.make(
        gate=VERDICT_GATE,
        status=status,
        population=pop,
        criterion=VERDICT_CRITERION,
        result=result,
        evidence=ev,
        tool="capture-host/parse_dat.py",
        reason=None if status == "PASS" else "; ".join(notes),
    )


def verdict_sample() -> dict:
    """The object the adoption gate reads (`--verdict-sample`): the synthetic .dat, no corpus."""
    data, _n, _avg = _build_synthetic_dat()
    _meta, samples, trailer = parse_oxy_dat(data)
    return consistency_verdict(samples, trailer, "<synthetic .dat>")


# The largest ratio still read as a recording cadence. The ring's `storage_interval` byte can hold
# 0-255, but a ratio far above a minute is not a slow recorder — it is a file whose sample count and
# trailer disagree for some other reason (a shifted header offset, a truncated pull). Bounding this
# is what keeps a cadence explanation from swallowing every count mismatch: total_seconds=999 against
# one sample must still read as "something is wrong", not as "999s per sample".
_MAX_PLAUSIBLE_INTERVAL_S = 60


def implied_interval_s(samples, trailer):
    """Seconds per sample implied by the trailer, or None when it cannot be told.

    🔴 THE .dat FILE DOES NOT RECORD ITS OWN CADENCE. `parse_oxy_dat` reports `sample_hz: 1` because
    1 s is the ring's shipped `storage_interval`, not because the file says so — the 10-byte header
    carries no rate field. And that setting is WRITABLE: `oxyii.SET_CONFIG_FIELDS` exposes it as
    `interval` (write-field 10, read-byte 8) and `ring_config.py` can set it. A ring reconfigured to
    2 s would produce a file this module timestamps at half speed — every absolute time in the CSV
    wrong by a growing offset, and nothing anywhere saying so.

    The trailer's `total_seconds` is the only independent witness in the file. It is a witness, not a
    guarantee: it is absent on unfinalised pulls, and a recording that dropped samples reads slightly
    high. So this returns a RATIO for the caller to judge — never a corrected timestamp.
    """
    if not samples or not trailer:
        return None
    total = trailer.get("total_seconds")
    if not total:
        return None
    return total / len(samples)


def looks_like_interval(ratio):
    """True when a sample-count ratio reads as a deliberate recording cadence rather than a fault.

    Wants a clean near-integer at least 2 and no larger than a minute. 1.0 is the ordinary case and
    is not "an interval"; 999 is a broken file, not a slow one."""
    if ratio is None or ratio < 1.5 or ratio > _MAX_PLAUSIBLE_INTERVAL_S:
        return False
    return abs(ratio - round(ratio)) <= 0.05 * round(ratio)


def csv_interval_s(samples, trailer) -> float:
    """The seconds per sample a CSV of this recording is written at: the trailer's cadence, else 1.0.

    ONE OWNER, because two callers write a CSV. The CLI below scaled the times and `o2ring._emit_csv` did
    not, so one recording of a ring at `storage_interval=2` gave two CSV files with different clocks."""
    ratio = implied_interval_s(samples, trailer)
    if ratio is None or not looks_like_interval(ratio):
        return 1.0
    return float(round(ratio))


def write_csv(path, samples, start_dt, interval_s=1.0):
    with open(path, "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["sec", "time", "spo2", "pulse", "motion"])
        for s in samples:
            sec = s["sec"] * interval_s
            sec = int(sec) if float(sec).is_integer() else sec
            t = (start_dt + datetime.timedelta(seconds=sec)).isoformat() if start_dt else ""
            w.writerow(
                [
                    sec,
                    t,
                    "" if s["spo2"] is None else s["spo2"],
                    "" if s["pulse"] is None else s["pulse"],
                    "" if s["motion"] is None else s["motion"],
                ]
            )


def _build_synthetic_dat():
    """Construct a valid Format-A .dat with a known trailer for round-trip testing."""
    import random

    random.seed(1)
    spo2_vals, pulse_vals = [], []
    body = bytearray(b"\x00" * HEADER_LEN)  # 10-byte header
    n = 120
    below90 = 0
    for i in range(n):
        s = 88 if i in (40, 41, 42, 80) else random.randint(94, 99)  # a few dips
        h = random.randint(58, 72)
        mo = random.randint(0, 5)
        spo2_vals.append(s)
        pulse_vals.append(h)
        if s < 90:
            below90 += 1
        body += bytes([s, h, mo])
    body += b"\xff\xff\x00"  # terminator
    avg = round(sum(spo2_vals) / len(spo2_vals))
    t = bytearray(48)
    t[4:8] = _SUBMAGIC
    t[12] = n & 0xFF
    t[13] = (n >> 8) & 0xFF
    t[34] = avg
    t[35] = min(spo2_vals)
    t[36] = 3
    t[37] = 1
    t[39] = below90 & 0xFF
    t[40] = (below90 >> 8) & 0xFF
    t[41] = 1
    t[42] = 78  # score 7.8
    t[47] = round(sum(pulse_vals) / len(pulse_vals))
    return bytes(body) + bytes(t), n, avg


def selftest():  # pragma: no cover  (offline self-demo; see tests/ for coverage)
    data, n, avg = _build_synthetic_dat()
    meta, samples, trailer = parse_oxy_dat(data)
    ok = True
    ok &= meta["n_samples"] == n
    print(f"n_samples {meta['n_samples']} (expect {n}) -> {'OK' if meta['n_samples'] == n else 'FAIL'}")
    ok &= trailer is not None and trailer["total_seconds"] == n
    print(
        f"trailer total_seconds {trailer['total_seconds'] if trailer else None} "
        f"(expect {n}) -> {'OK' if trailer and trailer['total_seconds'] == n else 'FAIL'}"
    )
    ok &= trailer["avg_spo2"] == avg
    print(f"trailer avg_spo2 {trailer['avg_spo2']} (expect {avg})")
    c_ok, notes = self_consistency(samples, trailer)
    for nline in notes:
        print("  consistency:", nline)
    ok &= bool(c_ok)
    print(f"self-consistency -> {'OK' if c_ok else 'FAIL'}")
    dt = oxy_start_dt("20260830132000.dat")
    ok &= dt == datetime.datetime(2026, 8, 30, 13, 20, 0)  # noqa: DTZ001 (local civil)
    print(f"oxy_start_dt('20260830132000.dat') = {dt} -> {'OK' if dt else 'FAIL'}")
    print("SELFTEST", "PASS" if ok else "FAIL")
    return 0 if ok else 1


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("dat", nargs="?", help="path to a .dat recording")
    ap.add_argument("-o", "--out", help="output CSV path (default: <dat>.csv)")
    ap.add_argument("--selftest", action="store_true")
    ap.add_argument(
        "--verdict-sample",
        action="store_true",
        help="print one tepna.verdict/1 object over the synthetic .dat and exit (the adoption gate reads this)",
    )
    a = ap.parse_args()
    if a.verdict_sample:
        print(json.dumps(verdict_sample(), indent=1))
        sys.exit(0)
    if a.selftest:
        sys.exit(selftest())
    if not a.dat:
        ap.error("provide a .dat file or --selftest")

    with open(a.dat, "rb") as fh:
        data = fh.read()
    meta, samples, trailer = parse_oxy_dat(data)
    start_dt = oxy_start_dt(a.dat)  # None if no valid 14-digit stamp; never fabricated
    if start_dt is None:
        print(
            "note: no valid 14-digit stamp in filename; recording left UNDATED "
            "(time column shows sec-offset only). No start time is fabricated."
        )

    out = a.out or (os.path.splitext(a.dat)[0] + ".csv")
    # The file states no cadence, so 1 s is an ASSUMPTION and is printed as one. The trailer is the
    # only witness that can contradict it; when it does, scale rather than emit wrong absolute times.
    interval_s = csv_interval_s(samples, trailer)
    if interval_s != 1.0:
        print(
            f"WARNING: the trailer implies {interval_s:g}s per sample, not 1s — this ring was "
            f"recording at storage_interval={interval_s:g}s. Times are scaled to match; a reader "
            f"that assumed 1 Hz would have every timestamp wrong by a growing offset."
        )
    write_csv(out, samples, start_dt, interval_s)
    cadence = (
        "1 s/sample assumed — the file carries no cadence"
        if interval_s == 1.0
        else f"{interval_s:g} s/sample, from the trailer"
    )
    print(f"decoded {meta['n_samples']} samples ({cadence}) -> {out}")
    for note in end_notes(meta):
        print(note)
    if trailer:
        print("trailer stats:")
        for k, v in trailer.items():
            print(f"  {k}: {v}")
        c_ok, notes = self_consistency(samples, trailer)
        print(f"self-consistency: {'NOT COMPARED' if c_ok is None else 'PASS' if c_ok else 'CHECK'}")
        for nline in notes:
            print("  -", nline)
        if c_ok is False and interval_s == 1.0:
            print(
                "  ^ if this fails on a real off-body pull, the FILE_DATA header offset "
                "likely differs from the export format (samples shifted by a constant)."
            )
    else:
        print(
            "no valid 48-byte trailer (file may be unfinalized, or an over-read USB pull "
            "scrambled it). Sample decode still written."
        )
    # One line, the object, after the prose — the verdict a machine reads (VERDICT-CONTRACT §1).
    print(json.dumps(consistency_verdict(samples, trailer, a.dat)))


if __name__ == "__main__":  # pragma: no cover
    main()
