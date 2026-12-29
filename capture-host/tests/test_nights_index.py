# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""nights_index — the per-night, per-analyzer index behind the monitor's Ledger and Capture pages.
Built on a synthetic captures tree with the box's real file layouts: ISO-stamped Polar streams, the
O2Ring's DMY `_SPO2.csv`, an EDF whose header states its span, and the two CPAP trees keyed by date."""

import datetime as _dt
import json
import os

import pytest

import nightqc
import nights_index as ni

ISO_ROWS = (
    "Phone timestamp;sensor timestamp [ns];v\n"
    + "\n".join(f"2026-09-19T22:00:{s:02d}.000;{s};{s}" for s in range(0, 40))
    + "\n"
)


def _iso_rows(night="2026-09-19"):
    """`ISO_ROWS` on the night's OWN date, which is what a real capture writes.

    The rows used to be hard-coded to 2026-09-19 while `_night`'s session stamp followed the folder, so a
    fixture night of 2026-09-20 held files whose last row sat a day BEFORE their own session start. The
    `mtime` span end hid it; the measured end does not, and a span whose end precedes its start is not a
    fixture a listing test can reason about."""
    return (
        "Phone timestamp;sensor timestamp [ns];v\n"
        + "\n".join(f"{night}T22:00:{s:02d}.000;{s};{s}" for s in range(0, 40))
        + "\n"
    )


def _w(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(text)


def _edf(path, records=120, dur_s=30.0):
    hdr = bytearray(b" " * 256)
    hdr[236:244] = f"{records:<8d}".encode()
    hdr[244:252] = f"{dur_s:<8g}".encode()
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as fh:
        fh.write(bytes(hdr))


def _night(root, night="2026-09-19", *, h10=True, verity=True, ring=True, cpap=True):
    """⚠️ THE SESSION STAMP NOW FOLLOWS THE FOLDER, and before 2026-10-10 it did not: every file was
    written with a hard-coded `20260919220000` whatever `night` said. Under folder-keyed row identity
    that was invisible — the row came from the folder's NAME. Under `(night band, recording start)` the
    STAMP decides, so three folders all claiming 2026-09-19 22:00 collapsed into one row and three
    listing tests failed. Real captures cannot be in this state: `writers.night_dir()` files a session's
    files under its own start date, which is the property this fixture now reproduces."""
    d = os.path.join(root, "captures", night)
    os.makedirs(d, exist_ok=True)
    stamp = f"{night.replace('-', '')}220000"
    rows = _iso_rows(night)
    y, mo, dy = night.split("-")
    nxt = (_dt.date(int(y), int(mo), int(dy)) + _dt.timedelta(days=1)).strftime("%d/%m/%Y")
    if h10:
        for s in ("ECG", "ACC", "HR", "RR"):
            _w(os.path.join(d, f"Polar_H10_02849638_{stamp}_{s}.txt"), rows)
    if verity:
        for s in ("PPG", "PPI", "ACC"):
            _w(os.path.join(d, f"Polar_VeritySense_0C301E3F_{stamp}_{s}.txt"), rows)
    if ring:
        _w(
            os.path.join(d, f"Wellue_O2Ring-S_S8AW2100_{stamp}_SPO2.csv"),
            # One row each minute for 7 h. Two rows 7 h apart hold no recorded time (Tern #30325).
            "Time,Oxygen Level,Pulse Rate,Motion\n"
            + "".join(
                f"{m // 60 % 24:02d}:{m % 60:02d}:27 {f'{dy}/{mo}/{y}' if m < 1440 else nxt},91,65,0\n"
                for m in range(1365, 1786)
            ),
        )
        _w(os.path.join(d, f"Wellue_O2Ring-S_S8AW2100_{stamp}_PPG.txt"), rows)
    if cpap:
        _edf(os.path.join(root, "captures", "cpap-ble", "DATALOG", night.replace("-", ""), "20260919_220000_BRP.edf"))
    return d


# ── stamps ───────────────────────────────────────────────────────────────────────────────────────
def test_parse_stamp_reads_iso_and_the_o2ring_dmy_layout_and_refuses_the_rest():
    assert ni.parse_stamp("2026-09-19T22:45:27.953;;1").isoformat() == "2026-09-19T22:45:27"
    assert ni.parse_stamp("22:45:27 19/09/2026,91,65,0").isoformat() == "2026-09-19T22:45:27"
    assert ni.parse_stamp("Time,Oxygen Level") is None
    assert ni.parse_stamp("22:45:27 99/99/2026,91") is None, "an impossible calendar date is not a stamp"


def _span_s(path, **kw):
    """The seconds between the two ends that `span_ends` reads, or None where it reads none."""
    ends = ni.span_ends(path, **kw)
    return ends[1] - ends[0] if ends else None


def test_span_ends_reads_only_head_and_tail_and_nulls_what_it_cannot_read(tmp_path):
    p = str(tmp_path / "s.txt")
    _w(p, ISO_ROWS)
    assert _span_s(p) == 39.0
    _w(str(tmp_path / "hdr.txt"), "Phone timestamp;x\n")
    assert _span_s(str(tmp_path / "hdr.txt")) is None, "header-only → no span, not 0"
    _w(str(tmp_path / "one.txt"), "2026-09-19T22:00:00.000;1\n")
    assert _span_s(str(tmp_path / "one.txt")) == 0.0, "one stamp → two equal ends"
    _w(str(tmp_path / "o2.csv"), "Time,x\n22:45:27 19/09/2026,1\n05:45:27 20/09/2026,1\n")
    assert _span_s(str(tmp_path / "o2.csv")) == 25200.0
    assert _span_s(str(tmp_path / "absent.txt")) is None
    # a head stamp with a tail that carries none within the window it reads: no span, not a guess
    _w(str(tmp_path / "tailless.txt"), "2026-09-19T22:00:00.000;1\n" + "not a stamp\n" * 600)
    assert _span_s(str(tmp_path / "tailless.txt")) is None
    # twenty unstamped lines then a stamp: the head window is bounded, so this reads as unstamped
    _w(str(tmp_path / "late.txt"), "x\n" * 25 + "2026-09-19T22:00:00.000;1\n2026-09-19T23:00:00.000;1\n")
    assert _span_s(str(tmp_path / "late.txt")) is None


def test_edf_hours_is_records_times_duration_from_the_header(tmp_path):
    p = str(tmp_path / "a.edf")
    _edf(p, records=840, dur_s=30.0)
    assert ni.edf_hours(p) == 7.0
    _edf(str(tmp_path / "z.edf"), records=0)
    assert ni.edf_hours(str(tmp_path / "z.edf")) is None
    _w(str(tmp_path / "bad.edf"), "not an edf")
    assert ni.edf_hours(str(tmp_path / "bad.edf")) is None
    assert ni.edf_hours(str(tmp_path / "missing.edf")) is None


def test_a_muse_raw_frame_file_fills_the_eeg_cell_and_its_sidecars_stay_out(tmp_path):
    """The native Muse recorder writes `<base>_RAW.txt` beside `RAWRUNS` and `RAWSEAMS`. The cell takes the
    frame file alone, and the cell opens EEGDex, which reads the frame files of a night as one recording."""
    root = str(tmp_path)
    d = _night(root, h10=False, verity=False, ring=False, cpap=False)
    base = os.path.join(d, "Muse_S-Athena_TEST0001_20260919220000_RAW")
    _w(base + ".txt", "Phone timestamp;sensor timestamp [ns];counter;bytes;hex\n2026-09-19T22:00:00.000;0;1;9;09\n")
    _w(base + "RUNS.txt", "# stream=muse rule=counter-gap\n")
    _w(base + "SEAMS.txt", "# stream=muse rule=clock-seam\n")
    e = ni.night_entry(os.path.join(root, "captures"), d)
    assert e["EEGDex"]["files"] == ["2026-09-19/Muse_S-Athena_TEST0001_20260919220000_RAW.txt"]
    assert e["EEGDex"]["loadable"] is True


def test_the_PPGDex_click_carries_the_muse_frame_file_beside_the_verity_and_the_ring(tmp_path):
    """PpgDex reads the headband's optical channels out of the frame file, so the night's PPGDex list holds
    it with the Verity and the ring (owner, 2026-11-23). The cell's own figures stay the Verity's, and the
    RUNS and SEAMS sidecars stay out."""
    root = str(tmp_path)
    d = _night(root)
    before = ni.night_entry(os.path.join(root, "captures"), d)["PPGDex"]
    base = os.path.join(d, "Muse_S-Athena_TEST0001_20260919220000_RAW")
    _w(base + ".txt", "Phone timestamp;sensor timestamp [ns];counter;bytes;hex\n2026-09-19T22:00:00.000;0;1;9;09\n")
    _w(base + "RUNS.txt", "# stream=muse rule=counter-gap\n")
    _w(base + "SEAMS.txt", "# stream=muse rule=clock-seam\n")
    e = ni.night_entry(os.path.join(root, "captures"), d)["PPGDex"]
    muse = "2026-09-19/Muse_S-Athena_TEST0001_20260919220000_RAW.txt"
    assert set(e["files"]) - set(before["files"]) == {muse} and set(before["files"]) < set(e["files"])
    assert e["loadable"] is True and e["hours"] == before["hours"]


# ── the entry ────────────────────────────────────────────────────────────────────────────────────
def test_a_full_trio_night_fills_every_column_from_its_own_files(tmp_path):
    root = str(tmp_path)
    d = _night(root)
    e = ni.night_entry(os.path.join(root, "captures"), d)
    assert e["night"] == "2026-09-19"
    assert e["ECGDex"]["files"] == [
        f"2026-09-19/Polar_H10_02849638_20260919220000_{s}.txt" for s in ("ACC", "ECG", "HR", "RR")
    ]
    assert e["ECGDex"]["bytes"] == 4 * len(ISO_ROWS.encode()) and e["ECGDex"]["hours"] == 0.01
    assert e["OxyDex"]["hours"] == 7.0 and e["OxyDex"]["files"] == [
        "2026-09-19/Wellue_O2Ring-S_S8AW2100_20260919220000_SPO2.csv"
    ]
    assert e["CPAPDex"]["hours"] == 1.0 and e["CPAPDex"]["files"] == [
        "cpap-ble/DATALOG/20260919/20260919_220000_BRP.edf"
    ]
    assert e["GlucoDex"] is None and e["EEGDex"] is None, "no CGM, no Muse: absent, never 0"
    assert e["Integrator"]["loadable"] is True and e["ECGDex"]["loadable"] is True
    assert e["3 corner hat"] is True and e["PAT"] is True
    # `recordings`/`recordings_unassigned` joined the entry on 2026-10-05: the folder is not the recording,
    # so the index publishes the band grouping BESIDE the folder-wide view. Additive by design — every key
    # below is unchanged — and named here because the key set is the API's contract.
    # `sidecars` joined the entry on 2026-11-28, in the additive shape `arrival` already had: the stream
    # validity sidecars a derived page needs, which are no analyzer's ingest and so no node's file list.
    assert set(e) == {
        "night",
        "arrival",
        "sidecars",
        "host_clock",
        "recordings",
        "recordings_unassigned",
        *ni.COLUMNS,
    }


def test_a_night_without_the_h10_loses_its_ecg_columns_and_the_derived_tools(tmp_path):
    root = str(tmp_path)
    d = _night(root, h10=False)
    e = ni.night_entry(os.path.join(root, "captures"), d)
    assert e["ECGDex"] is None
    # HRVDex still has the Verity's PPI, but its PRIMARY (the H10 RR) is gone: bytes stay, hours is None
    assert (
        e["HRVDex"]["files"] == ["2026-09-19/Polar_VeritySense_0C301E3F_20260919220000_PPI.txt"]
        and e["HRVDex"]["hours"] is None
    )
    assert e["PulseDex"]["files"] == ["2026-09-19/Polar_VeritySense_0C301E3F_20260919220000_PPI.txt"]
    assert e["MotionDex"]["hours"] == 0.01
    assert e["3 corner hat"] is False and e["PAT"] is False


def test_a_stream_present_but_unstamped_keeps_its_bytes_and_reports_hours_None(tmp_path):
    root = str(tmp_path)
    d = _night(root, h10=False, verity=False, ring=False, cpap=False)
    _w(os.path.join(d, "Polar_H10_02849638_20260919220000_ECG.txt"), "Phone timestamp;x\n")
    e = ni.night_entry(os.path.join(root, "captures"), d)
    assert e["ECGDex"]["bytes"] > 0 and e["ECGDex"]["hours"] is None


# ── the index ────────────────────────────────────────────────────────────────────────────────────
def test_index_lists_only_night_directories_newest_last_and_honours_the_limit(tmp_path):
    root = str(tmp_path)
    for n in ("2026-09-17", "2026-09-18", "2026-09-19"):
        _night(root, n, cpap=False)
    os.makedirs(os.path.join(root, "captures", "stored"))
    _w(os.path.join(root, "captures", "status.json"), "{}")
    _w(os.path.join(root, "captures", "2026-09-99"), "a file, not a night")
    rows = ni.index_nights(root, limit=2)
    assert [r["night"] for r in rows] == ["2026-09-18", "2026-09-19"]
    assert [r["night"] for r in ni.index_nights(root, limit=0)] == ["2026-09-19"], "limit floors at 1"
    assert ni.index_nights(str(tmp_path / "nowhere")) == []


# ── FRAGMENTS + COVERAGE ───────────────────────────────────────────────────────────────────────────


def _stream(path, segments, step=1.0, start="2026-09-20T22:00:00"):
    """ISO rows at `step` s within each (offset_s, seconds) segment — the holes between segments are gaps."""
    import datetime as dt

    t0 = dt.datetime.fromisoformat(start)
    lines = ["Phone timestamp;x"]
    for off, secs in segments:
        t = 0.0
        while t < secs:
            lines.append((t0 + dt.timedelta(seconds=off + t)).isoformat(timespec="milliseconds") + ";1")
            t += step
    path.write_text("\n".join(lines) + "\n")


def _steps_stream(path, steps, start="2026-09-20T22:00:00"):
    """ISO rows whose consecutive stamps differ by EXACTLY `steps` — one row more than there are steps.

    `_stream` builds a stream from segments, so its step sizes are whatever the offsets leave. The
    cadence estimator reads the step DISTRIBUTION, and three of its decisions sit on a boundary of that
    distribution, so these tests state each step instead of deriving it."""
    import datetime as dt

    t0 = dt.datetime.fromisoformat(start)
    t = 0.0
    lines = ["Phone timestamp;x", t0.isoformat(timespec="milliseconds") + ";1"]
    for d in steps:
        t += d
        lines.append((t0 + dt.timedelta(seconds=t)).isoformat(timespec="milliseconds") + ";1")
    path.write_text("\n".join(lines) + "\n")


def test_stream_stats_counts_the_holes_a_span_cannot_see(tmp_path):
    """2026-09-20 and 2026-09-17 both spanned 6.1 h; the 09-20 H10 held 41 % of it in 154 fragments."""
    p = tmp_path / "s.txt"
    _stream(p, [(0, 100), (150, 100)])  # 100 s, a 50 s hole, 100 s → span 249 s
    st = ni.stream_stats(str(p))
    assert st["fragments"] == 2 and abs(st["coverage"] - (1 - 50 / 249)) < 0.01 and st["gap_s"] == 5.0
    assert ni.stream_stats(str(p), gap_s=60.0)["fragments"] == 1  # an explicit cut is honoured as given


def test_the_gap_threshold_follows_the_stream_s_own_cadence(tmp_path):
    """Verity PPI arrives in ~5 s batches sharing one stamp; a fixed 2 s cut read a whole night as 4 434
    fragments at 0 % coverage. The cut is 5× the head's p95 step, floored at 2 s — and the floor alone
    when there are too few rows to know the cadence."""
    p = tmp_path / "ppi.txt"
    _stream(p, [(0, 600)], step=5.0)  # one row every 5 s, no holes
    st = ni.stream_stats(str(p))
    assert st["fragments"] == 1 and st["coverage"] == 1.0 and st["gap_s"] == 25.0
    q = tmp_path / "few.txt"
    _stream(q, [(0, 3), (3600, 3)])  # six rows, an hour apart in the middle
    assert ni._cadence_gap(str(q)) == ni.GAP_S and ni.stream_stats(str(q))["fragments"] == 2


def test_a_stream_whose_holes_outnumber_one_step_in_twenty_is_not_read_as_whole(tmp_path):
    """THE HOLES USED TO SET THE CUT THAT WAS MEANT TO FIND THEM. `_cadence_gap` took its p95 over every
    step in the head, and 5 × a hole is wider than that hole, so a head more than 5 % holes read the
    night as whole: this stream gave `gap_s` 155.0 and `fragments: 1, coverage: 1.0` before the fix
    (measured 2026-12-01, Tern N-3). It holds 37 % of its span.

    `coverage` 1.0 also stays above the 0.95 that buys the wear read, so the torn night went
    unexplained as well as uncounted."""
    p = tmp_path / "burst.txt"
    _stream(p, [(i * 49, 19) for i in range(60)])  # 19 rows at 1 s, then a 30 s hole, 60 times over
    assert ni._cadence_gap(str(p)) == 5.0, "the cadence is the 1 s step, never the 30 s hole beside it"
    st = ni.stream_stats(str(p))
    assert st["fragments"] == 60 and st["coverage"] == 0.371, st
    assert st["gaps_s"] == 1829.0 and st["span_s"] == 2909.0, st
    assert st["coverage"] < 0.95, "and the cell now pays for the wear read that explains it"


def test_a_batch_that_shares_one_stamp_states_no_cadence_and_keeps_its_own_cut(tmp_path):
    """The Verity PPI arrives in ~5 s batches whose rows share one stamp, so four steps in five are 0 s.
    A 0 s step is not a cadence and not a hole — it is the absence of either (§∅) — and a centre that
    counts it reads 0, which turns every real 5 s arrival into a hole and the night into fragments."""
    p = tmp_path / "batch.txt"
    _steps_stream(p, [0.0, 0.0, 0.0, 0.0, 5.0] * 300)
    assert ni._cadence_gap(str(p)) == 25.0, "5 × the 5 s batch arrival, the 0 s steps read out first"
    assert ni.stream_stats(str(p))["fragments"] == 1


def test_a_head_needs_twenty_steps_either_side_of_the_hole_cut_to_state_a_cadence(tmp_path):
    """`_MIN_STEPS` is asserted on both of its sides, and on both of the cuts it guards: the count of
    NONZERO steps, and the count that survives the hole test. Below either one the floor is the honest
    answer, because nothing here knows the cadence."""
    p = tmp_path / "twenty.txt"
    _steps_stream(p, [5.0] * 20)
    assert ni._cadence_gap(str(p)) == 25.0, "20 steps state a cadence"
    q = tmp_path / "nineteen.txt"
    _steps_stream(q, [5.0] * 19)
    assert ni._cadence_gap(str(q)) == ni.GAP_S, "19 do not, and the floor says so"
    r = tmp_path / "mostly-holes.txt"
    _steps_stream(r, [1.0] * 11 + [50.0] * 29)
    assert ni._cadence_gap(str(r)) == ni.GAP_S, (
        "40 nonzero steps, of which only 11 survive the hole test — a head that is nearly all holes "
        "states no cadence either, and it must not borrow the cadence of its eleven"
    )


def test_the_cadence_centre_is_the_p25_so_it_survives_a_head_that_is_mostly_holes(tmp_path):
    """The centre of the step distribution decides which steps are holes, so it has to sit BELOW them.
    A median does not: with more holes than cadence steps the median IS a hole, every step then reads as
    cadence, and the cut goes back to 5 × a hole. The p25 survives a head up to three quarters holes."""
    p = tmp_path / "ragged.txt"
    _steps_stream(p, [1.0] * 25 + [50.0] * 54)
    assert ni._cadence_gap(str(p)) == 5.0, (
        "25 cadence steps against 54 holes — the p25 centre is 1 s, where the median is 50 s and would cut at 250 s"
    )
    assert ni.stream_stats(str(p))["fragments"] == 55


def test_a_step_at_exactly_five_times_the_centre_is_cadence_and_one_above_it_is_a_hole(tmp_path):
    """`_HOLE_K` is a boundary, so both of its sides are asserted. A stream whose jitter reaches exactly
    5 × its centre is a stream with wide jitter, and its cut must widen with it. One step past that is a
    hole, and a hole may not widen the cut at all."""
    p = tmp_path / "at-the-cut.txt"
    _steps_stream(p, [1.0] * 100 + [5.0] * 10)
    assert ni._cadence_gap(str(p)) == 25.0, "a 5.0 s step is 5 × the 1 s centre, so it is still cadence"
    q = tmp_path / "past-the-cut.txt"
    _steps_stream(q, [1.0] * 100 + [5.5] * 10)
    assert ni._cadence_gap(str(q)) == 5.0, "a 5.5 s step is a hole, and it leaves the cut on the cadence"


def _o2_stream(path, steps, extra_iso=(), start="2026-09-20T22:00:00"):
    """Rows in the RING'S CSV form, `HH:MM:SS DD/MM/YYYY`, optionally followed by ISO rows.

    `_stream` and `_steps_stream` write ISO rows only, so every cadence test above reaches
    `_cadence_gap` with `iso` latched True. The ring's own CSV is the other half of that branch."""
    import datetime as dt

    t0 = dt.datetime.fromisoformat(start)
    t = 0.0
    lines = ["Time,SpO2", t0.strftime("%H:%M:%S %d/%m/%Y") + ",98"]
    for d in steps:
        t += d
        lines.append((t0 + dt.timedelta(seconds=t)).strftime("%H:%M:%S %d/%m/%Y") + ",98")
    for d in extra_iso:
        t += d
        lines.append((t0 + dt.timedelta(seconds=t)).isoformat(timespec="milliseconds") + ";1")
    path.write_text("\n".join(lines) + "\n")


def test_the_cadence_of_a_RING_CSV_is_read_from_its_own_stamp_form(tmp_path):
    """`_cadence_gap` picks the stamp form off the first row that declares one, and reads every later
    row by SLICE under that form. Every other cadence test here writes ISO rows, so the ring's
    `HH:MM:SS DD/MM/YYYY` half of that branch went unread: under the ISO slices its rows yield no
    time at all, the head holds no steps, and the cut silently falls back to the 2 s floor."""
    p = tmp_path / "ring.csv"
    _o2_stream(p, [1.0] * 24)
    assert ni._cadence_gap(str(p)) == 5.0, "25 ring rows at 1 Hz cut at 5 s, not at the floor"


def test_the_stamp_FORM_LATCHES_on_the_first_row_that_declares_one(tmp_path):
    """The form is read once and reused, because a regex per row costs 10× on a 3 M-row file. So a
    stream that changes form mid-file is read under the form it opened with, and its later rows are
    unreadable rather than re-detected. The cut therefore comes from the rows of the FIRST form."""
    p = tmp_path / "mixed.csv"
    _o2_stream(p, [1.0] * 24, extra_iso=[2.0] * 25)
    assert ni._cadence_gap(str(p)) == 5.0, (
        "the 25 ISO rows are unreadable under the ring's slices, so the 1 s cadence stands; "
        "re-detecting the form mid-file would read their 2 s steps and widen the cut to 10 s"
    )


def test_a_row_whose_stamp_does_not_parse_costs_ITSELF_and_the_head_reads_on(tmp_path):
    """A single unparseable row inside the head — a blank line, a comment, a half-written row at the
    tail of a flushed buffer — must not end the head. Ending it there leaves too few steps to know
    the cadence, and the cut then falls back to the floor over a stream that stated its cadence."""
    p = tmp_path / "junk-inside.txt"
    _steps_stream(p, [1.0] * 24)
    rows = p.read_text().split("\n")
    rows.insert(6, "-- the writer flushed half a row here --")
    p.write_text("\n".join(rows))
    assert ni._cadence_gap(str(p)) == 5.0, "24 steps minus the junk row still state a 1 s cadence"


def test_the_HEAD_is_the_first_TWO_THOUSAND_steps_and_the_cut_moves_with_its_width(tmp_path):
    """`head_rows` bounds the work on a 3 M-row stream, so it also decides WHICH steps the p95 reads.
    This stream puts its hundred 3 s steps inside the first 2 000 and one more 1 s step just outside,
    where the extra step moves the p95 off the 3 s steps and onto the cadence."""
    p = tmp_path / "wide-head.txt"
    _steps_stream(p, [1.0] * 1900 + [3.0] * 100 + [1.0])
    assert ni._cadence_gap(str(p)) == 15.0, "the 2 000-step head ends on the 3 s steps"
    assert ni._cadence_gap(str(p), head_rows=2001) == 5.0, "one step more and the p95 is back on 1 s"


def test_the_head_counts_a_step_of_ZERO_too_so_a_BATCHED_stream_can_fill_it_with_them(tmp_path):
    """A Verity PPI batch shares one stamp, so four of its five steps are 0 s. Those steps carry no
    cadence, and they still consume the head: the head is a bound on WORK, which a zero step costs as
    much as any other. A head filled with them states no cadence, and the floor is then the honest
    cut — not the cadence of whichever few nonzero steps happened to fit."""
    p = tmp_path / "batched-head.txt"
    _steps_stream(p, [0.0, 0.0, 0.0, 0.0, 5.0] * 26)
    assert ni._cadence_gap(str(p), head_rows=25) == ni.GAP_S, (
        "25 steps of this stream are 5 batches, so 5 nonzero steps — below `_MIN_STEPS`"
    )
    assert ni._cadence_gap(str(p)) == 25.0, "the real 2 000-step head holds all 26 batches and cuts at 25 s"


def test_the_head_STOPS_at_its_width_and_not_one_step_past_it(tmp_path):
    """The 26th step of this stream is the one that moves the p95 off the cadence, so a head that
    reads one step too many reads a different cut. Both sides of `>=` are asserted."""
    p = tmp_path / "one-past.txt"
    _steps_stream(p, [1.0] * 24 + [4.0] * 2)
    assert ni._cadence_gap(str(p), head_rows=25) == 5.0, "25 steps: the p95 sits on the 1 s cadence"
    assert ni._cadence_gap(str(p), head_rows=26) == 20.0, "26 steps: it sits on the second 4 s step"


def test_the_CENTRE_is_the_p25_and_never_the_smallest_step_in_the_head(tmp_path):
    """One step far below the cadence — a duplicated row, a clock nudge — must not become the centre.
    It would put the hole cut at five times itself, cut away every real cadence step, and leave the
    floor over a stream whose cadence the head states 24 times over."""
    p = tmp_path / "one-tiny-step.txt"
    _steps_stream(p, [0.1] + [1.0] * 24)
    assert ni._cadence_gap(str(p)) == 5.0, "the p25 of these 25 steps is 1 s, and the smallest is 0.1 s"


def test_the_p95_POSITION_is_read_at_the_SMALLEST_head_that_states_a_cadence(tmp_path):
    """`_MIN_STEPS` steps is the smallest head the cut reads at all, and at exactly 20 steps the p95
    position is the LAST of them. That is the one population where an off-by-one in the position is
    not the same index, so it is where the position is pinned."""
    p = tmp_path / "exactly-twenty.txt"
    _steps_stream(p, [1.0] * 19 + [4.0])
    assert ni._cadence_gap(str(p)) == 20.0, (
        "20 steps, p95 position int(0.95 x 20) = 19, which is the 4 s step; the position before it is 1 s"
    )


def test_the_seconds_lost_survive_a_ratio_that_rounds_them_away(tmp_path):
    """E10′ / residue 2026-09-29-two-gap-measures-one-surface. `coverage` is `1 - gaps/span` rounded to
    3 dp, so on a long stream it rounds a REAL hole to nothing and the surface is left with a count and no
    magnitude — "2 fragments" reads as damage where "2 fragments, 2.8 s of 6.8 h" reads as the 0.01 %
    non-finding it is. Measured on the box: 2026-09-28's H10 ECG holds `fragments: 2, coverage: 1.0,
    gaps_s: 2.8, span_s: 24367.1`, and `(1 - coverage) * span` recovers 0 s, not 2.8.

    So the test asserts the SECONDS, not the ratio — the ratio is the thing that cannot carry them."""
    # ⚠️ THE STEP HAS TO PUT `gap_s` ON ITS FLOOR, and the first version of this test did not — it used
    # 1 Hz rows, whose `_cadence_gap` is 5 × 1 s = 5.0 s, so the 2.8 s hole was BELOW the cut and was
    # correctly not counted. The test failed and the CODE WAS RIGHT. The real ECG stream runs at ~130 Hz,
    # so its cadence gap is 5 × 0.008 s floored to `GAP_S` = 2.0 s and a 2.8 s hole clears it. 0.1 s rows
    # reproduce that floor in a file a test can afford.
    p = tmp_path / "fast.txt"
    _stream(p, [(0, 3000), (3002.8, 3000)], step=0.1)  # 60 002 rows, one 2.8 s hole, span 6 002.8 s
    st = ni.stream_stats(str(p))
    assert st["gap_s"] == ni.GAP_S, st  # the cut is on its floor, as it is for the real stream
    assert st["fragments"] == 2, st
    assert st["coverage"] == 1.0, "the ratio rounds the hole away — that is the defect, not a bug in the test"
    assert st["gaps_s"] == 2.8, st  # the magnitude the ratio discarded, in seconds
    assert round((1 - st["coverage"]) * st["span_s"], 1) == 0.0, "the ratio cannot be inverted back to it"
    # ANTI-VACUITY: the same file read with a cut ABOVE the hole is one fragment and loses nothing, so the
    # assertions above are about a hole that was really counted rather than a number that is always there.
    clean = ni.stream_stats(str(p), gap_s=10.0)
    assert clean["fragments"] == 1 and clean["gaps_s"] == 0.0, clean


def test_gaps_s_is_zero_not_absent_on_an_unbroken_stream(tmp_path):
    """§∅ in the other direction: a stream with no hole lost ZERO seconds, which is a measurement, and it
    must not arrive as `None` — the surface distinguishes "none lost" from "not measured"."""
    p = tmp_path / "whole.txt"
    _stream(p, [(0, 300)], step=1.0)
    st = ni.stream_stats(str(p))
    assert st["fragments"] == 1 and st["gaps_s"] == 0.0 and st["coverage"] == 1.0, st


def test_the_night_payload_carries_the_bound_and_the_magnitude(tmp_path):
    """The chip can only state a threshold and a loss if the payload carries them, and the hours use the
    same base: recorded time over the span (Tern #30325)."""
    nd = tmp_path / "captures" / "2026-11-07"
    nd.mkdir(parents=True)
    f = nd / "Polar_VeritySense_TEST0009_20261107180000_PPG.txt"
    _stream(f, [(0, 1000), (2000, 1001)], start="2026-11-07T18:00:00")
    v = ni.night_entry(str(tmp_path / "captures"), str(nd))["PPGDex"]
    assert (v["gaps_s"], v["gap_s"], v["span_s"]) == (1001.0, 5.0, 3000.0), v
    assert (v["hours"], v["coverage"]) == (round(1999 / 3600, 2), round(1999 / 3000, 3)), v


def test_stream_stats_survives_midnight(tmp_path):
    p = tmp_path / "m.txt"
    _stream(p, [(0, 120)], start="2026-09-20T23:59:00")
    st = ni.stream_stats(str(p))
    assert st["fragments"] == 1 and st["span_s"] == 119.0


def test_cached_stats_is_keyed_on_size_and_mtime_and_honours_the_deadline(tmp_path, monkeypatch):
    import time

    captures = tmp_path / "captures"
    captures.mkdir()
    p = captures / "s.txt"
    _stream(p, [(0, 100), (150, 100)])
    ni._cache.clear()
    ni._cache_loaded_from = None
    st, pending = ni.cached_stats(str(captures), str(p), deadline=time.monotonic() - 1)  # no time left
    assert st is None and pending is True
    st, pending = ni.cached_stats(str(captures), str(p), deadline=None)
    assert st["fragments"] == 2 and pending is False
    assert (tmp_path / "run" / ni._CACHE_NAME).exists()
    calls = []
    monkeypatch.setattr(
        ni,
        "stream_stats",
        lambda path, gap_s=None: calls.append(path) or {"fragments": 9, "coverage": 0.1, "span_s": 1.0, "gap_s": 2.0},
    )
    st, _ = ni.cached_stats(str(captures), str(p), deadline=time.monotonic() - 1)  # cache hit beats the deadline
    assert st["fragments"] == 2 and calls == []
    _stream(p, [(0, 100), (150, 100), (300, 100)])  # the file grew
    st, _ = ni.cached_stats(str(captures), str(p), deadline=None)
    assert st["fragments"] == 9 and calls == [str(p)]


def test_index_nights_fills_newest_first_within_the_budget_and_marks_the_rest_pending(tmp_path):
    root = tmp_path
    for night in ("2026-09-18", "2026-09-19"):
        _night(root, night)
    ni._cache.clear()
    ni._cache_loaded_from = None
    rows = ni.index_nights(str(root), 5, budget_s=0.0)
    assert ni.pending_count(rows) > 0 and all(r["ECGDex"]["pending"] for r in rows)
    rows = ni.index_nights(str(root), 5, budget_s=None)
    assert ni.pending_count(rows) == 0 and rows[-1]["night"] == "2026-09-19"
    assert (
        rows[-1]["ECGDex"]["fragments"] is not None and rows[-1]["CPAPDex"]["fragments"] is None
    )  # EDF: no row stamps


def test_stream_stats_edge_rows_and_unreadable_paths(tmp_path):
    """Header/blank/garbled rows are skipped, not counted; a one-row or unreadable stream is None."""
    p = tmp_path / "e.txt"
    p.write_text(
        "Phone timestamp;x\n\n2026-09-20T22:00:00.000;1\nnot a stamp\n2026-09-20T22:00:0X.000;1\n"
        "2026-09-20T22:00:01.000;1\n2026-09-20T22:00:02.000;1\n"
    )
    assert ni.stream_stats(str(p)) == {
        "fragments": 1,
        "coverage": 1.0,
        "gaps_s": 0.0,
        "span_s": 2.0,
        "gap_s": 2.0,
        "reason": None,
    }
    one = tmp_path / "one.txt"
    one.write_text("Phone timestamp;x\n2026-09-20T22:00:00.000;1\n")
    assert ni.stream_stats(str(one)) is None
    # A file that cannot be opened is not a stream without stamps: the error reaches `cached_stats`.
    with pytest.raises(FileNotFoundError):
        ni.stream_stats(str(tmp_path / "missing.txt"), gap_s=2.0)
    with pytest.raises(FileNotFoundError):
        ni._cadence_gap(str(tmp_path / "missing.txt"))
    hdr = tmp_path / "hdr.txt"
    hdr.write_text("Phone timestamp;x\n")
    assert ni._cadence_gap(str(hdr)) == ni.GAP_S and ni.stream_stats(str(hdr)) is None


def test_cadence_reads_only_the_head_of_a_long_stream(tmp_path):
    p = tmp_path / "long.txt"
    _stream(p, [(0, 3000)])  # 3 000 rows at 1 s; the cadence pass stops after 2 000 steps
    assert ni._cadence_gap(str(p)) == 5.0


def test_the_cache_is_reloaded_from_disk_and_survives_an_unwritable_run_dir(tmp_path, monkeypatch):
    import json

    captures = tmp_path / "captures"
    captures.mkdir()
    p = captures / "s.txt"
    _stream(p, [(0, 100)])
    ni._cache.clear()
    ni._cache_loaded_from = None
    ni.cached_stats(str(captures), str(p), None)
    disk = json.load(open(tmp_path / "run" / ni._CACHE_NAME))
    assert disk["s.txt"]["stats"]["fragments"] == 1
    # a fresh process finds the file and reads it back: no recount
    ni._cache.clear()
    ni._cache_loaded_from = None
    monkeypatch.setattr(ni, "stream_stats", lambda *a, **k: (_ for _ in ()).throw(AssertionError("recounted")))
    st, pending = ni.cached_stats(str(captures), str(p), None)
    assert st["fragments"] == 1 and pending is False
    # a malformed cache file reads as empty; an unwritable run dir is not an error
    (tmp_path / "run" / ni._CACHE_NAME).write_text("{not json")
    ni._cache.clear()
    ni._cache_loaded_from = None
    ni._cache_load(str(captures))
    assert ni._cache == {}
    monkeypatch.setattr(ni.os, "replace", lambda *a: (_ for _ in ()).throw(OSError("read-only")))
    ni._cache["k"] = {"key": "x", "stats": None}
    ni._cache_save(str(captures))  # swallowed: recomputed next time
    # a file that vanishes between listing and stat is (None, not pending)
    assert ni.cached_stats(str(captures), str(captures / "gone.txt"), None) == (None, False)


def test_parse_host_stamp_lands_a_zoned_stamp_where_its_zoneless_twin_lands():
    """Clock Contract §2 rule 2 on the Python side: the zone is authoritative for the OFFSET, and the time
    itself is the components AS WRITTEN — so these two must be the same instant-as-written, not two
    instants an offset apart, and neither may come back AWARE. An aware value is what raised
    `TypeError: can't compare offset-naive and offset-aware datetimes` out of `solid_night_inputs`, where
    it escaped an `except ValueError` and cost the night its whole verdict."""
    zoned = ni.parse_host_stamp("2026-09-27T01:14:17.123+02:00;5;1")
    bare = ni.parse_host_stamp("2026-09-27T01:14:17.123;5;1")
    assert zoned == bare, "components as written, not shifted by the offset"
    assert zoned.tzinfo is None and bare.tzinfo is None, "and never aware — that is the whole defect"
    # a negative offset, and one with no minutes part
    assert ni.parse_host_stamp("2026-09-27T01:14:17.123-05:00;5;1") == bare
    assert ni.parse_host_stamp("2026-09-27T01:14:17.123Z;5;1") == bare


def test_parse_host_stamp_keeps_the_SUB_SECOND_digits_parse_stamp_drops():
    """Why this is a sibling and not a widened `parse_stamp`: its callers measure in hours, where the
    milliseconds are noise, while `residual_scan` quantises a batch residual to the host stamp's own 1 ms
    resolution. Widening the existing one would have added microseconds to every caller silently."""
    line = "2026-09-27T01:14:17.123;5;1"
    assert ni.parse_host_stamp(line).microsecond == 123000
    assert ni.parse_stamp(line).microsecond == 0, "the hours-precision reader is unchanged"
    assert ni.parse_host_stamp("2026-09-27T01:14:17.123456;5;1").microsecond == 123456


def test_parse_host_stamp_falls_back_to_the_other_layout_and_never_fabricates():
    """The O2Ring layout still resolves, through `parse_stamp`, and an unreadable stamp is None — never
    `now`, never a zero (§∅)."""
    import datetime as _dtm

    assert ni.parse_host_stamp("01:14:17 27/09/2026") == _dtm.datetime(2026, 9, 27, 1, 14, 17)
    assert ni.parse_host_stamp("not a stamp") is None
    assert ni.parse_host_stamp("") is None
    assert ni.parse_host_stamp("2026-13-45T99:99:99.000") is None, "range-invalid, not rolled"


def test_EVERY_device_s_arrival_sidecar_is_listed_including_a_device_added_later(tmp_path):
    """PAT Feasibility re-times each leg on its own packet-arrival floor, so the index hands the monitor the
    sidecars as their own per-night field (never inside a node's ingest list).

    🔴 THIS TEST ASSERTED THE OPPOSITE UNTIL 2026-10-05 — "and the ring's is not" — on the premise that the
    ring's sidecar carried no PMD stream PAT uses. That was true when written and E11 (#3267) ended it: the
    ring now writes one `PPG_FRAME` row per frame. The list was not revisited, so the monitor handed over two
    sidecars of three and the page printed "no arrival sidecar for the O2Ring" for a night that has one.

    So the assertion is now about the SHAPE of the rule, not about today's device roster: a sidecar is
    identified by the only name `PmdArrivalLogWriter` writes, and the UNKNOWN device below is the real
    regression guard — under an allowlist keyed on device name it falls out silently, and the page explains
    its absence with a reason that is false. A night without sidecars lists none — an empty list, not a
    missing key."""
    root = str(tmp_path)
    d = _night(root)
    names = (
        "Polar_H10_02849638_20260919220000_PMDARRIVAL.csv",
        "Polar_VeritySense_0C301E3F_20260919220000_PMDARRIVAL.csv",
        "Wellue_O2Ring-S_S8AW2100_20260919220000_PMDARRIVAL.csv",
        # a device this repo has never seen: the thing an allowlist cannot admit
        "Acme_FutureSensor_ABCD1234_20260919220000_PMDARRIVAL.csv",
    )
    for name in names:
        _w(os.path.join(d, name), "Phone timestamp;device;meas;first_sensor_ns;last_sensor_ns;n_samples\n")
    e = ni.night_entry(os.path.join(root, "captures"), d)
    assert e["arrival"] == sorted("2026-09-19/" + n for n in names), (
        "every sidecar in the folder is handed over, the ring's and an unknown device's included"
    )
    assert any("O2Ring" in f for f in e["arrival"]), "the ring's sidecar is the one E11 made usable"
    assert not any("PMDARRIVAL" in f for c in ni.NODES if e[c] for f in e[c]["files"]), (
        "a sidecar leaked into an ingest list"
    )
    bare = str(tmp_path / "b")
    e2 = ni.night_entry(os.path.join(bare, "captures"), _night(bare))
    assert e2["arrival"] == []


# ── night_entry, observed where the mutation gate found it unobserved (PR #3150, 2026-09-27) ─────────
def test_the_primary_is_read_from_the_same_cpap_tree_the_files_came_from(tmp_path):
    """The SD set wins the CPAP night when it exists, and the covered span must come from THAT tree's BRP. With
    an SD set that holds no BRP, reading the BLE pull's BRP instead would state hours for files not loaded."""
    root = str(tmp_path)
    d = _night(root)  # cpap-ble holds a BRP (1.0 h)
    _w(os.path.join(root, "captures", "cpap", "DATALOG", "20260919", "20260919_220000_PLD.edf"), "x")
    e = ni.night_entry(os.path.join(root, "captures"), d)
    assert e["CPAPDex"]["files"] == ["cpap/DATALOG/20260919/20260919_220000_PLD.edf"], e["CPAPDex"]["files"]
    assert e["CPAPDex"]["hours"] is None, "hours read from the other tree's BRP"


def test_the_cpap_clock_companion_of_the_trees_own_date_reaches_cpapdex(tmp_path):
    """Board #10936: `Tepna_CPAPCLOCK.json` sits beside the EDFs and is not an EDF, so the `*.edf` glob never
    handed it over. It rides with the tree the EDFs came from: the SD set's companion when the SD set wins,
    and never the other tree's, so one night never carries two offsets."""
    root = str(tmp_path)
    d = _night(root)  # the BLE tree holds the BRP and wins alone
    ble = os.path.join(root, "captures", "cpap-ble", "DATALOG", "20260919", "Tepna_CPAPCLOCK.json")
    _w(ble, "{}")
    e = ni.night_entry(os.path.join(root, "captures"), d)
    assert e["CPAPDex"]["files"] == [
        "cpap-ble/DATALOG/20260919/20260919_220000_BRP.edf",
        "cpap-ble/DATALOG/20260919/Tepna_CPAPCLOCK.json",
    ], e["CPAPDex"]["files"]
    # the SD set now exists and wins: the BLE tree's companion is left behind, the SD tree's rides
    _w(os.path.join(root, "captures", "cpap", "DATALOG", "20260919", "20260919_220000_PLD.edf"), "x")
    _w(os.path.join(root, "captures", "cpap", "DATALOG", "20260919", "Tepna_CPAPCLOCK.json"), "{}")
    e = ni.night_entry(os.path.join(root, "captures"), d)
    assert e["CPAPDex"]["files"] == [
        "cpap/DATALOG/20260919/20260919_220000_PLD.edf",
        "cpap/DATALOG/20260919/Tepna_CPAPCLOCK.json",
    ], e["CPAPDex"]["files"]
    assert e["Integrator"]["files"] and not any("CPAPCLOCK" in f for f in e["Integrator"]["files"])


def test_a_cpap_clock_companion_alone_is_no_cpap_night(tmp_path):
    """∅ A companion with no EDF beside it hands CPAPDex nothing: the cell stays absent, never a file list."""
    root = str(tmp_path)
    d = _night(root, cpap=False)
    _w(os.path.join(root, "captures", "cpap", "DATALOG", "20260919", "Tepna_CPAPCLOCK.json"), "{}")
    assert ni.night_entry(os.path.join(root, "captures"), d)["CPAPDex"] is None


def test_an_edf_primary_is_never_pending(tmp_path):
    """`pending` is a boolean the monitor counts; an EDF primary has no row stats to wait for, so it is False —
    never None, which the pending tally would read as a third state."""
    root = str(tmp_path)
    e = ni.night_entry(os.path.join(root, "captures"), _night(root))
    assert e["CPAPDex"]["pending"] is False and e["ECGDex"]["pending"] is False


def test_the_covered_span_comes_from_the_largest_primary_not_the_last_named(tmp_path):
    """Two H10 ECG sessions: the LARGER one is the night. It must set `hours` even when a smaller session's name
    sorts after it (a late reconnect fragment)."""
    root = str(tmp_path)
    d = _night(root)
    big = (
        "Phone timestamp;sensor timestamp [ns];v\n"
        + "\n".join(f"2026-09-19T22:{m:02d}:00.000;{m};{m}" for m in range(0, 60))
        + "\n"
    )
    _w(os.path.join(d, "Polar_H10_02849638_20260919210000_ECG.txt"), big)  # earlier name, 59 min, larger
    e = ni.night_entry(os.path.join(root, "captures"), d)
    assert e["ECGDex"]["hours"] == round(59 / 60, 2), e["ECGDex"]["hours"]


# The facts that make the remaining night_entry mutants equivalent, asserted so each claim in
# tools/mutate-equivalence.json rests on a check rather than on prose.
def test_arrival_and_derived_globs_are_root_free():
    """`_expand` uses `root` only for a pattern containing "/" (the CPAP trees), so a root-free glob cannot
    observe which root it was handed."""
    assert not any("/" in p for p in ni.ARRIVAL)
    assert not any("/" in p for req in ni.DERIVED.values() for p in req)


def test_node_patterns_have_at_most_one_alternative_and_it_is_last():
    """`tree` records the alternative index of a node's pattern list; with at most one alternative, placed last,
    "first alternative seen" and "last pattern's index" are the same index."""
    for node, (patterns, _primary) in ni.NODES.items():
        alts = [i for i, p in enumerate(patterns) if isinstance(p, tuple)]
        assert len(alts) <= 1 and (not alts or alts[0] == len(patterns) - 1), node


def test_every_node_with_inputs_names_a_primary():
    for node, (patterns, primary) in ni.NODES.items():
        assert not patterns or primary is not None, node


# ── THE FOUR BEHAVIOURS A "SECONDS LOST" NUMBER DEPENDS ON ───────────────────────────────────────────
# Pulled into scope by E10′: the diff-scoped mutation gate is per FUNCTION, so touching `stream_stats`
# made every untested line in it mine. These are not bookkeeping — each one silently changes the number
# the monitor now publishes, and none had a test observing it. Each asserts the OUTPUT the mutant moves,
# never a count of anything.


def test_the_gap_cut_is_strict_so_a_hole_exactly_at_the_threshold_is_not_one(tmp_path):
    """`if t - prev > gap_s` — the mutant is `>=`. A hole EXACTLY at the cut is the cadence, not a gap:
    a 5 s stream whose rows are 5 s apart is unbroken, and `>=` would call every row a fragment."""
    p = tmp_path / "exact.txt"
    _stream(p, [(0, 60)], step=5.0)  # every step is exactly 5 s; the cadence cut for this stream is 25 s
    assert ni.stream_stats(str(p), gap_s=5.0) == {
        "fragments": 1,
        "coverage": 1.0,
        "gaps_s": 0.0,
        "span_s": 55.0,
        "gap_s": 5.0,
        "reason": None,
    }
    # and one microsecond past the cut IS a gap, so the boundary is where it is claimed to be
    q = tmp_path / "past.txt"
    _stream(q, [(0, 10), (15.001, 10)], step=1.0)
    st = ni.stream_stats(str(q), gap_s=5.0)
    assert st["fragments"] == 2 and st["gaps_s"] == 6.0, st


def test_every_hole_is_summed_not_only_the_last(tmp_path):
    """`gaps += t - prev` — the mutant is `gaps = t - prev`, which reports ONLY THE FINAL hole. That is
    the exact defect this PR exists to prevent: a night losing three minutes across three holes would
    publish the last one and read as a tenth of its real loss."""
    p = tmp_path / "three.txt"
    _stream(p, [(0, 10), (30, 10), (60, 10), (90, 10)], step=1.0)  # three 21 s holes (9 s of rows each)
    st = ni.stream_stats(str(p), gap_s=5.0)
    assert st["fragments"] == 4, st
    assert st["gaps_s"] == 63.0, st  # 3 × 21 s summed — `gaps =` would give 21.0
    assert st["gaps_s"] != 21.0, "only the last hole was counted — the accumulator became an assignment"


def test_a_step_back_over_the_seam_limit_refuses_and_one_at_the_limit_does_not(tmp_path):
    """Tern NI-2 (#27555). The limit is strict: 60 s back is two batches that overlap, and 61 s is a seam."""

    def rows(*stamps):
        p = tmp_path / "s.txt"
        p.write_text("Phone timestamp;v\n" + "".join(f"2026-09-28T{t}.000;1\n" for t in stamps))
        return ni.stream_stats(str(p), gap_s=300.0)

    held = rows("21:00:00", "21:02:00", "21:01:00", "21:04:00")
    assert held == {
        "fragments": 1,
        "coverage": 1.0,
        "gaps_s": 0.0,
        "span_s": 240.0,
        "gap_s": 300.0,
        "reason": None,
    }
    assert rows("21:00:00", "21:02:00", "21:00:59", "21:04:00") == {
        "fragments": None,
        "coverage": None,
        "gaps_s": None,
        "span_s": None,
        "gap_s": 300.0,
        "reason": "clock-seam",
    }


def test_a_seam_result_rounds_its_cut_as_every_other_result_does(tmp_path):
    p = tmp_path / "s.txt"
    p.write_text("Phone timestamp;v\n2026-09-28T21:00:00.000;1\n2026-09-28T20:00:00.000;1\n")
    assert ni.stream_stats(str(p), gap_s=2.34567)["gap_s"] == 2.35


def test_a_hole_is_as_long_as_its_dates_say(tmp_path):
    """The seconds of the day alone read a 13 h hole as a step back, and a 24 h hole as no hole at all."""
    p = tmp_path / "s.txt"
    for last, hole in (("2026-09-29T12:00:00.000", 13.0), ("2026-09-29T23:00:01.000", 24.0 + 1 / 3600)):
        p.write_text(f"Phone timestamp;v\n2026-09-28T22:59:59.000;1\n2026-09-28T23:00:00.000;1\n{last};1\n")
        st = ni.stream_stats(str(p), gap_s=5.0)
        assert st["fragments"] == 2 and st["gaps_s"] == round(hole * 3600, 1), (last, st)


def test_the_ring_layout_reads_its_own_date_over_midnight(tmp_path):
    """`HH:MM:SS DD/MM/YYYY`: 01/10 is the day after 30/09, and never the tenth of January."""
    p = tmp_path / "ring.csv"
    p.write_text("Time,v\n23:59:59 30/09/2026,1\n00:00:01 01/10/2026,1\n00:00:02 01/10/2026,1\n")
    st = ni.stream_stats(str(p), gap_s=5.0)
    assert st["span_s"] == 3.0 and st["fragments"] == 1 and st["reason"] is None, st


def test_a_row_whose_date_is_no_day_is_skipped_and_the_next_row_still_counts(tmp_path):
    p = tmp_path / "s.txt"
    p.write_text("Phone timestamp;v\n2026-09-28T21:00:00.000;1\n2026-19-28T21:00:01.000;1\n2026-09-28T21:00:02.000;1\n")
    st = ni.stream_stats(str(p), gap_s=5.0)
    assert st["span_s"] == 2.0 and st["fragments"] == 1, st


def test_a_stream_whose_span_is_zero_or_backwards_yields_none_not_a_division(tmp_path):
    """`if first is None or prev is None or prev <= first` — the mutant is `and`, which lets a
    single-row (or non-advancing) stream through to `1 - gaps/span` and a ZeroDivisionError. A stream
    that spans nothing has no coverage to report; None is the answer, not a crash and not 100 %."""
    one = tmp_path / "one.txt"
    one.write_text("Phone timestamp;v\n2026-09-28T21:00:00.000;1\n")
    assert ni.stream_stats(str(one)) is None
    flat = tmp_path / "flat.txt"
    flat.write_text("Phone timestamp;v\n2026-09-28T21:00:00.000;1\n2026-09-28T21:00:00.000;1\n")
    assert ni.stream_stats(str(flat)) is None


def test_the_rounding_precision_is_pinned_by_a_value_that_distinguishes_it(tmp_path):
    """`round(gaps, 1)` / `round(span, 1)` / `round(gap_s, 2)` — the mutants change the decimal place.
    A value whose 1 dp and 2 dp readings are EQUAL cannot see them, which is how the first version of
    the E10′ test let `round(gaps, 2)` survive while asserting `== 2.8`. These values differ at the dp."""
    p = tmp_path / "dp.txt"
    _stream(p, [(0, 10), (16.06, 10)], step=1.0)  # a 7.06 s hole: 1 dp → 7.1, 2 dp → 7.06
    st = ni.stream_stats(str(p), gap_s=5.0)
    assert st["gaps_s"] == 7.1, st  # kills round(gaps, 2) and round(gaps, None)
    assert st["span_s"] == 25.1, st  # 1 dp; kills round(span, 2)/None
    assert ni.stream_stats(str(p), gap_s=5.005)["gap_s"] == 5.0, "gap_s is 2 dp"  # kills round(gap_s, 3)
    assert ni.stream_stats(str(p), gap_s=5.006)["gap_s"] == 5.01, "…and rounds at the 2nd dp"


def test_the_o2_ring_csv_is_parsed_by_its_own_format_not_iso(tmp_path):
    """`iso = False` — mutants are `None` and `True`.

    The flag is latched ONCE from the first recognisable row and then drives `_row_seconds`' slice: ISO
    rows are `YYYY-MM-DDTHH:MM:SS.mmm`, the ring's CSV is `HH:MM:SS DD/MM/YYYY`. Reading one with the
    other's offsets yields nonsense or None, so a ring stream must be scored by the ring's format.
    `iso = None` re-enters detection on every row (the latch never holds); `iso = True` reads the ring's
    `HH:MM:SS` with ISO offsets. Both change the NUMBER, which is what is asserted."""
    p = tmp_path / "ring.txt"
    rows = ["21:00:00 28/09/2026;98", "21:00:05 28/09/2026;98", "21:00:30 28/09/2026;97"]
    p.write_text("Time;SpO2\n" + "\n".join(rows) + "\n")
    st = ni.stream_stats(str(p), gap_s=10.0)
    assert st is not None, "the ring's own CSV format must be readable at all"
    assert st["span_s"] == 30.0, st  # 21:00:00 → 21:00:30, by the ring's slice
    assert st["fragments"] == 2 and st["gaps_s"] == 25.0, st  # the 25 s hole clears a 10 s cut


def test_the_night_payload_carries_the_measured_values_not_just_the_keys(tmp_path):
    """`"gaps_s"/"gap_s"/"span_s": stats[…] if stats else None` — the mutant is `if (stats) and False`,
    which keeps the KEYS and makes every value None. A test that only checks the keys exist cannot see
    it — mine did not, which is why it survived — so this one drives the real `night_entry` over a real
    night directory and asserts the VALUES arrived."""
    root = tmp_path
    nd = root / "2026-09-28"
    nd.mkdir()
    _stream(nd / "Polar_H10_02849638_20260928213612_ECG.txt", [(0, 60), (75, 60)], step=0.1)
    e = ni.night_entry(str(root), str(nd), deadline=None)
    ecg = e.get("ECGDex")
    assert isinstance(ecg, dict), e
    assert ecg["fragments"] == 2, ecg
    assert ecg["gaps_s"] is not None and ecg["gaps_s"] > 0, ecg  # the magnitude, not just the key
    assert ecg["gap_s"] == ni.GAP_S, ecg  # the bound the count was taken above
    assert ecg["span_s"] is not None and ecg["span_s"] > 100, ecg


def test_a_stream_with_undecodable_bytes_is_read_not_raised(tmp_path):
    """`errors="replace"` — mutants are `errors=None` and dropping the argument. A capture file can hold
    a torn multi-byte sequence (a write interrupted mid-character at a power cut is the ordinary case),
    and the scanner's job is to score the rows it CAN read, not to raise and leave the night unscored.
    With strict errors this read raises UnicodeDecodeError and `stream_stats` returns nothing at all."""
    p = tmp_path / "torn.txt"
    good = "Phone timestamp;v\n2026-09-28T21:00:00.000;1\n2026-09-28T21:00:01.000;1\n"
    tail = "2026-09-28T21:00:02.000;1\n"
    p.write_bytes(good.encode("utf-8") + b"\xff\xfe\n" + tail.encode("utf-8"))
    st = ni.stream_stats(str(p), gap_s=5.0)
    assert st is not None, "a torn byte must not take the whole stream down"
    assert st["span_s"] == 2.0, st  # the readable rows are still scored end to end


def test_the_format_is_latched_by_the_first_recognisable_row_not_re_detected(tmp_path):
    """`iso = False` — the surviving mutant is `iso = None`, which un-latches the flag so every row
    re-runs detection. The latch is the contract: the FIRST recognisable row decides how the whole
    stream is sliced, and a later row that happens to match the other pattern does not change it.

    That matters for a torn or concatenated file. Here the ring's `HH:MM:SS DD/MM/YYYY` rows latch the
    O2 format, and a stray ISO-shaped row must still be read with the ring's offsets — `2026-09-28T…`
    sliced as `HH:MM:SS` gives `20:26:-9` → ValueError → None → skipped, so the span stays the ring's.
    With `iso = None` the stray row re-detects as ISO, is read as 21:00 and joins the span."""
    p = tmp_path / "mixed.txt"
    p.write_text(
        "Time;v\n"
        "21:00:00 28/09/2026;1\n"
        "21:00:02 28/09/2026;1\n"
        "2026-09-28T23:00:00.000;1\n"  # ISO-shaped, arriving AFTER the latch
        "21:00:04 28/09/2026;1\n"
    )
    st = ni.stream_stats(str(p), gap_s=10.0)
    assert st is not None, st
    assert st["span_s"] == 4.0, st  # the ring's four seconds; the stray row contributed nothing
    assert st["fragments"] == 1 and st["gaps_s"] == 0.0, st


# ── `night_entry`'s own wiring, pulled into scope by E10′ ────────────────────────────────────────────
# Four mutants survived on lines this branch did not touch, because adding three keys put the whole
# function in the diff-scoped gate's sight. Each is a real behaviour with no test observing it.


def test_the_primary_reads_from_the_tree_the_files_came_from(tmp_path):
    """`tree = i if tree is None else tree` — the mutant is `or True`, which keeps the LAST alternative's
    index instead of the first. CPAPDex's patterns are alternatives (`cpap/…` then `cpap-ble/…`), and
    `_expand_alt`'s docstring states the contract: the primary must read from the tree the files came
    from. With the mutant, a night whose EDFs live in `cpap/` is asked for its primary from `cpap-ble/`
    and finds none."""
    # ⚠️ A pattern containing "/" resolves against the capture ROOT, not the night dir (`_expand`:
    # `base = root if "/" in pattern else night_dir`). My first fixture put the EDF inside the night
    # folder and CPAPDex came back None — the layout is the contract, and it is worth stating here
    # because the same mistake reads as "the node found nothing" rather than "the test built it wrong".
    nd = tmp_path / "2026-09-28"
    nd.mkdir()
    (tmp_path / "cpap" / "DATALOG" / "20260928").mkdir(parents=True)
    (tmp_path / "cpap" / "DATALOG" / "20260928" / "20260928_215854_BRP.edf").write_bytes(b"0" * 64)
    e = ni.night_entry(str(tmp_path), str(nd), deadline=None)
    cp = e.get("CPAPDex")
    assert isinstance(cp, dict), e
    assert cp["files"], "the first alternative's files must be found"
    assert all("cpap-ble" not in f for f in cp["files"]), cp["files"]


def test_a_node_with_no_primary_yields_no_fragments_rather_than_asking_for_one(tmp_path):
    """`prims = … if primary else []` — the mutant is `if (primary) or True`, which calls `_expand_alt`
    with `primary=None` even for a node that declares none. GlucoDex and EEGDex have no primary: the
    honest answer is `fragments: None`, not a lookup against a pattern that does not exist."""
    nd = tmp_path / "2026-09-28"
    nd.mkdir()
    e = ni.night_entry(str(tmp_path), str(nd), deadline=None)
    for node in ("GlucoDex", "EEGDex"):
        v = e.get(node)
        assert v is None or (isinstance(v, dict) and v.get("fragments") is None), (node, v)


def test_a_derived_tool_and_the_arrival_list_resolve_against_the_capture_ROOT(tmp_path):
    """`_expand(root, …)` → `_expand(None, …)` in the DERIVED loop and in the `arrival` line. `_expand`
    picks `base = root if "/" in pattern else night_dir`, so `root` is what makes a pattern reach
    outside the night directory — and passing None raises rather than returning nothing. Both call
    sites are exercised here on a night that satisfies a derived tool and carries an arrival sidecar."""
    nd = tmp_path / "2026-09-28"
    nd.mkdir()
    for name in (
        "Polar_H10_02849638_20260928213612_HR.txt",
        "Polar_VeritySense_0C301E3F_20260928210610_PPG.txt",
        "Wellue_O2Ring-S_S8AW2100_20260928213651_SPO2.csv",
        "Polar_H10_02849638_20260928213612_PMDARRIVAL.csv",
    ):
        (nd / name).write_text("Phone timestamp;v\n2026-09-28T21:00:00.000;1\n")
    e = ni.night_entry(str(tmp_path), str(nd), deadline=None)
    assert e["3 corner hat"] is True, e["3 corner hat"]  # the DERIVED loop resolved every required pattern
    assert e["arrival"] and any("PMDARRIVAL" in a for a in e["arrival"]), e["arrival"]
    # …and the paths are relative to ROOT, which is the thing `root` is for
    assert all(a.startswith("2026-09-28/") for a in e["arrival"]), e["arrival"]


# ── the cache entry's SHAPE is part of its key (the 2026-10-03 "no nights on disk" outage) ───────────


def test_an_entry_written_BEFORE_a_key_existed_is_recomputed_not_read_as_a_hit(tmp_path):
    """The outage, planted. #3233 added `gaps_s` to the stats dict and `night_entry` reads it
    unconditionally — right, because the magnitude exists and publishing null for it would be
    absence-as-value in reverse. But the key was size+mtime, and a captured file that has stopped growing
    never changes either, so every entry the pre-#3233 build wrote for a FINISHED night stayed a hit
    while lacking the key. `/api/nights` raised `KeyError: gaps_s` and the Vigil Nights page read "no
    nights on disk" for about 3.5 days."""
    captures = tmp_path / "captures"
    captures.mkdir()
    p = captures / "s.txt"
    _stream(p, [(0, 100), (150, 100)])
    st = os.stat(p)
    (tmp_path / "run").mkdir()
    # exactly what the old build wrote: the old key, and stats WITHOUT `gaps_s`
    (tmp_path / "run" / ni._CACHE_NAME).write_text(
        json.dumps(
            {
                "s.txt": {
                    "key": f"{st.st_size}:{st.st_mtime_ns}",
                    "stats": {"fragments": 2, "coverage": 1.0, "span_s": 250.0, "gap_s": 2.0},
                }
            }
        )
    )
    ni._cache.clear()
    ni._cache_loaded_from = None
    stats, pending = ni.cached_stats(str(captures), str(p), None)
    assert pending is False
    # 51 s is the real hole in this fixture (rows stop at t=99 and resume at t=150), measured from the
    # file — not a null standing in for a key the entry never had.
    assert stats["gaps_s"] == 51.0, "recomputed from the file, not read back short a key"
    assert set(stats) == set(ni._STATS_KEYS)
    # ... and the entry is rewritten, so the next process does not pay for it again
    disk = json.load(open(tmp_path / "run" / ni._CACHE_NAME))
    assert disk["s.txt"]["key"].endswith(f":{ni._STATS_SHAPE}")
    assert "gaps_s" in disk["s.txt"]["stats"]


def test_CONTROL_an_entry_of_the_CURRENT_shape_is_still_a_hit(tmp_path, monkeypatch):
    """The cache must still save its seconds — the whole point of it is that a finished night is scanned
    once. A fingerprint that invalidated every entry would turn a 15 s budget into a rescan of the box."""
    captures = tmp_path / "captures"
    captures.mkdir()
    p = captures / "s.txt"
    _stream(p, [(0, 100), (150, 100)])
    ni._cache.clear()
    ni._cache_loaded_from = None
    first, _ = ni.cached_stats(str(captures), str(p), None)
    ni._cache.clear()
    ni._cache_loaded_from = None
    monkeypatch.setattr(ni, "stream_stats", lambda *a, **k: (_ for _ in ()).throw(AssertionError("recounted")))
    again, pending = ni.cached_stats(str(captures), str(p), None)
    assert again == first and pending is False


def test_the_declared_stats_shape_is_what_stream_stats_actually_RETURNS(tmp_path):
    """The mechanism that stops this recurring. A version number someone has to remember to bump is the
    same defect waiting for the next key; this reds the suite the moment `_STATS_KEYS` and `stream_stats`
    disagree in either direction, which is what makes the cache key self-invalidating."""
    p = tmp_path / "s.txt"
    _stream(p, [(0, 100), (150, 100)])
    assert set(ni.stream_stats(str(p))) == set(ni._STATS_KEYS)


def test_ONE_bad_night_does_not_take_the_other_eighty_nine_down(tmp_path, monkeypatch):
    """`index_nights` was a bare comprehension, so the first night that raised took the whole listing with
    it and `/api/nights` returned one `{"error": …}` for a box holding 90 nights. The failing night keeps
    its DATE and names what failed — omitting it would read as a night that was never captured, which is
    the same absence-as-value trap one level up from the field."""
    _night(tmp_path, "2026-09-19")
    _night(tmp_path, "2026-09-20")
    real = ni.night_entry

    # ⚠️ THE DOUBLE MIRRORS THE REAL SIGNATURE, and it gained `stamps` on 2026-10-10: `_night_row` now
    # tells `night_entry` WHICH recording the row is for, because one band can carry two. A 3-argument
    # stub raised `TypeError: … 4 were given` and the test read as a listing failure — a double that has
    # drifted from the function it stands in for reports on nothing.
    def boom(captures, night_dir, deadline, stamps=None):
        if night_dir.endswith("2026-09-19"):
            raise KeyError("gaps_s")
        return real(captures, night_dir, deadline)

    monkeypatch.setattr(ni, "night_entry", boom)
    rows = ni.index_nights(str(tmp_path), 60)
    assert [r["night"] for r in rows] == ["2026-09-19", "2026-09-20"], "both nights are still listed"
    bad = next(r for r in rows if r["night"] == "2026-09-19")
    assert bad["error"] == "KeyError: 'gaps_s'"
    assert not any(k in bad for k in ni.COLUMNS), "an error row carries no node key to be mistaken for data"
    assert next(r for r in rows if r["night"] == "2026-09-20")["OxyDex"] is not None
    assert ni.pending_count(rows) >= 0, "the error row does not break the pending tally"


def test_a_deadline_not_yet_PASSED_still_allows_the_work(tmp_path, monkeypatch):
    """`>` not `>=`, pinned at the one instant that separates them. The budget is a deadline, so the work
    is deferred once the clock is PAST it — at exactly the deadline there is still time, and deferring
    there would make a zero-length budget defer everything while reading as if it had tried."""
    captures = tmp_path / "captures"
    captures.mkdir()
    p = captures / "s.txt"
    _stream(p, [(0, 100)])
    ni._cache.clear()
    ni._cache_loaded_from = None
    monkeypatch.setattr(ni.time, "monotonic", lambda: 1000.0)
    st, pending = ni.cached_stats(str(captures), str(p), deadline=1000.0)
    assert pending is False and st["fragments"] == 1, "at the deadline, not past it"
    # A SECOND FILE, because the first is now IN the cache and a hit beats the deadline by design — the
    # one-line version of this test asserted the deferral against an entry it had just written.
    p2 = captures / "t.txt"
    _stream(p2, [(0, 100)])
    st, pending = ni.cached_stats(str(captures), str(p2), deadline=999.999)
    assert pending is True and st is None, "past it, the work is deferred and says so"


def test_the_listing_defaults_to_SIXTY_nights_and_a_FIFTEEN_second_budget(tmp_path, monkeypatch):
    """Both defaults are the contract `/api/nights` relies on when it passes neither, and a signature-
    reading test cannot see them: mutmut applies a mutated default at CALL time while leaving the visible
    `def` alone (`ext:memory/a-signature-reading-test-cannot-see-a-mutated-default`). So they are observed
    through behaviour — how many nights come back, and what deadline the per-night call is handed."""
    # 🔴 THE SEAM MOVED, DELIBERATELY. This stubbed `list_nights`, which `index_nights` NO LONGER CALLS:
    # row identity is `(night band, recording start)` (owner ruling 2026-10-10), so the listing enumerates
    # BANDS over the union of folders via `_recordings`. A stub on the old seam intercepted nothing and
    # the test saw 0 rows — the "a double that no longer doubles anything" failure, which is worse than a
    # break because a differently-shaped suite could have gone green on it.
    monkeypatch.setattr(
        ni,
        "_recordings",
        # The second parameter is the span pass's own deadline: `index_nights` hands it the SAME one it
        # hands `night_entry`, so a stub that takes only `captures` breaks on arity rather than silently
        # intercepting nothing — which is the failure the comment above records. The third is the set the
        # pass fills with sessions it left without an end; this stub leaves it empty. The fourth is the end
        # map `index_nights` reads each recording's end from, so the stub fills it for every start it names.
        lambda captures, deadline=None, unread=None, ends=None: (
            ends.update({float(d): float(d) for d in range(1, 10)}),
            [(f"2026-07-{d:02d}", frozenset({float(d)})) for d in range(1, 10)] * 7,
        )[1],
    )
    seen: list = []

    def rec(captures, night_dir, deadline, stamps=None):
        seen.append(deadline)
        return {"night": os.path.basename(night_dir)}

    monkeypatch.setattr(ni, "night_entry", rec)
    monkeypatch.setattr(ni.time, "monotonic", lambda: 5000.0)
    rows = ni.index_nights(str(tmp_path))
    assert len(rows) == 60, "the newest sixty, which is what the page asks for when it asks for nothing"
    assert seen and all(d == 5015.0 for d in seen), "a fifteen-second budget, handed to every night"


# ── the folder is not the recording (NIGHT-IS-THE-RECORDING-2026-10-05 §⑥) ───────────────────────────


def test_a_folder_holding_TWO_NIGHTS_is_published_as_TWO_RECORDINGS(tmp_path):
    """A calendar folder holds every session stamped that DATE, which is not one night's sleep. Measured on
    2026-10-04: a 00:26 session (the night that began 10-03) and a 22:00 one, 18 files, handed to a page as
    one set — and `pat-three-corner` re-grouped it wrong, taking the largest file per device independently
    and computing a -14.94 h three-way overlap.

    Grouping is `nightqc.night_key_band`, the noon-to-noon window the owner ruled on 2026-10-13. The QC
    verdict is scoped by the SLEEP band, and the two answer different questions — which night a session
    belongs to, and what counts as that night's signal — so a monitor click and a verdict still cannot
    disagree about which sessions are one night. The folder-wide keys stay as they were —
    this is an additive field, because an existing reader of `files` must not silently receive a subset."""
    root = str(tmp_path)
    d = os.path.join(root, "captures", "2026-10-04")
    os.makedirs(d, exist_ok=True)
    # the night that BEGAN 10-03: a 00:26 session, before the 18:00 band edge
    _w(os.path.join(d, "Polar_H10_02849638_20261004002801_ECG.txt"), ISO_ROWS)
    _w(os.path.join(d, "Polar_H10_02849638_20261004002801_PMDARRIVAL.csv"), "Phone timestamp;device;meas\n")
    # the night that BEGAN 10-04: a 22:00 session, after it
    _w(os.path.join(d, "Polar_H10_02849638_20261004220206_ECG.txt"), ISO_ROWS)
    _w(os.path.join(d, "Polar_H10_02849638_20261004220206_PMDARRIVAL.csv"), "Phone timestamp;device;meas\n")

    # 🔴 THE CONTRACT CHANGED ON PURPOSE (owner ruling 2026-10-10). Row identity is
    # `(night band, recording start)`, so one folder holding two nights is TWO ROWS of the listing — not
    # two entries inside one folder's row. The folder is no longer the unit, which is the whole point:
    # the 00:26 session BELONGS to the night that began 10-03 and is now listed there, under a band whose
    # own folder was never created (ADOPTION). Before this ruling it was filed under 2026-10-04 because
    # that is the folder its bytes landed in, and the page showed one night as two.
    rows = ni.index_nights(root, budget_s=None)
    names = [r["night"] for r in rows]
    assert names == ["2026-10-03", "2026-10-04"], (
        "one folder, two recordings, each listed under the EVENING its band is anchored on and ordered "
        f"as the nights happened: {names}"
    )
    first, second = rows
    # ⚠️ AND 2026-10-03 HAS NO FOLDER AT ALL — the row exists because the BAND does. Enumerating folders
    # is exactly what dropped this session from the listing.
    assert not os.path.isdir(os.path.join(root, "captures", "2026-10-03"))
    assert first["ECGDex"]["files"] == ["2026-10-04/Polar_H10_02849638_20261004002801_ECG.txt"]
    assert second["ECGDex"]["files"] == ["2026-10-04/Polar_H10_02849638_20261004220206_ECG.txt"]
    assert first["arrival"] == ["2026-10-04/Polar_H10_02849638_20261004002801_PMDARRIVAL.csv"]
    assert second["arrival"] == ["2026-10-04/Polar_H10_02849638_20261004220206_PMDARRIVAL.csv"]
    # the recording start is the second half of the identity, so two rows are distinguishable
    assert first["recording_start"] == "2026-10-04 00:28" and second["recording_start"] == "2026-10-04 22:02"
    # 🔴 CONSECUTIVE KEY BANDS ABUT, BY OWNER RULING (2026-10-13): "no session falls between two
    # nights". These are the bands the LISTING keys by, and they are noon-to-noon, so they tile the clock
    # and every stamp has exactly one night.
    #
    # ⏪ THEY USED TO SIT 8 H APART, and that gap is now the SLEEP band's, not the key's. A sleep band is
    # 16 h (18:00→10:00), so 10:00–18:00 belongs to no night's SIGNAL — wear there is excluded from the
    # night with its span named (NIGHT-IS-THE-RECORDING §scope) rather than folded into whichever night
    # is nearer. The exclusion survives this change: the gap moved from the key to admission, where the
    # numbers are actually read. `nightqc._NIGHT_BEGIN_H`'s comment carries the 24-test measurement.
    b1, b2 = first["recordings"][0], second["recordings"][0]
    assert b2["begin"] - b1["end"] == 0.0, (
        f"the key bands tile, so night D+1 opens where night D closed: {b1['end']} → {b2['begin']}"
    )
    assert b1["end"] - b1["begin"] == 24 * 3600.0
    # and the SLEEP band it is keyed beside still leaves the 8 h daytime window to neither night
    import nightqc as _nq

    s1 = _nq.night_band(first["recordings"][0]["first"])
    s2 = _nq.night_band(second["recordings"][0]["first"])
    assert s2[0] - s1[1] == 8 * 3600.0, f"the sleep bands still stand 8 h apart: {s1} → {s2}"
    assert s1[1] - s1[0] == 16 * 3600.0


def test_a_file_with_NO_SESSION_STAMP_is_named_not_filed_under_a_guessed_band(tmp_path):
    """∅ The CPAP trees are keyed by DATE and carry no session stamp. Assigning them to whichever band the
    folder's name suggests would be a guess presented as grouping, and dropping them would make the
    monitor's own handoff lossy — so they are returned separately and the caller says so."""
    entry = {
        "arrival": ["2026-10-04/Polar_H10_02849638_20261004220206_PMDARRIVAL.csv"],
        "ECGDex": {"files": ["2026-10-04/Polar_H10_02849638_20261004220206_ECG.txt"]},
        "CPAPDex": {"files": ["2026-10-04/cpap/DATALOG/20261004/20261004_220000_BRP.edf"]},
    }
    recs, unassigned = ni.recordings_of(entry)
    assert [r["recording"] for r in recs] == ["2026-10-04"]
    assert recs[0]["files"] == {"ECGDex": ["2026-10-04/Polar_H10_02849638_20261004220206_ECG.txt"]}, (
        "the stamped file bands; the CPAP tree does not appear under it"
    )
    assert unassigned == ["2026-10-04/cpap/DATALOG/20261004/20261004_220000_BRP.edf"]
    assert all("cpap" not in f for r in recs for v in r["files"].values() for f in v)


def test_session_epoch_refuses_a_serial_and_an_impossible_instant(tmp_path):
    """The stamp is anchored between separators for the reason `pat-feasibility.js` is: a loose 8-then-6
    scan grabs the H10's device serial instead of the date, which is the zero-nights bug. And a stamp that
    looks real but names no instant is None, never a rolled-over date."""
    assert ni.session_epoch("Polar_H10_H10-01_ECG.txt") is None
    assert ni.session_epoch("Polar_X_20261332999999_ECG.txt") is None, "month 13 is not a time"
    assert ni.session_epoch("cpap/DATALOG/20261004/x_BRP.edf") is None
    assert ni.session_epoch("Polar_H10_02849638_20261004220206_ECG.txt") is not None
    assert ni.session_epoch("Polar_H10_02849638_20260919_220000_ECG.txt") is not None, "both layouts parse"


def test_an_unstamped_file_does_not_STOP_the_grouping_and_first_is_the_EARLIEST_session(tmp_path):
    """Two mutants of `recordings_of` that the tests above could not see, each needing its own shape.

    `continue` → `break`: a file with no session stamp must be SKIPPED, not end the walk. One unstamped
    file at the end of a list cannot show the difference — the loop was finishing anyway. So the list here
    puts the CPAP tree FIRST, with stamped files after it: under `break` those never band and the recording
    loses them silently, which is the §∅ failure (a dropped file reported as an absent night).

    `r["first"] = min(...)` → `None`: a recording's `first` is the earliest session IN it, and a band holds
    several. A single-session recording cannot see this — min(x, x) is x either way — so this band carries
    three sessions and the assertion names the earliest, which is also what makes `first` usable as "when
    did this night actually start" rather than "whichever session was walked last"."""
    entry = {
        "arrival": [],
        "CPAPDex": {
            "files": [
                # FIRST in the list, and unstamped: the position is the point
                "2026-10-04/cpap/DATALOG/20261004/20261004_220000_BRP.edf",
            ]
        },
        "ECGDex": {
            "files": [
                "2026-10-04/cpap/DATALOG/20261004/nostamp_BRP.edf",
                "2026-10-04/Polar_H10_02849638_20261004233000_ECG.txt",
                "2026-10-04/Polar_H10_02849638_20261004220206_ECG.txt",
                "2026-10-04/Polar_H10_02849638_20261005010000_ECG.txt",
            ]
        },
    }
    recs, unassigned = ni.recordings_of(entry)
    assert [r["recording"] for r in recs] == ["2026-10-04"], recs
    got = recs[0]["files"]["ECGDex"]
    assert len(got) == 3, f"an unstamped file must not end the walk — the three stamped files band: {got}"
    assert len(unassigned) == 2

    want = ni.session_epoch("Polar_H10_02849638_20261004220206_ECG.txt")
    assert recs[0]["first"] == want, (
        "`first` is the EARLIEST session in the recording (22:02), not the last one walked (01:00) "
        f"and not None: {recs[0]['first']} != {want}"
    )
    assert recs[0]["begin"] <= recs[0]["first"] < recs[0]["end"]


def test_ARRIVAL_FILES_BAND_AND_SORT_and_TWO_KEY_BANDS_STAY_TWO_RECORDINGS(tmp_path):
    """Four more mutants of `recordings_of` that the tests above could not see (#3650's diff-scoped
    gate). All four need one shape: an `arrival` list that is NON-EMPTY and spans two key bands.

    `entry.get("arrival") or []` -> `and []`, and `entry.get("arrival")` -> `entry.get(None)`: both hand
    back an EMPTY arrival list. Every test above passes `arrival: []` already, and an empty list cannot
    tell an emptied one from itself.

    `r["arrival"] = sorted(r["arrival"])` -> `None`: a recording's arrival files are SORTED, so this
    fixture lists them out of walk order and the assertion names the order rather than the membership.

    `by_band.setdefault(name, ...)` -> `setdefault(None, ...)`: one key for every band merges two nights
    into ONE recording carrying the first name. A single-band fixture cannot see it, so this one spans
    two — which is also the §(6) property stated through `recordings_of` directly rather than through
    `index_nights`."""
    entry = {
        "arrival": [
            # OUT OF ORDER on purpose: the later session is listed first
            "2026-10-04/Polar_H10_02849638_20261004233000_PMDARRIVAL.csv",
            "2026-10-04/Polar_H10_02849638_20261004220206_PMDARRIVAL.csv",
            # and this one sits in the NEXT key band, 15:00 the following afternoon
            "2026-10-05/Polar_H10_02849638_20261005150000_PMDARRIVAL.csv",
        ],
    }
    recs, unassigned = ni.recordings_of(entry)
    assert [r["recording"] for r in recs] == ["2026-10-04", "2026-10-05"], recs
    assert recs[0]["arrival"] == [
        "2026-10-04/Polar_H10_02849638_20261004220206_PMDARRIVAL.csv",
        "2026-10-04/Polar_H10_02849638_20261004233000_PMDARRIVAL.csv",
    ], f"the arrival files band, and they are sorted rather than kept in walk order: {recs[0]['arrival']}"
    assert recs[1]["arrival"] == ["2026-10-05/Polar_H10_02849638_20261005150000_PMDARRIVAL.csv"]
    assert unassigned == []
    assert recs[1]["begin"] == recs[0]["end"], "the key bands abut, so the two recordings are adjacent"


# ══ ONE NIGHT IS ONE ROW, EVEN WHEN THE POLAR STREAMS START AFTER MIDNIGHT (owner report 2026-10-09→10) ══
# The night of 10-09→10-10 is ONE recording: ring at 21:25 in folder 2026-10-09, Verity at 01:47 and H10
# at 01:50 in folder 2026-10-10. The page showed it as TWO nights — 10-09 (OxyDex) and 10-10 (the Polar
# nodes plus an OxyDex "0 kB / ?" cell). Nothing was wrong with the capture; the listing grouped by folder.


def _last_night(root):
    """Last night's real shape, from the box reading: one recording across two folders, plus the morning
    daytime ring session whose stream files are 0-byte buffered headers (brief §④′)."""
    d9, d10 = os.path.join(root, "2026-10-09"), os.path.join(root, "2026-10-10")
    for d in (d9, d10):
        os.makedirs(d, exist_ok=True)
    open(os.path.join(d9, "Wellue_O2Ring-S_ABC_20261009212546_SPO2.csv"), "w").write("x" * 587000)
    for suf, sz in (("ECG", 5000), ("ACC", 1000)):
        open(os.path.join(d10, f"Polar_H10_02849638_20261010015024_{suf}.txt"), "w").write("x" * sz)
    for suf, sz in (("PPG", 4000), ("ACC", 1000)):
        open(os.path.join(d10, f"Polar_VeritySense_0C301E3F_20261010014748_{suf}.txt"), "w").write("x" * sz)
    for suf in ("PPG", "PLETHA", "PPG2W", "ACCRAW"):
        open(os.path.join(d10, f"Wellue_O2Ring-S_ABC_20261010091801_{suf}.txt"), "w").close()
    open(os.path.join(d10, "Wellue_O2Ring-S_ABC_20261010091801_SPO2.csv"), "w").close()
    return d9, d10


def _nodes(entry):
    return sorted(k for k, v in entry.items() if isinstance(v, dict) and v.get("files"))


def test_a_night_whose_polar_streams_start_after_midnight_is_ONE_row(tmp_path):
    """🔴 THE PLANT, red on main. The evening folder's row must carry every device of the recording,
    including the sets whose BYTES live under the next date — membership by session START, which is what
    `solid_night_inputs.in_band` decides and what makes the two-folder bound structural.

    On main this row holds OxyDex alone and the five Polar columns appear under 2026-10-10."""
    d9, _d10 = _last_night(str(tmp_path))
    got = _nodes(ni.night_entry(str(tmp_path), d9))
    for node in ("OxyDex", "ECGDex", "PPGDex", "MotionDex"):
        assert node in got, f"{node} missing from the evening row: {got}"


def test_the_MORNING_folder_no_longer_carries_a_phantom_night(tmp_path):
    """The other half of the split, and the "0 kB / ?" cell the owner actually saw: folder 2026-10-10
    held only sessions belonging to 10-09's band, so it must contribute NO row of its own — rather than a
    second night whose OxyDex cell is a 0-byte buffered header read as a night with no data."""
    _d9, d10 = _last_night(str(tmp_path))
    entry = ni.night_entry(str(tmp_path), d10)
    assert _nodes(entry) == [], f"the morning folder still claims a night: {_nodes(entry)}"
    zero = [k for k, v in entry.items() if isinstance(v, dict) and v.get("bytes") == 0]
    assert zero == [], f"a 0-byte cell is still published as a night's data: {zero}"


def test_TWO_GENUINELY_SEPARATE_NIGHTS_STAY_TWO_ROWS(tmp_path):
    """THE CONTROL that keeps this from being a merge-everything change. Two evenings, each with its own
    first donning after 18:00, must remain two rows — if band membership were widened to "any file under
    either folder" this is what would fail, and the fix would read as working on the plant alone."""
    root = str(tmp_path)
    for day, stamp in (("2026-10-01", "20261001213000"), ("2026-10-02", "20261002220000")):
        d = os.path.join(root, day)
        os.makedirs(d, exist_ok=True)
        open(os.path.join(d, f"Wellue_O2Ring-S_ABC_{stamp}_SPO2.csv"), "w").write("x" * 1000)
        open(os.path.join(d, f"Polar_H10_02849638_{stamp}_ECG.txt"), "w").write("x" * 1000)
    for day in ("2026-10-01", "2026-10-02"):
        got = _nodes(ni.night_entry(root, os.path.join(root, day)))
        assert "OxyDex" in got and "ECGDex" in got, (day, got)
    # and neither night swallowed the other's files
    e1 = ni.night_entry(root, os.path.join(root, "2026-10-01"))
    assert all("2026-10-02" not in f for f in e1["OxyDex"]["files"]), e1["OxyDex"]["files"]


def test_a_DATE_KEYED_tree_is_not_expanded_across_folders(tmp_path):
    """⚠️ THE CPAP TREES ARE ROOT-RELATIVE, and `session_epoch` returns None for them (its docstring says
    why). Since 2026-11-07 the reader looks in folder D+1 too, because a file NAME carries its session
    start (`cpap_edf_writer.datalog_night`). An evening session in D+1 belongs to night D+1, so it stays
    out of night D: the second folder is read by stamp, never by a guess."""
    root = str(tmp_path)
    os.makedirs(os.path.join(root, "2026-10-09"), exist_ok=True)
    for ymd in ("20261009", "20261010"):
        d = os.path.join(root, "cpap", "DATALOG", ymd)
        os.makedirs(d, exist_ok=True)
        open(os.path.join(d, f"{ymd}_220000_BRP.edf"), "w").write("x" * 100)
    cell = ni.night_entry(root, os.path.join(root, "2026-10-09")).get("CPAPDex")
    assert cell and all("20261009" in f for f in cell["files"]), cell


# ══ THE RECORDING ENUMERATION'S OWN EDGES (2026-10-10) ═════════════════════════════════════════════


def test_ONE_BAND_IS_ONE_ROW_and_a_doff_gap_splits_its_RECORDINGS(tmp_path):
    """🔴 THE ROW IS THE NIGHT (owner ruling 2026-11-01, reversing the 2026-10-10 row identity
    `(night band, recording start)`). The ring at 21:25 and the Polar sets at 01:47/01:50 — which land
    in DIFFERENT folders — are ONE recording, and the 09:18 morning session is a SECOND recording. Both
    are sessions of the SAME row, each with its own start and end; the night never shows twice.

    ⚠️ AND THE CHAIN IS MEASURED END-TO-START, which my first version got wrong. The ring begins 21:25
    and the H10 01:50 — 4 h 22 m apart by START, so a start-to-start gap split the night in two. The
    Polar sessions begin INSIDE the ring's 5.8 h recording, so the wear never stopped; what separates
    09:18 is that it begins 6 h after the chain's furthest END."""
    import time as _t

    root = str(tmp_path)
    c = os.path.join(root, "captures")
    ep = lambda s: _t.mktime(_t.strptime(s, "%Y%m%d%H%M%S"))  # noqa: E731

    def put(day, name, size, end):
        """`end` ON BOTH RAILS. These files are `x`-fill for their SIZE, so they carried no stamp at all
        — which stated their end to the mtime premise and to nobody else once the end became a
        measurement. The stamped last row is what `_session_spans` reads now; the mtime is what the
        budget-exhausted pass falls back to."""
        d = os.path.join(c, day)
        os.makedirs(d, exist_ok=True)
        p = os.path.join(d, name)
        iso = _dt.datetime.strptime(end, "%Y%m%d%H%M%S").strftime("%Y-%m-%dT%H:%M:%S.000")
        with open(p, "w") as fh:
            fh.write("x" * size + f"\n{iso};0;0\n")
        e = ep(end)
        os.utime(p, (e, e))

    put("2026-10-09", "Wellue_O2Ring-S_A_20261009212546_SPO2.csv", 587000, "20261010031500")
    put("2026-10-10", "Polar_H10_02849638_20261010015024_ECG.txt", 5000, "20261010064500")
    put("2026-10-10", "Wellue_O2Ring-S_A_20261010091801_SPO2.csv", 100, "20261010101500")
    rows = ni.index_nights(root, budget_s=None)
    assert [r["night"] for r in rows] == ["2026-10-09"], [r["night"] for r in rows]
    (night,) = rows
    assert night["recording_start"] == "2026-10-09 21:25", night["recording_start"]
    # each recording with its own span: the night ends at the H10's 06:45, which is the chain's reach
    assert night["sessions"] == [
        {"start": "2026-10-09 21:25", "end": "2026-10-10 06:45", "daytime": False},
        {"start": "2026-10-10 09:18", "end": "2026-10-10 10:15", "daytime": False},
    ], night["sessions"]
    # the night carries BOTH devices despite their bytes living under two dates — the reported defect
    assert night["OxyDex"] and night["ECGDex"], night
    # and the morning ring is in the SAME row's cell, not a "0 kB / ?" cell on a phantom 10-10 night
    assert any("20261010091801" in f for f in night["OxyDex"]["files"]), night["OxyDex"]["files"]


def test_a_DATE_KEYED_night_with_no_session_stamp_anywhere_still_gets_a_row(tmp_path):
    """🔴 THE LOSS I ALMOST SHIPPED. The CPAP trees are date-keyed and carry no session stamp, so a night
    whose only data is CPAP produces NO recording — and enumerating recordings alone gave ZERO rows for a
    night that is on disk. That is `_night_row`'s own trap one level up: "an omitted night reads as a
    night that was never captured"."""
    root = str(tmp_path)
    os.makedirs(os.path.join(root, "captures", "2026-10-07"), exist_ok=True)
    _edf(os.path.join(root, "captures", "cpap", "DATALOG", "20261007", "20261007_220000_BRP.edf"))
    rows = ni.index_nights(root, budget_s=None)
    assert [r["night"] for r in rows] == ["2026-10-07"], rows
    assert rows[0]["CPAPDex"], rows[0]
    # it has no recording, so it carries no recording_start — the identity's second half is absent, not 0
    assert "recording_start" not in rows[0]


def test_an_EMPTY_date_folder_claims_no_night_and_a_stampless_file_is_not_a_session(tmp_path):
    """Two absences that must NOT become rows. A folder whose files all band to the previous evening must
    stay rowless — otherwise the phantom second row the owner reported comes straight back — and a file
    with no session stamp contributes no session start to chain on."""
    root = str(tmp_path)
    d = os.path.join(root, "captures", "2026-10-11")
    os.makedirs(d, exist_ok=True)
    open(os.path.join(d, "notes.txt"), "w").write("no session stamp here")
    assert ni.index_nights(root, budget_s=None) == []


def test_a_file_that_vanishes_between_the_glob_and_the_stat_is_skipped(tmp_path, monkeypatch):
    """The capture tree is written while it is read. A file listed by the glob and gone by the `stat`
    must drop out of the span map rather than taking the whole listing down — `index_nights` is the
    endpoint the Nights page calls, and one racing unlink must not empty it."""
    root = str(tmp_path)
    _night(root, "2026-09-19", cpap=False)
    real = ni.os.path.getmtime

    def vanishing(p):
        if p.endswith("_ECG.txt"):
            raise OSError(2, "No such file or directory")
        return real(p)

    monkeypatch.setattr(ni.os.path, "getmtime", vanishing)
    rows = ni.index_nights(root, budget_s=None)
    assert [r["night"] for r in rows] == ["2026-09-19"], rows


def test_an_EMPTY_date_keyed_tree_is_not_a_night(tmp_path):
    """The other side of the date-keyed row: a `DATALOG/<ymd>` directory that exists but holds no file is
    not a night. The daemon creates the tree before the first EDF lands, so an empty one is a night that
    has not arrived — and publishing it would be the mirror of the omission it exists to prevent."""
    root = str(tmp_path)
    os.makedirs(os.path.join(root, "captures", "cpap", "DATALOG", "20261008"), exist_ok=True)
    assert ni.index_nights(root, budget_s=None) == []


def test_a_MIDDAY_session_IS_KEYED_TO_ITS_OWN_DAY_not_the_previous_evening(tmp_path):
    """🔴 THE OWNER'S NOON-TO-NOON RULING (2026-10-13), at the one site that used to get it wrong. A
    14:00 session now keys to its OWN day, because the key band runs 12:00 to 12:00 and contains it.

    ⏪ WHAT IT USED TO DO, kept because it is why there are two bands. The sleep band is 16 h
    (18:00→10:00), so 10:00–18:00 belongs to no night under it. I expected `night_band` to return None
    there and asserted it; it does not. For a stamp before 18:00 it anchors to the PREVIOUS evening, so
    14:00 was handed `[prev 18:00, 10:00)` — a band ENDING FOUR HOURS BEFORE IT. That is still true of
    the sleep band and is asserted below, which is the point: a band that does not contain the stamp can
    decide ADMISSION but must never decide the KEY.

    The listing consequence is still that a midday session gets its OWN row rather than vanishing or
    merging into a night's cells. Only the row's key moved."""
    import nightqc

    root = str(tmp_path)
    d = os.path.join(root, "captures", "2026-10-10")
    os.makedirs(d, exist_ok=True)
    _w(os.path.join(d, "Polar_H10_02849638_20261010140000_ECG.txt"), ISO_ROWS)
    t = nightqc.floating_stamp_s("20261010140000")
    band = nightqc.night_band(t)
    assert band is not None and band[1] < t, (
        "the SLEEP band still returns the previous evening's window for a midday stamp — one that does "
        f"not contain it: {band} vs {t}"
    )
    kb = nightqc.night_key_band(t)
    assert kb[0] <= t < kb[1], f"the KEY band must contain the stamp it keys: {kb} vs {t}"
    rows = ni.index_nights(root, budget_s=None)
    assert [r["night"] for r in rows] == ["2026-10-10"], rows
    assert rows[0]["recording_start"] == "2026-10-10 14:00", rows[0]


def test_a_STAMPLESS_file_does_not_STOP_the_scan_of_the_folder(tmp_path):
    """🔴 `continue` → `break` in `_session_spans`, named by CI as a survivor. A folder holds stampless
    files beside stamped ones (`status.json`, a note, a sidecar), and a `break` on the first one would
    abandon every session after it — the night would list with fewer devices, or not at all.

    ⚠️ THE STAMPLESS FILE MUST COME FIRST IN THE SCAN ORDER, or the mutant cannot be seen: after the
    last element `continue` and `break` do the same thing. `glob` here is unsorted, so the fixture uses
    a name that sorts before the capture files AND one that sorts after, which covers the mutant
    whichever order the filesystem returns."""
    root = str(tmp_path)
    d = os.path.join(root, "captures", "2026-10-09")
    os.makedirs(d, exist_ok=True)
    open(os.path.join(d, "AAA-no-stamp.txt"), "w").write("x")  # sorts first
    _w(os.path.join(d, "Polar_H10_02849638_20261009220000_ECG.txt"), ISO_ROWS)
    open(os.path.join(d, "zzz-no-stamp.txt"), "w").write("x")  # sorts last
    rows = ni.index_nights(root, budget_s=None)
    assert [r["night"] for r in rows] == ["2026-10-09"], rows
    assert rows[0]["ECGDex"], "the stamped session after a stampless file must still be scanned"


def test_DROPPING_THE_SCOPE_narrows_the_row_to_its_own_folder(tmp_path):
    """The scope-passing survivors (`_expand(root, night_dir, p, None)` and the argument dropped). With
    the scope the row reaches the recording's second folder; without it the enumeration is this folder
    alone — which is the documented degrade, and now observably different rather than silently equal.

    Before this was simplified the two agreed, because `_expand` recomputed the band from `night_dir`
    when the scope was absent — a second definition of the band that made every scope-dropping mutant
    unkillable."""
    root = str(tmp_path)
    c = os.path.join(root, "captures")
    for day in ("2026-10-09", "2026-10-10"):
        os.makedirs(os.path.join(c, day), exist_ok=True)
    _w(os.path.join(c, "2026-10-09", "Wellue_O2Ring-S_A_20261009212546_SPO2.csv"), "Time,Oxygen Level\n")
    _w(os.path.join(c, "2026-10-10", "Polar_H10_02849638_20261010015024_ECG.txt"), ISO_ROWS)
    d9 = os.path.join(c, "2026-10-09")
    import solid_night_inputs as si

    scope = si.recording_scope(d9)
    with_scope = ni._expand(c, d9, "Polar_H10_*_ECG.txt", scope)
    without = ni._expand(c, d9, "Polar_H10_*_ECG.txt", None)
    assert len(with_scope) == 1, with_scope
    assert without == [], "without the scope the enumeration is this folder alone"


def test_a_file_that_is_not_a_FILE_is_not_a_session(tmp_path):
    """The other half of `_session_spans`' skip: a DIRECTORY whose name carries a session stamp (an
    operator's copy, an unpacked archive) is not a session. `session_epoch` reads the name and would
    return a start for it, so the `isfile` half of the guard is what keeps a folder out of the span map."""
    root = str(tmp_path)
    d = os.path.join(root, "captures", "2026-10-09")
    # ⚠️ THE DIRECTORY'S STAMP IS EARLIER THAN THE FILE'S, deliberately. My first version used a LATER
    # stamp and the mutant survived: freshly written fixtures all carry mtime=now, so the chain's reach
    # swallowed the later stamp and the row was identical either way. An earlier stamp moves
    # `recording_start`, which is the one field that cannot absorb it.
    os.makedirs(os.path.join(d, "Polar_H10_02849638_20261009200000_ECG.txt"), exist_ok=True)  # a DIR, 20:00
    _w(os.path.join(d, "Polar_H10_02849638_20261009220000_ECG.txt"), ISO_ROWS)
    rows = ni.index_nights(root, budget_s=None)
    assert len(rows) == 1, rows
    assert rows[0]["recording_start"] == "2026-10-09 22:00", (
        "a directory whose NAME carries a session stamp is not a session: " + str(rows[0])
    )


def test_the_span_END_comes_from_the_nights_RECORDED_writer_offset(tmp_path):
    """🔴 THE END IS AN INSTANT AND THE START IS CIVIL, so one of them has to cross a frame — and the
    night's own recorded offset is the only place `SESSION-SPAN-WRITER-OFFSET-2026-09-28-BRIEF.md` §1
    allows that crossing. This asserts the crossing happened with THAT number, which is what tells a
    read of `STARTS.csv` apart from a value computed and then dropped.

    ⚠️ THE FIXTURE'S ZONE IS DELIBERATELY NOT THE RUNNER'S. `utc_offset_sec` is UTC+12 here, so the
    recorded conversion lands 12 h from the mtime whatever zone the suite runs in — while the host-zone
    fallback lands 0 h away under `TZ=UTC` and 4 h away under EDT. A fixture recording the runner's own
    offset would agree with the fallback on one machine and hide the difference.

    🔴 THIS IS NOW THE BUDGET-EXHAUSTED SWEEP, which is the only place a span still crosses a frame at all.
    A stamped file states its own end and needs no offset; this fixture is therefore a file with NO stamp
    and a deadline already past, so the recorded conversion is the one thing left that can answer. The
    frame question did not go away — it moved to the branch that converges as the cache fills."""
    root = str(tmp_path)
    d = os.path.join(root, "captures", "2026-10-09")
    f = os.path.join(d, "Polar_H10_02849638_20261009220000_ECG.txt")
    _w(f, "t\n1\n")
    # The HEADER names the column; `recorded_writer_offset` addresses it by name, and a five-column
    # pre-2026-10-05 file must read as "nothing recorded" instead of a parse error.
    _w(
        os.path.join(d, "STARTS.csv"),
        "Phone timestamp;pid;git;dirty;adapter;utc_offset_sec\n2026-10-09T22:00:00;1;abc0000;0;hci0;43200\n",
    )
    import nightqc

    t = nightqc.floating_stamp_s("20261009220000")
    spans = ni._session_spans(root, deadline=0.0)
    # 43200 EAST of UTC is a raise of -43200, so the floating end sits 12 h AFTER the mtime. The sign is
    # the half of this that a `+` for a `-` would survive without.
    want = os.path.getmtime(f) + 43200.0
    assert abs(spans[t] - want) < 1e-6, (spans[t], want, "the end must cross on the RECORDED offset")


def _starts(d, east_sec):
    """A `STARTS.csv` that RECORDED the writer's offset, `east_sec` east of UTC, as every night from
    2026-10-05 carries. A fixture that needs a past-deadline end needs this file: without it the night
    has no frame for an mtime, and the pass gives the session no end at all."""
    _w(
        os.path.join(d, "STARTS.csv"),
        f"Phone timestamp;pid;git;dirty;adapter;utc_offset_sec\n2026-10-09T22:00:00;1;abc0000;0;hci0;{east_sec}\n",
    )


def test_a_night_that_recorded_NO_offset_gets_NO_end_past_the_budget_and_WAITS(tmp_path, monkeypatch):
    """∅ ROW `2026-10-20-a-span-pass-past-its-budget-ends-on-the-reader-zone`. Past the deadline, a file
    with no cached end used to take its mtime through the READER's zone, which is right on the box that
    wrote it and wrong by a whole offset anywhere else. A night that recorded no offset now gets no end
    on that pass: its session reaches only its own start, and it lands in `unread` so the listing can say
    the chain is not settled.

    🔴 THE READER'S ZONE IS SET FAR FROM UTC, so the old answer would have moved the end by 12 h. Under
    the fix nothing about this result depends on `TZ`, which is the claim."""
    import time as _time

    import nightqc

    monkeypatch.setenv("TZ", "Pacific/Auckland")
    _time.tzset()
    try:
        root = str(tmp_path)
        c = os.path.join(root, "captures")
        _put(c, "2026-10-09", "Polar_H10_02849638_20261009220000_ECG.txt", "t\n1\n", "20261010050000", stamp_end=False)
        t = nightqc.floating_stamp_s("20261009220000")
        unread: set = set()
        spans = ni._session_spans(root, deadline=0.0, unread=unread)
        assert spans[t] == t, ("no recorded offset: no frame for the mtime, so no end", spans[t])
        assert unread == {t}, unread
        # The default caller passes no set and gets the same spans: the out-parameter is optional.
        assert ni._session_spans(root, deadline=0.0) == spans
    finally:
        monkeypatch.delenv("TZ")
        _time.tzset()


def test_a_session_WAITS_even_when_a_SIBLING_file_gave_it_an_end(tmp_path):
    """One session, two files: the first is measured and cached, the second arrives later with no stamp
    and no recorded offset. The cached end stands, and the session still waits, because the unread file
    may reach later than its sibling. The next pass reads it inside its budget, so the wait is one pass."""
    import nightqc

    root = str(tmp_path)
    c = os.path.join(root, "captures")
    d = os.path.join(c, "2026-10-09")
    os.makedirs(d)
    _w(
        os.path.join(d, "Polar_H10_02849638_20261009220000_ECG.txt"),
        _rows_to("2026-10-09T23:00:00", "2026-10-09T22:00:00"),
    )
    t = nightqc.floating_stamp_s("20261009220000")
    assert ni._session_spans(root) == {t: nightqc.floating_stamp_s("20261009230000")}  # fills the cache
    _w(os.path.join(d, "Polar_H10_02849638_20261009220000_ACC.txt"), "t\n1\n")
    unread: set = set()
    spans = ni._session_spans(root, deadline=0.0, unread=unread)
    assert spans[t] == nightqc.floating_stamp_s("20261009230000"), spans[t]
    assert unread == {t}, unread


def test_the_LISTING_marks_a_row_PENDING_while_its_chain_rests_on_an_UNREAD_session(tmp_path):
    """The row is where the page reads `pending`. `pending_count` counts node-shaped `{"pending": True}`
    values, and the page asks again only while that count is above zero, so the span pass's wait has to
    reach a row in that shape. The two controls are the cases that must NOT wait: a night that recorded
    its offset, and a pass with no budget at all."""
    root = str(tmp_path)
    c = os.path.join(root, "captures")
    d = os.path.join(c, "2026-10-09")
    _put(c, "2026-10-09", "Polar_H10_02849638_20261009220000_ECG.txt", "t\n1\n", "20261010050000", stamp_end=False)
    rows = ni.index_nights(root, budget_s=-1.0)
    assert len(rows) == 1 and rows[0]["span"] == {"pending": True}, rows
    assert ni.pending_count(rows) >= 1
    assert "span" not in ni.index_nights(root, budget_s=None)[0], "an unbounded pass waits for nothing"
    _starts(d, -14400)
    assert "span" not in ni.index_nights(root, budget_s=-1.0)[0], "a recorded offset gives the end a frame"


def test_the_PRIMARY_re_read_takes_the_scope_too(tmp_path):
    """`_expand_alt`'s `pick` branch — the one that re-reads the chosen alternative so a node's primary
    comes from the tree its files came from. CI named `_expand(root, night_dir, pat[pick], None)` as a
    survivor: with the scope dropped the re-read falls back to this folder alone, so a node whose primary
    lives in the recording's SECOND folder would lose its `hours` and stats while keeping its files.

    Driven through the `pick` path explicitly, because nothing else in the suite reaches it with a scope
    that matters."""
    root = str(tmp_path)
    c = os.path.join(root, "captures")
    for day in ("2026-10-09", "2026-10-10"):
        os.makedirs(os.path.join(c, day), exist_ok=True)
    _w(os.path.join(c, "2026-10-09", "Wellue_O2Ring-S_A_20261009212546_SPO2.csv"), "Time,Oxygen Level\n")
    _w(os.path.join(c, "2026-10-10", "Polar_VeritySense_0C30_20261010014748_PPG.txt"), ISO_ROWS)
    d9 = os.path.join(c, "2026-10-09")
    import solid_night_inputs as si

    scope = si.recording_scope(d9)
    pats = ni.NODES["PPGDex"][0]
    got, pick = ni._expand_alt(c, d9, pats, None, scope)
    assert got and pick == 0, (got, pick)
    # the re-read with an explicit `pick` must reach the same file — this is the branch CI named
    again, _ = ni._expand_alt(c, d9, pats, pick, scope)
    assert again == got, (again, got)
    assert ni._expand_alt(c, d9, pats, pick, None)[0] == [], "without the scope the re-read sees nothing"


def test_the_STAMP_FILTER_keeps_a_session_that_opened_NO_RECORDING_out_of_the_arrival(tmp_path):
    """CI named the stamps filter in `_recording_files` as a survivor, and it was: every fixture until
    now had a stamp set covering all the files in scope, so switching the filter off changed nothing.

    ⏪ THE SEPARATING INPUT MOVED. Two recordings in one band used to separate it, because each was a row
    of its own; under the one-row-per-night ruling (2026-11-01) both recordings are in the row. What the
    band admits and the stamps do not is now a session that opened nothing: here the 08:30 connect left
    its arrival stub and no stream. Without the filter the stub is listed beside the 22:00 recording."""
    import time as _t

    root = str(tmp_path)
    c = os.path.join(root, "captures")
    os.makedirs(os.path.join(c, "2026-10-09"), exist_ok=True)
    ep = lambda s: _t.mktime(_t.strptime(s, "%Y%m%d%H%M%S"))  # noqa: E731
    for stamp, end, sufs in (
        ("20261009220000", "20261010030000", ("ECG", "PMDARRIVAL")),
        ("20261010083000", "20261010093000", ("PMDARRIVAL",)),
    ):
        for suf in sufs:
            ext = "csv" if suf == "PMDARRIVAL" else "txt"
            p = os.path.join(c, "2026-10-09", f"Polar_H10_0284_{stamp}_{suf}.{ext}")
            _w(p, "Phone timestamp;device;meas\n" if suf == "PMDARRIVAL" else ISO_ROWS)
            os.utime(p, (ep(end), ep(end)))
    rows = ni.index_nights(root, budget_s=None)
    assert len(rows) == 1, [r.get("recording_start") for r in rows]
    assert rows[0]["arrival"] == ["2026-10-09/Polar_H10_0284_20261009220000_PMDARRIVAL.csv"], rows[0]["arrival"]


def _put(c, day, name, body, end, *, stamp_end=True):
    """A capture file that ENDS at `end` — the session end the chaining reads.

    🔴 `end` IS WRITTEN ON BOTH RAILS, because the end is now MEASURED. It is the file's mtime, as it
    always was, and also its last stamped ROW, which is what `_session_spans` reads: the mtime is an
    absolute instant and reaches a span only through a premise about the writer's zone, so it is the
    budget-exhausted fallback and no longer the steady state. A fixture that stated `end` only as an
    mtime therefore stated it to nobody. Pass `stamp_end=False` for a file that deliberately carries no
    stamp — the input that proves a stampless session reaches only its own start."""
    import time as _t

    d = os.path.join(c, day)
    os.makedirs(d, exist_ok=True)
    p = os.path.join(d, name)
    if stamp_end:
        iso = _dt.datetime.strptime(end, "%Y%m%d%H%M%S").strftime("%Y-%m-%dT%H:%M:%S.000")
        body = body if body.endswith("\n") else body + "\n"
        body += f"{iso};0;0\n"
    _w(p, body)
    ep = _t.mktime(_t.strptime(end, "%Y%m%d%H%M%S"))
    os.utime(p, (ep, ep))
    return p


def test_a_gap_EXACTLY_the_session_threshold_BREAKS_the_chain(tmp_path):
    """`>=` → `>` on the chain break, named by CI. The two differ on EXACTLY ONE input: a gap of exactly
    `nightqc._SESSION_GAP_SEC`. Anything else cannot see it, which is why the boundary is the fixture —
    a threshold test that does not sit on the threshold tests the wrong side of it."""
    import nightqc

    root = str(tmp_path)
    c = os.path.join(root, "captures")
    gap = nightqc._SESSION_GAP_SEC
    assert gap == 3600.0, gap
    # evening session ends 22:30; the next starts exactly 3600 s later at 23:30
    _put(c, "2026-10-09", "Polar_H10_02849638_20261009220000_ECG.txt", ISO_ROWS, "20261009223000")
    _put(c, "2026-10-09", "Polar_H10_02849638_20261009233000_ECG.txt", ISO_ROWS, "20261009234000")
    rows = ni.index_nights(root, budget_s=None)
    assert len(rows) == 1, [r.get("recording_start") for r in rows]
    starts = [x["start"] for x in rows[0]["sessions"]]
    assert starts == ["2026-10-09 22:00", "2026-10-09 23:30"], "a gap of exactly the threshold is a NEW recording"


def test_a_SESSION_END_is_the_LATEST_write_across_all_of_its_files(tmp_path):
    """Three survivors lived on `spans[t] = max(spans.get(t, end), end, t)`: dropping the accumulation
    (`max(end, t)`), dropping the new end (`max(spans.get(...), t)`), and keying the lookup on None.

    The input that separates them is one session with TWO files whose mtimes differ, where the file
    scanned FIRST has the LATER write. Accumulating keeps that later end; any of the three mutants
    forgets it, the chain's reach falls back to the earlier end, and the next session — which should
    chain — breaks away into a second row."""
    root = str(tmp_path)
    c = os.path.join(root, "captures")
    # one session, two files: the alphabetically-first carries the LATER mtime (23:50)
    _put(c, "2026-10-09", "Polar_H10_02849638_20261009220000_ACC.txt", ISO_ROWS, "20261009235000")
    _put(c, "2026-10-09", "Polar_H10_02849638_20261009220000_ECG.txt", ISO_ROWS, "20261009223000")
    # a session 1 h 10 m after the EARLIER end but inside the accumulated one
    _put(c, "2026-10-09", "Polar_VeritySense_0C30_20261009234000_PPG.txt", ISO_ROWS, "20261010010000")
    rows = ni.index_nights(root, budget_s=None)
    assert len(rows) == 1, "the session end is the LATEST write across its files, so the 23:40 session chains: " + str(
        [r.get("recording_start") for r in rows]
    )


def test_a_SESSION_END_is_never_EARLIER_than_its_own_start(tmp_path):
    """`max(..., end, t)` → the `t` dropped, named by CI. A file can carry an mtime BEFORE its session
    stamp — a copy, a restore, an `utime` — and an end earlier than the start is not a span. Without the
    `t` floor the chain's reach goes backwards and the next session breaks away for no reason."""
    root = str(tmp_path)
    c = os.path.join(root, "captures")
    # mtime 19:00, two hours BEFORE the 21:00 session stamp
    _put(c, "2026-10-09", "Polar_H10_02849638_20261009210000_ECG.txt", ISO_ROWS, "20261009190000")
    _put(c, "2026-10-09", "Polar_VeritySense_0C30_20261009214000_PPG.txt", ISO_ROWS, "20261009230000")
    rows = ni.index_nights(root, budget_s=None)
    assert len(rows) == 1, (
        "the end is floored at the start, so the 21:40 session is 40 min from reach and chains: "
        + str([r.get("recording_start") for r in rows])
    )


def test_a_FILE_THAT_VANISHES_does_not_abandon_the_files_after_it(tmp_path, monkeypatch):
    """`continue` → `break` in the OSError arm, named by CI. The capture tree is written while it is
    read, so one racing unlink must cost one file — not every file the sorted scan had not reached yet.

    ⚠️ The raising file must sort BEFORE the one that matters, which is what the now-sorted scan makes
    possible to guarantee: the 20:00 stamp precedes the 22:00 one, so a `break` loses the session entirely.
    Both are `_ECG.txt` names, because only a file an analyzer reads opens a session.

    🔴 THE ARM MOVED TO THE BUDGET-EXHAUSTED BRANCH, because the steady state never stats a capture file:
    the end is the last stamped ROW, and a file that has vanished simply carries none. So the input is
    the one that still reaches `_floating_mtime` — a deadline already past, over two files that carry no
    stamp, in a night that recorded its offset — and the mutant shows in the SPANS: under `continue` the
    22:00 session keeps the converted end of its OWN file, under `break` the scan abandons it and it reaches only its own start."""
    import nightqc

    root = str(tmp_path)
    c = os.path.join(root, "captures")
    a = "Polar_H10_0284_20261009200000_ECG.txt"
    _put(c, "2026-10-09", a, "t\n1\n", "20261009210000", stamp_end=False)
    _put(c, "2026-10-09", "Polar_H10_0284_20261009220000_ECG.txt", "t\n1\n", "20261009230000", stamp_end=False)
    # The night RECORDED its offset: without it no stampless file reaches `getmtime` past the deadline.
    _starts(os.path.join(c, "2026-10-09"), 43200)
    real = ni.os.path.getmtime

    def vanishing(p):
        if os.path.basename(p) == a:
            raise OSError(2, "No such file or directory")
        return real(p)

    monkeypatch.setattr(ni.os.path, "getmtime", vanishing)
    spans = ni._session_spans(root, deadline=0.0)
    t20 = nightqc.floating_stamp_s("20261009200000")
    t22 = nightqc.floating_stamp_s("20261009220000")
    assert spans[t20] == t20, ("the vanished file carries no end, so its session reaches its own start", spans[t20])
    assert spans[t22] > t22, ("the files AFTER the vanished one still get their premised end", spans[t22], t22)


def test_a_LATER_write_scanned_SECOND_still_extends_the_session(tmp_path):
    """The mirror of the accumulation test above, and it is a separate fixture for a measured reason:
    with the later mtime scanned FIRST, `max(spans.get(t, end), t)` keeps the accumulated value and the
    mutant that DROPS the new `end` survives. Only the reverse order — later write scanned SECOND —
    distinguishes it. Both orders are needed; neither alone covers the pair."""
    root = str(tmp_path)
    c = os.path.join(root, "captures")
    # one session, two files: the alphabetically-first carries the EARLIER mtime this time
    _put(c, "2026-10-09", "Polar_H10_02849638_20261009220000_ACC.txt", ISO_ROWS, "20261009223000")
    _put(c, "2026-10-09", "Polar_H10_02849638_20261009220000_ECG.txt", ISO_ROWS, "20261009235000")
    _put(c, "2026-10-09", "Polar_VeritySense_0C30_20261009234000_PPG.txt", ISO_ROWS, "20261010010000")
    rows = ni.index_nights(root, budget_s=None)
    assert len(rows) == 1, "the new write must extend the session even when it is scanned second: " + str(
        [r.get("recording_start") for r in rows]
    )


def test_a_DERIVED_tool_sees_the_half_of_its_inputs_in_the_NEXT_folder(tmp_path):
    """`_recording_files(night_dir, p, None, stamps)` in the DERIVED loop, named by CI. "PAT" needs an
    H10 ECG AND a Verity PPG; put one in the evening folder and the other in the morning's, and the
    boolean is True only if the enumeration spans the recording. Without the scope it reads False — the
    page would say the night cannot be PAT-analysed when it can."""
    root = str(tmp_path)
    c = os.path.join(root, "captures")
    _put(c, "2026-10-09", "Polar_H10_02849638_20261009210000_ECG.txt", ISO_ROWS, "20261010030000")
    _put(c, "2026-10-10", "Polar_VeritySense_0C30_20261010011500_PPG.txt", ISO_ROWS, "20261010060000")
    rows = ni.index_nights(root, budget_s=None)
    assert len(rows) == 1, [r.get("recording_start") for r in rows]
    assert rows[0]["PAT"] is True, "both PAT inputs are in the recording, across two folders"


def test_a_DERIVED_tool_does_NOT_borrow_an_EMPTY_stream_of_the_same_night(tmp_path):
    """`_recording_files(night_dir, p, scope, None)` — the stamps dropped — named by CI. The night has the
    H10 only; the Verity connected on its charger and left a 0-byte `_PPG.txt`, which opens no recording.
    The row cannot claim "PAT", and without the stamp filter it borrows the empty file and says it can —
    a tool offered on a night whose second input holds no sample."""
    root = str(tmp_path)
    c = os.path.join(root, "captures")
    _put(c, "2026-10-09", "Polar_H10_0284_20261009210000_ECG.txt", ISO_ROWS, "20261009233000")
    _w(os.path.join(c, "2026-10-09", "Polar_VeritySense_A1B2_20261009220000_PPG.txt"), "")
    rows = ni.index_nights(root, budget_s=None)
    assert len(rows) == 1, [r.get("recording_start") for r in rows]
    assert rows[0]["PAT"] is False, "the Verity recorded nothing — the row must not borrow its empty file"


def test_a_REFUSED_scope_does_not_lend_its_band_to_the_filter(tmp_path, monkeypatch):
    """🔴 THE SITE THE GATE RENDERED AS AN EMPTY DIFF. CI printed
    `- scope: dict / + scope: dict` for `x_night_entry__mutmut_18`, which looks unkillable; generating
    the mutant locally showed the real change was
    `_sc if (_sc.get("ok")) or True else None` — the log had truncated the line at the type annotation.

    It matters because a REFUSED scope is not an empty one: `recording_scope`'s two-folder tripwire
    computes the band BEFORE refusing, so a scope with `ok: False` still carries one. Trusting it would
    filter this folder's files by a band the judgement explicitly declined to use. A refusal must degrade
    to this folder alone, unfiltered — which is what `_scope_parts` now guarantees in one place."""
    import solid_night_inputs as si

    root = str(tmp_path)
    c = os.path.join(root, "captures")
    # a 22:00 session whose band is 2026-10-09; the refused scope below names 2026-10-11's band
    _put(c, "2026-10-09", "Polar_H10_02849638_20261009220000_ECG.txt", ISO_ROWS, "20261009233000")
    d9 = os.path.join(c, "2026-10-09")
    far = si.band_of(os.path.join(c, "2026-10-11"))
    monkeypatch.setattr(
        si,
        "recording_scope",
        lambda night_dir, **kw: {
            "ok": False,
            "reason": "the recording would span 3 folders and the bound is 2 — refusing",
            "band": far,  # a REFUSED scope still carries a band
            "searched_dirs": [os.path.basename(night_dir)],
        },
    )
    entry = ni.night_entry(c, d9)
    assert entry["ECGDex"], (
        "a refused scope must not filter this folder's own files by a band it declined to judge: " + str(entry)
    )


def test_a_DAYTIME_file_in_the_recordings_folder_set_is_NOT_admitted(tmp_path):
    """🔴 THE BAND FILTER MUST BE OBSERVABLE, and the gate proved it was not: `_expand_recording(dirs,
    band, …)` → `(dirs, None, …)` survived on BOTH call paths. `in_band(p, None)` returns True, so a
    dropped band silently admits everything in the folder set — and every existing fixture agreed with
    the mutant, because no test had a file that the band EXCLUDES.

    It needs one: a recording spanning two folders admits folder D+1, and a 14:00 file sitting in D+1 is
    a different session in the daytime gap. Membership is by the stamp in the NAME, so it must be
    excluded even though its folder is in scope. Without the band this file appears in the row."""
    c = os.path.join(str(tmp_path), "captures")
    # ONE recording across midnight: 21:00 in D, resuming 00:30 in D+1 (inside the 18:00→10:00 band)
    _put(c, "2026-10-09", "Polar_H10_0284_20261009210000_PMDARRIVAL.csv", "t\n1\n", "20261009233000")
    _put(c, "2026-10-10", "Polar_H10_0284_20261010003000_PMDARRIVAL.csv", "t\n1\n", "20261010013000")
    # and a SEPARATE daytime session in the same folder — in `dirs`, out of `band`
    _put(c, "2026-10-10", "Polar_H10_0284_20261010143000_PMDARRIVAL.csv", "t\n1\n", "20261010150000")
    d9 = os.path.join(c, "2026-10-09")
    arrival = ni.night_entry(c, d9).get("arrival") or []
    names = [os.path.basename(p) for p in arrival]
    assert "Polar_H10_0284_20261009210000_PMDARRIVAL.csv" in names, names
    assert "Polar_H10_0284_20261010003000_PMDARRIVAL.csv" in names, (
        "the recording crosses midnight, so D+1's 00:30 file belongs to this row: " + str(names)
    )
    assert "Polar_H10_0284_20261010143000_PMDARRIVAL.csv" not in names, (
        "a 14:00 session is NOT in the 18:00→10:00 band — admitting its folder must not admit its "
        "files, or the band filter is doing nothing: " + str(names)
    )


def test_expand_applies_the_band_too_not_just_the_folder_set(tmp_path):
    """The same mutant on `_expand`'s own plain-pattern branch, which the node cells reach through
    `_expand_alt`. Asserted here directly because the two call paths are separate mutation sites: killing
    one leaves the other, which is exactly what the gate reported."""
    import solid_night_inputs as si

    c = os.path.join(str(tmp_path), "captures")
    _put(c, "2026-10-09", "Polar_H10_0284_20261009210000_ECG.txt", "t\n1\n", "20261009233000")
    _put(c, "2026-10-10", "Polar_H10_0284_20261010143000_ECG.txt", "t\n1\n", "20261010150000")
    d9 = os.path.join(c, "2026-10-09")
    scope = si.recording_scope(d9)
    got = [os.path.basename(p) for p in ni._expand(c, d9, "*_ECG.txt", scope)]
    assert "Polar_H10_0284_20261009210000_ECG.txt" in got, got
    assert "Polar_H10_0284_20261010143000_ECG.txt" not in got, (
        "a daytime session in an admitted folder must still be excluded by band: " + str(got)
    )


def test_THREE_recordings_in_one_band_each_get_their_own_row(tmp_path):
    """🔴 `continue` → `break` IN THE CHAINING LOOP, which survived because no fixture had a THIRD
    recording. After the first gap the mutant appends the chain it just started and stops, so every
    later session in that band is silently lost — and a fixture with two recordings cannot see it: the
    break's final append produces the same two rows.

    The triggering element has to sit in the MIDDLE with something after it the assertion checks, which
    is the general shape of a loop-verb mutant ([[a-fixture-can-hit-the-line-and-still-not-see-the-mutant]])."""
    c = os.path.join(str(tmp_path), "captures")
    # three sessions in the 2026-10-09 band, each separated by 1.5 h — well past the 3600 s gap
    _put(c, "2026-10-09", "Polar_H10_0284_20261009190000_ECG.txt", "t\n1\n", "20261009193000")
    _put(c, "2026-10-09", "Polar_H10_0284_20261009210000_ECG.txt", "t\n1\n", "20261009213000")
    _put(c, "2026-10-09", "Polar_H10_0284_20261009230000_ECG.txt", "t\n1\n", "20261009233000")
    recs = ni._recordings(str(tmp_path))
    assert len(recs) == 3, f"three recordings, three rows — a break after the first gap loses the rest: {recs}"
    assert [k for k, _ in recs] == ["2026-10-09"] * 3, recs
    starts = sorted(min(s) for _k, s in recs)
    assert len(set(starts)) == 3, f"each row carries its own start: {starts}"
    # NEWEST FIRST inside one band too. `out.sort(key=None)` survived the gate: a tuple compare reaches
    # the frozensets on a band tie, disjoint sets compare neither less nor greater, and the stable sort
    # leaves the chains oldest first.
    firsts = [min(s) for _k, s in recs]
    assert firsts == sorted(firsts, reverse=True), f"a band's recordings run newest first: {firsts}"


def test_a_SESSION_reads_FLOATING_and_its_daytime_edges_are_10_00_in_and_18_00_out(monkeypatch):
    """`_session_of` reads each epoch back as the device's own screen showed it, so the reader's zone
    moves nothing. Survivors of the gate on 2026-11-01: `fromtimestamp(t, None)` and `(t, )` read the
    local zone, which CI's UTC runner cannot tell from `timezone.utc`; `<=` became `<` at 10:00 and `<`
    became `<=` at 18:00, and no fixture sat on either edge.

    🔴 THE READER'S ZONE IS SET FAR FROM UTC, so a local read would move every clock by 13 h."""
    import time as _time

    import nightqc

    monkeypatch.setenv("TZ", "Pacific/Auckland")
    _time.tzset()
    try:
        ten, eighteen = nightqc.floating_stamp_s("20261010100000"), nightqc.floating_stamp_s("20261010180000")
        late = nightqc.floating_stamp_s("20261010103000")
        got = ni._session_of(frozenset({ten}), {ten: late})
        assert got == {"start": "2026-10-10 10:00", "end": "2026-10-10 10:30", "daytime": True}, got
        assert ni._session_of(frozenset({eighteen}), {eighteen: eighteen})["daytime"] is False, (
            "18:00 opens the sleep band, so it is not daytime"
        )
    finally:
        monkeypatch.delenv("TZ")
        _time.tzset()


def _span_rows(start, minutes):
    """Phone-stamped rows one minute apart from `start` (YYYY-MM-DDTHH:MM) — a stream with a real span."""
    import datetime as _d

    t0 = _d.datetime.fromisoformat(start)
    rows = (f"{(t0 + _d.timedelta(minutes=m)).isoformat(timespec='milliseconds')};{m};{m}" for m in range(minutes + 1))
    return "Phone timestamp;sensor timestamp [ns];v\n" + "\n".join(rows) + "\n"


def test_an_AFTER_MIDNIGHT_device_s_cell_is_MEASURED_not_just_listed(tmp_path):
    """🔴 2026-10-09 ON THE BOX: the row listed the H10 and Verity files from the 2026-10-10 folder, and
    both cells read `hours: null` — "not measured yet" beside a measured ring. The file list took the
    recording's scope; the primary re-read in `night_entry` did not, so it looked in the evening folder
    alone and found nothing to measure. `test_a_night_whose_polar_streams_start_after_midnight_is_ONE_row`
    asserts presence only, which is why it stayed green over a cell with no number in it."""
    c = os.path.join(str(tmp_path), "captures")
    _put(c, "2026-10-09", "Wellue_O2Ring-S_SYN_20261009212546_SPO2.csv", "Time,Oxygen Level\n", "20261010030000")
    for dev, stamp, start, minutes, end in (
        ("Polar_H10_SYNTH01", "20261010015024", "2026-10-10T01:50", 120, "20261010035024"),
        ("Polar_VeritySense_SYNTH02", "20261010014748", "2026-10-10T01:47", 90, "20261010031748"),
    ):
        for suf in ("ECG", "RR") if "H10" in dev else ("PPG", "PPI"):
            # `stamp_end=False`: the ROWS already run to `end`, so appending one more would stretch the
            # measured span past the hours this test pins.
            _put(c, "2026-10-10", f"{dev}_{stamp}_{suf}.txt", _span_rows(start, minutes), end, stamp_end=False)
    rows = ni.index_nights(str(tmp_path), budget_s=None)
    night = [r for r in rows if r["night"] == "2026-10-09"]
    assert len(night) == 1, [(r["night"], r.get("recording_start")) for r in rows]
    r = night[0]
    assert r["ECGDex"]["hours"] == 2.0 and r["ECGDex"]["fragments"] == 1, r["ECGDex"]
    assert r["PPGDex"]["hours"] == 1.5, r["PPGDex"]
    assert r["PulseDex"]["hours"] == 1.5, r["PulseDex"]
    assert r["HRVDex"]["hours"] == 2.0, r["HRVDex"]


def test_the_night_s_hours_add_the_streams_of_each_of_its_recordings(tmp_path):
    """⏪ The morning session used to be a second row, and the night row measured its own ECG alone.
    Under the one-row-per-night ruling (2026-11-01) both recordings are in the row, and the cell adds the two
    files of the one strap: 60 and 90 minutes, with the time between them beside the hours. Each recording's
    own span is in `sessions`, which is where the page reads it."""
    c = os.path.join(str(tmp_path), "captures")
    for stamp, start, minutes, end in (
        ("20261009220000", "2026-10-09T22:00", 60, "20261009230000"),
        ("20261010083000", "2026-10-10T08:30", 90, "20261010100000"),
    ):
        _put(c, "2026-10-09", f"Polar_H10_SYNTH01_{stamp}_ECG.txt", _span_rows(start, minutes), end, stamp_end=False)
    rows = ni.index_nights(str(tmp_path), budget_s=None)
    assert len(rows) == 1, [r.get("recording_start") for r in rows]
    v = rows[0]["ECGDex"]
    assert (v["hours"], v["pieces"], v["between_s"], v["break_s"]) == (2.5, 2, 0.0, 9.5 * 3600), v
    spans = [(x["start"][11:], x["end"][11:]) for x in rows[0]["sessions"]]
    assert spans == [("22:00", "23:00"), ("08:30", "10:00")], spans


def test_a_node_with_files_and_NO_PRIMARY_lists_them_unmeasured(tmp_path, monkeypatch):
    """`prims = … if primary else []`: a node may declare capture patterns without a primary to measure
    (a stream the page lists but cannot time). Its cell lists the files with `hours: None` — it does not
    crash the night row by expanding a `None` pattern. No node in today's `NODES` has that shape, so the
    branch is driven with a patched table; the guard is what keeps a future one from emptying the page."""
    c = os.path.join(str(tmp_path), "captures")
    _put(
        c,
        "2026-10-09",
        "Polar_H10_SYNTH01_20261009220000_ECG.txt",
        _span_rows("2026-10-09T22:00", 60),
        "20261009230000",
        stamp_end=False,
    )
    monkeypatch.setattr(ni, "NODES", {"ECGDex": (("Polar_H10_*_ECG.txt",), None)})
    cell = ni.night_entry(c, os.path.join(c, "2026-10-09"))["ECGDex"]
    assert cell["files"] == ["2026-10-09/Polar_H10_SYNTH01_20261009220000_ECG.txt"], cell
    assert cell["hours"] is None and cell["fragments"] is None and cell["pending"] is False, cell


def test_THE_SCREENSHOT_NIGHT_is_one_row_and_the_daytime_sitting_is_flagged(tmp_path):
    """🔴 THE OWNER'S QUESTION, 2026-10-12: "why does the 18:00 rule not show on the HTML monitor?" —
    from a Nights view where 2026-10-09 read "Polar Sense, Polar H10 failed / not measured yet" beside a
    fully green 2026-10-10.

    This fixture IS that night: the ring at 21:25 in folder 2026-10-09, the Verity at 01:47 and the H10
    at 01:50 in folder 2026-10-10. Band keying (#3385) already joins them, so the FIRST assertion is a
    REGRESSION PIN, not new work, and it is here because the screenshot is what the deployed box shows,
    not what this tree does.

    The new facts are the two other recordings, and they are DIFFERENT QUESTIONS:
      · 09:18 is INSIDE `[18:00, 10:00)`, so its files are admitted and it is a second RECORDING — not
        daytime. The 10:00 edge is an owner ruling; moving it to catch this would move every span. Since
        the owner's 2026-11-01 ruling it is a session of the night's row, not a row of its own.
      · 13:00 is keyed to ITS OWN day by the owner's noon-to-noon ruling (2026-10-13), so it is no
        longer an empty row among this night's rows. Its cells are still every one `None`, because the
        SLEEP band correctly says 13:00 is not night signal — a session that recorded fine, published as
        a night that recorded nothing. `daytime` is what stops that reading (§∅)."""
    root = str(tmp_path)
    c = os.path.join(root, "captures")
    _put(c, "2026-10-09", "Wellue_O2Ring-S_S8AW_20261009212500_SPO2.csv", "Time,SpO2,PR\n", "20261010031300")
    _put(c, "2026-10-10", "Polar_VeritySense_A1B2_20261010014700_PPG.txt", "t\n1\n", "20261010074700")
    _put(c, "2026-10-10", "Polar_H10_0284_20261010015000_ECG.txt", "t\n1\n", "20261010075000")
    _put(c, "2026-10-10", "Wellue_O2Ring-S_S8AW_20261010091800_SPO2.csv", "Time,SpO2,PR\n", "20261010094800")
    _put(c, "2026-10-10", "Polar_H10_0284_20261010130000_ECG.txt", "t\n1\n", "20261010133000")

    rows = ni.index_nights(root, budget_s=None)
    by_start = {r["recording_start"][11:]: r for r in rows}
    assert sorted(by_start) == ["13:00", "21:25"], sorted(by_start)
    assert [x["start"][11:] for x in by_start["21:25"]["sessions"]] == ["21:25", "09:18"], (
        "the 21:25 donning and the 09:18 sitting key to the 10-09 evening — one night, two recordings"
    )
    assert by_start["21:25"]["night"] == "2026-10-09", by_start["21:25"]["night"]
    assert by_start["13:00"]["night"] == "2026-10-10", (
        "a 13:00 start is at or after the key band's noon, so it keys to its OWN day: "
        + str(by_start["13:00"]["night"])
    )

    # ① THE NIGHT IS ONE ROW, ACROSS TWO FOLDERS — the screenshot's two half-nights.
    night = by_start["21:25"]
    assert night["OxyDex"] and night["PPGDex"] and night["ECGDex"], (
        "the ring (folder 10-09) and the two after-midnight Polar streams (folder 10-10) are ONE row"
    )
    assert any("2026-10-09/" in f for f in night["OxyDex"]["files"]), night["OxyDex"]["files"]
    assert any("2026-10-10/" in f for f in night["ECGDex"]["files"]), night["ECGDex"]["files"]
    assert night["daytime"] is False

    # ② 09:18 — a recording of the night's row, files ADMITTED, and NOT daytime. The edge is the owner's.
    morning = night["sessions"][1]
    assert morning["daytime"] is False, "09:18 is inside [18:00, 10:00); flagging it needs a wear rule"
    assert any("20261010091800" in f for f in night["OxyDex"]["files"]), "its files are in the band"

    # ③ 13:00 — flagged, and the flag is the ONLY thing distinguishing it from an empty night.
    day = by_start["13:00"]
    assert day["daytime"] is True and day["sessions"][0]["daytime"] is True, day
    assert all(day[k] is None for k in ("OxyDex", "PPGDex", "ECGDex")), (
        "the band admits nothing, which is exactly why the row needs the flag: " + str(_nodes(day))
    )

    # ANTI-VACUITY ON THE FLAG ITSELF: it must discriminate, not be constant over the population.
    assert {r["daytime"] for r in rows} == {True, False}, [r["daytime"] for r in rows]


def test_the_daytime_flag_sits_on_nightqc_s_OWN_DAYTIME_edges(tmp_path):
    """A second copy of 10 and 18 would drift the moment the owner moves an edge again — the sleep band
    was already moved once (20 → 18 by ruling, 2026-10-05) and the key band once more (noon-to-noon,
    2026-10-13). So the edges are read from `nightqc` and the test MONKEYPATCHES them: a flag computed
    from literals stays `True` at 13:00 and this reds.

    ⚠️ IT IS `_DAYTIME_*` IT READS, NOT THE BAND. The flag used to be the sleep band's uncovered gap,
    `_NIGHT_END_H <= h < _NIGHT_BEGIN_H`, which gave the same two hours by coincidence. The owner ruled
    the flag separately, so patching a SLEEP edge must no longer move it — which is the second half of
    what this asserts."""
    import nightqc

    root = str(tmp_path)
    c = os.path.join(root, "captures")
    _put(c, "2026-10-10", "Polar_H10_0284_20261010130000_ECG.txt", "t\n1\n", "20261010133000")
    d = os.path.join(c, "2026-10-09")
    os.makedirs(d, exist_ok=True)

    recs = ni._recordings(root)
    assert len(recs) == 1, recs
    stamps = recs[0][1]
    assert ni.night_entry(root, d, None, stamps)["daytime"] is True

    lo, hi = nightqc._DAYTIME_BEGIN_H, nightqc._DAYTIME_END_H
    try:
        nightqc._DAYTIME_BEGIN_H, nightqc._DAYTIME_END_H = 14, 18  # 13:00 is now below the flag's floor
        assert ni.night_entry(root, d, None, stamps)["daytime"] is False, (
            "the flag read a literal 10 instead of nightqc._DAYTIME_BEGIN_H"
        )
    finally:
        nightqc._DAYTIME_BEGIN_H, nightqc._DAYTIME_END_H = lo, hi

    # AND A SLEEP EDGE MUST NOT MOVE IT. Same stamp, same expectation, with the band patched instead.
    end, begin = nightqc._NIGHT_END_H, nightqc._NIGHT_BEGIN_H
    try:
        nightqc._NIGHT_END_H, nightqc._NIGHT_BEGIN_H = 14, 18
        assert ni.night_entry(root, d, None, stamps)["daytime"] is True, (
            "the flag still reads the sleep band — the owner ruled the two separately"
        )
    finally:
        nightqc._NIGHT_END_H, nightqc._NIGHT_BEGIN_H = end, begin


def test_BOTH_DAYTIME_EDGES_ARE_INCLUSIVE_ONE_SIDE_ONLY(tmp_path):
    """`<=` → `<` on the left edge and `<` → `<=` on the right, both named by CI as survivors of the
    test above: 13:00 is strictly inside the gap, so it cannot see either. Each mutant differs from the
    rule on EXACTLY ONE hour, and those two hours are the band's own edges.

    The asymmetry is the band, not a style choice. `_NIGHT_END_H` 10 is where the previous evening's
    band ENDS, so a session beginning at 10:00 belongs to no band and is daytime; `_NIGHT_BEGIN_H` 18 is
    where the next band BEGINS, so a session beginning at 18:00 is that night's and is not. Read the
    other way round, a 10:00 start would be charged to a band that had already closed and an 18:00 start
    would be charged to nothing — both publishing "no night covers this" over a session a band does."""
    for hhmmss, want, why in (
        ("100000", True, "10:00 is where the previous band ENDS — the session belongs to no band"),
        ("180000", False, "18:00 is where the next band BEGINS — the session is that night's"),
    ):
        root = str(tmp_path / hhmmss)
        c = os.path.join(root, "captures")
        _put(
            c,
            "2026-10-10",
            f"Polar_H10_0284_20261010{hhmmss}_ECG.txt",
            "t\n1\n",
            "20261010" + ("103000" if hhmmss == "100000" else "183000"),
        )
        d = os.path.join(c, "2026-10-09")
        os.makedirs(d, exist_ok=True)

        recs = ni._recordings(root)
        assert len(recs) == 1, recs
        got = ni.night_entry(root, d, None, recs[0][1])["daytime"]
        assert got is want, f"a start at {hhmmss[:2]}:00 read daytime={got}: {why}"


def test_A_CHAIN_THAT_REACHES_THE_NIGHT_IS_NOT_DAYTIME(tmp_path):
    """The flag reads EVERY start in the chain, not the first. Measured on vigil 2026-10-19: the daemon
    writes a session file every hour, so each recording chained from an afternoon start into the night,
    and a flag on the first start hid four solid verdicts behind "daytime, not judged"."""
    root = str(tmp_path)
    c = os.path.join(root, "captures")
    # 13:00 → last write 22:30, then 22:30 → 06:00: one chain, gap 0.
    _put(c, "2026-10-10", "Polar_H10_0284_20261010130000_ECG.txt", "t\n1\n", "20261010223000")
    _put(c, "2026-10-10", "Polar_H10_0284_20261010223000_ECG.txt", "t\n1\n", "20261011060000")
    d = os.path.join(c, "2026-10-10")

    recs = ni._recordings(root)
    assert len(recs) == 1 and len(recs[0][1]) == 2, recs
    row = ni.night_entry(root, d, None, recs[0][1])
    assert row["recording_start"].endswith("13:00"), row["recording_start"]
    assert row["daytime"] is False, "a chain with a 22:30 start reaches the night"


# ── a UTC-frame read is only visible from a zone that is not UTC ─────────────────────────────────
#
# 🔴 THE RUNNER'S OWN ZONE DECIDES WHETHER THESE MUTANTS CAN BE SEEN. `fromtimestamp(edge, utc)`
# mutated to `fromtimestamp(edge)` is the exact naive-local read this module was fixed to stop, and on
# a UTC runner the two agree for every input — so CI, which runs UTC, cannot kill it from any fixture
# that does not set `TZ` itself. The same run on a box sitting in `America/New_York` killed eight
# mutants CI reported as survivors. A gate's answer here is a fact about the runner as much as about
# the code, which is why each of these pins the zone rather than inheriting it.
_ZONES = ("UTC", "America/New_York", "Asia/Tokyo", "Australia/Sydney")


def test_a_band_edge_names_THE_SAME_DAY_from_every_readers_zone(monkeypatch):
    """`_band_date` is the published night KEY, so the day it names cannot depend on who reads it.

    The edge is chosen for that: 02:30 is 22:30 the PREVIOUS DAY in New York, so a naive read renames
    the night. Tokyo and Sydney are included because they move the hour without moving the date —
    together they separate "reads UTC" from "happens to agree with UTC here"."""
    import time as _time

    edge = 1792290600.0  # 2026-10-18 02:30 floating
    for zone in _ZONES:
        monkeypatch.setenv("TZ", zone)
        _time.tzset()
        assert ni._band_date(edge) == "2026-10-18", f"the band edge was read through {zone}"


def test_the_DAYTIME_flag_reads_the_floating_stamp_in_UTC_not_the_readers_zone(tmp_path, monkeypatch):
    """The session starts are floating seconds, so their hour is read with UTC getters.

    Read in the reader's zone, a 13:00 start on a box at UTC-4 reads 09:00, which is outside the
    10:00 to 18:00 window, and a midday nap stops being daytime. Under `TZ=UTC` the two readings
    agree, which is how both forms of that mutant survived the first run."""
    import time as _time

    monkeypatch.setenv("TZ", "America/New_York")
    _time.tzset()
    root = str(tmp_path)
    c = os.path.join(root, "captures")
    _put(c, "2026-10-10", "Polar_H10_0284_20261010130000_ECG.txt", "t\n1\n", "20261010150000")
    recs = ni._recordings(root)
    assert len(recs) == 1, recs
    entry = ni.night_entry(root, os.path.join(c, "2026-10-10"), None, recs[0][1])
    assert entry["daytime"] is True, (entry, "a 13:00 to 15:00 session is daytime in every zone")


def test_the_published_RECORDING_START_is_the_devices_own_wall_clock(tmp_path, monkeypatch):
    """`recording_start` exists so a reader can compare a row against the device's own screen.

    So it must be the components the filename stamp already carries. Read naively it is the reader's
    rendering of an instant instead, which on the box was four hours from what the line says it is
    for — and the published string is the only place that error would ever show."""
    import time as _time

    monkeypatch.setenv("TZ", "America/New_York")
    _time.tzset()
    root = str(tmp_path)
    c = os.path.join(root, "captures")
    _put(c, "2026-10-10", "Polar_H10_0284_20261010220000_ECG.txt", "t\n1\n", "20261010223000")
    recs = ni._recordings(root)
    assert len(recs) == 1, recs
    entry = ni.night_entry(root, os.path.join(c, "2026-10-10"), None, recs[0][1])
    assert entry["recording_start"] == "2026-10-10 22:00", (
        entry["recording_start"],
        "the stamp the filename carries is 22:00:00; anything else is the reader's zone",
    )


def test_a_FLOATING_MTIME_keeps_its_microseconds_to_the_full_SECOND(tmp_path, monkeypatch):
    """The seconds-per-microsecond divisor, asserted where a wrong one is visible.

    `d.microsecond / 1e6` mutated to `/ 1000001.0` is wrong by `us * 1e-12`, which at an epoch of
    1.79e9 is BELOW the float spacing there (2.4e-7) for most microsecond values — so an exact
    assertion on a tidy `.123456` passes over the mutant. 999999 µs puts the gap at 1.0e-6, four
    times the spacing, which is the smallest honest way to see it. The figure is chosen by that
    arithmetic, not by taste: the gap is `us / (d * (d + 1))` and it has to clear the spacing."""
    import time as _time

    monkeypatch.setenv("TZ", "America/New_York")
    _time.tzset()
    p = os.path.join(str(tmp_path), "f.txt")
    with open(p, "w"):
        pass
    os.utime(p, ns=(1792290600_999999000, 1792290600_999999000))
    assert ni._floating_of(_dt.datetime.fromtimestamp(os.path.getmtime(p))) == 1792276200.999999
    # And the recorded-offset path, which never reaches the divisor, still answers in the same frame.
    assert ni._floating_mtime(p, {"offset_sec": 14400.0}) == 1792276200.999999


# ─────────────────────────────────────────────────────────────────────────────────────────────────────
# THE SPAN END AS A MEASUREMENT (residue `2026-10-18-nights-index-spans-assume-the-writers-host-zone`)
# ─────────────────────────────────────────────────────────────────────────────────────────────────────


def _rows_to(last, first=None):
    """Polar rows whose LAST stamp is `last` — an ISO `YYYY-MM-DDTHH:MM:SS` string."""
    first = first or last
    return f"Phone timestamp;sensor timestamp [ns];v\n{first}.000;0;0\n{last}.000;1;1\n"


def _mtime(path, stamp):
    import time as _t

    ep = _t.mktime(_t.strptime(stamp, "%Y%m%d%H%M%S"))
    os.utime(path, (ep, ep))


def test_the_span_END_is_the_LAST_ROW_not_the_mtime(tmp_path):
    """🔴 THE DEFECT, AND THE ONE INPUT THAT SEPARATES THE TWO ANSWERS: a file whose last row and whose
    mtime disagree. The row says the capture stopped at 23:00; the mtime says the bytes were last written
    at 05:00 the next morning, which is what a copy, a sync or a trailing flush leaves behind.

    The row is a stamp the WRITER wrote in its own civil frame, so reading it needs no premise about any
    zone. The mtime is an absolute instant and reaches a floating span only through one — which is the
    whole of residue `2026-10-18-nights-index-spans-assume-the-writers-host-zone`. So the end is the row,
    and the assertion also states what the old answer WAS, because a span that happened to agree with
    both would prove nothing."""
    import nightqc

    root = str(tmp_path)
    d = os.path.join(root, "captures", "2026-10-09")
    f = os.path.join(d, "Polar_H10_02849638_20261009220000_ECG.txt")
    _w(f, _rows_to("2026-10-09T23:00:00", "2026-10-09T22:00:00"))
    _mtime(f, "20261010050000")
    t = nightqc.floating_stamp_s("20261009220000")
    spans = ni._session_spans(root)
    assert spans[t] == nightqc.floating_stamp_s("20261009230000"), spans[t]
    old = ni._floating_of(_dt.datetime.fromtimestamp(os.path.getmtime(f)))  # the reader-zone answer
    assert abs(spans[t] - old) > 3600.0, "the mtime answer must be visibly different"


def test_the_LISTING_DOES_NOT_MOVE_when_the_READERS_zone_changes(tmp_path, monkeypatch):
    """∅ THE SYMPTOM THE ROW REPORTS, as the page sees it. The same captures tree listed 32 recordings in
    America/New_York and 26 in Asia/Tokyo on 2026-10-19: the premised end grew or shrank by the reader's
    offset, which swallowed doff gaps in one zone and manufactured them in another.

    ⚠️ TWO TREES, NOT ONE READ TWICE. The measured end is cached by size and mtime, so a second read of
    the same tree would be answered from the first zone's cache and would agree for the wrong reason.
    Each zone gets its own identical tree and its own cache."""
    import time as _time

    def build(root):
        c = os.path.join(root, "captures")
        # a ring session at 21:25 ending 03:15, a Polar set starting INSIDE it, and a morning session
        # whose start sits 6 h after the chain's furthest end — the owner-reported three-row input
        _put(c, "2026-10-09", "Wellue_O2Ring-S_A_20261009212546_SPO2.csv", "Time,SpO2,PR\n", "20261010031500")
        _put(c, "2026-10-10", "Polar_H10_02849638_20261010015024_ECG.txt", "t\n1\n", "20261010064500")
        _put(c, "2026-10-10", "Wellue_O2Ring-S_A_20261010124500_SPO2.csv", "Time,SpO2,PR\n", "20261010131500")

    seen = {}
    for zone in ("America/New_York", "Asia/Tokyo", "UTC"):
        root = os.path.join(str(tmp_path), zone.replace("/", "_"))
        build(root)
        monkeypatch.setenv("TZ", zone)
        _time.tzset()
        rows = ni.index_nights(root, budget_s=None)
        seen[zone] = [(r["night"], r["recording_start"]) for r in rows]
    assert len(seen["UTC"]) == 2, seen["UTC"]
    assert len(set(map(tuple, seen.values()))) == 1, seen


def test_a_MEASURED_end_is_NOT_RAISED_by_a_STAMPLESS_SIBLINGS_mtime(tmp_path):
    """🔴 A MEASURED END NEVER MIXES WITH A PREMISED ONE. One session, two files: the stamped one says the
    capture ended 23:00, the stampless one was last written at 07:00. Taking the max over both rails puts
    the session back on the reader's zone through the back door — and on a tree read WEST of the writer
    the premised value is the later one, so it would win every max it was offered.

    The stampless sibling therefore contributes nothing to the end while any file in the session carries a
    stamp. It is not a dropped file: it still names the session, and `night_entry` still measures it."""
    import nightqc

    root = str(tmp_path)
    c = os.path.join(root, "captures")
    _w(os.path.join(c, "2026-10-09", "Polar_H10_02849638_20261009220000_ECG.txt"), _rows_to("2026-10-09T23:00:00"))
    _mtime(os.path.join(c, "2026-10-09", "Polar_H10_02849638_20261009220000_ECG.txt"), "20261009230000")
    sib = _put(
        c, "2026-10-09", "Polar_H10_02849638_20261009220000_ACC.txt", "t\n1\n", "20261010070000", stamp_end=False
    )
    assert os.path.exists(sib)
    t = nightqc.floating_stamp_s("20261009220000")
    spans = ni._session_spans(root)
    assert spans[t] == nightqc.floating_stamp_s("20261009230000"), spans[t]


def test_a_session_with_NO_STAMP_IN_ANY_FILE_reaches_only_its_OWN_START(tmp_path):
    """∅ ABSENCE IS NOT A ZERO AND NOT A GUESS. 11 of this corpus' 1794 sessions carry no stamp in any
    file — a header-only CSV, an EDF, a `PMDARRIVAL` log. There is nothing to measure, so the session
    reaches its own start and no further: it is still LISTED, which is the part that matters, and it
    chains with whatever begins within the gap of that start.

    The alternative is the row this unit removes: inventing an end from the mtime and a premise about the
    writer's zone. A listed session with a zero-length span is honest; a listed session with a fabricated
    one is the defect."""
    import nightqc

    root = str(tmp_path)
    c = os.path.join(root, "captures")
    _put(c, "2026-10-09", "Polar_H10_0284_20261009220000_ECG.txt", "t\n1\n", "20261010070000", stamp_end=False)
    t = nightqc.floating_stamp_s("20261009220000")
    spans = ni._session_spans(root)
    assert spans[t] == t, (spans[t], t, "no stamp anywhere, so the span is the start itself")


# ══ ONLY A FILE AN ANALYZER READS OPENS A RECORDING (owner report 2026-10-31: "10-31 is there 2x") ══
# The box listed 2026-10-31 twice. The second row began 12:31 and every cell was None: the ring writes a
# `_RTCLOG.csv` clock log each hour while idle, and each stamped name opened a session of its own.


def test_SIDECARS_alone_open_NO_RECORDING_and_a_real_daytime_session_still_does(tmp_path):
    """🔴 THE PLANT, red on main: there the clock logs, the link log and the arrival stub make a 10:01 row.

    The control is the 13:00 ECG beside them. It keeps its own daytime row, and that row starts at 13:00:
    on main the 12:01 clock log chains into it and moves its start to 10:01."""
    root = str(tmp_path)
    c = os.path.join(root, "captures")
    for hh in ("10", "11", "12"):
        _put(
            c,
            "2026-10-24",
            f"Wellue_O2Ring-S_S8AW_202610241{hh[1]}0100_RTCLOG.csv",
            "Phone timestamp;v\n",
            f"20261024{hh}0130",
        )
    _put(c, "2026-10-24", "Tepna_20261024120000_LINK.csv", "Phone timestamp;v\n", "20261024123000")
    _put(
        c, "2026-10-24", "Polar_VeritySense_A1B2_20261024120500_PMDARRIVAL.csv", "Phone timestamp;v\n", "20261024120600"
    )
    assert ni.index_nights(root, budget_s=None) == [], "a folder of sidecars recorded no analyzer input"

    _put(c, "2026-10-24", "Polar_H10_0284_20261024130000_ECG.txt", "Phone timestamp;v\n", "20261024133000")
    rows = ni.index_nights(root, budget_s=None)
    assert [(r["night"], r["recording_start"], r["daytime"]) for r in rows] == [
        ("2026-10-24", "2026-10-24 13:00", True)
    ], rows


def test_a_session_of_EMPTY_stream_files_opens_NO_RECORDING(tmp_path):
    """∅ The screenshot of 2026-10-31: a Verity on its charger refused every stream, so its 20:38 session
    left six 0-byte files, and the evening row offered PPGDex and MotionDex a run over them.

    One byte is enough to open a session, so the 22:00 file has exactly one: a `> 1` bound drops it."""
    import nightqc

    root = str(tmp_path)
    d = os.path.join(root, "captures", "2026-10-31")
    for suf in ("PPG.txt", "ACC.txt", "PPI.txt", "PMDARRIVAL.csv"):
        _w(os.path.join(d, f"Polar_VeritySense_A1B2_20261031203805_{suf}"), "")
    _w(os.path.join(d, "Polar_VeritySense_A1B2_20261031220000_PPG.txt"), "x")
    t22 = nightqc.floating_stamp_s("20261031220000")
    assert ni._session_spans(root) == {t22: t22}


def test_a_FOLDER_or_a_DANGLING_LINK_with_an_analyzer_name_opens_nothing(tmp_path):
    """A name alone is not a file. A directory reads as non-empty to `stat`, and a dangling link cannot be
    read at all, so neither may open a session."""
    root = str(tmp_path)
    d = os.path.join(root, "captures", "2026-10-09")
    os.makedirs(os.path.join(d, "Polar_H10_0284_20261009220000_ECG.txt"))
    os.symlink(os.path.join(d, "gone"), os.path.join(d, "Polar_H10_0284_20261009230000_ECG.txt"))
    assert ni._session_spans(root) == {}


def test_a_file_with_NO_HOST_COLUMN_votes_with_its_OWN_LEADING_STAMP(tmp_path):
    """The ring's `_SPO2.csv` has no `Phone timestamp` column at all — its rows lead with the O2Ring's own
    `HH:MM:SS DD/MM/YYYY`. 224 files of the Aug-2026 tree are that shape, and the first version of this
    change voted on none of them: 172 of 1794 sessions fell back to the premise, and all 172 were files
    with no host column. Reading the row's own leading stamp took that to 11.

    ⚠️ THE ROW'S OWN CLOCK IS NOT THE HOST'S. For a stream that carries both, `file_last_row_floating_s`
    reads the host column and this path is never reached; for one that carries neither, the device clock
    is the only clock there is, and an end is what it is being asked for."""
    import nightqc

    root = str(tmp_path)
    c = os.path.join(root, "captures")
    f = os.path.join(c, "2026-10-09", "Wellue_O2Ring-S_S8AW_20261009212546_SPO2.csv")
    _w(f, "Time,Oxygen Level,Pulse Rate,Motion\n21:25:46 09/10/2026,91,65,0\n05:45:27 10/10/2026,97,58,0\n")
    _mtime(f, "20261010120000")
    t = nightqc.floating_stamp_s("20261009212546")
    spans = ni._session_spans(root)
    assert spans[t] == nightqc.floating_stamp_s("20261010054527"), spans[t]


def test_the_END_CACHE_answers_a_SECOND_PASS_with_NO_READ(tmp_path, monkeypatch):
    """The read is 12.2 ms per file cold and 0.62 ms warm over this corpus' 7025 stamped files — 85.9 s
    against 4.4 s — so the cache is what keeps the span pass inside the budget `index_nights` states. It
    is keyed on size and mtime, exactly as `cached_stats` is, and lives in the same file under its own
    prefix because `cached_stats` writes a relpath's WHOLE entry.

    The read is proven absent rather than assumed: the reader is replaced with one that raises, so a
    second pass that still answers cannot have called it."""
    root = str(tmp_path)
    c = os.path.join(root, "captures")
    f = _put(
        c,
        "2026-10-09",
        "Polar_H10_02849638_20261009220000_ECG.txt",
        _rows_to("2026-10-09T23:00:00"),
        "20261009230000",
        stamp_end=False,
    )
    first = ni.cached_row_end(c, f)
    assert first is not None

    def boom(_p):
        raise AssertionError("the cache must answer without reading the file")

    monkeypatch.setattr(ni.nightqc, "file_last_row_floating_s", boom)
    monkeypatch.setattr(ni, "_tail_stamp", boom)
    assert ni.cached_row_end(c, f) == first


def test_the_END_CACHE_remembers_a_file_that_has_NO_STAMP(tmp_path, monkeypatch):
    """⚠️ A `None` IS CACHED TOO, and that is the half a `if end is not None` guard around the write would
    drop. A stampless file is the EXPENSIVE case — the reader scans a bounded header and then an 8 kB
    tail and finds nothing — so re-reading it on every pass would pay the full cost for an answer that
    cannot change until the file does."""
    root = str(tmp_path)
    c = os.path.join(root, "captures")
    f = _put(
        c, "2026-10-09", "Polar_H10_0284_20261009220000_PMDARRIVAL.csv", "t\n1\n", "20261009230000", stamp_end=False
    )
    assert ni.cached_row_end(c, f) is None

    def boom(_p):
        raise AssertionError("an absent stamp is remembered, not re-measured")

    monkeypatch.setattr(ni.nightqc, "file_last_row_floating_s", boom)
    monkeypatch.setattr(ni, "_tail_stamp", boom)
    assert ni.cached_row_end(c, f) is None


def test_a_BUDGET_EXHAUSTED_pass_answers_from_the_CACHE_ALONE(tmp_path):
    """`read=False` is what the deadline buys: a cold cache gets exactly ONE pass of the old answer
    instead of a listing that blocks on 7025 seeks. An uncached file reads as having no end, so its
    session keeps the premised fallback for that pass and converges to the measurement on the next."""
    root = str(tmp_path)
    c = os.path.join(root, "captures")
    f = _put(
        c,
        "2026-10-09",
        "Polar_H10_02849638_20261009220000_ECG.txt",
        _rows_to("2026-10-09T23:00:00"),
        "20261009230000",
        stamp_end=False,
    )
    assert ni.cached_row_end(c, f, read=False) is None, "nothing cached yet, and this pass may not read"
    assert ni.cached_row_end(c, f) is not None
    assert ni.cached_row_end(c, f, read=False) is not None, "once cached, the bounded pass answers"


def test_a_VANISHED_file_carries_NO_END_rather_than_raising(tmp_path):
    """The stat that keys the cache races the capture tree exactly as the rest of this module does. A file
    that is gone carries no end — the caller's fallback then names what it used — and it does not take
    the pass down with it."""
    c = os.path.join(str(tmp_path), "captures")
    os.makedirs(c, exist_ok=True)
    assert ni.cached_row_end(c, os.path.join(c, "2026-10-09", "gone_20261009220000_ECG.txt")) is None


def test_a_STAMP_FLOATS_whatever_zone_READS_it(tmp_path, monkeypatch):
    """`_floating_of` is the conversion `floating_stamp_s` warns about, done the one safe way: `timegm`
    over the components as written. `.timestamp()` would resolve them through the READER's zone, which is
    the defect this whole unit removes — and it is invisible on a machine whose zone happens to be the
    writer's, so the assertion runs the same stamp under two zones."""
    import datetime as _d
    import time as _time

    d = _d.datetime(2026, 10, 9, 23, 0, 0, 500000)
    got = []
    for zone in ("America/New_York", "Asia/Tokyo"):
        monkeypatch.setenv("TZ", zone)
        _time.tzset()
        got.append(ni._floating_of(d))
    assert got[0] == got[1] == 1791586800.5, got


def test_a_TAIL_WITH_NO_STAMP_and_an_UNREADABLE_PATH_both_decline(tmp_path):
    """Two `None`s that a single `except` would blur. A tail that parses no stamp is a measurement that
    found nothing; a path that cannot be opened was never measured at all. Both leave the end absent,
    which is the only answer either one supports — and `span_ends` reads the same walk, so a stampless
    tail must not be reported as a span of zero."""
    f = os.path.join(str(tmp_path), "x.txt")
    _w(f, "t\n1\n2\n")
    assert ni._tail_stamp(f) is None
    assert ni._tail_stamp(os.path.join(str(tmp_path), "absent.txt")) is None


def test_the_TAIL_READ_IS_BOUNDED_so_a_far_EARLIER_stamp_is_not_the_end(tmp_path):
    """The read is one `tail_bytes` window, not the file. That is what makes it O(1) on a 587 kB ring CSV,
    and the cost is stated rather than hidden: a stamp that sits outside the window is not found. A real
    capture's last row is its last bytes, so the window holds it."""
    f = os.path.join(str(tmp_path), "y.txt")
    _w(f, "2026-10-09T23:00:00.000;0;0\n" + "x" * 200 + "\n")
    assert ni._tail_stamp(f, tail_bytes=64) is None
    assert ni._tail_stamp(f, tail_bytes=4096) is not None


def test_the_LISTING_hands_the_SAME_DEADLINE_to_the_SPAN_PASS(tmp_path, monkeypatch):
    """The span pass is the expensive one on a cold cache, so the budget has to reach it — and a default
    of `None` there would read as "unbounded" and block the page instead of degrading it. The deadline is
    asserted by VALUE — `monotonic() + budget_s`, computed before the pass — because a `None` handed to a
    parameter that defaults to `None` is a call this test could not tell from a correct one.

    The stub returns no recordings, so `night_entry` is never reached: this test is about the one call
    that happens before any night is opened."""
    seen: list = []
    monkeypatch.setattr(
        ni, "_session_spans", lambda root, deadline=None, unread=None, ends=None: seen.append(("spans", deadline)) or {}
    )
    monkeypatch.setattr(ni, "night_entry", lambda c, d, deadline, stamps=None: seen.append(("entry", deadline)) or {})
    monkeypatch.setattr(ni.time, "monotonic", lambda: 1000.0)
    ni.index_nights(str(tmp_path), budget_s=15.0)
    assert seen == [("spans", 1015.0)], seen


def test_the_END_CACHE_lands_UNDER_THE_ROOT_and_is_keyed_by_the_CAPTURES_RELPATH(tmp_path):
    """The cache file belongs to the box root, beside the one `cached_stats` already writes — never in the
    process' working directory and never inside the captures tree itself. A span pass that wrote into the
    corpus would be a measurement editing its own input, and the key is what keeps the two payloads of one
    file apart: `cached_stats` writes a relpath's WHOLE entry, so the end parks under its own prefix."""
    root = str(tmp_path)
    c = os.path.join(root, "captures")
    name = "Polar_H10_02849638_20261009220000_ECG.txt"
    _put(c, "2026-10-09", name, _rows_to("2026-10-09T23:00:00"), "20261009230000", stamp_end=False)
    ni._session_spans(root)
    with open(os.path.join(root, "run", "nights-index-cache.json"), encoding="utf-8") as fh:
        keys = set(json.load(fh))
    assert f"end:2026-10-09/{name}" in keys, sorted(keys)


def test_a_file_that_HAS_CHANGED_is_RE_READ_rather_than_answered_from_the_cache(tmp_path):
    """A captured file never changes, it only grows — and the cache key is what makes that assumption
    safe to hold. The key is size and mtime, exactly as `cached_stats`' is, so a file still being written
    reports a new end on the next pass instead of the end it had when the page first asked."""
    import nightqc

    root = str(tmp_path)
    c = os.path.join(root, "captures")
    f = _put(
        c,
        "2026-10-09",
        "Polar_H10_02849638_20261009220000_ECG.txt",
        _rows_to("2026-10-09T23:00:00"),
        "20261009230000",
        stamp_end=False,
    )
    assert ni.cached_row_end(c, f) == nightqc.floating_stamp_s("20261009230000")
    _w(f, _rows_to("2026-10-09T23:30:00", "2026-10-09T22:00:00") + "2026-10-09T23:30:00.000;2;2\n")
    _mtime(f, "20261009233000")
    assert ni.cached_row_end(c, f) == nightqc.floating_stamp_s("20261009233000")


def test_the_NAMED_HOST_COLUMN_is_preferred_over_the_rows_LEADING_field(tmp_path):
    """Two readers, and the order between them is the point. `file_last_row_floating_s` addresses the
    `Phone timestamp` column BY NAME, so it is right about a layout that does not lead with it — a Polar
    Sensor Logger export whose device column comes first. `_tail_stamp` reads the line's leading stamp and
    answers None for that same row, which is exactly why it is the fallback and not the primary."""
    import nightqc

    root = str(tmp_path)
    c = os.path.join(root, "captures")
    f = os.path.join(c, "2026-10-09", "Polar_H10_02849638_20261009220000_ECG.txt")
    _w(f, "sensor timestamp [ns];Phone timestamp;v\n0;2026-10-09T22:00:00.000;1\n1;2026-10-09T23:00:00.000;2\n")
    assert ni._tail_stamp(f) is None, "the leading field is a device counter, so the fallback cannot read it"
    assert ni.cached_row_end(c, f) == nightqc.floating_stamp_s("20261009230000")


def test_a_BUDGET_EXHAUSTED_pass_does_NOT_READ_a_file_it_has_not_cached(tmp_path, monkeypatch):
    """`read=not spent` is the whole of what the deadline buys, so the absence of the read is asserted
    rather than assumed: both readers are replaced with ones that raise. A pass that still completes
    cannot have called either, and a cold cache therefore costs one pass of the old answer instead of
    7025 seeks."""

    def boom(_p):
        raise AssertionError("the budget is spent, so this pass may not read a file")

    root = str(tmp_path)
    c = os.path.join(root, "captures")
    _put(
        c,
        "2026-10-09",
        "Polar_H10_02849638_20261009220000_ECG.txt",
        _rows_to("2026-10-09T23:00:00"),
        "20261009230000",
        stamp_end=False,
    )
    monkeypatch.setattr(ni.nightqc, "file_last_row_floating_s", boom)
    monkeypatch.setattr(ni, "_tail_stamp", boom)
    assert ni._session_spans(root, deadline=0.0)


def test_a_pass_EXACTLY_AT_its_deadline_still_MEASURES(tmp_path, monkeypatch):
    """The boundary, pinned with the one input that separates `>` from `>=`: a clock reading exactly the
    deadline. At the deadline the budget is not yet spent, so the file is measured and the listing is the
    zone-free one — a pass that treats the boundary as exhausted falls back to the premise for a budget it
    has not actually used."""
    import nightqc

    root = str(tmp_path)
    c = os.path.join(root, "captures")
    f = _put(
        c,
        "2026-10-09",
        "Polar_H10_02849638_20261009220000_ECG.txt",
        _rows_to("2026-10-09T23:00:00"),
        "20261010050000",
        stamp_end=False,
    )
    monkeypatch.setattr(ni.time, "monotonic", lambda: 500.0)
    spans = ni._session_spans(root, deadline=500.0)
    t = nightqc.floating_stamp_s("20261009220000")
    assert spans[t] == nightqc.floating_stamp_s("20261009230000"), (spans[t], ni._floating_mtime(f, None))


def test_the_PREMISED_ends_of_one_session_are_MAXED_like_the_measured_ones(tmp_path):
    """The budget-exhausted branch accumulates too, and the input that proves it is the same shape the
    measured accumulation uses: one session, two stampless files, the alphabetically FIRST carrying the
    LATER write. Keeping only the last file scanned shortens the session's reach and breaks a chain that
    should hold."""
    import nightqc

    root = str(tmp_path)
    c = os.path.join(root, "captures")
    acc = _put(
        c, "2026-10-09", "Polar_H10_02849638_20261009220000_ACC.txt", "t\n1\n", "20261010070000", stamp_end=False
    )
    ecg = _put(
        c, "2026-10-09", "Polar_H10_02849638_20261009220000_ECG.txt", "t\n1\n", "20261010050000", stamp_end=False
    )
    d = os.path.join(c, "2026-10-09")
    _starts(d, 43200)
    rec = nightqc.recorded_writer_offset(d)
    spans = ni._session_spans(root, deadline=0.0)
    t = nightqc.floating_stamp_s("20261009220000")
    assert spans[t] == ni._floating_mtime(acc, rec), (spans[t], ni._floating_mtime(ecg, rec))


def test_a_TRUNCATED_MULTI_BYTE_WRITE_does_not_take_the_READ_DOWN(tmp_path):
    """A capture is killed mid-write often enough that this is a real last row: the file's tail ends in a
    partial UTF-8 sequence. The decode replaces it and the row before it is still read. Raising here would
    cost the night's whole span for one byte, and it would raise inside a pass the page is waiting on."""
    f = os.path.join(str(tmp_path), "t.txt")
    with open(f, "wb") as fh:
        fh.write(b"Phone timestamp;v\n2026-10-09T23:00:00.000;1\n\xff\xfe")
    assert ni._tail_stamp(f) == _dt.datetime(2026, 10, 9, 23, 0, 0)


def test_a_TRUNCATED_MULTI_BYTE_WRITE_in_the_HEAD_does_not_take_the_SPAN_DOWN(tmp_path):
    """The same byte in the other read. `span_ends` scans the head for the first stamp, and a stream
    whose first line is a partial write must still report its span from the second."""
    f = os.path.join(str(tmp_path), "h.txt")
    with open(f, "wb") as fh:
        fh.write(b"\xff\xfe\n2026-10-09T22:00:00.000;1\n2026-10-09T23:00:00.000;2\n")
    assert _span_s(f) == 3600.0


def test_span_ends_READS_THE_TAIL_WINDOW_IT_IS_GIVEN(tmp_path):
    """`tail_bytes` reaches `_tail_stamp` rather than being dropped on the way. The caller that passes a
    small window gets a small window — which is the only reason the parameter exists, and a 400 MB ECG
    file is why it is not simply the whole file."""
    f = os.path.join(str(tmp_path), "w.txt")
    _w(f, "2026-10-09T22:00:00.000;1\n2026-10-09T23:00:00.000;2\n" + "x" * 200 + "\n")
    assert _span_s(f, tail_bytes=64) is None
    assert _span_s(f) == 3600.0


def test_the_hours_DIVIDE_BY_AN_HOUR_and_the_fixture_is_long_enough_to_see_it(tmp_path):
    """⚠️ A ONE-HOUR FIXTURE CANNOT SEE THE DIVISOR. The error a wrong divisor makes is proportional, so
    3601 s instead of 3600 moves a 1 h span by 0.3 ms and rounds to the same two decimals. A 20 h span
    moves by 0.006 h and does not. The fixture's length is therefore part of the assertion."""
    f = os.path.join(str(tmp_path), "d.txt")
    _w(f, "".join(f"2026-10-09T{m // 60:02d}:{m % 60:02d}:00.000;1\n" for m in range(180, 1381)))
    figures, pending, _parts_of = ni._cell_figures(str(tmp_path), [f], None)
    assert (figures["hours"], figures["coverage"], pending) == (20.0, 1.0, False)
    assert ni._figures([(0.0, 72000.0)])[0]["hours"] == 20.0


def test_the_HEAD_SCAN_READS_TWENTY_LINES(tmp_path):
    """The bound is a cost, so it is stated as behaviour: a stream whose first stamped row sits on line 21
    reports no span rather than paying an unbounded scan for it. Every layout the box writes carries its
    header in a line or two; one that buries the first row deeper is a layout this does not know."""
    f = os.path.join(str(tmp_path), "n.txt")
    _w(f, "junk\n" * 20 + "2026-10-09T22:00:00.000;1\n2026-10-09T23:00:00.000;2\n")
    assert _span_s(f) is None
    assert _span_s(f, head_lines=21) == 3600.0


def test_the_TAIL_WINDOW_IS_EXACTLY_ITS_OWN_SIZE(tmp_path):
    """Two fixtures one byte apart, which is the only input that can see a window off by one. In the
    first the stamp's own first byte sits exactly `tail_bytes` from the end, so the row parses; in the
    second it sits one byte further and the window holds a FRAGMENT, which `parse_stamp` refuses because
    it is anchored at the line start. A window that starts one byte late loses the first; one that starts
    one byte early finds the second."""
    stamp = "2026-10-09T23:00:00.000;0;0"
    head = "2026-10-09T22:00:00.000;0;0\n"
    exact = os.path.join(str(tmp_path), "exact.txt")
    short = os.path.join(str(tmp_path), "short.txt")
    _w(exact, head + stamp + "\n" + "x" * (4096 - len(stamp) - 1))
    _w(short, head + stamp + "\n" + "x" * (4097 - len(stamp) - 1))
    assert os.path.getsize(exact) == len(head) + 4096 and os.path.getsize(short) == len(head) + 4097
    assert ni._tail_stamp(exact) == _dt.datetime(2026, 10, 9, 23, 0, 0), "the last byte of the window is its first"
    assert ni._tail_stamp(short) is None, "one byte further out and the window holds a fragment"
    assert _span_s(short) is None, "span_ends reads the same 4096-byte window by default"


def test_a_HEAD_SCAN_OF_ZERO_LINES_reports_no_span_rather_than_raising(tmp_path):
    """`head_lines` is a caller's parameter, so zero is an input this function has to survive. Nothing is
    read, so nothing is known, and the guard that says so has to test for None: a falsy initial value of
    the wrong TYPE passes it and then reaches the subtraction, where a str meets a datetime."""
    f = os.path.join(str(tmp_path), "z.txt")
    _w(f, "2026-10-09T22:00:00.000;1\n2026-10-09T23:00:00.000;2\n")
    assert _span_s(f, head_lines=0) is None
    assert _span_s(f) == 3600.0


# ── the date-keyed CPAP trees are read by sleep day, not by folder (owner, 2026-11-07) ──────────────
def test_a_session_after_midnight_in_the_next_days_folder_lists_under_its_evening(tmp_path):
    """MEASURED on the capture box 2026-11-07: the stream filed a 01:00 session in folder D+1. The
    Nights view listed a CPAP-only row for D+1 and showed D with the card's copy only."""
    root = str(tmp_path)
    cap = os.path.join(root, "captures")
    _edf(os.path.join(cap, "cpap-ble", "DATALOG", "20261107", "20261107_010018_BRP.edf"))
    _edf(os.path.join(cap, "cpap-ble", "DATALOG", "20261107", "20261107_221500_BRP.edf"))
    rows = ni.index_nights(root, budget_s=None)
    assert [r["night"] for r in rows] == ["2026-11-06", "2026-11-07"], rows
    d6 = os.path.join(cap, "2026-11-06")
    os.makedirs(d6)
    assert ni.night_entry(cap, d6)["CPAPDex"]["files"] == ["cpap-ble/DATALOG/20261107/20261107_010018_BRP.edf"]
    d7 = os.path.join(cap, "2026-11-07")
    os.makedirs(d7)
    assert ni.night_entry(cap, d7)["CPAPDex"]["files"] == ["cpap-ble/DATALOG/20261107/20261107_221500_BRP.edf"]


def test_the_sleep_day_reads_two_folders_and_keeps_a_stampless_file_with_its_own(tmp_path):
    """Folder D holds the evening and folder D+1 the late start. A file with no stamp stays with its
    folder, and a folder of only late starts claims no row of its own."""
    root = str(tmp_path)
    cap = os.path.join(root, "captures")
    _edf(os.path.join(cap, "cpap", "DATALOG", "20261106", "20261106_221500_BRP.edf"))
    _edf(os.path.join(cap, "cpap", "DATALOG", "20261106", "STR.edf"))
    _edf(os.path.join(cap, "cpap", "DATALOG", "20261107", "20261107_015956_BRP.edf"))
    assert [r["night"] for r in ni.index_nights(root, budget_s=None)] == ["2026-11-06"]
    d6 = os.path.join(cap, "2026-11-06")
    os.makedirs(d6)
    assert ni.night_entry(cap, d6)["CPAPDex"]["files"] == [
        "cpap/DATALOG/20261106/20261106_221500_BRP.edf",
        "cpap/DATALOG/20261106/STR.edf",
        "cpap/DATALOG/20261107/20261107_015956_BRP.edf",
    ]


def test_folder_days_names_the_folder_and_the_day_after_or_the_folder_alone():
    assert ni._folder_days("20261231") == ["20261231", "20270101"]
    assert ni._folder_days("unsorted") == ["unsorted"]


def test_a_directory_inside_a_date_keyed_folder_is_not_a_night_file(tmp_path):
    """Only a file names a sleep day. A folder that holds a subdirectory alone claims no row."""
    root = str(tmp_path)
    os.makedirs(os.path.join(root, "captures", "cpap", "DATALOG", "20261008", "20261008_220000_BRP.edf"))
    assert ni.index_nights(root, budget_s=None) == []


# ── wear over a stream: not worn is not loss (measured on the capture box 2026-11-07) ──────────────────
_WORN_HEAD = "Phone timestamp;device;address;worn;why;trigger;votes\n"


def _worn_row(stamp, worn, serial="TEST0009"):
    return f"2026-11-07T{stamp}.000;Polar Sense {serial};AA:BB:CC:DD:EE:01;{worn};x;change;\n"


def _f(hms):
    return ni._floating_of(_dt.datetime.fromisoformat(f"2026-11-07T{hms}"))


def _parts(worn, unworn, unknown, worn_held=0.0, unworn_held=0.0):
    """The five parts of a wear read with no clock seam."""
    return {
        "worn_s": worn,
        "unworn_s": unworn,
        "worn_held_s": worn_held,
        "unworn_held_s": unworn_held,
        "unknown_s": unknown,
        "reason": None,
    }


def test_worn_rows_keeps_each_decision_row_per_serial_and_skips_torn_rows(tmp_path):
    p = tmp_path / "WORN.csv"
    p.write_text(
        _WORN_HEAD
        + _worn_row("18:00:00", 0)
        + _worn_row("18:01:00", 0)
        + "torn\n"
        + "2026-11-07T18:01:30.000;;AA:BB:CC:DD:EE:01;1;x;change;\n"
        + "2026-11-07T18:01:40.000;Polar Sense TEST0009;AA:BB:CC:DD:EE:01;2;x;change;\n"
        + _worn_row("18:02:00", "")
        + _worn_row("18:03:00", 1)
        + _worn_row("18:04:00", 1, serial="0001")
    )
    got = ni._worn_rows(str(p))[0]
    assert got == {
        "TEST0009": [
            (_f("18:00:00"), False),
            (_f("18:01:00"), False),
            (_f("18:02:00"), None),
            (_f("18:03:00"), True),
        ],
        "0001": [(_f("18:04:00"), True)],
    }


def test_worn_rows_memo_reads_a_grown_file_again_and_keeps_one_entry(tmp_path):
    p = tmp_path / "WORN.csv"
    p.write_text(_WORN_HEAD + _worn_row("18:00:00", 0))
    first = ni._worn_rows(str(p))
    assert ni._worn_rows(str(p)) is first, "an unchanged file is read once"
    with open(p, "a") as fh:
        fh.write(_worn_row("18:05:00", 1))
    assert ni._worn_rows(str(p))[0]["TEST0009"][-1] == (_f("18:05:00"), True)
    assert sum(1 for k in ni._WORN_MEMO if k[0] == str(p)) == 1


def test_worn_rows_reads_nothing_from_an_absent_file_a_foreign_header_or_a_directory(tmp_path):
    assert ni._worn_rows(str(tmp_path / "absent.csv")) == ({}, [])
    q = tmp_path / "other.csv"
    q.write_text("a;b;c\n1;2;3\n")
    assert ni._worn_rows(str(q)) == ({}, [])
    d = tmp_path / "dir.csv"
    d.mkdir()
    assert ni._worn_rows(str(d)) == ({}, [])


def test_worn_seconds_holds_each_decision_until_the_next_and_calls_the_time_before_any_unknown(tmp_path):
    (tmp_path / "WORN.csv").write_text(
        _WORN_HEAD + _worn_row("18:00:10", 0) + _worn_row("18:00:40", 1) + _worn_row("18:02:00", 0)
    )
    got = ni.worn_seconds([str(tmp_path)], "TEST0009", _f("18:00:00"), _f("18:01:00"))
    assert got == _parts(20.0, 30.0, 10.0)


def test_worn_seconds_takes_the_decision_in_force_at_the_start_and_stops_at_the_end(tmp_path):
    (tmp_path / "WORN.csv").write_text(
        _WORN_HEAD + _worn_row("17:50:00", 0) + _worn_row("18:49:59", 0) + _worn_row("19:00:00", 1)
    )
    got = ni.worn_seconds([str(tmp_path)], "TEST0009", _f("18:00:00"), _f("18:10:00"))
    assert got == _parts(0.0, 0.0, 0.0, unworn_held=600.0)


def test_worn_seconds_is_none_without_a_decision_or_over_an_empty_span(tmp_path):
    (tmp_path / "WORN.csv").write_text(_WORN_HEAD + _worn_row("18:00:00", 0))
    assert ni.worn_seconds([str(tmp_path)], "0001", _f("18:00:00"), _f("18:10:00")) is None
    assert ni.worn_seconds([str(tmp_path / "none")], "TEST0009", _f("18:00:00"), _f("18:10:00")) is None
    assert ni.worn_seconds([str(tmp_path)], "TEST0009", _f("18:10:00"), _f("18:10:00")) is None


def _desk_night(root, worn_cells, segments=((0, 100), (400, 100))):
    """A Verity PPG stream with holes and the daemon's WORN.csv beside it, in an evening folder."""
    nd = root / "captures" / "2026-11-07"
    nd.mkdir(parents=True)
    _stream(nd / "Polar_VeritySense_TEST0009_20261107180000_PPG.txt", list(segments), start="2026-11-07T18:00:00")
    (nd / "WORN.csv").write_text(_WORN_HEAD + "".join(_worn_row(t, w) for t, w in worn_cells))
    return nd


def test_an_unworn_stream_with_holes_carries_its_not_worn_seconds(tmp_path):
    """MEASURED on the capture box 2026-11-07: a Verity on a desk read "25 frag · 92 % lost" as a night."""
    nd = _desk_night(tmp_path, [("17:59:00", 0), ("18:04:00", 0)])
    v = ni.night_entry(str(tmp_path), str(nd), deadline=None)["PPGDex"]
    assert v["coverage"] < 0.95
    assert v["wear"] == _parts(0.0, v["span_s"], 0.0)


def test_a_worn_stream_with_holes_keeps_its_worn_seconds(tmp_path):
    nd = _desk_night(tmp_path, [("18:00:00", 1), ("18:08:00", 1)])
    v = ni.night_entry(str(tmp_path), str(nd), deadline=None)["PPGDex"]
    assert v["wear"] == _parts(319.0, 0.0, 0.0, worn_held=180.0) and v["span_s"] == 499.0


def test_a_full_stream_reads_no_wear(tmp_path):
    nd = _desk_night(tmp_path, [("18:00:00", 0)], segments=((0, 300),))
    v = ni.night_entry(str(tmp_path), str(nd), deadline=None)["PPGDex"]
    assert v["coverage"] == 1.0 and v["wear"] is None


# ── WHICH FILE THE COVERAGE FIGURE DESCRIBES (Tern N-4, Kestrel #10940) ────────────────────────────


def test_a_night_of_three_sessions_joins_them_and_names_the_long_breaks(tmp_path):
    """The figures described the LARGEST file alone, so this night read 1.0 while the two short sessions were
    torn. The joined coverage counts the holes in each session. The 2 h 50 min between two of them is a break:
    it is in neither the span nor the share, and `break_s` states it (Tern #30327)."""
    nd = tmp_path / "captures" / "2026-11-07"
    nd.mkdir(parents=True)
    pre = "Polar_VeritySense_TEST0009_20261107"
    _stream(nd / f"{pre}180000_PPG.txt", [(0, 600)], start="2026-11-07T18:00:00")
    _stream(nd / f"{pre}210000_PPG.txt", [(0, 50), (400, 50)], start="2026-11-07T21:00:00")
    _stream(nd / f"{pre}220000_PPG.txt", [(0, 50), (400, 50)], start="2026-11-07T22:00:00")
    v = ni.night_entry(str(tmp_path), str(nd), deadline=None)["PPGDex"]
    between, held = 3600 - 449, 599 + 4 * 49
    assert (v["primaries"], v["pieces"], v["between_s"], v["break_s"]) == (3, 3, between, 3 * 3600 - 599), v
    assert (v["fragments"], v["gaps_s"], v["span_s"]) == (5, between + 2 * 351, held + between + 2 * 351), v
    assert v["coverage"] == round(held / v["span_s"], 3) and v["hours"] == round(held / 3600, 2), v


# ── THE PIECES OF ONE NIGHT (owner, Kestrel #30320) ────────────────────────────────────────────────


def _muse_night(root, pieces, name="Muse_SYNTH_TEST01", rows=None):
    """`pieces`: (start `HHMMSS`, segments) of one made-up headband; a start before noon is the next day."""
    nd = root / "captures" / "2026-11-07"
    nd.mkdir(parents=True, exist_ok=True)
    for hms, segments in pieces:
        day = "2026-11-08" if hms < "12" else "2026-11-07"
        at = f"{day}T{hms[:2]}:{hms[2:4]}:{hms[4:]}"
        f = nd / f"{name}_{day.replace('-', '')}{hms}_RAW.txt"
        if isinstance(segments, str):
            f.write_text(segments)
        else:
            _stream(f, segments, start=at)
    return nd


def _eeg(root, nd, deadline=None):
    return ni.night_entry(str(root / "captures"), str(nd), deadline=deadline)["EEGDex"]


def test_the_pieces_of_a_dropped_link_give_the_hours_of_the_night_and_keep_the_gap(tmp_path):
    """The headband drops its link and comes back in a new file. The cell gave one file: 1 h of these 3 h."""
    nd = _muse_night(tmp_path, [("223000", [(0, 3601)]), ("233200", [(0, 3601)]), ("003400", [(0, 3601)])])
    v = _eeg(tmp_path, nd)
    assert (v["hours"], v["pieces"], v["between_s"], v["primaries"]) == (3.0, 3, 240.0, 3), v
    assert (v["fragments"], v["gaps_s"], v["span_s"]) == (3, 240.0, 11040.0), v
    assert v["coverage"] == round(1 - 240 / 11040, 3) and v["reason"] is None and v["pending"] is False


def test_one_piece_has_no_time_between_and_its_hours_leave_out_the_holes(tmp_path):
    v = _eeg(tmp_path, _muse_night(tmp_path, [("223000", [(0, 100), (150, 100)])]))
    assert (v["pieces"], v["between_s"], v["break_s"], v["gaps_s"], v["span_s"]) == (1, None, 0.0, 51.0, 249.0), v
    assert (v["hours"], v["coverage"]) == (round(198 / 3600, 2), round(198 / 249, 3)), v


def test_a_hole_of_127_s_is_the_same_in_one_file_and_between_two(tmp_path):
    """Tern #30325, point 1: a link drop must not change the hours only when it starts a new file."""
    one = _eeg(tmp_path / "a", _muse_night(tmp_path / "a", [("223000", [(0, 3601), (3727, 3601)])]))
    two = _eeg(tmp_path / "b", _muse_night(tmp_path / "b", [("223000", [(0, 3601)]), ("233207", [(0, 3601)])]))
    same = ("hours", "coverage", "span_s", "gaps_s", "fragments", "gap_s", "break_s")
    assert [one[k] for k in same] == [two[k] for k in same] == [2.0, round(7200 / 7327, 3), 7327.0, 127.0, 2, 5.0, 0.0]
    assert (one["between_s"], two["between_s"]) == (None, 127.0)


def test_time_that_two_stretches_cover_counts_one_time(tmp_path):
    assert ni._joined([(300.0, 900.0), (0.0, 600.0), (100.0, 200.0)]) == (900.0, [])
    assert ni._joined([(0.0, 10.0), (15.0, 20.0), (40.0, 41.0)]) == (16.0, [(10.0, 15.0), (20.0, 40.0)])
    assert ni._joined([]) == (0.0, [])


def test_a_hole_that_a_second_piece_covers_is_not_lost(tmp_path):
    """The first piece holds no row from 3 590 s to 3 610 s and the second one starts at 3 580 s. The sum of the
    holes said 20 s lost of a night with no lost second (Tern #30325, point 2)."""
    nd = _muse_night(tmp_path, [("223000", [(0, 3591), (3610, 11)]), ("232940", [(0, 3601)])])
    v = _eeg(tmp_path, nd)
    assert (v["coverage"], v["gaps_s"], v["fragments"], v["span_s"]) == (1.0, 0.0, 1, 7180.0), v
    assert (v["reason"], v["pieces"], v["between_s"]) == (None, 2, 0.0), v


@pytest.mark.parametrize("over, reason", [(60, None), (61, "pieces-overlap")])
def test_two_pieces_that_overlap_past_the_seam_limit_refuse_the_hours(tmp_path, over, reason):
    """One device writes one file at a time, so a longer overlap is a clock that went back between two files."""
    start = 3600 - over
    nd = _muse_night(tmp_path, [("223000", [(0, 3601)]), (f"23{29 - (over > 60)}{start % 60:02d}", [(0, 3601)])])
    v = _eeg(tmp_path, nd)
    assert v["reason"] == reason and (v["hours"] is None) is (reason is not None), v
    assert (v["coverage"] is None) is (reason is not None) and v["pieces"] == v["primaries"] == 2, v


def test_a_break_of_one_hour_is_named_and_one_second_less_is_lost_time(tmp_path):
    """`nightqc._SESSION_GAP_SEC` is the limit that parts two recordings. It holds in one file and between two."""
    for k, (gap, lost, brk) in enumerate(((3599, 3599.0, 0.0), (3600, 0.0, 3600.0))):
        m, sec = divmod(600 + gap, 60)
        night = [("200000", [(0, 601)]), (f"{20 + m // 60}{m % 60:02d}{sec:02d}", [(0, 601)])]
        two = _eeg(tmp_path / f"two{k}", _muse_night(tmp_path / f"two{k}", night))
        one = _eeg(tmp_path / f"one{k}", _muse_night(tmp_path / f"one{k}", [("200000", [(0, 601), (600 + gap, 601)])]))
        for v in (one, two):
            assert (v["gaps_s"], v["break_s"], v["span_s"], v["hours"]) == (lost, brk, 1200.0 + lost, 0.33), v
            assert v["coverage"] == round(1200 / (1200 + lost), 3) and v["fragments"] == 2, v
        assert (one["between_s"], two["between_s"]) == (None, lost)


def test_two_rows_far_apart_hold_no_recorded_time(tmp_path):
    rows = "Phone timestamp;x\n2026-11-07T20:00:00.000;1\n2026-11-07T22:00:00.000;1\n"
    v = _eeg(tmp_path, _muse_night(tmp_path, [("200000", rows)]))
    assert (v["hours"], v["coverage"], v["break_s"], v["span_s"]) == (0.0, None, 7200.0, 0.0), v
    lone = [(t, f"Phone timestamp;x\n2026-11-07T{t[:2]}:00:00.000;1\n") for t in ("200000", "220000")]
    v = _eeg(tmp_path / "b", _muse_night(tmp_path / "b", lone))
    assert (v["hours"], v["coverage"], v["break_s"], v["gap_s"], v["pieces"]) == (0.0, None, 7200.0, None, 2), v


def test_a_clock_that_goes_back_in_one_piece_refuses_the_hours_of_the_cell(tmp_path):
    rows = ["Phone timestamp;x"] + [f"2026-11-07T23:{m:02d}:00.000;1" for m in (32, 33, 34, 20, 21, 50)]
    nd = _muse_night(tmp_path, [("223000", [(0, 3601)]), ("233200", "\n".join(rows) + "\n")])
    v = _eeg(tmp_path, nd)
    assert (v["hours"], v["reason"], v["pieces"], v["between_s"]) == (None, "clock-seam", 2, None), v
    assert v["coverage"] is None and v["span_s"] is None and v["fragments"] is None and v["pending"] is False


def test_two_pieces_of_one_equal_row_hold_no_hours(tmp_path):
    row = "Phone timestamp;x\n2026-11-07T20:00:00.000;1\n"
    v = _eeg(tmp_path, _muse_night(tmp_path, [("200000", row), ("200001", row)]))
    assert (v["hours"], v["coverage"], v["span_s"], v["pieces"], v["pending"]) == (None, None, None, 2, False), v


def test_a_file_with_a_header_alone_is_no_piece(tmp_path):
    head = "# made up\nPhone timestamp;x\n\n"
    v = _eeg(tmp_path, _muse_night(tmp_path, [("223000", [(0, 3601)]), ("233200", head)]))
    assert (v["hours"], v["pieces"], v["between_s"], v["coverage"], v["primaries"]) == (1.0, 1, None, 1.0, 1), v
    v = _eeg(tmp_path / "b", _muse_night(tmp_path / "b", [(t, head) for t in ("223000", "233200")]))
    assert (v["hours"], v["pieces"], v["primaries"], v["reason"], v["pending"]) == (None, None, None, None, False), v
    assert ni._has_rows(str(tmp_path / "no such file")) is True, "a file that cannot be read is not an empty one"


def test_a_piece_with_rows_and_no_readable_time_makes_the_hours_a_minimum(tmp_path):
    """Its time fell into the time between the pieces, so the cell called recorded time lost (Tern #30325)."""
    pieces = [("223000", [(0, 3601)]), ("233200", "Phone timestamp;x\nno stamp;1\n"), ("003400", [(0, 1801)])]
    v = _eeg(tmp_path, _muse_night(tmp_path, pieces))
    assert (v["hours"], v["reason"], v["pieces"], v["primaries"]) == (1.5, "piece-unread", 3, 3), v
    assert [v[k] for k in ("between_s", "break_s", "coverage", "span_s", "gaps_s", "fragments")] == [None] * 6, v
    v = _eeg(tmp_path / "b", _muse_night(tmp_path / "b", pieces[1:2]))
    assert (v["hours"], v["reason"], v["pieces"], v["coverage"]) == (None, "no-readable-time", 1, None), v
    assert (v["pending"], v["primaries"]) == (False, 1), v
    v = _eeg(tmp_path / "c", _muse_night(tmp_path / "c", [pieces[1], ("234000", "Phone timestamp;x\nno;1\n")]))
    assert (v["hours"], v["reason"], v["pieces"], v["coverage"]) == (None, "no-readable-time", 2, None), v
    assert (v["pending"], v["primaries"]) == (False, 2), v


def test_one_good_row_or_a_failed_read_is_not_a_night_without_a_readable_time(tmp_path):
    """Tern #30333: the reason holds only when each piece has rows and none has a readable stamp."""
    none, good = "Phone timestamp;x\nno stamp;1\n", "Phone timestamp;x\n2026-11-07T20:00:00.000;1\n"
    late = "Phone timestamp;x\n" + "no stamp;1\n" * 30 + "2026-11-07T20:00:00.000;1\n" + "no stamp;1\n" * 900
    for k, texts in enumerate(([good], [late], [none, good], [none, late])):
        night = [(f"20000{i}", text) for i, text in enumerate(texts)]
        v = _eeg(tmp_path / str(k), _muse_night(tmp_path / str(k), night))
        assert (v["hours"], v["reason"], v["pieces"]) == (None, None, len(texts)), (k, v)
    assert ni._no_time(str(tmp_path / "gone.txt")) is False


def test_a_piece_that_cannot_be_read_leaves_the_cell_without_coverage(tmp_path, monkeypatch):
    """A failed read of one piece must not read as a smaller loss over the others, and nothing keeps it."""
    nd = _muse_night(tmp_path, [("223000", [(0, 3601)]), ("233200", [(0, 3601)]), ("003400", [(0, 1801)])])
    real = ni.stream_stats

    def torn(path, *a, **k):
        if "233200" in path:
            raise OSError("made up")
        return real(path, *a, **k)

    monkeypatch.setattr(ni, "stream_stats", torn)
    v = _eeg(tmp_path, nd)
    assert (v["hours"], v["reason"], v["coverage"], v["pending"]) == (1.5, "piece-unread", None, False), v
    monkeypatch.setattr(ni, "stream_stats", real)
    v = _eeg(tmp_path, nd)
    assert (v["hours"], v["reason"], v["coverage"]) == (2.5, None, round(9000 / 9240, 3)), v
    assert ni.cached_stretches(str(tmp_path / "captures"), str(nd / "gone.txt"), None) == (None, False)


def test_a_cell_waits_until_each_piece_is_measured(tmp_path):
    """A spent budget gives the hours, which need the two ends alone, and no coverage of some of the pieces."""
    nd = _muse_night(tmp_path, [("223000", [(0, 3601)]), ("233200", [(0, 3601)])])
    ni.cached_stretches(str(tmp_path / "captures"), str(nd / "Muse_SYNTH_TEST01_20261107223000_RAW.txt"), None)
    v = _eeg(tmp_path, nd, deadline=0.0)
    assert (v["pending"], v["coverage"], v["hours"], v["pieces"]) == (True, None, 2.0, 2), v
    v = _eeg(tmp_path, nd)
    assert v["pending"] is False and v["coverage"] == round(1 - 120 / 7320, 3), v


def test_a_waiting_cell_states_no_time_between_when_a_piece_has_no_readable_time(tmp_path):
    """The time of the unread piece lies between the two others, so their distance is not lost time."""
    unread = ("233200", "Phone timestamp;x\nno stamp;1\n")
    nd = _muse_night(tmp_path, [("223000", [(0, 3601)]), unread, ("234000", [(0, 1801)])])
    v = _eeg(tmp_path, nd, deadline=0.0)
    assert (v["pending"], v["hours"], v["between_s"], v["pieces"]) == (True, 1.5, None, 3), v


def test_the_pieces_come_in_the_order_of_their_first_rows(tmp_path):
    """The overlap check walks them in time. A file with no readable time comes last."""
    unread = ("223500", "Phone timestamp;x\nno stamp;1\n")
    nd = _muse_night(tmp_path, [("223000", [(0, 11)]), unread, ("234000", [(0, 11)])])
    a, u, b = (str(nd / f"Muse_SYNTH_TEST01_20261107{t}_RAW.txt") for t in ("223000", "223500", "234000"))
    assert ni._pieces([u, b, a]) == [a, b, u] and ni._pieces([]) == []


def test_a_waiting_cell_states_the_break_and_a_refused_one_does_not_wait(tmp_path):
    """The two ends of each piece give the break, so it needs no pass over the rows."""
    nd = _muse_night(tmp_path, [("200000", [(0, 601)]), ("221000", [(0, 601)])])
    v = _eeg(tmp_path, nd, deadline=0.0)
    assert (v["pending"], v["break_s"], v["between_s"], v["coverage"]) == (True, 7200.0, 0.0, None), v
    nd = _muse_night(tmp_path / "b", [("223000", [(0, 3601)]), ("230000", [(0, 3601)])])
    v = _eeg(tmp_path / "b", nd, deadline=0.0)
    assert (v["reason"], v["pending"]) == ("pieces-overlap", False), v


def test_one_piece_with_a_long_head_has_its_figures_and_no_break(tmp_path):
    """The head window finds no first stamp, and the pass over the rows does."""
    rows = "".join(f"2026-11-07T20:{m:02d}:00.000;1\n" for m in range(31))
    v = _eeg(tmp_path, _muse_night(tmp_path, [("200000", "Phone timestamp;x\n" + "no stamp;1\n" * 30 + rows)]))
    assert (v["hours"], v["coverage"], v["break_s"], v["pending"]) == (0.5, 1.0, 0.0, False), v


def test_the_figures_keep_one_decimal_of_a_second_and_a_stream_under_one_second(tmp_path):
    f = ni._figures([(0.0, 10.02), (15.26, 20.0), (4000.52, 4001.0)])[0]
    assert (f["gaps_s"], f["span_s"], f["break_s"]) == (5.2, 20.5, 3980.5), f
    f = ni._figures([(0.0, 0.5)])[0]
    assert (f["hours"], f["coverage"], f["span_s"], f["fragments"]) == (0.0, 1.0, 0.5, 1), f


def test_the_wear_of_the_parts_keeps_one_decimal(monkeypatch):
    said = iter([_parts(1.12, 2.0, 0.0), _parts(1.12, 0.26, 0.0)])
    monkeypatch.setattr(ni, "worn_seconds", lambda *a: next(said))
    w = ni._wear([], "S", [(0.0, 1.0)] * 2)
    assert (w["worn_s"], w["unworn_s"], w["reason"]) == (2.2, 2.3, None), w


def test_a_damaged_byte_or_an_empty_file_does_not_stop_the_row_checks(tmp_path):
    f = tmp_path / "f.txt"
    f.write_bytes(b"Phone timestamp;x\n\xff\xfe;1\n")
    assert ni._has_rows(str(f)) is True and ni._no_time(str(f)) is True
    f.write_bytes(b"")
    assert ni._has_rows(str(f)) is False


def test_the_device_with_the_most_recorded_time_wins_over_the_one_with_more_files(tmp_path):
    nd = _muse_night(tmp_path, [("223000", [(0, 601)]), ("224500", [(0, 601)])])
    _muse_night(tmp_path, [("223000", [(0, 3601)])], name="Muse_SYNTH_TEST02")
    v = _eeg(tmp_path, nd)
    assert (v["hours"], v["pieces"], v["primaries"]) == (1.0, 1, 3), v


def test_the_stretches_of_a_file_are_read_one_time_under_their_own_entry(tmp_path, monkeypatch):
    nd = _muse_night(tmp_path, [("223000", [(0, 11), (400, 11)])])
    cap, f = str(tmp_path / "captures"), str(nd / "Muse_SYNTH_TEST01_20261107223000_RAW.txt")
    monkeypatch.setattr(ni.time, "monotonic", lambda: 5.0)
    got, pending = ni.cached_stretches(cap, f, 5.0)
    assert pending is False and [b - a for a, b in got["holes"]] == [390.0], "the budget ends after its last instant"
    monkeypatch.setattr(ni, "stream_stats", lambda *a, **k: pytest.fail("a second read of the same file"))
    assert ni.cached_stretches(cap, f, 0.0) == (got, False)
    assert ni._cache["holes:" + os.path.relpath(f, cap)] == got
    os.utime(f, (1, 1))
    assert ni.cached_stretches(cap, f, 0.0) == (None, True), "a changed file is not the one that was read"


def test_the_wear_of_a_folder_that_names_no_night_is_read_from_that_folder(tmp_path):
    nd = _desk_night(tmp_path, [("17:59:00", 0), ("18:04:00", 0)])
    nd = nd.rename(nd.parent / "spare")
    v = ni.night_entry(str(tmp_path), str(nd), deadline=None)["PPGDex"]
    assert v["span_s"] == 499.0 and v["wear"] == _parts(0.0, 499.0, 0.0), v


def test_the_joined_threshold_is_the_widest_of_the_pieces(tmp_path):
    """Each piece finds its holes by its own cadence, so the cell states the bound that holds for all."""
    nd = _muse_night(tmp_path, [("223000", [(0, 3601)])])
    slow = nd / "Muse_SYNTH_TEST01_20261107233200_RAW.txt"
    _stream(slow, [(0, 1001)], step=5.0, start="2026-11-07T23:32:00")
    assert (ni.stream_stats(str(slow))["gap_s"], _eeg(tmp_path, nd)["gap_s"]) == (25.0, 25.0)


def test_the_files_of_a_second_device_are_no_pieces_of_the_first(tmp_path):
    """Two headbands in one night: the figures are those of the one with the most recorded time, and that one
    does not have the largest file here."""
    nd = _muse_night(tmp_path, [("223000", [(0, 1801)]), ("233200", [(0, 1801)])])
    _muse_night(tmp_path, [("223000", [(0, 2401)])], name="Muse_SYNTH_TEST02")
    other = nd / "Muse_SYNTH_TEST02_20261107223000_RAW.txt"
    other.write_text(other.read_text().replace(";", ";" + "0" * 40))
    own = sorted(nd.glob("Muse_SYNTH_TEST01_*_RAW.txt"))
    assert other.stat().st_size > sum(f.stat().st_size for f in own), "the fixture must hold the larger file"
    v = _eeg(tmp_path, nd)
    assert (v["hours"], v["pieces"], v["primaries"]) == (1.0, 2, 3), v


def test_the_wear_of_a_torn_night_is_read_over_all_its_pieces(tmp_path):
    nd = _desk_night(tmp_path, [("17:59:00", 0), ("18:04:00", 0), ("18:20:00", 0)])
    _stream(nd / "Polar_VeritySense_TEST0009_20261107182000_PPG.txt", [(0, 61)], start="2026-11-07T18:20:00")
    v = ni.night_entry(str(tmp_path), str(nd), deadline=None)["PPGDex"]
    assert v["span_s"] == 1260.0 and v["pieces"] == 2, v
    assert v["wear"] == _parts(0.0, 600.0, 0.0, unworn_held=660.0), v


def test_no_wear_state_fills_a_break(tmp_path):
    """The parts on each side of the break are read, so the wear adds up to the span without it."""
    nd = _desk_night(tmp_path, [("17:59:00", 0), ("18:04:00", 0), ("21:00:00", 0)])
    _stream(nd / "Polar_VeritySense_TEST0009_20261107210000_PPG.txt", [(0, 61)], start="2026-11-07T21:00:00")
    v = ni.night_entry(str(tmp_path), str(nd), deadline=None)["PPGDex"]
    first = v["span_s"] - 60.0
    assert v["break_s"] == 3 * 3600 - first and v["coverage"] < 0.95, v
    assert sum(x for k, x in v["wear"].items() if k != "reason") == v["span_s"], v
    assert v["wear"]["unworn_s"] == 60.0 + 499.0, v


def test_a_clock_seam_of_the_wear_log_in_one_part_refuses_the_wear(tmp_path, monkeypatch):
    said = iter([_parts(1.0, 2.0, 3.0), {**dict.fromkeys(ni._WEAR_PARTS), "reason": "clock-seam"}, None])
    monkeypatch.setattr(ni, "worn_seconds", lambda *a: next(said))
    assert ni._wear([], "S", [(0.0, 1.0)] * 3) == {**dict.fromkeys(ni._WEAR_PARTS), "reason": "clock-seam"}
    monkeypatch.setattr(ni, "worn_seconds", lambda *a: None)
    assert ni._wear([], "S", [(0.0, 1.0)]) is None and ni._wear([], "S", []) is None


def test_a_single_session_night_and_an_unmeasured_one_carry_no_count_to_explain(tmp_path):
    """One primary file needs no annotation: "1 of 1" would sit on every ordinary night and state
    nothing. Where nothing was measured there is no ratio to qualify either, so the count is `null` --
    never 0 and never 1. The page's guard reads `primaries > 1`, so both arms must be distinguishable
    from a night of three."""
    nd = _desk_night(tmp_path, [("18:00:00", 0)], segments=((0, 300),))
    assert ni.night_entry(str(tmp_path), str(nd), deadline=None)["PPGDex"]["primaries"] == 1
    other = tmp_path / "flat"
    flat = other / "captures" / "2026-11-07"
    flat.mkdir(parents=True)
    (flat / "Polar_VeritySense_TEST0009_20261107180000_PPG.txt").write_text(
        "Phone timestamp;x\n2026-11-07T18:00:00.000;1\n"
    )
    v = ni.night_entry(str(other), str(flat), deadline=None)["PPGDex"]
    assert v["coverage"] is None and v["primaries"] is None, v


# ── the wear read: one case per mutant that mutate-diff found on #4556 ─────────────────────────────────
def test_worn_rows_reads_a_crlf_file_with_padded_cells_and_worn_in_the_last_column(tmp_path):
    p = tmp_path / "WORN.csv"
    p.write_bytes(
        b"Phone timestamp ; device ;worn \r\n"
        b"2026-11-07T18:00:00.000; Polar Sense TEST0009 ; 0 \r\n"
        b"2026-11-07T18:01:00.000;Polar Sense TEST0009;1\r\n"
    )
    assert ni._worn_rows(str(p))[0] == {"TEST0009": [(_f("18:00:00"), False), (_f("18:01:00"), True)]}


def test_worn_rows_reads_past_a_byte_that_is_not_utf_8(tmp_path):
    """A torn byte in another column costs nothing: the reader replaces it and keeps the decision."""
    p = tmp_path / "WORN.csv"
    p.write_bytes(
        _WORN_HEAD.encode() + b"2026-11-07T18:00:00.000;Polar Sense TEST0009;AA:BB:CC:DD:EE:01;1;\xff\xfe;x;\n"
    )
    assert ni._worn_rows(str(p))[0] == {"TEST0009": [(_f("18:00:00"), True)]}


def test_worn_seconds_adds_each_return_to_a_state(tmp_path):
    (tmp_path / "WORN.csv").write_text(
        _WORN_HEAD
        + _worn_row("18:00:10", 0)
        + _worn_row("18:00:20", 1)
        + _worn_row("18:00:30", 0)
        + _worn_row("18:00:40", 1)
    )
    got = ni.worn_seconds([str(tmp_path)], "TEST0009", _f("18:00:00"), _f("18:01:00"))
    assert got == _parts(30.0, 20.0, 10.0)


def test_worn_seconds_rounds_each_share_to_a_tenth_of_a_second(tmp_path):
    (tmp_path / "WORN.csv").write_text(
        _WORN_HEAD
        + "2026-11-07T18:00:10.340;Polar Sense TEST0009;AA:BB:CC:DD:EE:01;0;x;change;\n"
        + "2026-11-07T18:00:40.710;Polar Sense TEST0009;AA:BB:CC:DD:EE:01;1;x;change;\n"
    )
    got = ni.worn_seconds([str(tmp_path)], "TEST0009", _f("18:00:00"), _f("18:01:00"))
    assert got == _parts(19.3, 30.4, 10.3)


def test_worn_seconds_orders_two_folders_by_time_alone_and_keeps_the_folder_order_on_a_tie(tmp_path):
    """Two folders decide at one instant. The later folder's decision is the one in force."""
    a, b = tmp_path / "a", tmp_path / "b"
    a.mkdir()
    b.mkdir()
    (a / "WORN.csv").write_text(_WORN_HEAD + _worn_row("18:00:00", 1))
    (b / "WORN.csv").write_text(_WORN_HEAD + _worn_row("18:00:00", 0) + _worn_row("18:10:00", 0))
    got = ni.worn_seconds([str(a), str(b)], "TEST0009", _f("18:00:00"), _f("18:10:00"))
    assert got == _parts(0.0, 300.0, 0.0, unworn_held=300.0)


def test_a_cell_at_exactly_95_percent_reads_no_wear(tmp_path, monkeypatch):
    nd = _desk_night(tmp_path, [("17:59:00", 0)])
    real = ni.cached_stats
    monkeypatch.setattr(ni, "cached_stats", lambda c, p, d: ({**real(c, p, d)[0], "coverage": 0.95}, False))
    assert ni.night_entry(str(tmp_path), str(nd), deadline=None)["PPGDex"]["wear"] is None


def test_the_wear_read_follows_the_row_stamps_to_the_stream_it_measures(tmp_path):
    """The row's stamps pick the stream: a larger full stream of another session is not this row's."""
    nd = _desk_night(tmp_path, [("17:59:00", 0), ("18:09:00", 0)])
    other = nd / "Polar_VeritySense_TEST0009_20261107200000_PPG.txt"
    _stream(other, [(0, 900)], start="2026-11-07T20:00:00")
    mine = ni.session_epoch("Polar_VeritySense_TEST0009_20261107180000_PPG.txt")
    v = ni.night_entry(str(tmp_path), str(nd), deadline=None, stamps=frozenset({mine}))["PPGDex"]
    assert v["coverage"] < 0.95 and v["wear"] == _parts(0.0, 240.0, 0.0, unworn_held=259.0)


def test_the_wear_read_finds_a_worn_file_in_the_next_date_folder_of_the_recording(tmp_path):
    """A Verity set that starts after midnight keeps its bytes and its WORN.csv under the next date."""
    d7, d8 = tmp_path / "2026-11-07", tmp_path / "2026-11-08"
    d7.mkdir()
    d8.mkdir()
    (d7 / "Wellue_O2Ring-S_ABC_20261107212546_SPO2.csv").write_text("x" * 587000)
    _stream(
        d8 / "Polar_VeritySense_TEST0009_20261108014748_PPG.txt", [(0, 100), (400, 100)], start="2026-11-08T01:47:48"
    )
    (d8 / "WORN.csv").write_text(
        _WORN_HEAD
        + "".join(
            f"2026-11-08T{t}.000;Polar Sense TEST0009;AA:BB:CC:DD:EE:01;0;x;change;\n" for t in ("01:40:00", "02:10:00")
        )
    )
    v = ni.night_entry(str(tmp_path), str(d7), deadline=None)["PPGDex"]
    assert v["wear"] == _parts(0.0, 0.0, 0.0, unworn_held=v["span_s"])


def test_every_streams_validity_sidecar_is_listed_by_the_writers_own_rule(tmp_path):
    """A derived page solves a corner from a stream, and the stream states which spans are real in its
    RUNS / SEAMS sidecar (CLAUDE.md §∅ — validity travels OUT OF BAND). So the index hands those over as
    their own per-night field, the shape `arrival` already had, and never inside a node's ingest list.

    The rule is the WRITER's: `_RunSidecar` derives `<base>.txt` -> `<base>RUNS.txt` and `_SeamSidecar`
    derives `<base>SEAMS.txt`, both by rule and deliberately not from a per-stream table. So the globs
    match the SHAPE, and the unknown device below is the regression guard — the same one the arrival list
    needed after an allowlist keyed on device name silently dropped the ring's."""
    root = str(tmp_path)
    d = _night(root)
    names = (
        "Polar_VeritySense_0C301E3F_20260919220000_PPGRUNS.txt",
        "Polar_VeritySense_0C301E3F_20260919220000_PPGSEAMS.txt",
        "Polar_H10_02849638_20260919220000_ECGSEAMS.txt",
        "Muse_S-Athena_TEST0001_20260919220000_RAWRUNS.txt",
        "Muse_S-Athena_TEST0001_20260919220000_RAWSEAMS.txt",
        "Wellue_O2Ring-S_S8AW2100_20260919220000_SPO2RUNS.csv",
        # a device this repo has never seen: the thing a stream table cannot admit
        "Acme_FutureSensor_ABCD1234_20260919220000_FOORUNS.txt",
    )
    for name in names:
        _w(os.path.join(d, name), "at_rel_ms;n\n")
    e = ni.night_entry(os.path.join(root, "captures"), d)
    assert e["sidecars"] == sorted("2026-09-19/" + n for n in names), e["sidecars"]
    assert any("Muse_" in f for f in e["sidecars"]), "the headband's companions are the ones #9594 needs"
    assert not any(
        f.endswith(("RUNS.txt", "SEAMS.txt", "RUNS.csv")) for c in ni.NODES if e[c] for f in e[c]["files"]
    ), "a validity sidecar leaked into an ingest list"
    bare = str(tmp_path / "b")
    e2 = ni.night_entry(os.path.join(bare, "captures"), _night(bare))
    assert e2["sidecars"] == [], "a night with no sidecar lists none — an empty list, never a missing key"


def test_a_validity_sidecar_alone_opens_no_recording(tmp_path):
    """🔴 ONLY A FILE AN ANALYZER READS OPENS A SESSION (`nights_index._OPENS`). The ring's hourly clock log
    and an 86-byte arrival stub each opened a recording with no node file in it
    (residue 2026-10-31-a-sidecar-stamp-opens-a-recording). A sidecar is now handed to more pages, so this
    pins that it still opens nothing: `_OPENS` is built from `NODES` alone, and these globs are not in it."""
    root = str(tmp_path)
    d = os.path.join(root, "captures", "2026-09-20")
    os.makedirs(d, exist_ok=True)
    _w(os.path.join(d, "Polar_VeritySense_0C301E3F_20260920213000_PPGRUNS.txt"), "at_rel_ms;n\n")
    _w(os.path.join(d, "Muse_S-Athena_TEST0001_20260920213000_RAWSEAMS.txt"), "at_rel_ms;n\n")
    e = ni.night_entry(os.path.join(root, "captures"), d)
    assert e["sidecars"] == [
        "2026-09-20/Muse_S-Athena_TEST0001_20260920213000_RAWSEAMS.txt",
        "2026-09-20/Polar_VeritySense_0C301E3F_20260920213000_PPGRUNS.txt",
    ], e["sidecars"]
    assert all(e[c] is None for c in ni.NODES), "no node reads a sidecar, so every node cell is absent"
    assert e["3 corner hat"] is False and e["PAT"] is False, "no derived tool is eligible on sidecars alone"
    # ⚠️ MEASURED, NOT ASSUMED, AND IT IS AN EQUIVALENCE ON PURPOSE. `recordings_of` partitions every
    # non-node list by session stamp, so a stamped file in one of them DOES open a band here — `arrival`
    # has done so since it was wired, and this new field behaves identically. Measured 2026-11-28 on a
    # folder holding one file: arrival-only reads 1 recording, sidecar-only reads 1 recording.
    # Pinning `recordings == []` would therefore pin a property the established field does not have, and
    # pinning `== 1` would read as approval of it. The equivalence is the honest statement: whatever
    # `recordings_of` does with a non-node list, it does the same for both. The walk is what keeps this
    # off a real box — `_opens_session` refuses a 0-byte and a non-node name, so a folder of sidecars is
    # never handed to `night_entry`. Reported separately rather than widened into this unit.
    arr = os.path.join(root, "captures", "2026-09-21")
    os.makedirs(arr, exist_ok=True)
    _w(os.path.join(arr, "Polar_VeritySense_0C301E3F_20260921213000_PMDARRIVAL.csv"), "Phone timestamp;x\n")
    ea = ni.night_entry(os.path.join(root, "captures"), arr)
    assert len(e["recordings"]) == len(ea["recordings"]), (e["recordings"], ea["recordings"])


def test_the_recordings_split_carries_the_sidecars_of_its_own_band(tmp_path):
    """The partition takes every NON-NODE list too, and the comment above `DERIVED` records why: wiring only
    the node cells left the adopted row's `arrival` empty, and a test caught it. `sidecars` travels the same
    way, so a page opened on one recording gets that recording's companions and not the next night's."""
    root = str(tmp_path)
    d = _night(root)
    _w(os.path.join(d, "Polar_VeritySense_0C301E3F_20260919220000_PPGRUNS.txt"), "at_rel_ms;n\n")
    _w(os.path.join(d, "Muse_S-Athena_TEST0001_20260919220000_RAWRUNS.txt"), "at_rel_ms;n\n")
    e = ni.night_entry(os.path.join(root, "captures"), d)
    recs = e["recordings"]
    assert len(recs) == 1, recs
    assert recs[0]["sidecars"] == [
        "2026-09-19/Muse_S-Athena_TEST0001_20260919220000_RAWRUNS.txt",
        "2026-09-19/Polar_VeritySense_0C301E3F_20260919220000_PPGRUNS.txt",
    ], recs[0]["sidecars"]
    assert "sidecars" in recs[0] and isinstance(recs[0]["sidecars"], list)


def test_the_SIDECAR_LIST_takes_THIS_recordings_FOLDERS_and_its_BAND(tmp_path):
    """CI named `scope` on the `sidecars` line as a survivor, and it was: every fixture until now held
    its sidecars in the night folder alone and inside the band, so dropping the argument changed
    nothing in either direction.

    The separating night is the one the arrival list already uses. A recording crosses midnight, so
    D+1's folder is in scope, and a 14:00 session sits in that same folder with the band excluding it.
    Without the scope D+1's sidecar is lost; the band keeps the daytime one out of the row."""
    c = os.path.join(str(tmp_path), "captures")
    for day, stamp, end in (
        ("2026-10-09", "20261009210000", "20261009233000"),
        ("2026-10-10", "20261010003000", "20261010013000"),
        ("2026-10-10", "20261010143000", "20261010150000"),
    ):
        _put(c, day, f"Polar_H10_0284_{stamp}_PMDARRIVAL.csv", "t\n1\n", end)
        _put(c, day, f"Polar_H10_0284_{stamp}_ECGRUNS.txt", "start_s,end_s\n0,1\n", end)
    d9 = os.path.join(c, "2026-10-09")
    names = [os.path.basename(f) for f in ni.night_entry(c, d9).get("sidecars") or []]
    assert "Polar_H10_0284_20261009210000_ECGRUNS.txt" in names, names
    assert "Polar_H10_0284_20261010003000_ECGRUNS.txt" in names, (
        "the recording crosses midnight, so D+1's sidecar states the validity of this row's own "
        "stream — the sidecar line takes the recording's folder set, not this folder: " + str(names)
    )
    assert "Polar_H10_0284_20261010143000_ECGRUNS.txt" not in names, (
        "a 14:00 session is NOT in the 18:00→10:00 band, so admitting its folder must not admit its "
        "sidecar: " + str(names)
    )


def test_the_STAMP_FILTER_keeps_the_SIDECAR_of_a_session_that_opened_NO_RECORDING_out(tmp_path):
    """CI named `stamps` on the `sidecars` line as a survivor beside `scope`, and the separating input
    is the one the arrival list uses: a connect that left its stub and no stream.

    Here the 08:30 connect wrote an arrival stub and a validity sidecar, and it opened no recording.
    The band admits it and the stamps do not. Without the filter its sidecar is listed beside the
    22:00 recording's own, and the page would then read the validity of a stream this row has not."""
    import time as _t

    root = str(tmp_path)
    c = os.path.join(root, "captures")
    os.makedirs(os.path.join(c, "2026-10-09"), exist_ok=True)
    ep = lambda s: _t.mktime(_t.strptime(s, "%Y%m%d%H%M%S"))  # noqa: E731
    for stamp, end, sufs in (
        ("20261009220000", "20261010030000", ("ECG", "PMDARRIVAL", "ECGRUNS")),
        ("20261010083000", "20261010093000", ("PMDARRIVAL", "ECGRUNS")),
    ):
        for suf in sufs:
            ext = "csv" if suf == "PMDARRIVAL" else "txt"
            p = os.path.join(c, "2026-10-09", f"Polar_H10_0284_{stamp}_{suf}.{ext}")
            body = "Phone timestamp;device;meas\n" if suf == "PMDARRIVAL" else ISO_ROWS
            _w(p, "start_s,end_s\n0,1\n" if suf == "ECGRUNS" else body)
            os.utime(p, (ep(end), ep(end)))
    rows = ni.index_nights(root, budget_s=None)
    assert len(rows) == 1, [r.get("recording_start") for r in rows]
    assert rows[0]["sidecars"] == ["2026-10-09/Polar_H10_0284_20261009220000_ECGRUNS.txt"], rows[0]["sidecars"]


def test_a_whole_night_folder_publishes_the_rings_three_companions_and_ingests_none_of_them(tmp_path):
    """Tern batch 13 N-1 and N-2. The folder is the real shape: every stream, the validity sidecars, and the
    ring's `_OXYFRAME.txt`, `_RTCLOG.csv` and `<session>.meta.json`. The three reach `sidecars` (they were in
    no field) and stay out of every node's ingest list, because OxyDex reads an OXYFRAME file as a recording
    of its own and would load the night twice beside the SPO2.csv."""
    root = str(tmp_path)
    d = _night(root)
    stamp = "20260919220000"
    ring = f"Wellue_O2Ring-S_S8AW2100_{stamp}"
    companions = (f"{ring}_OXYFRAME.txt", f"{ring}_RTCLOG.csv", f"{ring}.meta.json")
    others = ("Polar_H10_02849638_20260919220000_ECG.txt.meta.json", "recording.meta.json")  # not the ring's
    for name in companions + others:
        _w(os.path.join(d, name), "a;b\n")
    e = ni.night_entry(os.path.join(root, "captures"), d)
    want = sorted("2026-09-19/" + n for n in companions)
    assert e["sidecars"] == want, e["sidecars"]
    ingest = [f for c in ni.NODES if e[c] for f in e[c]["files"]]
    assert not any(f.endswith(("_OXYFRAME.txt", "_RTCLOG.csv", ".meta.json")) for f in ingest), ingest
    assert e["OxyDex"]["files"] == [f"2026-09-19/{ring}_SPO2.csv"], "one ring recording, not two"
    # the ring's PPG companion keeps its own cell; the new globs claim nothing outside the three classes
    assert not any(f.endswith("_PPG.txt") for f in e["sidecars"])


def test_every_companion_table_carries_one_glob_per_tree_of_the_edf_alternatives():
    """`night_entry` reads `COMPANIONS[node][tree]`, where `tree` indexes the node's EDF alternatives. A third tree
    added to `CPAP_EDF` alone would turn the next night on the box into an IndexError (Heron, #6539)."""
    assert len(ni.CPAP_CLOCK) == len(ni.CPAP_EDF) == len(ni.CPAP_BRP)
    for node in ni.COMPANIONS:
        alts = [p for p in ni.NODES[node][0] if isinstance(p, tuple)]
        assert alts and len(ni.COMPANIONS[node]) == len(alts[0]), node


def test_the_host_clock_logs_of_a_night_include_the_one_that_was_already_running(tmp_path):
    """`Tepna_<stamp>_CLOCK.csv` carries the daemon's start. The night of the 19th begins at 18:00, and the
    log that started at 15:30 runs into it. The two earlier ones ended before it, and the log of the evening
    of the 20th belongs to the next night."""
    root = str(tmp_path / "captures")
    names = {
        "2026-09-19": ("000005", "110000", "153000", "203000"),
        "2026-09-20": ("000007", "061500", "190000"),
    }
    for day, stamps in names.items():
        for hms in stamps:
            _w(os.path.join(root, day, f"Tepna_{day.replace('-', '')}{hms}_CLOCK.csv"), "Phone timestamp;trust\n")
    _w(os.path.join(root, "2026-09-19", "Tepna_CLOCK.csv"), "no stamp, so no time to place it\n")
    _w(
        os.path.join(root, "2026-09-19", "Polar_H10_SN01_20260919220000_PMDARRIVAL.csv"),
        "Phone timestamp\n2026-09-19T22:00:00.000;1\n",
    )
    e = ni.night_entry(root, os.path.join(root, "2026-09-19"))
    assert e["host_clock"] == [
        "2026-09-19/Tepna_20260919153000_CLOCK.csv",
        "2026-09-19/Tepna_20260919203000_CLOCK.csv",
        "2026-09-20/Tepna_20260920000007_CLOCK.csv",
        "2026-09-20/Tepna_20260920061500_CLOCK.csv",
    ]
    assert e["Clocks"] is True


def test_a_host_clock_log_at_the_edge_of_the_band_is_this_nights_once(tmp_path):
    """A log that starts at the band's first second is the one that covers it, and the last one before the band
    still comes with it, because it can end at any time. One at the band's last second is the next night's."""
    d = str(tmp_path / "n")
    names = [f"Tepna_202609{x}_CLOCK.csv" for x in ("19170000", "19180000", "20180000")]
    for nm in names:
        _w(os.path.join(d, nm), "Phone timestamp;trust\n")
    at = [ni.session_epoch(nm) for nm in names]
    scope = {"ok": True, "dirs": [d], "band": (at[1], at[2])}
    assert [os.path.basename(p) for p in ni._host_clock_files(d, scope)] == names[:2]


def test_a_folder_that_names_no_band_gives_every_host_clock_log(tmp_path):
    d = str(tmp_path / "spare")
    for nm in ("Tepna_20260920010000_CLOCK.csv", "Tepna_20260919010000_CLOCK.csv"):
        _w(os.path.join(d, nm), "Phone timestamp;trust\n")
    assert [os.path.basename(p) for p in ni._host_clock_files(d, None)] == [
        "Tepna_20260919010000_CLOCK.csv",
        "Tepna_20260920010000_CLOCK.csv",
    ]


def test_the_event_response_column_needs_the_beats_and_both_files_of_the_card(tmp_path):
    """The page places each scored event on the heartbeats, so it needs the event file AND the clock file beside
    it. Three nights that lack one input each read False, and a click that cannot answer gets no link."""
    root = str(tmp_path / "captures")
    day = os.path.join(root, "2026-09-19")
    card = os.path.join(root, "cpap", "DATALOG", "20260919")
    beats = os.path.join(day, "Polar_H10_SN01_20260919220000_RR.txt")
    _w(os.path.join(day, "Polar_H10_SN01_20260919220000_ECG.txt"), "Phone timestamp;v\n2026-09-19T22:00:00.000;1\n")
    _w(os.path.join(card, "20260919_220000_EVE.edf"), "x")
    _w(os.path.join(card, "Tepna_CPAPCLOCK.json"), "{}")
    assert ni.night_entry(root, day)["Event response"] is False  # no heartbeats
    _w(beats, "Phone timestamp;RR-interval [ms]\n2026-09-19T22:00:00.000;1\n")
    row = ni.night_entry(root, day)
    assert row["Event response"] is True, row["CPAPDex"]
    os.remove(os.path.join(card, "Tepna_CPAPCLOCK.json"))
    assert ni.night_entry(root, day)["Event response"] is False  # no clock
    _w(os.path.join(card, "Tepna_CPAPCLOCK.json"), "{}")
    os.rename(os.path.join(card, "20260919_220000_EVE.edf"), os.path.join(card, "20260919_220000_PLD.edf"))
    assert ni.night_entry(root, day)["Event response"] is False  # no scored events


def test_the_mask_leak_column_needs_the_ring_and_both_files_of_the_card(tmp_path):
    """The page places each stretch of high leak on the SpO2 of the ring, so it needs the leak file AND the clock
    file beside it. Three nights that lack one input each read False."""
    root = str(tmp_path / "captures")
    day = os.path.join(root, "2026-09-19")
    card = os.path.join(root, "cpap", "DATALOG", "20260919")
    _w(os.path.join(day, "Polar_H10_SN01_20260919220000_ECG.txt"), "Phone timestamp;v\n2026-09-19T22:00:00.000;1\n")
    _w(os.path.join(card, "20260919_220000_PLD.edf"), "x")
    _w(os.path.join(card, "Tepna_CPAPCLOCK.json"), "{}")
    assert ni.night_entry(root, day)["Mask leak"] is False  # no ring
    _w(
        os.path.join(day, "Wellue_O2Ring-S_SN02_20260919220000_SPO2.csv"),
        "Time,Oxygen Level,Pulse Rate,Motion\n22:00:00 19/09/2026,95,60,0\n",
    )
    row = ni.night_entry(root, day)
    assert row["Mask leak"] is True, row["CPAPDex"]
    assert row["Event response"] is False  # the two columns do not answer for each other
    os.remove(os.path.join(card, "Tepna_CPAPCLOCK.json"))
    assert ni.night_entry(root, day)["Mask leak"] is False  # no clock
    _w(os.path.join(card, "Tepna_CPAPCLOCK.json"), "{}")
    os.rename(os.path.join(card, "20260919_220000_PLD.edf"), os.path.join(card, "20260919_220000_EVE.edf"))
    assert ni.night_entry(root, day)["Mask leak"] is False  # no leak file


def _breathing_night(tmp_path, *signals):
    """One night with both files of the card and the named signal files."""
    root = str(tmp_path / "captures")
    day = os.path.join(root, "2026-09-19")
    card = os.path.join(root, "cpap", "DATALOG", "20260919")
    for name in signals:
        _w(os.path.join(day, name), "Phone timestamp;v\n2026-09-19T22:00:00.000;1\n")
    _w(os.path.join(card, "20260919_220000_BRP.edf"), "x")
    _w(os.path.join(card, "Tepna_CPAPCLOCK.json"), "{}")
    return root, day, card


@pytest.mark.parametrize(
    "signal",
    [
        "Polar_H10_SN01_20260919220000_ACC.txt",
        "Polar_H10_SN01_20260919220000_ECG.txt",
        "Polar_VeritySense_SN03_20260919220000_PPG.txt",
    ],
)
def test_the_breathing_rate_column_needs_one_body_signal_and_both_files_of_the_card(tmp_path, signal):
    """The page has one leg for each of the three signals, and each leg answers alone. So one signal is enough, and
    the flow file AND the clock file beside it stay required."""
    root, day, card = _breathing_night(tmp_path, signal)
    row = ni.night_entry(root, day)
    assert row["Breathing rate"] is True, row["CPAPDex"]
    assert row["Mask leak"] is False  # the two columns do not answer for each other
    os.remove(os.path.join(card, "Tepna_CPAPCLOCK.json"))
    assert ni.night_entry(root, day)["Breathing rate"] is False  # no clock
    _w(os.path.join(card, "Tepna_CPAPCLOCK.json"), "{}")
    os.rename(os.path.join(card, "20260919_220000_BRP.edf"), os.path.join(card, "20260919_220000_PLD.edf"))
    assert ni.night_entry(root, day)["Breathing rate"] is False  # no flow file


def test_the_breathing_rate_column_does_not_count_a_signal_that_the_page_cannot_read(tmp_path):
    """The movement of the wrist sensor and the pulse of the ring have no leg on the page."""
    root, day, _card = _breathing_night(
        tmp_path, "Polar_VeritySense_SN03_20260919220000_ACC.txt", "Wellue_O2Ring-S_SN02_20260919220000_PPG.txt"
    )
    assert ni.night_entry(root, day)["Breathing rate"] is False


def _breathing_rows(tmp_path):
    """The rows of one night that starts with the ring, with both files of the card."""
    card = os.path.join(str(tmp_path), "captures", "cpap", "DATALOG", "20261009")
    _w(os.path.join(card, "20261009_220000_BRP.edf"), "x")
    _w(os.path.join(card, "Tepna_CPAPCLOCK.json"), "{}")
    rows = ni.index_nights(str(tmp_path), budget_s=None)
    assert len(rows) == 1, [r.get("recording_start") for r in rows]
    return rows[0]


def test_the_breathing_rate_column_sees_a_signal_in_the_NEXT_folder(tmp_path):
    """The strap starts after midnight, so its file is in the folder of the morning. Without the scope of the
    recording the column reads no signal."""
    c = os.path.join(str(tmp_path), "captures")
    _put(c, "2026-10-09", "Wellue_O2Ring-S_SN02_20261009210000_SPO2.csv", ISO_ROWS, "20261010030000")
    _put(c, "2026-10-10", "Polar_H10_02849638_20261010011500_ACC.txt", ISO_ROWS, "20261010060000")
    assert _breathing_rows(tmp_path)["Breathing rate"] is True


def test_the_breathing_rate_column_does_NOT_count_an_EMPTY_signal_of_the_same_night(tmp_path):
    """The Verity connected and stored no row. The stamps of the recording leave its empty file out."""
    c = os.path.join(str(tmp_path), "captures")
    _put(c, "2026-10-09", "Wellue_O2Ring-S_SN02_20261009210000_SPO2.csv", ISO_ROWS, "20261009233000")
    _w(os.path.join(c, "2026-10-09", "Polar_VeritySense_A1B2_20261009220000_PPG.txt"), "")
    assert _breathing_rows(tmp_path)["Breathing rate"] is False


# ── two requests, two threads (Dipper U21-2) ────────────────────────────────────────────────────────────


def test_a_save_survives_an_entry_that_another_thread_adds_while_it_writes(tmp_path, monkeypatch):
    """`index_nights` runs in a worker thread for each request, and the encoder walks the entries in Python.
    The made-up encoder adds one entry in the middle of the walk, so the test needs no thread and no luck."""
    captures = str(tmp_path / "captures")
    ni._cache_load(captures)  # the entries of another box root leave the memory here
    ni._cache.update({f"f{i}": {"key": "k", "stats": None} for i in range(3)})
    real = ni.json.dump

    def dump(obj, fh):
        for i, _ in enumerate(obj):
            if i == 1:
                ni._cache["added"] = {"key": "k", "stats": None}
        real(obj, fh)

    monkeypatch.setattr(ni.json, "dump", dump)
    ni._cache_save(captures)
    assert set(json.loads(open(ni._cache_path(captures)).read())) == {"f0", "f1", "f2"}
    monkeypatch.undo()
    ni._cache_save(captures)
    assert "added" in json.loads(open(ni._cache_path(captures)).read()), "the next save carries the late entry"
    ni._cache.clear()


def test_a_load_and_a_save_hold_the_same_lock_for_their_whole_length(tmp_path, monkeypatch):
    """Two saves use one temporary file, so the second must not open it before the first has renamed it."""
    held = []
    real_open, real_replace = open, ni.os.replace

    def spy_open(*a, **kw):
        held.append(("open", ni._cache_lock.locked()))
        return real_open(*a, **kw)

    def spy_replace(*a):
        held.append(("replace", ni._cache_lock.locked()))
        return real_replace(*a)

    monkeypatch.setattr(ni, "open", spy_open, raising=False)
    monkeypatch.setattr(ni.os, "replace", spy_replace)
    monkeypatch.setattr(ni, "_cache_loaded_from", None)
    captures = str(tmp_path / "captures")
    ni._cache_save(captures)
    ni._cache_load(captures)
    assert held == [("open", True), ("replace", True)], "a file that this process wrote is not read again"
    path = ni._cache_path(captures)
    with real_open(path, "w", encoding="utf-8") as fh:
        fh.write('{"other": {"key": "k", "stats": null}}')
    ni._cache_load(captures)
    assert held == [("open", True), ("replace", True), ("open", True)]
    assert "other" in ni._cache
    assert not ni._cache_lock.locked(), "each one gives the lock back"
    ni._cache_load(captures)  # read already: no second read, and the lock is free again
    assert len(held) == 3 and not ni._cache_lock.locked()


def test_two_processes_keep_the_entries_of_each_other(tmp_path, monkeypatch):
    """The filler and the web server write one cache file. The memory of each process is one state here, and
    a save must add to what the other one wrote. Before this, the last save won and dropped the rest."""
    captures = str(tmp_path / "captures")
    path = ni._cache_path(captures)
    monkeypatch.setattr(ni, "_cache_loaded_from", None)
    ni._cache_load(captures)
    ni._cache["mine"] = {"key": "k", "stats": None}
    ni._cache_save(captures)
    with open(path, "w", encoding="utf-8") as fh:
        json.dump({"theirs": {"key": "k", "stats": None}}, fh)
    ni._cache["later"] = {"key": "k", "stats": None}
    ni._cache_save(captures)
    assert set(json.load(open(path))) == {"mine", "theirs", "later"}
    assert os.listdir(tmp_path / "run") == [ni._CACHE_NAME], "no temporary file stays"


def test_the_temporary_file_is_named_for_its_process(tmp_path, monkeypatch):
    """Two processes that save at one time must not write into one temporary file."""
    seen = []
    real = ni.os.replace
    monkeypatch.setattr(ni.os, "replace", lambda a, b: (seen.append(os.path.basename(a)), real(a, b)))
    for pid in (11, 12):
        monkeypatch.setattr(ni.os, "getpid", lambda pid=pid: pid)
        ni._cache_save(str(tmp_path / "captures"))
    assert seen == [f"{ni._CACHE_NAME}.11.tmp", f"{ni._CACHE_NAME}.12.tmp"]


def test_the_cache_is_read_as_utf_8_and_a_list_in_it_is_an_empty_cache(tmp_path, monkeypatch):
    captures = tmp_path / "captures"
    captures.mkdir()
    (tmp_path / "run").mkdir()
    (tmp_path / "run" / ni._CACHE_NAME).write_text("[1, 2]")
    seen = []

    def spy(path, **kw):
        seen.append(kw)
        return open(path, **kw)

    monkeypatch.setattr(ni, "open", spy, raising=False)
    monkeypatch.setattr(ni, "_cache", {"old": 1})
    monkeypatch.setattr(ni, "_cache_loaded_from", None)
    ni._cache_load(str(captures))
    assert ni._cache == {} and seen == [{"encoding": "utf-8"}]


# ── READ 26, UNIT X (board #23704): a tick means the tool can run, and a cell says what it measured ──
def _hour_rows(hours=1):
    """A header and one stamped row each minute for `hours`, on the date of the fixture night. Two rows alone
    would be one hole: the hours are the recorded time (Tern #30325)."""
    rows = (f"2026-09-19T{20 + m // 60}:{m % 60:02d}:00.000;1\n" for m in range(hours * 60 + 1))
    return "Phone timestamp;v\n" + "".join(rows)


def test_an_iso_stamp_out_of_range_is_no_stamp_and_the_row_before_it_ends_the_file(tmp_path):
    """X4. `_ISO` matches digits and not a calendar. The ring layout returned None for such a stamp and the ISO
    layout raised, so one bad last row stopped the full list of nights."""
    assert ni.parse_stamp("2026-09-19T22:61:00.000;1") is None
    assert ni.parse_stamp("2026-13-19T22:00:00.000;1") is None
    p = str(tmp_path / "bad_tail.txt")
    _w(p, "x;v\n2026-09-19T22:00:00.000;1\n2026-09-19T23:00:00.000;1\n2026-09-19T23:61:00.000;1\n")
    assert ni._tail_stamp(p) == _dt.datetime(2026, 9, 19, 23, 0, 0)
    assert _span_s(p) == 3600.0


def test_a_file_of_0_bytes_is_in_no_cell_and_a_file_of_1_byte_is(tmp_path):
    """X1. A Verity on its charger leaves an empty file at each connect. The cell offered it as a file to load."""
    root = str(tmp_path)
    d = _night(root, h10=False, verity=False, ring=False, cpap=False)
    ecg = os.path.join(d, "Polar_H10_02849638_20260919220000_ECG.txt")
    _w(ecg, "")
    e = ni.night_entry(os.path.join(root, "captures"), d)
    assert e["ECGDex"] is None and e["Integrator"] is None
    _w(ecg, "x")
    e = ni.night_entry(os.path.join(root, "captures"), d)
    assert e["ECGDex"]["bytes"] == 1 and e["ECGDex"]["files"] == ["2026-09-19/" + os.path.basename(ecg)]


def test_an_empty_primary_file_is_not_counted_beside_the_one_that_is_measured(tmp_path):
    """X1. `primaries` says how many primary files the night holds beside the measured one. An empty file is not one."""
    root = str(tmp_path)
    d = _night(root)
    _w(os.path.join(d, "Polar_H10_02849638_20260919230000_ECG.txt"), "")
    e = ni.night_entry(os.path.join(root, "captures"), d)
    assert e["ECGDex"]["primaries"] == 1
    _w(os.path.join(d, "Polar_H10_02849638_20260919230000_ECG.txt"), "x")
    assert ni.night_entry(os.path.join(root, "captures"), d)["ECGDex"]["primaries"] == 1, "a header alone"
    _w(os.path.join(d, "Polar_H10_02849638_20260919230000_ECG.txt"), "x\n2026-09-19T23:00:00.000;1\n")
    assert ni.night_entry(os.path.join(root, "captures"), d)["ECGDex"]["primaries"] == 2


@pytest.mark.parametrize("empty", ["", "Phone timestamp;sensor timestamp [ns];v\n"])
def test_a_required_file_with_no_stamped_row_makes_no_derived_tool_ready(tmp_path, empty):
    """X1. The comment at `DERIVED` says that a tick must mean the tool can run. A file of 0 bytes and a file
    with its header only have the correct name and no row, so `PAT` and `3 corner hat` stay False. One
    stamped row in the same file makes both ready."""
    root = str(tmp_path)
    d = _night(root, verity=False)
    ppg = os.path.join(d, "Polar_VeritySense_0C301E3F_20260919220000_PPG.txt")
    _w(ppg, empty)
    e = ni.night_entry(os.path.join(root, "captures"), d)
    assert (e["PAT"], e["3 corner hat"], e["PAT fused"]) == (False, False, False)
    _w(ppg, empty + "2026-09-19T22:00:00.000;1;1\n")
    e = ni.night_entry(os.path.join(root, "captures"), d)
    assert (e["PAT"], e["3 corner hat"], e["PAT fused"]) == (True, True, True)


def test_a_packet_log_with_its_header_only_makes_the_clock_page_not_ready(tmp_path):
    """X1. The clock page compares the two stamps of each packet. A log with no packet row gives it nothing."""
    root = str(tmp_path)
    d = _night(root)
    log = os.path.join(d, "Polar_H10_02849638_20260919220000_PMDARRIVAL.csv")
    _w(log, "Phone timestamp;device;meas;first_sensor_ns;last_sensor_ns;n_samples\n")
    e = ni.night_entry(os.path.join(root, "captures"), d)
    assert e["Clocks"] is False
    assert e["arrival"] == ["2026-09-19/" + os.path.basename(log)], "the list still names the file"
    _w(log, "Phone timestamp;device;meas\n2026-09-19T22:00:00.000;H10;ECG\n")
    assert ni.night_entry(os.path.join(root, "captures"), d)["Clocks"] is True


def test_a_body_signal_with_its_header_only_is_no_leg_of_the_breathing_page(tmp_path):
    """X1, for the tools that need ONE of several signals: the one signal must hold a row."""
    root, day, _card = _breathing_night(tmp_path)
    sig = os.path.join(day, "Polar_H10_SN01_20260919220000_ACC.txt")
    _w(sig, "Phone timestamp;v\n")
    assert ni.night_entry(root, day)["Breathing rate"] is False
    _w(sig, "Phone timestamp;v\n2026-09-19T22:00:00.000;1\n")
    assert ni.night_entry(root, day)["Breathing rate"] is True


def _cpap_sessions(root, *records):
    """One `_BRP.edf` of 30 s records for each number in `records`, in the card tree of the fixture night."""
    card = os.path.join(root, "captures", "cpap", "DATALOG", "20260919")
    for i, n in enumerate(records):
        _edf(os.path.join(card, f"20260919_2{i}0000_BRP.edf"), records=n)
    return card


def test_the_cpap_hours_are_the_sum_of_the_mask_sessions_and_primaries_is_their_number(tmp_path):
    """X2. The card writes one BRP file for each mask session. The cell read the largest, so sessions of 2.2 h
    and 1.1 h read 2.2 h, and `primaries` was null. The sum is rounded: 2.2 + 1.1 is not 3.3 in binary."""
    root = str(tmp_path)
    d = _night(root, cpap=False)
    card = _cpap_sessions(root, 264, 132)
    cell = ni.night_entry(os.path.join(root, "captures"), d)["CPAPDex"]
    assert (cell["hours"], cell["primaries"]) == (3.3, 2)
    assert (cell["fragments"], cell["coverage"], cell["pending"]) == (None, None, False)
    # a session file whose header gives no figure is not in the sum and not in the number
    _w(os.path.join(card, "20260919_230000_BRP.edf"), "x" * 300)
    cell = ni.night_entry(os.path.join(root, "captures"), d)["CPAPDex"]
    assert (cell["hours"], cell["primaries"]) == (3.3, 2)


def test_cpap_session_files_that_give_no_figure_leave_the_hours_and_the_number_absent(tmp_path):
    """X2, the absent side: no header gave hours, so the cell holds null for both and never a 0."""
    root = str(tmp_path)
    d = _night(root, cpap=False)
    _w(os.path.join(root, "captures", "cpap", "DATALOG", "20260919", "20260919_220000_BRP.edf"), "x" * 300)
    cell = ni.night_entry(os.path.join(root, "captures"), d)["CPAPDex"]
    assert cell["bytes"] == 300 and cell["hours"] is None and cell["primaries"] is None


def test_one_cpap_session_keeps_its_own_hours_and_says_one_file(tmp_path):
    root = str(tmp_path)
    d = _night(root, cpap=False)
    _cpap_sessions(root, 120)
    cell = ni.night_entry(os.path.join(root, "captures"), d)["CPAPDex"]
    assert (cell["hours"], cell["primaries"]) == (1.0, 1)


def test_a_night_with_no_verity_reads_its_hours_from_the_next_stream_of_each_analyzer(tmp_path):
    """X3. The primary of PulseDex, MotionDex and PPGDex was one Verity glob. A night of chest strap and ring
    had bytes and no hours in the three cells, and HRVDex read hours from the same `_RR.txt`."""
    root = str(tmp_path)
    d = _night(root, verity=False, cpap=False)
    for name, hours in (
        ("Polar_H10_02849638_20260919220000_RR.txt", 1),
        ("Polar_H10_02849638_20260919220000_ACC.txt", 2),
    ):
        _w(os.path.join(d, name), _hour_rows(hours))
    _w(os.path.join(d, "Wellue_O2Ring-S_S8AW2100_20260919220000_PPG.txt"), _hour_rows(3))
    e = ni.night_entry(os.path.join(root, "captures"), d)
    assert (e["PulseDex"]["hours"], e["MotionDex"]["hours"], e["PPGDex"]["hours"]) == (1.0, 2.0, 3.0)
    assert e["HRVDex"]["hours"] == 1.0
    assert (e["PulseDex"]["primaries"], e["PulseDex"]["fragments"]) == (1, 1)
    # the ring's raw motion is the last stream of MotionDex
    os.remove(os.path.join(d, "Polar_H10_02849638_20260919220000_ACC.txt"))
    _w(os.path.join(d, "Wellue_O2Ring-S_S8AW2100_20260919220000_ACCRAW.txt"), _hour_rows(1))
    assert ni.night_entry(os.path.join(root, "captures"), d)["MotionDex"]["hours"] == 1.0


def test_the_first_stream_that_gives_hours_is_the_primary_and_a_header_only_one_is_passed(tmp_path):
    """X3. The Verity stays the first choice when it measures. Its `_PPI.txt` is often a header only, and then the
    chest strap gives the hours. When no stream gives a span, the cell holds its bytes and no hours."""
    root = str(tmp_path)
    d = _night(root, cpap=False)
    ppi = os.path.join(d, "Polar_VeritySense_0C301E3F_20260919220000_PPI.txt")
    rr = os.path.join(d, "Polar_H10_02849638_20260919220000_RR.txt")
    _w(ppi, _hour_rows(2))
    _w(rr, _hour_rows(1))
    captures = os.path.join(root, "captures")
    assert ni.night_entry(captures, d)["PulseDex"]["hours"] == 2.0
    _w(ppi, "Phone timestamp;PP-interval [ms]\n")
    assert ni.night_entry(captures, d)["PulseDex"]["hours"] == 1.0
    _w(rr, "Phone timestamp;RR-interval [ms]\n")
    cell = ni.night_entry(captures, d)["PulseDex"]
    assert cell["bytes"] > 0 and cell["hours"] is None and cell["primaries"] is None


def test_a_list_of_primary_streams_names_only_streams_of_the_same_node_and_no_tree(tmp_path):
    """A tuple primary means "the same tree" on a node with a tree (CPAP) and "the next stream" on each other
    node. So a node with a list of streams has no tree pattern, and each stream is one of its own patterns."""
    lists = {n: (pats, prim) for n, (pats, prim) in ni.NODES.items() if isinstance(prim, tuple) and n != "CPAPDex"}
    assert sorted(lists) == ["MotionDex", "PPGDex", "PulseDex"]
    for node, (pats, prim) in lists.items():
        assert all(isinstance(p, str) for p in pats), node
        assert set(prim) <= set(pats), node
        assert prim[0].startswith("Polar_VeritySense_"), node


# ── CI mutation survivors of PR #8813: the chain filter of `_stamped`, and a cell with no primary file ──
STAMPED_ROW = "Phone timestamp;v\n2026-09-19T22:00:00.000;1\n"
H10_LATE = "Polar_H10_SN01_20260919220000_ECG.txt"
SENSE_EARLY = "Polar_VeritySense_SN03_20260919200000_PPG.txt"


def test_stamped_reads_only_the_files_of_the_recording(tmp_path):
    """`_stamped(..., stamps)` → `None`, named by CI. A file of another recording in the same folder has a
    stamped row, so only the chain filter keeps it out."""
    day = str(tmp_path / "captures" / "2026-09-19")
    _w(os.path.join(day, H10_LATE), STAMPED_ROW)
    mine = ni.session_epoch(H10_LATE)
    assert ni._stamped(day, "Polar_H10_*_ECG.txt", None, frozenset({mine})) is True
    assert ni._stamped(day, "Polar_H10_*_ECG.txt", None, frozenset({mine + 3600.0})) is False
    assert ni._stamped(day, "Polar_H10_*_ECG.txt", None, None) is True


def test_a_required_input_of_another_recording_gives_no_derived_tool(tmp_path):
    """The `required` leg of the DERIVED loop passes the chain on, named by CI. The chest strap recorded the
    night and the wrist sensor recorded an earlier session, in one folder. The night has no PAT."""
    root = str(tmp_path / "captures")
    day = os.path.join(root, "2026-09-19")
    _w(os.path.join(day, H10_LATE), STAMPED_ROW)
    _w(os.path.join(day, SENSE_EARLY), STAMPED_ROW)
    night = frozenset({ni.session_epoch(H10_LATE)})
    assert ni.night_entry(root, day, None, night)["PAT"] is False
    both = night | {ni.session_epoch(SENSE_EARLY)}
    assert ni.night_entry(root, day, None, both)["PAT"] is True


def test_an_either_input_of_another_recording_gives_no_derived_tool(tmp_path):
    """The `either` leg of the DERIVED loop passes the chain on, named by CI. The card has both files for
    the night, and the one body signal is of an earlier session."""
    earlier = "Polar_H10_SN01_20260919200000_ECG.txt"
    root, day, _card = _breathing_night(tmp_path, earlier)
    night = frozenset({ni.session_epoch(H10_LATE)})
    assert ni.night_entry(root, day, None, night)["Breathing rate"] is False
    both = night | {ni.session_epoch(earlier)}
    assert ni.night_entry(root, day, None, both)["Breathing rate"] is True


def test_a_cell_with_no_file_of_its_primary_has_no_count_of_primaries(tmp_path):
    """`summed: int | None = None` → `""`, named by CI. The cell holds the heart rate file only, and the
    primary of the cell is the ECG file. Nothing was measured, so the count is `None`."""
    root = str(tmp_path / "captures")
    day = os.path.join(root, "2026-09-19")
    _w(os.path.join(day, "Polar_H10_SN01_20260919220000_HR.txt"), STAMPED_ROW)
    cell = ni.night_entry(root, day)["ECGDex"]
    assert cell["bytes"] > 0
    assert cell["hours"] is None
    assert cell["primaries"] is None


# ── NI-1 to NI-5 (board #27547, ruled in #27555) ───────────────────────────────────────────────────────
def _wear(tmp_path, cells, t0="18:00:00", t1="19:30:00"):
    (tmp_path / "WORN.csv").write_text(_WORN_HEAD + "".join(_worn_row(t, w) for t, w in cells))
    return ni.worn_seconds([str(tmp_path)], "TEST0009", _f(t0), _f(t1))


def test_NI1_a_wear_log_that_stopped_does_not_decide_the_rest_of_the_night(tmp_path):
    """The log stopped at 18:10 and the stream ran to 19:30. Its last decision covered all of it."""
    got = _wear(tmp_path, [("18:00:00", 0), ("18:05:00", 0), ("18:10:00", 0)])
    assert got == _parts(0.0, 900.0, 4500.0)


def test_NI1_the_same_decision_bridges_less_than_one_recording_gap(tmp_path):
    """The daemon writes no row while it has no link, so a desk device has long steps between equal rows."""
    got = _wear(tmp_path, [("18:00:00", 0), ("18:59:59", 0)], t1="18:59:59")
    assert got == _parts(0.0, 300.0, 0.0, unworn_held=3299.0)
    got = _wear(tmp_path, [("18:00:00", 0), ("19:00:00", 0)], t1="19:00:00")
    assert got == _parts(0.0, 300.0, 3300.0)


def test_NI1_a_changed_decision_is_held_five_minutes_and_never_past_the_change(tmp_path):
    got = _wear(tmp_path, [("18:00:00", 0), ("18:20:00", 1), ("18:22:00", 0)], t1="18:30:00")
    assert got == _parts(120.0, 600.0, 1080.0)


def test_NI1_the_first_five_minutes_are_a_decision_and_the_rest_is_an_inference(tmp_path):
    """Tern #27584: a state held for more than 300 s is an inference, so it goes in a field of its own."""
    got = _wear(tmp_path, [("18:00:00", 1), ("18:05:00", 1), ("18:11:40", 1)], t1="18:11:40")
    assert got == _parts(600.0, 0.0, 0.0, worn_held=100.0)
    got = _wear(tmp_path, [("18:00:00", ""), ("18:10:00", "")], t1="18:10:00")
    assert got == _parts(0.0, 0.0, 600.0), "an abstention that is held is unknown time, and no inference"


def test_NI1_a_state_that_changed_after_400_s_holds_300_s_and_infers_nothing(tmp_path):
    got = _wear(tmp_path, [("18:00:00", 0), ("18:06:40", 1)], t1="18:06:40")
    assert got == _parts(0.0, 300.0, 100.0)


def test_NI1_the_last_row_holds_300_s_and_infers_nothing(tmp_path):
    got = _wear(tmp_path, [("18:00:00", 1)], t1="18:20:00")
    assert got == _parts(300.0, 0.0, 900.0)


_REFUSED = {**_parts(None, None, None, None, None), "reason": "clock-seam"}


def _two_steps(tmp_path, first, second, t0, t1, serial="TEST0009"):
    """The wear of TEST0009, with a row of `serial` at `first` and then one at `second` in the log."""
    (tmp_path / "WORN.csv").write_text(
        _WORN_HEAD + _worn_row("12:00:00", 0) + _worn_row(first, 0, serial) + _worn_row(second, 0, serial)
    )
    return ni.worn_seconds([str(tmp_path)], "TEST0009", _f(t0), _f(t1))


def test_NI1_no_hold_crosses_a_step_back_of_the_log(tmp_path):
    """The rows are sorted by time, and the sort hides the step: 18:30 then 18:10 read as one held state."""
    assert _two_steps(tmp_path, "18:30:00", "18:10:00", "18:00:00", "18:40:00") == _REFUSED
    got = _two_steps(tmp_path, "18:30:00", "18:10:00", "18:00:00", "18:40:00", serial="0001")
    assert got == _REFUSED, "one host clock stamps each device, so the rows of another device show the step"
    assert _two_steps(tmp_path, "18:01:00", "18:00:00", "18:00:00", "18:40:00")["reason"] is None, "60 s is no step"
    assert _two_steps(tmp_path, "18:01:01", "18:00:00", "18:00:00", "18:40:00") == _REFUSED


def test_NI1_a_step_back_refuses_the_wear_within_one_recording_gap_and_no_farther(tmp_path):
    """The step goes from 18:30 back to 18:10. A state can hold for less than one hour on each side."""
    before = [_two_steps(tmp_path, "18:30:00", "18:10:00", "17:00:00", t1) for t1 in ("17:10:00", "17:10:01")]
    assert [w["reason"] for w in before] == [None, "clock-seam"]
    behind = [_two_steps(tmp_path, "18:30:00", "18:10:00", t0, "19:50:00") for t0 in ("19:30:00", "19:29:59")]
    assert [w["reason"] for w in behind] == [None, "clock-seam"]


def test_NI1_a_step_back_in_one_of_two_folders_is_enough(tmp_path):
    a, b = tmp_path / "a", tmp_path / "b"
    a.mkdir()
    b.mkdir()
    (a / "WORN.csv").write_text(_WORN_HEAD + _worn_row("18:00:00", 0))
    (b / "WORN.csv").write_text(_WORN_HEAD + _worn_row("18:30:00", 0) + _worn_row("18:10:00", 0))
    for dirs in ([str(a), str(b)], [str(b), str(a)]):
        assert ni.worn_seconds(dirs, "TEST0009", _f("18:00:00"), _f("18:40:00")) == _REFUSED


def test_NI1_an_abstention_is_unknown_time_and_ends_the_decision_before_it(tmp_path):
    got = _wear(tmp_path, [("18:00:00", 0), ("18:01:00", ""), ("18:02:00", 0)], t1="18:03:00")
    assert got == _parts(0.0, 120.0, 60.0)


def test_NI1_a_decision_outside_the_span_adds_nothing_to_it(tmp_path):
    got = _wear(tmp_path, [("17:00:00", 1), ("20:00:00", 1)], t1="18:10:00")
    assert got == _parts(0.0, 0.0, 600.0)


def _seam_night(root, segments, *, name="Polar_VeritySense_TEST0009_20261107180000_PPG.txt"):
    """A made-up PPG stream of 1 s rows. Each segment is `(start stamp, rows)`."""
    nd = root / "captures" / "2026-11-07"
    nd.mkdir(parents=True, exist_ok=True)
    body = "Phone timestamp;x\n"
    for start, n in segments:
        t = _dt.datetime.fromisoformat(f"2026-11-07T{start}")
        body += "".join(f"{(t + _dt.timedelta(seconds=k)).isoformat()}.000;1\n" for k in range(n))
    (nd / name).write_text(body)
    return nd


def test_NI2_a_clock_that_goes_back_gives_no_hours_and_no_coverage_and_names_the_reason(tmp_path):
    nd = _seam_night(tmp_path, [("20:00:00", 1800), ("19:30:00", 3000)])
    v = ni.night_entry(str(tmp_path), str(nd), deadline=None)["PPGDex"]
    assert {k: v[k] for k in ("hours", "coverage", "fragments", "gaps_s", "span_s", "reason", "wear", "pending")} == {
        "hours": None,
        "coverage": None,
        "fragments": None,
        "gaps_s": None,
        "span_s": None,
        "reason": "clock-seam",
        "wear": None,
        "pending": False,
    }
    assert v["primaries"] == 1 and v["bytes"] > 0


def test_NI2_a_clock_that_ends_before_its_start_names_the_same_reason(tmp_path):
    """No alternative gives hours here, so the reason comes from the first alternative that has files."""
    nd = _seam_night(tmp_path, [("20:00:00", 600), ("18:30:00", 600)])
    v = ni.night_entry(str(tmp_path), str(nd), deadline=None)["PPGDex"]
    assert v["hours"] is None and v["reason"] == "clock-seam", v


def test_NI2_a_clock_that_goes_forward_stays_a_hole(tmp_path):
    nd = _seam_night(tmp_path, [("18:00:00", 1800), ("19:29:00", 1800)])
    v = ni.night_entry(str(tmp_path), str(nd), deadline=None)["PPGDex"]
    assert v["fragments"] == 2 and v["hours"] == 1.0 and v["reason"] is None, v
    assert v["coverage"] == round(3598 / 7139, 3) and v["break_s"] == 0.0, v


def test_NI2_the_first_alternative_with_files_is_the_one_that_is_read(tmp_path):
    """MotionDex has three alternatives. The first two give no hours, and the first one has the seam."""
    alts = ni.NODES["MotionDex"][1]
    first, second = (a.replace("*", "TEST0009_20261107180000") for a in alts[:2])
    _seam_night(tmp_path, [("20:00:00", 60), ("18:30:00", 60)], name=first)
    nd = _seam_night(tmp_path, [("20:00:00", 1)], name=second)
    v = ni.night_entry(str(tmp_path), str(nd), deadline=None)["MotionDex"]
    assert v["reason"] == "clock-seam" and v["hours"] is None, v


def test_NI2_an_edf_primary_without_hours_gets_no_stats_pass(tmp_path, monkeypatch):
    """An EDF has no row stamps, so a pass over its bytes can only cost time."""
    root = str(tmp_path)
    d = _night(root, h10=False, verity=False, ring=False)
    made = [os.path.join(b, f) for b, _d, fs in os.walk(root) for f in fs if f.endswith(".edf")]
    for f in made:
        _edf(f, records=0)
    monkeypatch.setattr(ni, "cached_stats", lambda *a: pytest.fail("an EDF was read for stamps"))
    v = ni.night_entry(os.path.join(root, "captures"), d, deadline=None)["CPAPDex"]
    assert made and v["hours"] is None and v["reason"] is None and v["primaries"] is None, v


def _failing_open(monkeypatch, module, target):
    """Each `open` of `target` in `module` fails with an I/O error; every other file opens."""
    real = open

    def fake(path, *a, **k):
        if str(path) == str(target):
            raise OSError(5, "Input/output error")
        return real(path, *a, **k)

    monkeypatch.setattr(module, "open", fake, raising=False)


def _fresh_cache():
    ni._cache.clear()
    ni._cache_loaded_from = None


def test_NI3_a_stats_pass_that_could_not_read_the_file_keeps_nothing(tmp_path, monkeypatch):
    nd = _seam_night(tmp_path, [("18:00:00", 100)])
    f = next(nd.iterdir())
    captures = str(tmp_path / "captures")
    _fresh_cache()
    with monkeypatch.context() as m:
        _failing_open(m, ni, f)
        assert ni.cached_stats(captures, str(f), None) == (None, False)
    assert os.path.relpath(f, captures) not in ni._cache
    assert ni.cached_stats(captures, str(f), None)[0]["span_s"] == 99.0


@pytest.mark.parametrize("which", ["nightqc", "nights_index"])
def test_NI3_an_end_that_could_not_be_read_is_read_again(tmp_path, monkeypatch, which):
    """Two readers give the end: the host column, then the row's own stamp for a file without one."""
    captures = tmp_path / "captures"
    captures.mkdir()
    f = captures / "s.csv"
    head = "Phone timestamp;x\n" if which == "nightqc" else "a;x\n"
    f.write_text(head + "2026-11-07T18:00:00.000;1\n")
    _fresh_cache()
    with monkeypatch.context() as m:
        _failing_open(m, nightqc if which == "nightqc" else ni, f)
        assert ni.cached_row_end(str(captures), str(f)) is None
    assert ni._cache == {}
    assert ni.cached_row_end(str(captures), str(f)) == _f("18:00:00")


def test_NI3_the_default_readers_still_answer_none_for_a_file_they_cannot_open(tmp_path):
    gone = str(tmp_path / "gone.txt")
    assert nightqc.file_last_row_floating_s(gone) is None and ni._tail_stamp(gone) is None


def test_NI4_only_an_absent_captures_folder_is_an_empty_list(tmp_path, monkeypatch):
    assert ni.list_nights(str(tmp_path)) == []

    def deny(path):
        raise PermissionError(13, "Permission denied", path)

    monkeypatch.setattr(ni.os, "listdir", deny)
    with pytest.raises(PermissionError):
        ni.list_nights(str(tmp_path))
    with pytest.raises(PermissionError):
        ni.index_nights(str(tmp_path), budget_s=None)


def test_NI4_a_night_folder_that_cannot_be_listed_is_a_row_with_its_error(tmp_path, monkeypatch):
    _seam_night(tmp_path, [("18:00:00", 100)])
    bad = tmp_path / "captures" / "2026-11-05"
    bad.mkdir()
    (tmp_path / "captures" / "2026-11-04").mkdir()
    real = os.scandir

    def scandir(path="."):
        if str(path) == str(bad):
            raise PermissionError(13, "Permission denied", str(path))
        return real(path)

    monkeypatch.setattr(ni.os, "scandir", scandir)
    rows = ni.index_nights(str(tmp_path), budget_s=None)
    assert [r["night"] for r in rows] == ["2026-11-05", "2026-11-07"], "an empty folder still gets no row"
    assert rows[0]["error"].startswith("PermissionError: ") and "PPGDex" not in rows[0]
    assert "error" not in rows[1] and rows[1]["PPGDex"]["hours"] is not None


def test_NI5_a_recording_with_no_stamped_row_has_a_start_and_no_end(tmp_path):
    nd = tmp_path / "captures" / "2026-11-07"
    nd.mkdir(parents=True)
    (nd / "Polar_VeritySense_TEST0009_20261107180000_PPG.txt").write_text("Phone timestamp;x\n")
    (row,) = ni.index_nights(str(tmp_path), budget_s=None)
    assert row["sessions"] == [{"start": "2026-11-07 18:00", "end": None, "daytime": False}]


def test_NI5_the_known_ends_hold_no_seed_and_no_end_before_its_start(tmp_path):
    """One row ON the start is a measured end; one row before it is a clock that went back."""
    nd = tmp_path / "captures" / "2026-11-07"
    nd.mkdir(parents=True)
    for start, row in (("180000", "18:00:00"), ("190000", "18:59:00"), ("200000", None)):
        body = "" if row is None else f"2026-11-07T{row}.000;1\n"
        (nd / f"Polar_VeritySense_TEST0009_20261107{start}_PPG.txt").write_text("Phone timestamp;x\n" + body)
    ends: dict = {}
    spans = ni._session_spans(str(tmp_path), ends=ends)
    assert ends == {_f("18:00:00"): _f("18:00:00")}
    assert spans == {_f(t): _f(t) for t in ("18:00:00", "19:00:00", "20:00:00")}


def test_NI5_an_end_before_the_last_start_of_the_chain_is_not_the_recordings_end():
    a, b = _f("18:00:00"), _f("18:30:00")
    chain = frozenset({a, b})
    assert ni._session_of(chain, {a: _f("18:20:00")})["end"] is None
    assert ni._session_of(chain, {a: b})["end"] == "2026-11-07 18:30"
    assert ni._session_of(chain, {a: _f("18:40:00"), b: _f("18:35:00")})["end"] == "2026-11-07 18:40"


def test_NI5_the_later_end_of_two_files_of_one_session_is_the_sessions_end(tmp_path):
    """The ACC file sorts first and ends last, so the end of the second file must not replace it."""
    nd = tmp_path / "captures" / "2026-11-07"
    nd.mkdir(parents=True)
    for kind, row in (("ACC", "18:30:00"), ("PPG", "18:20:00")):
        f = nd / f"Polar_VeritySense_TEST0009_20261107180000_{kind}.txt"
        f.write_text(f"Phone timestamp;x\n2026-11-07T{row}.000;1\n")
    assert ni._session_spans(str(tmp_path)) == {_f("18:00:00"): _f("18:30:00")}


def test_NI3_the_host_column_wins_over_the_rows_own_leading_stamp(tmp_path):
    captures = tmp_path / "captures"
    captures.mkdir()
    f = captures / "s.csv"
    f.write_text("Device time;Phone timestamp\n2026-11-07T17:00:00.000;2026-11-07T18:00:00.000\n")
    _fresh_cache()
    assert ni.cached_row_end(str(captures), str(f)) == _f("18:00:00")


def test_a_line_of_blanks_before_the_header_does_not_hide_the_host_column(tmp_path):
    """And the last field of a CRLF row is a stamp, not a stamp with a line end."""
    f = tmp_path / "s.txt"
    f.write_bytes(b"  \r\n # note\r\nx;Phone timestamp\r\n1;2026-11-07T18:00:00.000\r\n")
    assert nightqc.file_last_row_floating_s(str(f)) == _f("18:00:00")
