"""PACKET-ARRIVAL SIDECAR — the pairing that makes the inter-device offset measurable.

Every wearable pair here is separated by a per-connection BLE buffering delay of hundreds of ms
(measured Verity-minus-H10 across nights: -867 to +1321), while PAT needs ~10 ms. The obvious estimator
— the minimum of (host - device), since buffering is one-sided — FAILS on the signal files, because the
per-sample `phone` stamps StreamWriter records are back-timed across each packet from a single arrival.
The lower edge is therefore a smear the width of the packet, not an edge: measured, the minimum sits
27-115 ms below the 1st percentile.

This sidecar records the TRUE arrival beside the device stamp of the packet's first sample, so the
minimum has a real floor. These tests pin the properties that make it usable, not merely that it writes.
"""

import builtins
import datetime as _dt
import inspect
import os
from unittest import mock

import pytest

import writers
from writers import _FlushHealth, PmdArrivalLogWriter
from tests._srcscan import module_source

_T0 = _dt.datetime(2026, 8, 11, 22, 0, 0)
import nightqc as _nqc_for_epoch  # one definition of the Polar epoch, not a second literal

_POLAR_EPOCH_MS_S = _nqc_for_epoch._POLAR_EPOCH_MS / 1000.0


def _read(path):
    with open(path) as fh:
        return [ln.rstrip("\n") for ln in fh if ln.strip()]


def _bell(n, centre=400.0, sd=25.0, seed=12345):
    """A deterministic BELL-shaped draw — a genuine soft tail, which is what smears an edge.

    Two earlier fixtures failed here and both failed the same way: a uniform spread and a sum of
    modular terms each have a HARD lower edge (the modular one repeats its minimum a dozen times), so
    the estimator correctly reported spread ~0 and the test read that as a bug in the estimator. What
    makes an edge un-findable is that the extreme low values are RARE, so an LCG + central-limit sum is
    used rather than arithmetic that looks random but is periodic.
    """
    out, st = [], seed
    for _ in range(n):
        acc = 0.0
        for _ in range(12):
            st = (st * 1103515245 + 12345) & 0x7FFFFFFF
            acc += st / 0x7FFFFFFF
        out.append(centre + (acc - 6.0) * sd)
    return out


def test_header_and_one_row(tmp_path):
    p = os.path.join(tmp_path, "Tepna_20260811220000_PMDARRIVAL.csv")
    w = PmdArrivalLogWriter(p, fsync=False)
    w.write(_T0, "Polar H10 02849638", "ECG", 839728574462147086, 839728574531147086, 10)
    w.close()
    rows = _read(p)
    # `first_sample_idx` appended 2026-10-04 (E11) — a DEVICE POSITION for a device with no clock.
    assert rows[0] == "Phone timestamp;device;meas;first_sensor_ns;last_sensor_ns;n_samples;first_sample_idx"
    f = rows[1].split(";")
    assert f[1] == "Polar H10 02849638" and f[2] == "ECG"
    # the device stamps must survive as EXACT integers — a float would lose ns resolution at 8.4e17,
    # which is the whole quantity being recorded
    assert f[3] == "839728574462147086" and f[4] == "839728574531147086"
    assert f[5] == "10"
    # A SIX-ARGUMENT CALLER IS BYTE-IDENTICAL IN EVERY FIELD IT WRITES: the new column is optional and
    # last, so a Polar's row gains a trailing blank and nothing else. That blank is the same absence
    # the two ns columns already carry for a device that cannot supply them.
    assert f[6] == "", f
    assert len(f) == 7, f


def test_the_RING_writes_a_frame_POSITION_and_BLANK_clock_columns(tmp_path):
    """∅ E11 · The O2Ring has no clock — not one we distrust, none at all — so `first_sensor_ns` and
    `last_sensor_ns` must be BLANK for it, never 0. A 0 there reads as "this frame's first sample is at
    the epoch", which is what would let a consumer compute an arrival floor against a fabricated zero
    and get a plausible, wrong offset. What the ring DOES know is its own u32 stream offset per frame,
    so that is what the new column carries: a position in samples, not a time."""
    p = os.path.join(tmp_path, "Wellue_20261004220000_PMDARRIVAL.csv")
    w = PmdArrivalLogWriter(p, fsync=False)
    w.write(_T0, "O2Ring-S S8AW2100", "PPG_FRAME", None, None, 20, 4000)
    w.close()
    f = _read(p)[1].split(";")
    assert f[2] == "PPG_FRAME"
    assert f[3] == "" and f[4] == "", (f, "a clockless device must blank the ns columns, not write 0")
    assert f[5] == "20", f
    assert f[6] == "4000", (f, "the ring's own frame position is the column a floor can be taken against")


def test_the_width_is_COUNTED_from_the_header_not_assumed(tmp_path):
    """E11 · `self._cols` is `header.count(";") + 1`, and the arithmetic is what decides whether a
    resumed file gets the new column. Driven across THREE widths so the `+1` is pinned as an off-by-one
    boundary rather than observed once: a 6-field header has 5 semicolons, a 7-field one has 6, and a
    deliberately absurd 8-field one must read as 8 and still never WIDEN a narrow file."""

    def _w(name, header):
        q = os.path.join(tmp_path, name)
        with open(q, "w") as fh:
            fh.write(header + "\n2026-10-03T00:00:00.000;H10;ECG;1;2;73\n")
        return q

    six = "Phone timestamp;device;meas;first_sensor_ns;last_sensor_ns;n_samples"
    assert PmdArrivalLogWriter(_w("a_PMDARRIVAL.csv", six), fsync=False)._cols == 6
    assert PmdArrivalLogWriter(_w("b_PMDARRIVAL.csv", six + ";first_sample_idx"), fsync=False)._cols == 7
    assert PmdArrivalLogWriter(_w("c_PMDARRIVAL.csv", six + ";x;y"), fsync=False)._cols == 8
    # A header with NO semicolon at all is one column — the degenerate end of the same arithmetic, and
    # the case that distinguishes `+1` from `-1` and from a bare `count(";")`.
    assert PmdArrivalLogWriter(_w("d_PMDARRIVAL.csv", "solo"), fsync=False)._cols == 1
    # A FRESH file is 7 by construction, not by counting — the branch the three above never take.
    assert PmdArrivalLogWriter(os.path.join(tmp_path, "fresh_PMDARRIVAL.csv"), fsync=False)._cols == 7


def test_an_UNREADABLE_header_assumes_the_NARROW_shape_and_never_widens(tmp_path):
    """∅ The `except OSError` branch, and its DIRECTION is the content. If the header cannot be read,
    the writer must assume the OLDER six-column shape: guessing 7 on a file that is actually 6 appends
    a column under a header that does not declare it, which is the self-contradictory file the whole
    width-detection exists to prevent. Guessing 6 on a file that is actually 7 only drops a column —
    recoverable, and visible as a blank. Errs toward the narrower claim."""
    q = os.path.join(tmp_path, "unreadable_PMDARRIVAL.csv")
    with open(q, "w") as fh:
        fh.write("Phone timestamp;device;meas;first_sensor_ns;last_sensor_ns;n_samples;first_sample_idx\n")
        fh.write("2026-10-03T00:00:00.000;H10;ECG;1;2;73;9\n")
    real_open = builtins.open
    seen = {"n": 0}

    def boom(path, mode="r", *a, **kw):
        # Fail ONLY the re-open for reading, which is the call under test — the append handle above it
        # must still succeed or the test would be about a different failure.
        # mode EXACTLY "r": the torn-tail handler opens the same path as "rb+", which contains an "r"
        # and would be intercepted by a looser predicate — and that open is OUTSIDE the try under test,
        # so the error would escape instead of exercising the branch. My first version did exactly that.
        if str(path) == q and mode == "r":
            seen["n"] += 1
            raise OSError(5, "Input/output error")
        return real_open(path, mode, *a, **kw)

    with mock.patch.object(builtins, "open", boom):
        w = PmdArrivalLogWriter(q, fsync=False)
    assert seen["n"] == 1, "the header re-open must have been attempted, or this asserts nothing"
    assert w._cols == 6, "an unreadable header must assume the NARROW shape, never the wide one"
    w.write(_T0, "O2Ring-S", "PPG_FRAME", None, None, 20, 4000)
    w.close()
    assert _read(q)[-1].endswith(";20"), "and must therefore write six columns, dropping the position"


def test_a_TORN_TAIL_is_truncated_to_the_last_COMPLETE_line(tmp_path):
    """The resume path's torn-tail handling, which had NO test observing it — 13 of the mutants this
    branch put in scope live in these four lines, and they survived because nothing read the result.

    A capture killed mid-write leaves a final line with no newline. Appending after it would splice the
    next row onto the stump and produce one corrupt row that every consumer parses as real. So the
    partial line is cut back to the last complete one."""
    q = os.path.join(tmp_path, "torn_PMDARRIVAL.csv")
    with open(q, "w") as fh:
        fh.write("Phone timestamp;device;meas;first_sensor_ns;last_sensor_ns;n_samples\n")
        fh.write("2026-10-03T00:00:00.000;H10;ECG;1;2;73\n")
        fh.write("2026-10-03T00:00:01.000;H10;ECG;3;4;7")  # killed mid-write: NO trailing newline
    w = PmdArrivalLogWriter(q, fsync=False)
    w.write(_T0, "H10", "ECG", 5, 6, 9)
    w.close()
    rows = _read(q)
    assert len(rows) == 3, rows  # header + the one complete row + the new one
    assert rows[1].endswith(";73"), rows
    assert rows[2].endswith(";9"), (rows, "the new row must start a line of its own, not splice onto the stump")
    assert not any(r.endswith(";7") for r in rows), (rows, "the torn row must be GONE, not merged")
    assert all(len(r.split(";")) == 6 for r in rows), (rows, "and the file keeps its original width")


def test_an_EMPTY_existing_file_is_not_a_resume(tmp_path):
    """`os.path.getsize(path) > 0`, both halves. A zero-byte file is a file that exists and says
    nothing — it must get a HEADER, not be appended to as though it already had one. (The 2026-10-03
    ENOSPC truncations are why this matters: a zero-byte sidecar is a real state on this box, and
    treating it as a resume would produce a file of rows with no header at all.)"""
    q = os.path.join(tmp_path, "empty_PMDARRIVAL.csv")
    open(q, "w").close()
    assert os.path.getsize(q) == 0
    w = PmdArrivalLogWriter(q, fsync=False)
    w.write(_T0, "H10", "ECG", 1, 2, 73)
    w.close()
    rows = _read(q)
    assert rows[0].startswith("Phone timestamp;"), (rows, "an empty file must receive the header")
    assert rows[0].endswith(";first_sample_idx"), (rows, "and a fresh header is the CURRENT shape")
    assert len(rows) == 2, rows


def test_a_ONE_BYTE_file_is_truncated_away_and_then_headered(tmp_path):
    """The `> 1` boundary: a one-byte file is a torn tail of a line that never completed. It is cut to
    nothing, which makes it an empty file, which then takes the header path. Pinned because `> 0` and
    `> 1` differ on exactly this file and on no other."""
    q = os.path.join(tmp_path, "onebyte_PMDARRIVAL.csv")
    with open(q, "w") as fh:
        fh.write("x")
    w = PmdArrivalLogWriter(q, fsync=False)
    w.write(_T0, "H10", "ECG", 1, 2, 73)
    w.close()
    rows = _read(q)
    assert rows[0].startswith("Phone timestamp;"), (rows, "the stray byte must not survive in front of the header")
    # NOT `"x" not in rows[0]` — my first version asserted that and it failed on the "x" inside
    # `first_sample_idx`. A substring check against a header that contains most letters is not an
    # assertion about the stray byte at all.
    assert len(rows) == 2, (rows, "header + the one written row, with nothing left of the torn byte")
    assert not rows[0].startswith("x"), rows


def test_the_writer_keeps_its_own_path_and_binds_health_to_it(tmp_path):
    """`self.path = path` and `_FlushHealth(path)` — both trivially mutable to `None` and both
    unobserved until now. The path is what a flush failure NAMES, so losing it turns a named failure
    into an anonymous one."""
    q = os.path.join(tmp_path, "named_PMDARRIVAL.csv")
    w = PmdArrivalLogWriter(q, fsync=False)
    assert w.path == q
    assert getattr(w._health, "path", None) == q, "health must be bound to this file, not to None"
    w.close()


def test_fsync_defaults_ON_for_a_sidecar_that_must_survive_a_power_cut(tmp_path):
    """The signature default. A capture box loses power; a sidecar buffered in the kernel and never
    fsynced is the half that disappears. Asserted on the SIGNATURE rather than by observing a syscall,
    because the default is the decision."""
    assert inspect.signature(PmdArrivalLogWriter.__init__).parameters["fsync"].default is True


def test_a_file_that_is_EXACTLY_ONE_NEWLINE_is_a_resume(tmp_path):
    """The `> 0` / `> 1` boundary, and the only input that distinguishes them. A one-byte file of "x"
    does NOT: it is a torn tail, truncated to nothing, so both predicates see 0 afterwards. A file whose
    single byte is "\\n" is complete, is never truncated, and has size 1 — so `> 0` resumes and `> 1`
    rewrites the file from scratch, destroying whatever a previous session recorded."""
    q = os.path.join(tmp_path, "nl_PMDARRIVAL.csv")
    with open(q, "w") as fh:
        fh.write("\n")
    w = PmdArrivalLogWriter(q, fsync=False)
    w.write(_T0, "H10", "ECG", 1, 2, 73)
    w.close()
    text = open(q).read()
    assert not text.startswith("Phone timestamp;"), (
        text,
        "a complete one-byte file is a RESUME — re-emitting the header here would mean a `> 1` bound "
        "silently rewrote a file that already held rows",
    )
    assert text.startswith("\n"), text


def test_a_torn_tail_whose_only_newline_is_the_FIRST_byte_truncates_to_it(tmp_path):
    """`_c >= 0`, exactly. `_d.rfind(b"\\n")` is 0 when the file's only newline is its first byte, and
    `_c >= 1` / `_c > 0` then truncate to ZERO instead of to 1 — discarding a complete (if empty) line
    and turning a resume into a rewrite. The off-by-one is only visible on this file."""
    q = os.path.join(tmp_path, "firstbyte_PMDARRIVAL.csv")
    with open(q, "wb") as fh:
        fh.write(b"\npartial-row-no-newline")
    w = PmdArrivalLogWriter(q, fsync=False)
    w.write(_T0, "H10", "ECG", 1, 2, 73)
    w.close()
    text = open(q).read()
    assert text.startswith("\n"), (text, "the one complete line must survive truncation")
    assert "partial-row" not in text, (text, "and the torn remainder must be gone")
    assert not text.startswith("Phone timestamp;"), (text, "a surviving line means this was a RESUME")


def test_a_torn_tail_is_cut_to_the_newline_and_NOT_ONE_BYTE_PAST_IT(tmp_path):
    """`_t.truncate(_c + 1 ...)`, exactly. `_c + 2` keeps the first character of the torn row, so the
    next append lands behind it and produces ONE CORRUPT ROW that every consumer parses as real — the
    precise failure the torn-tail handling exists to prevent. The earlier torn-tail test counts rows and
    checks the suffix, which a one-byte stump survives; this one asserts the row EXACTLY."""
    q = os.path.join(tmp_path, "exact_PMDARRIVAL.csv")
    good = "2026-10-03T00:00:00.000;H10;ECG;1;2;73"
    with open(q, "w") as fh:
        fh.write("Phone timestamp;device;meas;first_sensor_ns;last_sensor_ns;n_samples\n")
        fh.write(good + "\n")
        fh.write("2026-10-03T00:00:01.000;H10;ECG;3;4;7")  # torn
    w = PmdArrivalLogWriter(q, fsync=False)
    w.write(_T0, "H10", "ECG", 5, 6, 9)
    w.close()
    rows = _read(q)
    assert rows[1] == good, (rows, "the complete row must be untouched")
    # THE LEG THAT CATCHES `_c + 2`: the new row must be the whole line, with no inherited stump.
    assert rows[2].startswith("2026-08-11T"), (rows, "a leading stump would prefix the stamp")
    assert rows[2].count(";") == 5, (rows, "and would not change the field count — only the stamp shows it")
    assert rows[2] == f"{rows[2].split(';')[0]};H10;ECG;5;6;9", rows


def test_an_UNDECODABLE_header_byte_is_REPLACED_not_raised(tmp_path):
    """`errors="replace"` on the header read, which `errors=None` (strict) mutates away. A sidecar whose
    header carries a stray non-UTF-8 byte — a torn write, a bad disk — must still be readable enough to
    count its columns. Strict decoding would raise inside `__init__` and take the whole capture runner
    down with it, which is the opposite of what a telemetry sidecar may do."""
    q = os.path.join(tmp_path, "badbyte_PMDARRIVAL.csv")
    with open(q, "wb") as fh:
        fh.write(b"Phone timestamp;device;meas;first_sensor_ns;last_sensor_ns;n_samples;\xff\xfeidx\n")
        fh.write(b"2026-10-03T00:00:00.000;H10;ECG;1;2;73;9\n")
    w = PmdArrivalLogWriter(q, fsync=False)  # must not raise
    assert w._cols == 7, "the columns are still countable through the replacement characters"
    w.close()


def test_fsync_is_ON_by_default_as_BEHAVIOUR_not_as_a_signature(tmp_path):
    """⚠️ Asserting the default via `inspect.signature` does NOT kill the mutant, and I learned that
    from the gate: under mutation `__init__` is a dispatcher, so the signature a test reads is the
    ORIGINAL one and `fsync: bool = False` survives untouched. The default has to be observed through
    what it DOES.

    Counted at `_FlushHealth.fsync`, not at `os.fsync`: the health object hands a DUP'd fd to a worker
    thread, so an assertion on `os.fsync` races the thread and would pass or fail by timing. This is the
    synchronous consequence of the flag."""
    q = os.path.join(tmp_path, "fsync_PMDARRIVAL.csv")
    calls = {"n": 0}

    with mock.patch.object(_FlushHealth, "fsync", lambda self, fh: calls.__setitem__("n", calls["n"] + 1)):
        w = PmdArrivalLogWriter(q)  # NO fsync argument — the default is what is under test
        w.write(_T0, "H10", "ECG", 1, 2, 73)
        w.flush()
        w.close()
    assert calls["n"] >= 1, "the default must actually fsync, or a power cut loses the sidecar"
    # And the opposite leg, so the assertion above is about the DEFAULT and not about flushing at all.
    calls["n"] = 0
    with mock.patch.object(_FlushHealth, "fsync", lambda self, fh: calls.__setitem__("n", calls["n"] + 1)):
        w = PmdArrivalLogWriter(os.path.join(tmp_path, "nofsync_PMDARRIVAL.csv"), fsync=False)
        w.write(_T0, "H10", "ECG", 1, 2, 73)
        w.flush()
        w.close()
    assert calls["n"] == 0, "and fsync=False must not fsync"


def test_the_torn_tail_probe_reads_the_LAST_byte_not_the_THIRD(tmp_path):
    """`_t.seek(-1, 2)` is END-relative, and `seek(2)` (absolute) mutates it into reading byte index 2.
    The distinguishing input is a file whose THIRD byte is a newline and whose tail is torn: the mutant
    sees that newline, concludes the file ends cleanly, and appends behind the stump — producing exactly
    the spliced row the handler exists to prevent, on a file the earlier tests happen not to have."""
    q = os.path.join(tmp_path, "thirdbyte_PMDARRIVAL.csv")
    with open(q, "wb") as fh:
        fh.write(b"ab\ncd")  # byte[2] is "\n"; the LAST byte is "d" — a torn tail
    w = PmdArrivalLogWriter(q, fsync=False)
    w.write(_T0, "H10", "ECG", 1, 2, 73)
    w.close()
    text = open(q).read()
    assert "cd" not in text, (text, "the torn remainder must be cut, which only an END-relative probe sees")
    assert text.startswith("ab\n"), text
    assert text.splitlines()[1].endswith(";73"), text.splitlines()


def test_a_RESUMED_six_column_file_keeps_ONE_shape(tmp_path):
    """⚠️ The resume path is why the header change is not a one-liner. A resumed session re-opens this
    sidecar and APPENDS; a file carrying the old six-column header must not then receive seven-column
    rows, or its own header lies about half its rows and every consumer splitting on `;` misreads the
    last field. The shape is therefore read FROM THE FILE, and a narrow file stays narrow for life."""
    p = os.path.join(tmp_path, "Tepna_20260811220000_PMDARRIVAL.csv")
    with open(p, "w") as fh:  # exactly what the previous version of this writer produced
        fh.write("Phone timestamp;device;meas;first_sensor_ns;last_sensor_ns;n_samples\n")
        fh.write("2026-10-03T00:00:00.000;Polar H10 02849638;ECG;1;2;73\n")
    w = PmdArrivalLogWriter(p, fsync=False)
    w.write(_T0, "O2Ring-S S8AW2100", "PPG_FRAME", None, None, 20, 4000)
    w.close()
    rows = _read(p)
    assert {len(r.split(";")) for r in rows} == {6}, (rows, "a mixed-width file is the one outcome forbidden")
    assert rows[-1].endswith(";20"), (rows, "the position is DROPPED rather than the file left self-contradictory")
    # And a FRESH file in the same session still gets the column — the narrowing is per-file, not global.
    p2 = os.path.join(tmp_path, "Tepna_20260811230000_PMDARRIVAL.csv")
    w2 = PmdArrivalLogWriter(p2, fsync=False)
    w2.write(_T0, "O2Ring-S S8AW2100", "PPG_FRAME", None, None, 20, 4000)
    w2.close()
    assert _read(p2)[-1].endswith(";4000")


def test_arrival_is_recorded_not_derived(tmp_path):
    """Two packets arriving 8 ms apart must be distinguishable in the file.

    The failure this sidecar exists to fix is a SMEARED lower edge; if arrivals were rounded or reused
    the floor would smear again here, so the stamps must differ at millisecond resolution.
    """
    p = os.path.join(tmp_path, "a.csv")
    w = PmdArrivalLogWriter(p, fsync=False)
    w.write(_T0, "d", "ECG", 1_000_000_000, 1_069_000_000, 10)
    w.write(_T0 + _dt.timedelta(milliseconds=8), "d", "ECG", 1_077_000_000, 1_146_000_000, 10)
    w.close()
    a, b = (r.split(";")[0] for r in _read(p)[1:])
    assert a != b, "two arrivals 8 ms apart collapsed to one stamp — the floor would smear again"


def test_none_fields_are_blank_never_zero(tmp_path):
    """A missing device stamp must read as absent, not as 0.

    A fabricated 0 would sit far below every real value and BECOME the minimum — silently defining the
    offset as whatever the gap was. Blank cannot be mistaken for a measurement.
    """
    p = os.path.join(tmp_path, "b.csv")
    w = PmdArrivalLogWriter(p, fsync=False)
    w.write(_T0, "d", "ACC", None, None, 0)
    w.close()
    f = _read(p)[1].split(";")
    assert f[3] == "" and f[4] == "", "absent device stamp fabricated as 0 — it would become the min"


def test_rows_counted_and_close_is_idempotent(tmp_path):
    p = os.path.join(tmp_path, "c.csv")
    w = PmdArrivalLogWriter(p, fsync=False)
    for i in range(5):
        w.write(_T0 + _dt.timedelta(milliseconds=8 * i), "d", "PPG", 1_000 + i, 1_050 + i, 7)
    assert w.rows == 5
    w.close()
    w.close()  # every sibling writer swallows a double close; this one must too
    assert len(_read(p)) == 6


def test_min_filter_has_a_floor_on_this_layout(tmp_path):
    """The property the whole sidecar is for, asserted end to end.

    Planted: a constant offset of 400 ms plus one-sided buffering delay. The minimum of
    (arrival - device) must recover the offset, and must sit CLOSE to the 1st percentile — that
    closeness is exactly what the back-timed per-sample stamps do not have.
    """
    p = os.path.join(tmp_path, "d.csv")
    w = PmdArrivalLogWriter(p, fsync=False)
    base_ns = 500_000_000_000
    delays = [0, 3, 5, 9, 14, 21, 30, 44, 61, 90] * 20  # one-sided: never negative
    for i, extra in enumerate(delays):
        dev_ns = base_ns + i * 77_000_000  # 77 ms between packets
        arrival = _T0 + _dt.timedelta(milliseconds=(dev_ns - base_ns) / 1e6 + 400 + extra)
        w.write(arrival, "d", "ECG", dev_ns, dev_ns + 69_000_000, 10)
    w.close()
    diffs = []
    for r in _read(p)[1:]:
        f = r.split(";")
        t = _dt.datetime.fromisoformat(f[0])
        diffs.append((t - _T0).total_seconds() * 1000 - (int(f[3]) - base_ns) / 1e6)
    diffs.sort()
    p01 = diffs[len(diffs) // 100]
    assert abs(diffs[0] - 400) < 2, f"min-filter did not recover the planted 400 ms offset: {diffs[0]}"
    assert p01 - diffs[0] < 5, f"minimum is {p01 - diffs[0]:.1f} ms below p01 — that is a smear, not a floor"


# ─── floor_ms: the estimator, and its refusal to answer when it cannot ───────────────────────────


def test_floor_ms_reports_estimate_and_spread():
    """A one-sided distribution: the estimate lands at the floor and the spread is small."""
    diffs = [400 + d for d in [0, 1, 2, 4, 7, 11, 18, 29, 47, 76] * 30]
    est, spread = PmdArrivalLogWriter.floor_ms(diffs)
    assert abs(est - 400) < 6, est
    assert spread < 6, f"one-sided data should give a tight floor, got {spread}"


def test_floor_ms_exposes_a_smear_rather_than_hiding_it():
    """The case this sidecar exists to detect: a SYMMETRIC spread has no edge.

    The back-timed per-sample stamps produced exactly this, and the failure mode was reporting the
    minimum anyway. `spread` must come back large so a caller can refuse it.
    """
    # A UNIFORM spread is NOT a smear — it has a hard lower edge, and the estimator correctly reports
    # spread 2 on one. What smears an edge is a soft TAIL, so the fixture must be bell-shaped: a sum of
    # uniforms, deterministic so the gate cannot flake.
    diffs = _bell(3000)
    est, spread = PmdArrivalLogWriter.floor_ms(diffs)
    assert spread > 10, f"a smeared edge must report a large spread, got {spread}"


def test_floor_ms_refuses_on_too_few_points():
    """An unknown is not a pass. Too few samples cannot have an edge, so it answers None."""
    assert PmdArrivalLogWriter.floor_ms([400.0] * 20) == (None, None)


def test_floor_ms_is_robust_to_one_early_outlier():
    """A single anomalously early arrival — a scheduling artifact, a clock step — must not become the
    answer. That is precisely why the estimate is a low quantile and not the bare minimum."""
    diffs = [400 + d for d in [0, 1, 2, 4, 7, 11, 18, 29, 47, 76] * 30]
    diffs.append(-2000.0)
    est, _ = PmdArrivalLogWriter.floor_ms(diffs)
    assert abs(est - 400) < 10, f"one outlier moved the estimate to {est}"


# ─── nightqc.arrival_quality: judged where judgeable, silent where not ───────────────────────────


def _write_sidecar(path, meas, diffs_ms, base_ns=None):
    """`base_ns=None` takes the REAL Polar anchor. It used to default to 500_000_000_000 — a power-on
    counter no Polar device sends — which put twenty-six years into every delay this plants, invisibly,
    because every assertion here was about the SPREAD. Resolved at call time because `_BASE_NS` is
    defined further down; a caller wanting an unrealistic anchor now has to ask for one."""
    base_ns = _BASE_NS if base_ns is None else base_ns
    w = PmdArrivalLogWriter(path, fsync=False)
    for i, extra in enumerate(diffs_ms):
        dev_ns = base_ns + i * 77_000_000
        arr = _T0 + _dt.timedelta(milliseconds=(dev_ns - base_ns) / 1e6 + extra)
        w.write(arr, "dev", meas, dev_ns, dev_ns + 69_000_000, 10)
    w.close()


def test_arrival_quality_passes_a_real_floor(tmp_path):
    import nightqc

    _write_sidecar(
        os.path.join(tmp_path, "Tepna_1_PMDARRIVAL.csv"),
        "ECG",
        [400 + d for d in [0, 1, 2, 4, 7, 11, 18, 29, 47, 76] * 30],
    )
    rows = nightqc.arrival_quality(str(tmp_path))
    assert len(rows) == 1 and rows[0]["floor_ok"] is True, rows


def test_arrival_quality_flags_a_smear(tmp_path):
    import nightqc

    _write_sidecar(os.path.join(tmp_path, "Tepna_2_PMDARRIVAL.csv"), "ECG", _bell(3000))
    rows = nightqc.arrival_quality(str(tmp_path))
    assert rows[0]["floor_ok"] is False, rows
    assert rows[0]["floor_spread_ms"] > 5


def test_arrival_quality_does_not_floor_judge_the_quantised_ring(tmp_path):
    """The ring's `duration` is 1 s quantised, so a minimum returns the quantum, not an edge.

    Judging it by the floor rule would manufacture a failure every single night — so it must report
    `floor_ok: None` (unjudged), never False.
    """
    import nightqc

    _write_sidecar(
        os.path.join(tmp_path, "Tepna_3_PMDARRIVAL.csv"),
        "OXYLIVE_DURATION_S",
        [400 + 1000 * (i % 3) for i in range(600)],
    )
    rows = nightqc.arrival_quality(str(tmp_path))
    assert rows[0]["quantised"] is True
    assert rows[0]["floor_ok"] is None, "a quantised counter must be unjudged, not failed"


def test_arrival_quality_survives_a_missing_directory():
    import nightqc

    assert nightqc.arrival_quality("/nonexistent/night/dir") == []


# ─── the canary: it must fire on the DEAD sidecar, and on nothing that fires nightly ─────────────


def test_canary_no_longer_fires_on_a_smeared_floor():
    """RETIRED ARM — it fired on EVERY stream of the first real night (2026-08-11).

    `floor_ok` wanted the minimum within 5 ms of the 1st percentile. Measured, true arrivals smear
    29.3 / 42.0 ms (H10 acc / ecg) and 155.1 / 590.6 ms (Verity ppg / acc), because BLE callback
    scheduling jitter is tens of milliseconds — the premise was unreachable, not the captures faulty.
    And it did not matter: the H10 certified at `agree = 4.5 ms` DESPITE a 42 ms smear, since the
    lower envelope needs no sharp edge. An alert that fires nightly is one nobody reads, which is what
    the canary's own docstring said before it shipped one. `floor_spread_ms` survives as a diagnostic.
    """
    import alerts

    qc = {"arrival": [{"device": "Polar H10", "meas": "ECG", "floor_ok": False, "floor_spread_ms": 74.2}]}
    assert alerts.arrival_canary(qc, {}) == []


def test_canary_fires_on_a_dead_sidecar():
    """The write is wrapped in a bare `except: pass`, so a persistent failure is invisible by
    construction. A device producing samples with a sidecar stuck at zero is the only tell."""
    import alerts

    live = {"Polar H10": {"connected": True, "rows": 40321, "arrival_rows": 0}}
    got = alerts.arrival_canary({}, live)
    assert len(got) == 1 and "no rows" in got[0], got


def test_canary_keeps_scanning_past_a_disconnected_device():
    """A device that is DOWN must not stop the scan — `continue`, never `break`.

    The DEAD arm is now the canary's only arm, so it is the sole thing that can notice the swallowed
    `except: pass` in the write path. If a disconnected device aborted the loop, a later device whose
    sidecar had died would go unreported, and the failure this alert exists for would be silent again.

    That ordering is what makes the difference visible, and no existing case had it: the other tests
    either carry one device, or put the disconnected one where a `break` changes nothing. Dict order
    is insertion order, so the down device is deliberately FIRST.
    """
    import alerts

    live = {
        "Polar Verity": {"connected": False, "rows": 0, "arrival_rows": 0},  # down, not a fault
        "Polar H10": {"connected": True, "rows": 40321, "arrival_rows": 0},  # writing, sidecar dead
    }
    got = alerts.arrival_canary({}, live)
    assert len(got) == 1 and "Polar H10" in got[0] and "no rows" in got[0], got


def test_canary_is_silent_on_the_quantised_ring():
    """`floor_ok: None` is UNJUDGED, not failed. The ring's counter is 1 s quantised so its offset is
    fitted, not min-filtered; firing here would page someone every night and the alert would be
    ignored — which is worse than not having one."""
    import alerts

    qc = {
        "arrival": [
            {
                "device": "Wellue O2Ring-S",
                "meas": "OXYLIVE_DURATION_S",
                "floor_ok": None,
                "floor_spread_ms": None,
                "quantised": True,
            }
        ]
    }
    assert alerts.arrival_canary(qc, {}) == []


def test_canary_is_silent_when_healthy_and_when_unknown():
    import alerts

    qc = {"arrival": [{"device": "Polar H10", "meas": "ECG", "floor_ok": True, "floor_spread_ms": 1.2}]}
    live = {
        "Polar H10": {"connected": True, "rows": 40321, "arrival_rows": 40321},
        "Polar Verity": {"connected": False, "rows": 0, "arrival_rows": 0},  # down, not a fault
        "COOSPO": {"connected": True, "rows": 12},
    }  # non-PMD, no sidecar
    assert alerts.arrival_canary(qc, live) == []


# ─── arrival_quality: the malformed-input paths must skip, never guess ───────────────────────────


def test_arrival_quality_skips_blank_and_malformed_rows(tmp_path):
    """A blank device stamp and an unparseable timestamp are SKIPPED, not defaulted.

    Both matter for the same reason: a fabricated value here would sit somewhere in the distribution
    and could become the minimum, silently defining the offset as an artefact of bad input.
    """
    import nightqc

    p = os.path.join(tmp_path, "Tepna_x_PMDARRIVAL.csv")
    with open(p, "w") as fh:
        fh.write("Phone timestamp;device;meas;first_sensor_ns;last_sensor_ns;n_samples\n")
        fh.write(";dev;ECG;1000;2000;10\n")  # no timestamp
        fh.write("2026-08-11T22:00:00.000;dev;ECG;;;10\n")  # no device stamp
        fh.write("not-a-timestamp;dev;ECG;1000;2000;10\n")  # unparseable
        # Counter starts at 1000, NOT 0: `i * 1000` made row 0 a device stamp of `0`, which is an
        # ABSENT stamp (§∅) and is now dropped — so this loop was quietly planting a bad row among
        # its "real" ones and asserting that all 150 survived.
        for i in range(150):  # enough real rows to be judgeable
            fh.write(
                f"2026-08-11T22:00:{i // 10:02d}.{(i % 10) * 100:03d};dev;ECG;{(i + 1) * 1000};{(i + 1) * 1000};10\n"
            )
    rows = nightqc.arrival_quality(str(tmp_path))
    assert len(rows) == 1 and rows[0]["rows"] == 150, rows


def test_arrival_quality_survives_an_unreadable_file(tmp_path):
    """An unreadable sidecar is skipped, never fatal — QC must still judge the rest of the night."""
    import nightqc

    p = os.path.join(tmp_path, "Tepna_y_PMDARRIVAL.csv")
    with open(p, "w") as fh:
        fh.write("Phone timestamp;device;meas;first_sensor_ns;last_sensor_ns;n_samples\n")
    os.chmod(p, 0o000)
    try:
        assert nightqc.arrival_quality(str(tmp_path)) == []
    finally:
        os.chmod(p, 0o644)


def test_arrival_quality_never_opens_a_stream_on_a_row_it_skipped(tmp_path):
    """A row missing EITHER column is skipped BEFORE that stream's bucket exists.

    The guard has to be `or`, and it is the only thing standing between a half-blank row and a crash.
    The parse that raises sits in the ARGUMENT of `per.setdefault(...).append(...)`, so the bucket has
    already been created by the time it fails and the `except` cannot take it back. A `(device, meas)`
    seen ONLY on such a row would then reach the reporting loop carrying zero pairs — an empty stream
    that was never measured, in a summary whose whole job is to say what WAS measured.
    """
    import nightqc

    p = os.path.join(tmp_path, "Tepna_h_PMDARRIVAL.csv")
    with open(p, "w") as fh:
        fh.write("Phone timestamp;device;meas;first_sensor_ns;last_sensor_ns;n_samples\n")
        fh.write("2026-08-11T22:00:00.000;ghost;ECG;;;10\n")  # parseable stamp, no device stamp
        fh.write("2026-08-11T22:00:01.000;real;ECG;1000000;2000000;10\n")
    assert [r["device"] for r in nightqc.arrival_quality(str(tmp_path))] == ["real"]


def test_arrival_quality_keeps_reading_the_night_after_an_unreadable_sidecar(tmp_path):
    """An unreadable sidecar costs that FILE, never the ones after it.

    Sidecars are walked in name order, so abandoning the walk on the first OSError would silently drop
    every device later in the alphabet — the H10 lost because the Verity's sidecar had bad permissions.
    Partial blindness that still returns a plausible list is exactly what QC exists to prevent.
    """
    import nightqc

    bad = os.path.join(tmp_path, "Tepna_a_PMDARRIVAL.csv")
    with open(bad, "w") as fh:
        fh.write("Phone timestamp;device;meas;first_sensor_ns;last_sensor_ns;n_samples\n")
    os.chmod(bad, 0o000)
    _write_sidecar(os.path.join(tmp_path, "Tepna_b_PMDARRIVAL.csv"), "ECG", [400.0, 401.0, 403.0])
    try:
        rows = nightqc.arrival_quality(str(tmp_path))
    finally:
        os.chmod(bad, 0o644)
    assert [r["file"] for r in rows] == ["Tepna_b_PMDARRIVAL.csv"], rows


def test_arrival_quality_reads_a_quoted_field_verbatim(tmp_path):
    """A quoted field's bytes survive the read — which is the whole reason for `newline=""`.

    The csv module documents that a file it reads must be opened with `newline=""`; without it Python's
    universal-newline translation rewrites a CR *inside a quoted field* before the parser ever sees it.
    `device` is the key this row is joined on — against the LINK sidecar, against the capture filenames
    — so a silently rewritten one is a device that no longer matches itself. The house writer cannot
    emit a quoted field, but a hand-repaired or foreign sidecar can, and QC reads whatever is on disk.
    """
    import nightqc

    p = os.path.join(tmp_path, "Tepna_q_PMDARRIVAL.csv")
    with open(p, "w", newline="") as fh:
        fh.write("Phone timestamp;device;meas;first_sensor_ns;last_sensor_ns;n_samples\n")
        fh.write('2026-08-11T22:00:00.000;"Polar H10\r\n02849638";ECG;1000000;2000000;10\n')
    assert [r["device"] for r in nightqc.arrival_quality(str(tmp_path))] == ["Polar H10\r\n02849638"]


# ─── arrival_quality: the offset estimate, its units, and its time axis ──────────────────────────

# ⚠️ A REAL POLAR COUNTER, DERIVED — not "500 s since the sensor powered on", which this was until
# 2026-09-27 and which no Polar device produces: PMD stamps are ns since 2000-01-01 UTC
# (`nightqc._POLAR_EPOCH_MS`; the live corpus reads 2026-09-26T02:24:31Z on a healthy night). Against a
# 2026 host stamp the old anchor put 8.39e11 ms — TWENTY-SIX YEARS — into every delay these fixtures
# plant, and the tests below pinned that as `ok: True, certified: True`. Nothing could see it: this
# file's own `_POLAR_EPOCH_UTC` note says those fixtures "only ever exercised the SPREAD of the delay
# and never its absolute value", and `clock_offset`'s new `implausible-offset` refusal is what finally
# read the absolute value out loud. Derived from `_T0` through the module constant so the two cannot
# drift apart again — hardcoding it is how they drifted in the first place.
_BASE_NS = int(round((_T0.timestamp() - _POLAR_EPOCH_MS_S) * 1e9))
_CADENCE_MS = 5000  # a PPI packet lands about every 5 s
_ONE_SIDED = [0, 3, 5, 9, 14, 21, 30, 44, 61, 90] * 60  # 600 packets, never early


def _write_long_sidecar(path, offset_ms=400.0, delays=_ONE_SIDED):
    """~50 min of packets: a CONSTANT `offset_ms` plus one-sided buffering, and no planted skew.

    Long on purpose. `clock_offset.SPAN_MIN_SEC` is 2400 s, and every property below that names a UNIT
    or an ORIGIN is invisible on the 23 s fixtures above — a 0.1 % error in the time axis moves a 23 s
    span by 0.02 s, which rounds clean away.
    """
    w = PmdArrivalLogWriter(path, fsync=False)
    for i, extra in enumerate(delays):
        dev_ns = _BASE_NS + i * _CADENCE_MS * 1_000_000
        arr = _T0 + _dt.timedelta(milliseconds=i * _CADENCE_MS + offset_ms + extra)
        w.write(arr, "dev", "PPI", dev_ns, dev_ns + 1_000_000, 5)
    w.close()


def test_arrival_quality_recovers_the_planted_offset(tmp_path):
    """The estimate comes back as a VALUE, at the planted offset, in milliseconds.

    PAT's budget is 10 ms, so every conversion between the CSV column and `clock_offset.estimate`
    matters at well under one millisecond — and both columns are the kind that hide a scale error:
    the device stamp is NANOseconds against a 5e11 counter, the host stamp is seconds-since-epoch
    against 1.79e9. A divisor or multiplier off by one part per million moves this number by ~0.5 ms
    and ~1.8e6 ms respectively, and neither shows up as anything but a still-plausible float. The
    expectation is computed here from the plant, not read back off the row.
    """
    import nightqc

    _write_long_sidecar(os.path.join(tmp_path, "Tepna_o_PMDARRIVAL.csv"))
    off = nightqc.arrival_quality(str(tmp_path))[0]["offset"]
    # The pairing is against the LAST sample in the packet, so the planted offset is measured from
    # there — `_write_long_sidecar` spans each packet 1 ms, and that 1 ms is not part of the link.
    # THE DEVICE ANCHOR IS PART OF THE PLANT, and this line used to omit it — so the expectation and
    # the code shared one misreading and agreed with each other. `_BASE_NS` counts from 2000-01-01
    # UTC, not from 1970, so the epoch is subtracted here exactly as `arrival_quality` subtracts it;
    # the two differed by 946 684 800 000 ms. Referenced through the module constant on purpose, so
    # moving the anchor there reds this test instead of silently re-agreeing with it.
    expected = _T0.timestamp() * 1000.0 - (nightqc._POLAR_EPOCH_MS + (_BASE_NS + 1_000_000) / 1e6) + 400.0
    assert off["ok"] is True and off["certified"] is True, off
    assert abs(off["offset_ms"] - expected) < 0.05, f"offset {off['offset_ms']} != planted {expected}"
    # nothing was planted to drift, so a rate here is an artefact of the axis and not a clock
    assert abs(off["slope_ppm"]) < 0.5, off


def test_two_streams_of_one_device_agree_despite_different_packet_spans(tmp_path):
    """THE PACKET-FILL TERM — the bug this pairing was changed to fix, pinned.

    A BLE packet carries many samples and is delivered once, so its arrival stamp follows its LAST
    sample. Pairing against the FIRST therefore adds the packet's fill duration to every delay, and
    that duration belongs to the STREAM — its rate and frame size — not to the link. Two streams of one
    device then disagree by exactly the difference in their fill times, while sharing one radio and one
    clock and therefore one true offset.

    Measured on the first real night: the H10's fill times were 689.9 ms (acc) and 553.8 ms (ecg), a
    136.1 ms difference, and the first-based offsets differed by 135.1 ms — the anomaly WAS the fill
    term, to within a millisecond. Switching to the last sample collapsed that spread to 0.7 ms and
    took the Verity from certifying on neither stream to certifying on both.

    Here the two spans differ 20-fold on identical link timing, so a first-based pairing is wrong by
    ~1.9 s and no tolerance hides it.
    """
    import nightqc

    p = os.path.join(tmp_path, "Tepna_pair_PMDARRIVAL.csv")
    w = PmdArrivalLogWriter(p, fsync=False)
    for meas, span_ms in (("ECG", 100), ("ACC", 2000)):
        for i, extra in enumerate(_ONE_SIDED):
            dev_ns = _BASE_NS + i * _CADENCE_MS * 1_000_000
            # the packet ENDS at dev_ns + span; the link delay after that instant is identical for both
            arr = _T0 + _dt.timedelta(milliseconds=i * _CADENCE_MS + span_ms + 400.0 + extra)
            w.write(arr, "dev", meas, dev_ns, dev_ns + span_ms * 1_000_000, 5)
    w.close()

    rows = {r["meas"]: r["offset"] for r in nightqc.arrival_quality(str(tmp_path))}
    assert set(rows) == {"ECG", "ACC"}, rows
    for meas, off in rows.items():
        assert off["ok"] is True and off["certified"] is True, (meas, off)
    gap = abs(rows["ECG"]["offset_ms"] - rows["ACC"]["offset_ms"])
    assert gap < 1.0, f"two streams of one device disagree by {gap:.1f} ms — the fill term leaked in"


def test_arrival_quality_fits_on_seconds_since_this_streams_first_packet(tmp_path):
    """The t handed to the estimator is SECONDS ELAPSED FROM THIS STREAM'S FIRST PACKET.

    Unit, origin and sign are all load-bearing and NONE of them shows up in `offset_ms`: the fit is
    origin-independent (a line's residuals do not move when the coordinate origin does), so a wrong
    origin leaves the offset looking perfect and corrupts only the quantity that ships so a consumer
    can RECONSTRUCT the line — `t_ref_sec`, the t the offset is quoted at. The absolute host epoch as
    the origin (1.79e9 s), the *second* packet as the origin (5 s late), or milliseconds left unscaled
    all land here and nowhere else. `span_sec` pins the scale independently of the origin.
    """
    import nightqc

    _write_long_sidecar(os.path.join(tmp_path, "Tepna_t_PMDARRIVAL.csv"))
    off = nightqc.arrival_quality(str(tmp_path))[0]["offset"]
    hs = [i * _CADENCE_MS + extra for i, extra in enumerate(_ONE_SIDED)]  # arrivals, ms from the first
    t_ref = sum(h - hs[0] for h in hs) / len(hs) / 1000.0
    assert abs(off["t_ref_sec"] - t_ref) < 0.06, f"{off['t_ref_sec']} is not {t_ref} s past packet 1"
    assert abs(off["span_sec"] - (hs[-1] - hs[0]) / 1000.0) < 0.06, off  # the field is rounded to 0.1 s
    # ⚠️ ~2995 s is now BELOW SPAN_MIN_SEC, so the rate is NOT quotable. This assertion read `is True`
    # until 2026-09-15, when the floor moved 2400 -> 3600 s: `skew_quotable` answers "is this ppm
    # RESOLVED", and KNOWN-CLOCK-ADVERSARIAL-CAPTURE §517 answers that `no` under 1 h. The old 2400 was
    # borrowed from `ecgdex-dsp.js`'s CORRECTION-APPLICATION gate, which answers a different question
    # and keeps its own value. This fixture's span happens to sit inside the band the two lanes
    # disagreed over, which is why it moved.
    # The assertion's PURPOSE is unchanged — it is a canary for a mis-scaled axis, since a wrong axis
    # gives a wrong span and flips this. It still flips; it flips the other way. The span itself is
    # asserted directly on the line above, so the canary is belt-and-braces rather than the only check.
    assert off["skew_quotable"] is False, off


def test_arrival_quality_refuses_an_estimate_from_a_single_packet(tmp_path):
    """A stream that delivered one packet is still REPORTED, and its offset is an explicit refusal.

    `clock_offset` needs MIN_POINTS before a lower edge exists at all, and the refusal contract is
    `hostAxis`'s: a reason and NO estimate, so a consumer cannot read a silent zero out of a
    measurement that was declined. The row itself must survive, or a stream that died after its first
    packet vanishes from QC — and one packet is also the narrowest input the reader ever sees, where
    the only pair there is to anchor t on is `pairs[0]`.
    """
    import nightqc

    p = os.path.join(tmp_path, "Tepna_s_PMDARRIVAL.csv")
    w = PmdArrivalLogWriter(p, fsync=False)
    w.write(_T0, "dev", "ECG", _BASE_NS, _BASE_NS + 69_000_000, 10)
    w.close()
    rows = nightqc.arrival_quality(str(tmp_path))
    assert len(rows) == 1 and rows[0]["rows"] == 1, rows
    assert rows[0]["offset"] == {"ok": False, "reason": "too-few", "n": 1}, rows


# ── the canary is WIRED, not merely correct ─────────────────────────────────────────────────────────


def _alert_loop_code() -> str:
    """`capture.py`'s source with COMMENTS STRIPPED.

    ⚠️ A source-scan test that reads comments asserts the documentation, not the code. Learned the hard
    way on 2026-08-14: a check for `--uid=vigil` in a shell helper passed against the sentence explaining
    why `--uid=vigil` mattered, while the command itself said `--uid=root`. The block these assertions
    cover carries a long comment naming `arrival_canary`, so without this strip they would pass on prose."""
    import io
    import tokenize

    src = module_source("capture.py")
    # tokenize + untokenize, NOT a line prefix and NOT a hand-rolled join. Two drafts failed here:
    #   · dropping lines whose lstrip() starts with "#" leaves a TRAILING comment intact, and
    #     `for _msg in []:  # alerts.arrival_canary(` then satisfied every assertion below;
    #   · joining the surviving tokens with "" welds `if notifier:` into `ifnotifier:`, so a search for
    #     a multi-token phrase silently matches nothing — a false PASS in the other direction.
    # `untokenize` pads from the original positions, so spacing survives and only comments go.
    toks = [t for t in tokenize.generate_tokens(io.StringIO(src).readline) if t.type != tokenize.COMMENT]
    return tokenize.untokenize(toks)


def test_arrival_canary_is_CALLED_by_the_alert_loop():
    """It was called by nothing outside its own tests — a correct answer with no consumer, the same
    class as the charging veto that shipped unreachable behind 24 passing assertions (#1245). Its own
    docstring names the failure it alone can see: the sidecar write is wrapped in a bare `except: pass`
    so telemetry cannot disturb the data callback, which makes a persistent failure invisible BY
    CONSTRUCTION."""
    assert "alerts.arrival_canary(" in _alert_loop_code(), "the alert loop must actually invoke it"


def test_the_canary_warns_even_with_no_webhook_configured():
    """The journal is the only alerting surface a box without a webhook has, and this failure otherwise
    leaves no trace in it at all. Mirrors the frozen-sensor alert's own rule, a few lines up."""
    code = _alert_loop_code()
    seg = code[code.index("alerts.arrival_canary(") :]
    seg = seg[: seg.index("if notifier:")]
    assert "log.warning(" in seg, "a WARNING must precede the optional notifier, not depend on it"


def test_the_canary_is_deduped_per_night_so_it_cannot_page_every_tick():
    """`alert_loop` re-runs on a timer; an undeduped warning would repeat for the whole night. The
    frozen-sensor alert beside it keys on night:device for exactly this reason."""
    code = _alert_loop_code()
    assert "canary_alerted" in code
    seg = code[code.index("alerts.arrival_canary(") :][:900]
    assert "canary_alerted.add(" in seg and "continue" in seg


def test_arrival_quality_asks_for_tdev_at_the_FIXED_comparison_tau(tmp_path, monkeypatch):
    """The wiring, asserted at the boundary rather than by recomputing TDEV (which `test_allan` owns).

    What must not regress is that nightqc NAMES the tau. Omitting it is silent — `stability` would
    simply publish `tdev: None` and every record would still look well-formed — and deriving it
    per-stream is worse than omitting it, because the numbers then look comparable and are not.
    """
    import nightqc

    seen = []
    real = nightqc.allan.stability

    def spy(phase, tau0, tdev_tau=None, **kw):
        seen.append(tdev_tau)
        return real(phase, tau0, tdev_tau, **kw)

    monkeypatch.setattr(nightqc.allan, "stability", spy)
    _write_sidecar(
        os.path.join(tmp_path, "Tepna_9_PMDARRIVAL.csv"),
        "ECG",
        [400 + d for d in [0, 1, 2, 4, 7, 11, 18, 29, 47, 76] * 30],
    )
    nightqc.arrival_quality(str(tmp_path))
    assert seen, "arrival_quality never reached the stability call"
    assert all(t == nightqc._TDEV_TAU_S for t in seen), seen
    assert nightqc._TDEV_TAU_S == 300.0


# ─── transport share: how much of a stream's ADEV is its OWN packet noise ────────────────────────


def _write_two_streams(path, phases_a, phases_b, meas_a="ecg", meas_b="acc", dev="Polar H10 X"):
    """Two streams of ONE device on a 1 s cadence, each with its own arrival phase series."""
    w = PmdArrivalLogWriter(path, fsync=False)
    base = 500_000_000_000
    for meas, phases in ((meas_a, phases_a), (meas_b, phases_b)):
        for i, ph in enumerate(phases):
            dev_ns = base + i * 1_000_000_000
            arr = _T0 + _dt.timedelta(milliseconds=(dev_ns - base) / 1e6 + ph)
            w.write(arr, dev, meas, dev_ns, dev_ns, 10)
    w.close()


def _clock_plus_noise(n=900, noise=0.5, seed=1):
    """One shared random-walk clock seen by two streams, each with independent arrival noise."""
    import random

    r = random.Random(seed)
    clk, v = [], 0.0
    for _ in range(n):
        v += r.gauss(0, 1.0)
        clk.append(v)
    return ([c + r.gauss(0, noise) for c in clk], [c + r.gauss(0, noise) for c in clk])


def test_transport_share_finds_the_shared_clock_under_independent_arrival_noise(tmp_path):
    """The capability: single-stream ADEV cannot separate clock from its own packet noise; the sibling
    stream can, because the noise is independent and the clock is not."""
    import nightqc

    a, b = _clock_plus_noise()
    _write_two_streams(os.path.join(tmp_path, "Tepna_20_PMDARRIVAL.csv"), a, b)
    rows = [r for r in nightqc.arrival_quality(str(tmp_path)) if r.get("transport")]
    assert len(rows) == 2, rows
    for r in rows:
        assert 0.4 < r["transport"]["corr"] <= 1.0, r["transport"]
        assert r["transport"]["partner"] != r["meas"]
        assert set(r["transport"]) == {"tau", "n", "n_eff", "gcov", "partner", "adev", "corr", "ci"}


def test_transport_share_SEPARATES_a_shared_clock_from_two_unrelated_streams(tmp_path):
    """ANTI-VACUITY, as a RELATIVE comparison rather than a fitted threshold.

    ⚠️ `shared` is a ratio of DEVIATIONS, so it decays as a square root and small variance shares look
    large: a 5 % shared VARIANCE reads as sqrt(0.05) = 0.22 here. Independent streams therefore land
    around 0.18-0.29 rather than near zero, and a test asserting "< 0.25" was fitting noise — it passed
    on one seed and failed on the next. What must hold is the SEPARATION between the two cases.
    """
    import nightqc, random

    a, b = _clock_plus_noise()
    _write_two_streams(os.path.join(tmp_path, "Tepna_21a_PMDARRIVAL.csv"), a, b)
    shared_clock = [r["transport"]["corr"] for r in nightqc.arrival_quality(str(tmp_path)) if r.get("transport")]

    d2 = tmp_path / "unrelated"
    d2.mkdir()
    r1 = random.Random(2)
    x = [r1.gauss(0, 5) for _ in range(900)]
    y = [r1.gauss(0, 5) for _ in range(900)]
    _write_two_streams(os.path.join(d2, "Tepna_21b_PMDARRIVAL.csv"), x, y)
    unrelated = [r["transport"]["corr"] for r in nightqc.arrival_quality(str(d2)) if r.get("transport")]

    assert shared_clock and unrelated
    assert min(shared_clock) > 2.0 * max(unrelated), (shared_clock, unrelated)


def test_corr_is_SYMMETRIC_while_each_stream_keeps_its_own_adev(tmp_path):
    """The correlation describes the PAIR, so both records must carry the same value — while `adev`
    stays per-stream, because the two streams genuinely differ in scale.

    This replaces an assertion that the two `shared` values must DIFFER. That was right for the old
    statistic (a covariance over one channel's variance, so necessarily asymmetric) and is wrong for
    this one; keeping it would have pinned the defect rather than the contract.
    """
    import nightqc

    a, b = _clock_plus_noise()
    b = [v * 4.0 for v in b]  # make the two ADEVs plainly different
    _write_two_streams(os.path.join(tmp_path, "Tepna_22_PMDARRIVAL.csv"), a, b)
    rows = {r["meas"]: r["transport"] for r in nightqc.arrival_quality(str(tmp_path)) if r.get("transport")}
    assert set(rows) == {"ecg", "acc"}
    assert rows["ecg"]["adev"] != rows["acc"]["adev"], rows  # scale is per stream
    assert rows["ecg"]["corr"] == rows["acc"]["corr"], rows  # the relationship is not
    assert rows["ecg"]["gcov"] == rows["acc"]["gcov"]


def test_corr_CANNOT_leave_minus_one_to_one_however_unequal_the_two_scales(tmp_path):
    """THE regression for the defect this replaces, and it needs a CORRELATED pair to bite.

    Dividing by one channel's ADEV is unbounded: |gcov| <= adev_a*adev_b, so the old form could reach
    adev_b/adev_a. Over the 70 real device-fragments it ran -1.914 to +2.071, 4 outside [-1, 1].

    ⚠️ My first version of this test used INDEPENDENT ragged pairs and passed under the defect — with
    gcov ~ 0 every normalisation gives ~0, so it asserted nothing. Mutation-checked: reverting to
    `gcov/adev_a**2` must fail here. The pair below shares a clock and differs 6x in scale, which
    reads 4.80 under the old form against 0.79 under this one.
    """
    import nightqc, random

    rng = random.Random(3)
    clk, v = [], 0.0
    for _ in range(900):
        v += rng.gauss(0, 1.0)
        clk.append(v)
    a = [c + rng.gauss(0, 0.3) for c in clk]
    b = [6.0 * c + rng.gauss(0, 1.8) for c in clk]  # same clock, six times the scale
    _write_two_streams(os.path.join(tmp_path, "Tepna_41_PMDARRIVAL.csv"), a, b)
    rows = [r["transport"] for r in nightqc.arrival_quality(str(tmp_path)) if r.get("transport")]
    assert rows, "the pair must produce a transport record at all"
    for t in rows:
        assert -1.0 <= t["corr"] <= 1.0, t
        assert t["corr"] > 0.5, t  # …and still SEES the shared clock


def test_the_interval_brackets_the_estimate_and_widens_when_n_eff_is_small():
    """`ci` is Fisher z over `n_eff`, and `n_eff` counts NON-overlapping second differences — so it is
    much smaller than `n` and the interval is correspondingly wide. A narrow interval here would be the
    false precision the whole field exists to avoid."""
    import nightqc

    a, b = _clock_plus_noise(n=900)
    pa = [(1000.0 * i, v) for i, v in enumerate(a)]
    pb = [(1000.0 * i, v) for i, v in enumerate(b)]
    share = nightqc.transport_share(pa, pb)
    assert share and share["ci"] is not None
    lo, hi = share["ci"]
    assert lo < share["corr"] < hi, share
    assert share["n_eff"] < share["n"] / 2, share  # overlap is not free information


def test_no_interval_is_published_when_n_eff_cannot_support_one():
    """None, not a bound of (-1, 1): an interval spanning the whole range is not a measurement, and a
    caller branching on `ci` being present must not be handed one that says nothing."""
    import nightqc

    assert nightqc._fisher_ci(0.5, 3) is None
    assert nightqc._fisher_ci(0.5, None) is None
    assert nightqc._fisher_ci(1.0, 500) is None  # atanh diverges at the ends
    assert nightqc._fisher_ci(-1.0, 500) is None
    lo, hi = nightqc._fisher_ci(0.0, 103)
    assert lo < 0.0 < hi


def test_a_lone_stream_reports_no_transport_rather_than_a_zero(tmp_path):
    """None means "no sibling to compare against", which is not the same as "nothing shared"."""
    import nightqc

    _write_sidecar(
        os.path.join(tmp_path, "Tepna_23_PMDARRIVAL.csv"),
        "ECG",
        [400 + d for d in [0, 1, 2, 4, 7, 11, 18, 29, 47, 76] * 30],
    )
    rows = nightqc.arrival_quality(str(tmp_path))
    assert rows and all(r["transport"] is None for r in rows)


def test_the_quantised_ring_stream_is_never_paired(tmp_path):
    """Pairing against a 1 s quantised axis would measure the quantum, not the link."""
    import nightqc

    a, _ = _clock_plus_noise()
    _write_two_streams(
        os.path.join(tmp_path, "Tepna_24_PMDARRIVAL.csv"),
        a,
        a,
        meas_a="OXYLIVE_DURATION_S",
        meas_b="OXYLIVE_DURATION_S",
        dev="Wellue",
    )
    rows = nightqc.arrival_quality(str(tmp_path))
    assert rows and all(r["transport"] is None for r in rows)


def test_a_quantised_duration_stream_never_PARTNERS_a_real_stream_of_the_same_device(tmp_path):
    """The exclusion fires only where a test can see it: ONE device, one `_DURATION_S` pseudo-stream
    and one real stream beside it.

    The test above writes two duration streams under one `meas`, so `per` holds a single key and the
    `len(streams) < 2` guard answers before the exclusion is ever consulted. The ring's real nights
    carry a raw PPG frame stream beside the 1 Hz vitals, and there the exclusion is the only thing
    between a 1 s quantum and a published transport share.
    """
    import nightqc

    a, b = _clock_plus_noise()
    _write_two_streams(
        os.path.join(tmp_path, "Tepna_25_PMDARRIVAL.csv"),
        a,
        b,
        meas_a="OXYLIVE_DURATION_S",
        meas_b="PPG_FRAME",
        dev="Wellue",
    )
    rows = nightqc.arrival_quality(str(tmp_path))
    assert {r["meas"] for r in rows} == {"OXYLIVE_DURATION_S", "PPG_FRAME"}, rows
    assert all(r["transport"] is None for r in rows), [(r["meas"], r["transport"]) for r in rows]


def test_transport_share_returns_None_when_the_pair_is_too_short():
    import nightqc

    assert nightqc.transport_share([], []) is None
    tiny = [(1000.0 * i, 0.5) for i in range(4)]
    assert nightqc.transport_share(tiny, tiny) is None


def test_phase_grid_bins_on_ABSOLUTE_time_so_two_streams_cannot_be_shifted():
    """A per-stream-relative index would align bin 0 of one with bin 0 of the other — comparing
    different instants while returning a well-formed number."""
    import nightqc

    early = nightqc._phase_grid([(1_000.0, 5.0), (1_999.0, 7.0)])
    late = nightqc._phase_grid([(9_000.0, 5.0)])
    assert set(early) == {1}, early
    assert set(late) == {9}, late
    assert early[1] == 6.0  # both samples in bin 1 are averaged


def test_a_gappy_partner_does_not_inflate_the_shared_fraction(tmp_path):
    """Regression for a defect the corpus exposed and the unit tests could not.

    `shared` is gdev/adev. If the covariance runs over the bins where BOTH streams delivered while the
    ADEV runs over every bin its own stream delivered, the two are computed on different series and the
    ratio is not a ratio of anything. Measured on the Verity, whose acc covers about half the ppg's
    bins: numerator over 20 955 terms against a denominator over 42 468, inflating `shared` 0.259 ->
    0.319 — i.e. UNDER-reporting transport noise exactly where the gaps are worst, while looking
    entirely well-formed.

    The invariant that makes it impossible: both records report the SAME `n`, and it is the common-bin
    count, not either stream's own.
    """
    import nightqc

    a, b = _clock_plus_noise(n=900)
    holed = list(b)
    for i in range(0, len(holed), 2):
        holed[i] = None  # deliver only every other bin
    pairs_a = [(1000.0 * i, v) for i, v in enumerate(a)]
    pairs_b = [(1000.0 * i, v) for i, v in enumerate(holed) if v is not None]
    share = nightqc.transport_share(pairs_a, pairs_b)
    assert share is not None
    # the term count must reflect the COMMON bins (~450), never stream a's 900
    assert share["n"] < 500, share
    # and the denominator must be the ADEV over those same bins, not over all 900 of a's
    from allan import adev

    over_all = adev([v for v in a], 1.0)[0]["adev"]
    assert share["adev_a"] != over_all, (share["adev_a"], over_all)


def test_transport_is_attached_to_the_RIGHT_device_when_two_are_in_one_file(tmp_path):
    """The pairing pass scans every record accumulated so far, so it must skip the ones belonging to
    another device — otherwise one device's figure lands on another's stream."""
    import nightqc

    a, b = _clock_plus_noise(seed=11)
    c, d = _clock_plus_noise(seed=12, noise=2.0)
    p = os.path.join(tmp_path, "Tepna_30_PMDARRIVAL.csv")
    w = PmdArrivalLogWriter(p, fsync=False)
    base = 500_000_000_000
    for dev, m1, m2, s1, s2 in (("Polar H10 A", "ecg", "acc", a, b), ("Polar Verity B", "ppg", "acc", c, d)):
        for meas, phases in ((m1, s1), (m2, s2)):
            for i, ph in enumerate(phases):
                dev_ns = base + i * 1_000_000_000
                w.write(_T0 + _dt.timedelta(milliseconds=(dev_ns - base) / 1e6 + ph), dev, meas, dev_ns, dev_ns, 10)
    w.close()
    rows = [r for r in nightqc.arrival_quality(str(tmp_path)) if r.get("transport")]
    assert len(rows) == 4, rows
    by_dev = {}
    for r in rows:
        by_dev.setdefault(r["device"], set()).add(r["transport"]["gcov"])
    # each device has ONE covariance, and the two devices' differ
    assert all(len(v) == 1 for v in by_dev.values()), by_dev
    assert len({next(iter(v)) for v in by_dev.values()}) == 2, by_dev


def test_two_streams_too_short_to_measure_leave_transport_None(tmp_path):
    """`transport_share` declining must leave the field None, not raise and not zero it."""
    import nightqc

    _write_two_streams(
        os.path.join(tmp_path, "Tepna_31_PMDARRIVAL.csv"), [0.1, 0.2, 0.3, 0.4, 0.5], [0.2, 0.1, 0.4, 0.3, 0.6]
    )
    rows = nightqc.arrival_quality(str(tmp_path))
    assert rows and all(r["transport"] is None for r in rows)


def test_a_perfectly_linear_phase_has_no_adev_to_divide_by_and_returns_None():
    """A constant-rate series has zero second difference, so ADEV is exactly 0 and `shared` would be a
    division by it. None rather than an exception or an infinity."""
    import nightqc

    ramp = [(1000.0 * i, 2.0 * i) for i in range(400)]
    assert nightqc.transport_share(ramp, ramp) is None


def test_excess_kurtosis_is_published_so_the_gaussian_premise_is_CHECKABLE():
    """`timing_uncertainty` converts IQR to a sigma with /1.349, which is a robust sigma only for a
    roughly normal tail. Publishing the measured kurtosis beside it is what lets a reader see whether
    that conversion means anything — on this hardware it usually does not."""
    import nightqc, random

    rng = random.Random(1)
    normal = [rng.gauss(0, 1) for _ in range(5000)]
    heavy = [rng.gauss(0, 1) if rng.random() < 0.99 else rng.gauss(0, 40) for _ in range(5000)]
    assert abs(nightqc.host_jitter(normal)["excess_kurtosis"]) < 0.5
    assert nightqc.host_jitter(heavy)["excess_kurtosis"] > 20


def test_tail_gaussian_says_whether_the_delivery_term_can_be_trusted():
    import nightqc

    ok = nightqc.timing_uncertainty({"iqr_ms": 10.0, "excess_kurtosis": 0.2})
    bad = nightqc.timing_uncertainty({"iqr_ms": 10.0, "excess_kurtosis": 1901.3})
    unknown = nightqc.timing_uncertainty({"iqr_ms": 10.0})
    assert ok["tail_gaussian"] is True
    assert bad["tail_gaussian"] is False and bad["excess_kurtosis"] == 1901.3
    # An unmeasured tail is not a Gaussian one — None, never a default True.
    assert unknown["tail_gaussian"] is None


def test_a_flat_topped_tail_is_ALSO_not_gaussian():
    """Negative excess kurtosis is as far from normal as positive. Measured per-file, several Verity
    streams sit at -0.9 to -1.1 (flat-topped) while the H10 is +1400 — the bound is two-sided because
    the failure is."""
    import nightqc

    assert nightqc.timing_uncertainty({"iqr_ms": 5.0, "excess_kurtosis": -1.1})["tail_gaussian"] is False


def test_a_zero_variance_sample_yields_no_kurtosis_rather_than_a_division():
    import nightqc

    j = nightqc.host_jitter([3.0] * 300)
    assert j is not None and j["excess_kurtosis"] is None
    assert nightqc.timing_uncertainty(j)["tail_gaussian"] is None


# ─── device_stamp_constant: an ABSENT measurement, told apart from a skewed one ──────────────────
#
# `clock_offset.estimate` refuses both as `implausible-skew`, because a stamp frozen at one value makes
# `delay = host - const`, whose slope is exactly 1e6 ppm. Measured over 470 streams / 5 real nights,
# 22 of the 23 refusals are the frozen case and only one is a real skew — so the two are worth telling
# apart, and the tests below pin that they ARE told apart in both directions.


def _write_frozen(path, meas, n=300, dev_ns=500_000_000_000):
    """Every packet reports the SAME device stamp while arrivals advance — the real Verity `ppi`."""
    w = PmdArrivalLogWriter(path, fsync=False)
    for i in range(n):
        w.write(_T0 + _dt.timedelta(milliseconds=77.0 * i), "dev", meas, dev_ns, dev_ns, 10)
    w.close()


def test_device_stamp_constant_needs_enough_packets_to_mean_anything():
    import nightqc

    assert nightqc.device_stamp_constant([7] * 199) is None
    assert nightqc.device_stamp_constant([7] * 200) is True


def test_device_stamp_constant_is_a_fact_about_the_stamps_that_exist():
    """`None` entries are absent readings, not evidence either way — they are dropped, not defaulted."""
    import nightqc

    assert nightqc.device_stamp_constant([7] * 200 + [None] * 50) is True
    assert nightqc.device_stamp_constant([None] * 250) is None
    assert nightqc.device_stamp_constant([7] * 199 + [8]) is False


def test_a_frozen_device_stamp_is_reported_as_absent_not_merely_refused(tmp_path):
    import nightqc

    _write_frozen(os.path.join(tmp_path, "Tepna_f_PMDARRIVAL.csv"), "ppi")
    row = nightqc.arrival_quality(str(tmp_path))[0]
    assert row["device_stamp_constant"] is True
    # the refusal is still the estimator's, unchanged -- this explains it, it does not replace it
    assert row["offset"]["ok"] is False
    assert row["offset"]["reason"] == "implausible-skew"
    # ⚠ AND THE LATTICE MUST REFUSE IT TOO. `device_axis_is_clock` is `not (quantised or frozen)`, and
    # the `quantised` half ALONE carries the ring (`_DURATION_S`) — so every other test is decided by
    # that term and the frozen one could be deleted unnoticed. This stream is frozen WITHOUT being
    # name-quantised, the Verity `ppi` case, which is the only input that exercises it. The diff-scoped
    # gate proved the gap: `bool(stamp_frozen)` -> `bool(None)` SURVIVED, i.e. the guard would have kept
    # working for the ring and silently stopped working for the stream it was written for.
    assert row["lattice"]["ok"] is False, row["lattice"]
    assert row["lattice"]["reason"] == "device-axis-not-a-clock"


def test_a_GENUINE_skew_is_refused_WITHOUT_being_called_absent(tmp_path):
    """The discriminating case: without it, `device_stamp_constant` could just be `not offset.ok`.

    The device clock here runs 20 % slow -- a real, advancing, badly-skewed clock. It must refuse for
    the same reason AND read `False`, or the new field is a synonym for the refusal rather than a
    diagnosis of it.
    """
    import nightqc

    w = PmdArrivalLogWriter(os.path.join(tmp_path, "Tepna_s_PMDARRIVAL.csv"), fsync=False)
    for i in range(300):
        dev_ns = 500_000_000_000 + i * 77_000_000
        w.write(_T0 + _dt.timedelta(milliseconds=77.0 * 1.2 * i), "dev", "ECG", dev_ns, dev_ns, 10)
    w.close()
    row = nightqc.arrival_quality(str(tmp_path))[0]
    assert row["offset"]["ok"] is False and row["offset"]["reason"] == "implausible-skew"
    assert row["device_stamp_constant"] is False, "an advancing clock must never read as absent"


def test_a_healthy_stream_reads_false_so_the_field_is_not_vacuously_true(tmp_path):
    import nightqc

    _write_sidecar(
        os.path.join(tmp_path, "Tepna_h2_PMDARRIVAL.csv"),
        "ECG",
        [400 + d for d in [0, 1, 2, 4, 7, 11, 18, 29, 47, 76] * 30],
    )
    row = nightqc.arrival_quality(str(tmp_path))[0]
    assert row["device_stamp_constant"] is False
    assert row["offset"]["ok"] is True


# ─── the diff-scoped mutation gate's survivors on arrival_quality ────────────────────────────────
#
# 12 mutants survived on lines changed by the `device_stamp_constant` work (#1405). Every one below
# is a real gap: the code was exercised, so it was COVERED, but nothing asserted what it produced —
# the shape this repo keeps rediscovering, a check that ran and examined nothing.


def _write_n_streams(path, streams, dev="Polar H10 X"):
    """`streams` is {meas: [phase_ms, ...]} for ONE device, all on a 1 s cadence."""
    w = PmdArrivalLogWriter(path, fsync=False)
    base = 500_000_000_000
    for meas, phases in streams.items():
        for i, ph in enumerate(phases):
            dev_ns = base + i * 1_000_000_000
            arr = _T0 + _dt.timedelta(milliseconds=(dev_ns - base) / 1e6 + ph)
            w.write(arr, dev, meas, dev_ns, dev_ns, 10)
    w.close()


def test_phase_grid_DIVIDES_by_the_bin_width_rather_than_multiplying():
    """Two samples 5 s apart share a 10 s bin. Multiplying would put them 50 bins apart.

    Every existing grid test used `bin_s` where * and / agree closely enough to pass, so the operator
    itself was never pinned.
    """
    import nightqc

    assert nightqc._phase_grid([(0.0, 1.0), (5000.0, 3.0)], 10) == {0: 2.0}


def test_the_jitter_summary_actually_REACHES_the_row(tmp_path):
    """`jitter: None` and `host_jitter(None)` both survived — nothing read the field."""
    import nightqc

    _write_sidecar(os.path.join(tmp_path, "Tepna_j1_PMDARRIVAL.csv"), "ECG", _bell(400))
    row = nightqc.arrival_quality(str(tmp_path))[0]
    assert isinstance(row["jitter"], dict), row["jitter"]
    assert row["jitter"]["n"] == row["rows"] - 1, "one diff per adjacent pair"
    assert row["jitter"]["iqr_ms"] > 0, "a bell of width 3000 cannot have a zero IQR"
    assert row["jitter"]["worst_ms"] >= row["jitter"]["p99_ms"]


def test_the_stability_curve_actually_REACHES_the_row(tmp_path):
    """Deleting the `allan.stability` call survived: the key was never read."""
    import nightqc

    _write_sidecar(os.path.join(tmp_path, "Tepna_s1_PMDARRIVAL.csv"), "ECG", _bell(400))
    row = nightqc.arrival_quality(str(tmp_path))[0]
    assert isinstance(row["stability"], dict), row["stability"]
    assert row["stability"]["ok"] is True, row["stability"]
    assert row["stability"]["taus"] > 0 and row["stability"]["tau_max"] > 0, row["stability"]


def test_the_transport_pair_is_the_two_DENSEST_streams(tmp_path):
    """`key=None` and a flipped sign both survived, so the density rule was never pinned.

    Three streams of one device: two dense, one sparse. Sorting by name instead picks the sparse one
    (it is alphabetically second); sorting ascending by length picks it first.
    """
    import nightqc

    a, b = _clock_plus_noise(n=900)
    _write_n_streams(os.path.join(tmp_path, "Tepna_d1_PMDARRIVAL.csv"), {"aaa": a, "mmm": _bell(200), "zzz": b})
    got = {r["meas"]: r.get("transport") for r in nightqc.arrival_quality(str(tmp_path))}
    assert got["aaa"] and got["zzz"], "the two DENSEST streams must be the pair"
    assert got["mmm"] is None, "the sparse stream must not be chosen over a denser one"
    assert got["aaa"]["partner"] == "zzz" and got["zzz"]["partner"] == "aaa"


def test_streams_of_EQUAL_density_are_broken_by_NAME_not_by_their_data(tmp_path):
    """The tie-break `s[0]` -> `s[1]` survived, and only an exact tie can distinguish them.

    Three equally dense streams: the rule takes the two alphabetically first. Breaking on the pair
    LIST instead orders by whichever stream happens to hold the smallest leading tuple, which here is
    `zzz` — a data-dependent choice that would silently vary with arrival noise.
    """
    import nightqc

    a, b = _clock_plus_noise(n=900)
    c = list(b)
    c[0] = -9999.0  # makes zzz's leading tuple the smallest, so a data tie-break picks it
    _write_n_streams(os.path.join(tmp_path, "Tepna_t1_PMDARRIVAL.csv"), {"aaa": a, "mmm": b, "zzz": c})
    got = {r["meas"]: r.get("transport") for r in nightqc.arrival_quality(str(tmp_path))}
    assert got["aaa"] and got["mmm"], "an exact tie must resolve by NAME"
    assert got["zzz"] is None, "the data must not decide which streams pair"


def test_device_stamp_constant_reads_the_FIRST_stamp_and_survives_a_single_one():
    """`first = xs[0]` -> `xs[1]` survived the diff-scoped gate, and it is ALMOST equivalent.

    Over 4006 probes at the default `min_n` nothing distinguishes them, and the argument says why: if
    `xs[0] == xs[1]` the two are identical by substitution, and if they differ BOTH return False. So no
    input at `min_n=200` can tell them apart.

    The parameter is what separates them. `min_n` is public, and at `min_n=1` a one-element series is
    trivially constant — the original says so, the mutant raises IndexError reaching for a second stamp
    that the guard never promised. Filing this as equivalent would have been a false claim in the
    ledger, which is the one entry that can hide a real defect.
    """
    import nightqc

    assert nightqc.device_stamp_constant([7], min_n=1) is True
    assert nightqc.device_stamp_constant([7, 7], min_n=2) is True
    assert nightqc.device_stamp_constant([7, 8], min_n=2) is False


def _write_dev_streams(path, per_device):
    """`per_device` is {device: {meas: (start_offset_s, [phase_ms, ...])}}, all on a 1 s cadence."""
    w = PmdArrivalLogWriter(path, fsync=False)
    base = 500_000_000_000
    for dev, streams in per_device.items():
        for meas, (off_s, phases) in streams.items():
            for i, ph in enumerate(phases):
                dev_ns = base + int(off_s * 1e9) + i * 1_000_000_000
                arr = _T0 + _dt.timedelta(milliseconds=(dev_ns - base) / 1e6 + ph)
                w.write(arr, dev, meas, dev_ns, dev_ns, 10)
    w.close()


def test_a_device_that_cannot_be_paired_does_not_STOP_the_devices_after_it(tmp_path):
    """`continue` -> `break` survived: no fixture had a skipped device FOLLOWED by a usable one.

    Two skip reasons reach that loop — a device with only one stream, and a pair whose windows do not
    overlap so `transport_share` returns None. Both are exercised here, each ahead of a device that
    must still be reported.
    """
    import nightqc

    a, b = _clock_plus_noise(n=900)
    _write_dev_streams(
        os.path.join(tmp_path, "Tepna_c1_PMDARRIVAL.csv"),
        {
            "AAA lonely": {"ecg": (0, _bell(300))},  # one stream -> skipped
            "BBB disjoint": {"ecg": (0, a), "acc": (1_000_000, b)},  # no shared bins -> share None
            "CCC good": {"ecg": (0, a), "acc": (0, b)},  # must still be reached
        },
    )
    got = {(r["device"], r["meas"]): r.get("transport") for r in nightqc.arrival_quality(str(tmp_path))}
    assert got[("CCC good", "ecg")], "a device after two skipped ones must still be paired"
    assert got[("CCC good", "acc")]
    assert got[("BBB disjoint", "ecg")] is None, "non-overlapping windows share nothing"
    assert got[("AAA lonely", "ecg")] is None


def test_the_budget_is_asked_for_the_curve_s_OWN_optimal_tau(tmp_path):
    """Three mutants of `tau_s=(stab or {}).get("optimal_tau")` survived — all of them send None.

    `timing_uncertainty` is tested directly and knows a missing tau makes `free_run` None. What was
    untested is the WIRING: that `arrival_quality` hands it the tau its own stability curve chose. The
    second assertion is the discriminating one — it shows the argument changes the answer, so passing
    None is observable rather than merely different-looking.
    """
    import nightqc

    _write_sidecar(os.path.join(tmp_path, "Tepna_u1_PMDARRIVAL.csv"), "ECG", _bell(400))
    row = nightqc.arrival_quality(str(tmp_path))[0]
    tau = row["stability"]["optimal_tau"]
    assert tau, row["stability"]
    assert row["u_time"]["free_run"] is not None, row["u_time"]
    starved = nightqc.timing_uncertainty(
        row["jitter"], quantised=row["quantised"], stability=row["stability"], tau_s=None
    )
    assert starved["free_run"] is None, "a tau-less budget must not still report a free-run term"


# ─── connection_lattice: the BLE connection interval, recovered from arrival stamps ──────────────


def _lattice_series(step, reach, noise, n, seed=2):
    """Delays whose DIFFERENCES land on a `step` lattice — what a connection-event delivery looks like."""
    import random

    r = random.Random(seed)
    out = [0.0]
    for _ in range(n):
        out.append(out[-1] + step * r.randint(-reach, reach) + r.gauss(0, noise))
    return out


def test_connection_lattice_recovers_a_planted_period():
    import nightqc

    for step in (7.5, 12.5, 30.0, 45.0):
        got = nightqc.connection_lattice(_lattice_series(step, 8, step / 20.0, 2500))
        assert got, step
        assert abs(got["period_ms"] - step) / step < 0.01, (step, got)
        assert got["R"] > 0.5, got


def test_connection_lattice_is_QUIET_on_continuous_delay():
    """ANTI-VACUITY: without this the scan reports its favourite period on any input at all."""
    import nightqc
    import random

    r = random.Random(9)
    walk = [0.0]
    for _ in range(2500):
        walk.append(walk[-1] + r.gauss(0, 40))
    got = nightqc.connection_lattice(walk)
    assert got and got["R"] < 0.25, got


def test_the_period_cannot_EXCEED_the_spread_it_is_measured_over():
    """The failure that a planted test caught: an unguarded scan returned its own upper bound.

    One period covering the whole support gives every value the same phase, so R is trivially ~1. The
    guard caps the period at spread/CK_LATTICE_MIN_CYCLES, and a 12.5 ms lattice on a deliberately
    narrow support is then recovered as 12.5 rather than as the edge of the search range.
    """
    import nightqc

    got = nightqc.connection_lattice(_lattice_series(12.5, 4, 0.6, 2500))
    assert got and abs(got["period_ms"] - 12.5) < 0.4, got


def test_the_lattice_reported_is_the_FUNDAMENTAL_not_a_submultiple():
    """Every multiple of 45 is a multiple of 22.5 and 15, so submultiples score high by construction.

    Reporting one would understate the granularity by an integer factor.
    """
    import nightqc

    got = nightqc.connection_lattice(_lattice_series(45.0, 8, 2.0, 2500))
    assert got and abs(got["period_ms"] - 45.0) < 1.0, got


def test_connection_lattice_refuses_a_series_too_short_to_say():
    import nightqc

    assert nightqc.connection_lattice(_lattice_series(30.0, 6, 1.0, 100)) is None
    assert nightqc.connection_lattice([]) is None


def test_a_delay_with_no_spread_at_all_yields_no_lattice():
    """A constant delay has no support, so `hi <= lo` and there is nothing to scan."""
    import nightqc

    assert nightqc.connection_lattice([5.0] * 400) is None


def test_the_lattice_reaches_the_row(tmp_path):
    import nightqc

    _write_sidecar(os.path.join(tmp_path, "Tepna_L1_PMDARRIVAL.csv"), "ECG", _bell(400))
    row = nightqc.arrival_quality(str(tmp_path))[0]
    assert "lattice" in row


def test_the_period_is_MEASURED_not_drawn_from_a_table_of_known_intervals():
    """The interval is NEGOTIATED per connection, so a different adapter gives a different answer.

    The corpus happens to show 45 ms (H10) and 30 ms (Verity). If either were baked in as a default or
    a candidate list, this would still pass on those two and fail here — so the planted values are
    deliberately intervals the corpus never contains, including one that is not a round number of
    milliseconds.
    """
    import nightqc

    for step in (26.25, 48.75, 18.75, 3.75):
        got = nightqc.connection_lattice(_lattice_series(step, 8, step / 20.0, 2500))
        assert got, step
        assert abs(got["period_ms"] - step) / step < 0.01, (step, got)
        assert abs(got["ble_units"] - round(got["ble_units"])) < 0.05, (step, got)


def test_a_changed_adapter_changes_the_reported_period(tmp_path):
    """The property that makes this worth recording per session rather than documenting once."""
    import nightqc

    a = nightqc.connection_lattice(_lattice_series(30.0, 8, 1.0, 2500))
    b = nightqc.connection_lattice(_lattice_series(45.0, 8, 1.0, 2500))
    assert abs(a["period_ms"] - 30.0) < 0.6 and abs(b["period_ms"] - 45.0) < 0.9, (a, b)
    assert b["period_ms"] > a["period_ms"] * 1.3, "the two links must not report the same interval"


def test_the_lattice_REFUSES_a_device_axis_that_is_not_a_clock():
    """`delays` is `host - device`; differencing removes the device cadence only if there WAS one.

    On a drawn axis the subtraction injects the device's own quantum instead, so the scan measures
    something other than the link. The O2Ring is the reason: 19 of its 28 streams have a frozen stamp
    and the other 9 a 1 s counter — not one has a clock — and the scan was reporting 6.30 BLE units,
    a non-integer, at R 0.52.
    """
    import nightqc

    series = _lattice_series(30.0, 8, 1.0, 2500)
    assert nightqc.connection_lattice(series)["ok"] is True
    ref = nightqc.connection_lattice(series, device_axis_is_clock=False)
    assert ref["ok"] is False and ref["reason"] == "device-axis-not-a-clock"
    assert "period_ms" not in ref, "a refusal must not hand back a number to spend"


def test_a_quantised_ring_stream_gets_no_lattice_but_a_polar_stream_does(tmp_path):
    """The refusal has to reach the row through arrival_quality, keyed on the axis it already knows."""
    import nightqc

    _write_sidecar(
        os.path.join(tmp_path, "Tepna_R1_PMDARRIVAL.csv"),
        "OXYLIVE_DURATION_S",
        [400 + 1000 * (i % 3) for i in range(600)],
    )
    _write_sidecar(os.path.join(tmp_path, "Tepna_R2_PMDARRIVAL.csv"), "ECG", _bell(600))
    got = {r["meas"]: r["lattice"] for r in nightqc.arrival_quality(str(tmp_path))}
    assert got["OXYLIVE_DURATION_S"]["ok"] is False
    assert got["OXYLIVE_DURATION_S"]["reason"] == "device-axis-not-a-clock"
    assert got["ECG"] is None or got["ECG"]["ok"] is True


# ─── tau0_uniformity reaches the row — is a single tau0 a fair label for this series? ────────────


def test_tau0_uniformity_reaches_the_row_and_is_not_fabricated(tmp_path):
    """`_tau0_of` hands `allan.stability` the MEAN packet interval, and every estimator there then
    treats the samples as evenly spaced by it. This publishes whether that was ever true.

    Measured over the real corpus once wired: H10 ecg 1.04, H10 acc 0.98-0.99, Verity ppg 0.87-1.23,
    Verity ppi 0.52-0.97, O2Ring 1.00-1.01 — so the assertion here is the SHAPE and the refusal, not a
    threshold. `classify`'s noise type is immune to a uniform tau rescale; `optimal_tau` and
    `_TDEV_TAU_S` comparisons are not.
    """
    import nightqc

    _write_sidecar(os.path.join(tmp_path, "Tepna_u2_PMDARRIVAL.csv"), "ECG", _bell(400))
    row = nightqc.arrival_quality(str(tmp_path))[0]
    u = row["tau0_uniformity"]
    assert isinstance(u, dict), u
    assert set(u) == {"ratio", "median", "max_gap", "n"}, u
    assert u["n"] > 0 and u["median"] > 0
    assert u["ratio"] > 0 and u["max_gap"] >= 1.0, u
    # ⚠ PINS THE COLUMN. `pairs` is (host_ms, delay_ms, device_ns) and it must be fed the SAMPLE
    # INSTANTS, not the delays. Both are floats of plausible size, so a wrong-column wiring returns
    # a well-formed answer about the wrong quantity — the defect shape this repo keeps finding.
    # The fixture writes packets 77 ms apart, so the median interval IS the cadence; the delay
    # column measures 1 on the same input. Without this the mutation survives.
    assert 60.0 < u["median"] < 100.0, ("median is not the packet cadence — wrong column?", u)


def test_a_stream_too_short_to_have_a_spacing_reports_None_not_a_fake_1_0(tmp_path):
    """The refusal has to survive the trip to the row. "Perfectly uniform" would be a claim about an
    axis that is not there — and 1.0 is the value a reader would least question.

    Exercised on the real corpus: 4 of 1008 rows take this path.
    """
    import nightqc

    _write_sidecar(os.path.join(tmp_path, "Tepna_u3_PMDARRIVAL.csv"), "ECG", [400.0, 401.0])
    rows = nightqc.arrival_quality(str(tmp_path))
    if rows:
        assert rows[0]["tau0_uniformity"] is None, rows[0]["tau0_uniformity"]
    else:
        T = None  # the whole row was refused earlier, which is also a refusal
        assert T is None


def test_ratio_and_max_gap_are_kept_SEPARATE_because_they_disagree(tmp_path):
    """The case both numbers exist for, and it is real: H10 acc measures ratio 0.98 — apparently even
    — with a max_gap of 9.9x. Collapsing them into one score loses exactly that stream.
    """
    import allan

    even_with_one_stall = [0.0] + [float(i) for i in range(1, 60)] + [110.0]
    u = allan.tau0_uniformity(even_with_one_stall)
    assert u is not None
    assert abs(u["ratio"] - 1.0) < 0.9, u  # the mean barely moves
    assert u["max_gap"] >= 5.0, u  # the peak does


# ── B3 · THE DEVICE STAMP IS A COUNTER, NOT AN EPOCH-MS ────────────────────────────────────────────
#
# The two columns are anchored differently and BOTH anchors had to be read off the producer before
# either of these tests could be written:
#   * `last_sensor_ns` counts nanoseconds from 2000-01-01 **UTC** — `capture.py:_utcnow` states it
#     outright ("Device clocks are set in UTC ... so skew is measured against UTC") and `_POLAR_EPOCH`
#     is naive-UTC to match.
#   * `Phone timestamp` is naive **LOCAL** civil time — `writers._phone_ts` ("Do not pass a UTC
#     instant") and the write site passes `_now()`, not `_utcnow()`.
# So the delay is `local-civil-as-true-epoch - (UTC-2000 + ns)`. Before the fix the device side was
# spent as if it were already epoch-ms, which put the 1970->2000 delta — 946 684 800 000 ms — into
# every delay. That is not a subtle bias: it is a confident number thirty years wrong, and nothing in
# the old fixtures could see it, because `_T0` is 2026 while `_BASE_NS` is 500 s — so they only ever
# exercised the SPREAD of the delay and never its absolute value.
_POLAR_EPOCH_UTC = _dt.datetime(2000, 1, 1, tzinfo=_dt.timezone.utc)


def _sidecar_at_true_instants(path, meas, start_utc, delays_ms, step_ms=500.0, device="dev"):
    """Rows whose device counter and host stamp describe the SAME instant, plus a known delay.

    Written through the REAL `PmdArrivalLogWriter`, and the host stamp is converted to system-local
    civil time exactly as `_now()` would have produced it — so the fixture stays faithful under any
    `TZ` rather than only under UTC, where the epoch bug and the correct code agree.
    """
    w = PmdArrivalLogWriter(path, fsync=False)
    for i, extra in enumerate(delays_ms):
        inst = start_utc + _dt.timedelta(milliseconds=i * step_ms)
        dev_ns = int(round((inst - _POLAR_EPOCH_UTC).total_seconds() * 1e9))
        arrival_local = (inst + _dt.timedelta(milliseconds=extra)).astimezone().replace(tzinfo=None)
        w.write(arrival_local, device, meas, dev_ns, dev_ns, 10)
    w.close()


def test_the_device_counter_is_offset_from_the_polar_epoch_not_from_1970(tmp_path):
    """The certified offset must be the LINK delay, not the delay plus thirty years.

    Asserted as an absolute bound rather than a spread: 946 684 800 000 survives every spread-based
    check, because adding a constant to every row moves none of them relative to each other. This is
    the assertion the old fixtures could not make.
    """
    import nightqc

    _sidecar_at_true_instants(
        os.path.join(tmp_path, "Tepna_B3_PMDARRIVAL.csv"),
        "ECG",
        _dt.datetime(2026, 8, 11, 22, 0, tzinfo=_dt.timezone.utc),
        [250 + d for d in [0, 1, 2, 4, 7, 11, 18, 29, 47, 76] * 30],
    )
    rows = nightqc.arrival_quality(str(tmp_path))
    assert len(rows) == 1, rows
    off = rows[0]["offset"]
    assert off.get("ok") is not False, off
    assert off["offset_ms"] is not None, "the two estimators must agree on a clean synthetic link"
    assert 200.0 < off["offset_ms"] < 400.0, off["offset_ms"]
    # The bug's signature, stated as its own bound so a regression names itself.
    assert off["offset_ms"] < 1e6, f"the 1970->2000 delta is still in the delay: {off['offset_ms']}"


def test_a_zero_device_counter_is_absence_and_never_the_year_2000(tmp_path):
    """`0` is a legal counter value, so it cannot be nulled by range — but `_POLAR_EPOCH + 0` is a
    REAL instant, so spending it fabricates a 26-year delay out of a stamp that was never measured.

    Not hypothetical: `arrival_quality`'s own docstring records every Verity `ppi` stream carrying
    `last_sensor_ns` literally 0 for all 4864 packets. The row is DROPPED rather than re-paired
    against `first_sensor_ns`, and that is deliberate — mixing the two pairings inside one stream
    splits the population the offset is estimated over. Absent is absent.
    """
    import nightqc

    p = os.path.join(tmp_path, "Tepna_B3zero_PMDARRIVAL.csv")
    w = PmdArrivalLogWriter(p, fsync=False)
    for i in range(400):
        inst = _dt.datetime(2026, 8, 11, 22, 0, tzinfo=_dt.timezone.utc) + _dt.timedelta(seconds=i)
        w.write(inst.astimezone().replace(tzinfo=None), "dev", "PPI", 0, 0, 10)
    w.close()
    assert nightqc.arrival_quality(str(tmp_path)) == [], (
        "a stream whose device counter is 0 throughout has no arrival pair to report"
    )


# ─── WHICH EPOCH THE DEVICE COUNTER READ (2026-09-27) ────────────────────────────────────────────
# The companion to `clock_offset`'s `implausible-offset` refusal: the refusal declines the number, this
# says WHY. Annotation, not a refusal of the night — §∅ owner ruling 2026-09-17, the signal is
# continuous and fully covered, the clock is merely wrong. Measured over the corpus: the H10 read its
# 2019 firmware default on 7 of 44 nights and those nights published a 7.74-year offset as ok:true.

_FIRMWARE_DEFAULT_NS = int(
    round((_dt.datetime(2019, 1, 1, tzinfo=_dt.timezone.utc) - _POLAR_EPOCH_UTC).total_seconds() * 1e9)
)


def test_a_firmware_default_epoch_is_NAMED_and_its_offset_refused(tmp_path):
    """THE PLANT, in the real shape: the H10's counter reads 2019 while the host reads 2026."""
    import nightqc

    _write_sidecar(
        os.path.join(tmp_path, "Tepna_fw_PMDARRIVAL.csv"),
        "ECG",
        [400 + d for d in [0, 1, 2, 4, 7, 11, 18, 29, 47, 76] * 30],
        base_ns=_FIRMWARE_DEFAULT_NS,
    )
    row = nightqc.arrival_quality(str(tmp_path))[0]
    assert row["device_epoch"]["state"] == "firmware-default", row["device_epoch"]
    assert row["device_epoch"]["device_time_first"].startswith("2019-01-01"), row["device_epoch"]
    assert row["offset"]["ok"] is False and row["offset"]["reason"] == "implausible-offset", row["offset"]
    assert row["offset"]["cause"] == "firmware-default", (
        "the cause travels ON the refusal, so a consumer reading only `offset` still learns it"
    )


def test_a_plausible_epoch_leaves_the_night_exactly_as_it_was(tmp_path):
    """THE CONTROL. A healthy 2026 counter: the state says so, the offset certifies, and the VALUE is
    the planted one — the refusal must not reach a real link."""
    import nightqc

    _write_sidecar(
        os.path.join(tmp_path, "Tepna_ok_PMDARRIVAL.csv"),
        "ECG",
        [400 + d for d in [0, 1, 2, 4, 7, 11, 18, 29, 47, 76] * 30],
    )
    row = nightqc.arrival_quality(str(tmp_path))[0]
    assert row["device_epoch"]["state"] == "plausible", row["device_epoch"]
    assert row["device_epoch"]["switched_at"] is None
    assert row["offset"]["ok"] is True and "cause" not in row["offset"], row["offset"]
    assert abs(row["offset"]["offset_ms"] - (400.0 - 69.0)) < 1.0, row["offset"]


def test_a_DURATION_S_pseudo_stream_says_it_was_never_a_clock(tmp_path):
    """The O2Ring case, live on every night since 2026-09-13: `_DURATION_S`'s "device stamp" is an
    elapsed count, so differencing it against a host epoch was never an offset. `quantised` already
    refuses the FLOOR; this names the reason and the offset is refused too."""
    import nightqc

    _write_sidecar(
        os.path.join(tmp_path, "Tepna_du_PMDARRIVAL.csv"),
        "OXYLIVE_DURATION_S",
        [400 + d for d in [0, 1, 2, 4, 7, 11, 18, 29, 47, 76] * 30],
        base_ns=500_000_000_000,
    )  # a duration, deliberately not an epoch
    row = nightqc.arrival_quality(str(tmp_path))[0]
    assert row["quantised"] is True
    assert row["device_epoch"]["state"] == "duration-not-an-offset", row["device_epoch"]
    assert row["offset"]["ok"] is False and row["offset"]["cause"] == "duration-not-an-offset"


def test_a_frozen_counter_at_the_epoch_base_reads_unset_base(tmp_path):
    """The Verity PPI shape: the counter never left 2000-01-01, which is not a clock reading at all.
    `device_stamp_constant` already flags the frozen stamp; the epoch state names what it means."""
    import nightqc

    _write_frozen(os.path.join(tmp_path, "Tepna_fz_PMDARRIVAL.csv"), "PPI")
    row = nightqc.arrival_quality(str(tmp_path))[0]
    assert row["device_stamp_constant"] is True
    assert row["device_epoch"]["state"] == "unset-base", row["device_epoch"]


def test_a_counter_that_changes_epoch_MID_STREAM_reports_the_boundary(tmp_path):
    """`switched_at`, and it is honest about being unobserved. The two corpus nights that carry both
    epochs (2026-08-15, 2026-08-23) do so across separate CONNECTIONS — each sidecar is internally
    consistent — so a within-stream switch has never been seen on the box. It is reachable in principle,
    because a resync can land on a live connection, so the field exists and this is what it would say."""
    import nightqc

    w = PmdArrivalLogWriter(os.path.join(tmp_path, "Tepna_sw_PMDARRIVAL.csv"), fsync=False)
    for i in range(300):
        base = _FIRMWARE_DEFAULT_NS if i < 150 else _BASE_NS  # the resync lands at packet 150
        dev_ns = base + (i % 150) * 77_000_000
        arr = _T0 + _dt.timedelta(milliseconds=i * 77.0 + 400.0)
        w.write(arr, "dev", "ECG", dev_ns, dev_ns + 69_000_000, 10)
    w.close()
    row = nightqc.arrival_quality(str(tmp_path))[0]
    ep = row["device_epoch"]
    assert ep["state"] == "firmware-default" and ep["switched_to"] == "plausible", ep
    assert ep["switched_at"] is not None, ep


def test_nothing_measured_means_no_epoch_claim():
    """∅ — an empty stream is not a plausible one."""
    import nightqc

    assert nightqc.device_epoch_state([], quantised=False, stamp_frozen=False) is None


# ---------------------------------------------------------------------------------------------------
# `device_epoch_state` AT ITS OWN BOUNDARY, called directly.
#
# The plants above drive it through `arrival_quality` on a written sidecar, which is the shape the box
# produces — and every variant of the bound classifies a 2019 reading the same way, because 7.7 years is
# far from every candidate line. These call the classifier with the differences either side of the line.
# ---------------------------------------------------------------------------------------------------


def _epoch_pairs(diff_ms, *, host_ms=1_790_000_000_000.0, dev_ns=0, n=3):
    """`(host_ms, diff_ms, dev_ns)` — the tuple `device_epoch_state` consumes, with no file behind it."""
    return [(host_ms + i * 1000.0, diff_ms, dev_ns) for i in range(n)]


def test_hours_out_is_a_drift_or_a_timezone_not_a_wrong_epoch():
    """27 hours of difference is a zone blunder, a stale RTC or a long uncorrected drift; the night keeps
    its offset and `clock_offset` certifies it. The bound is a year in MILLISECONDS — the same constant
    divided instead of multiplied lands at 31.5 s and would call this stream a firmware default, i.e.
    would name an epoch fault on a device whose epoch is fine."""
    import nightqc

    st = nightqc.device_epoch_state(_epoch_pairs(1.0e8), quantised=False, stamp_frozen=False)
    assert st["state"] == "plausible", st


def test_exactly_a_year_is_plausible_and_half_a_part_per_thousand_more_is_not():
    """The same `<=` boundary `clock_offset`'s `>` refuses on, asserted from the annotating side: the two
    halves of this fix must agree about which reading is the last admitted one, or a night gets an epoch
    name with no refusal beside it (or the reverse)."""
    import clock_offset
    import nightqc

    at = nightqc.device_epoch_state(
        _epoch_pairs(clock_offset.CLOCK_IMPLAUSIBLE_S * 1000.0), quantised=False, stamp_frozen=False
    )
    assert at["state"] == "plausible", at
    over = nightqc.device_epoch_state(
        _epoch_pairs(clock_offset.CLOCK_IMPLAUSIBLE_S * 1000.5), quantised=False, stamp_frozen=False
    )
    assert over["state"] == "firmware-default", over


def test_the_device_time_is_UTC_whatever_zone_the_READER_sits_in():
    """Clock Contract §5: a device time is formatted from UTC fields and carries a `Z`, so two readers in
    two zones quote one stamp. Both the rig and CI happen to run UTC, where dropping the `timezone.utc`
    argument changes nothing at all and a test that trusts the ambient zone proves nothing — so this one
    moves the zone, and a local-time reading would print 2018-12-31 under a `Z` it has no right to."""
    import time
    import nightqc

    old = os.environ.get("TZ")
    os.environ["TZ"] = "America/New_York"
    time.tzset()
    try:
        st = nightqc.device_epoch_state(
            _epoch_pairs(0.0, dev_ns=_FIRMWARE_DEFAULT_NS), quantised=False, stamp_frozen=False
        )
        assert st["device_time_first"] == "2019-01-01T00:00:00Z", st
    finally:
        if old is None:
            os.environ.pop("TZ", None)
        else:
            os.environ["TZ"] = old
        time.tzset()


def test_the_switch_is_stamped_at_the_HOST_instant_of_that_packet():
    """`switched_at` answers WHEN the counter changed epoch, so it reads that packet's host clock. The
    column beside it is the difference that classified the packet — a duration, never a time of day — and
    the seconds it is built from are host ms, so both of those substitutions land on a different minute
    in every zone, not only in this one."""
    import nightqc

    pairs = _epoch_pairs(0.0, n=1) + [(1_790_000_000_000.0, 4.0e10, 0)]
    st = nightqc.device_epoch_state(pairs, quantised=False, stamp_frozen=False, offset_sec=0.0)
    assert st["state"] == "plausible" and st["switched_to"] == "firmware-default", st
    assert st["switched_at"] == nightqc._hhmm(1_790_000_000_000.0 / 1000.0), st
    for wrong in (4.0e10 / 1000.0, 1_790_000_000_000.0 / 1001.0):
        assert st["switched_at"] != nightqc._hhmm(wrong), (st, wrong)


# ---------------------------------------------------------------------------------------------------
# ROW-LEVEL GUARDS AND PUBLISHED PRECISION, written field by field.
#
# `_write_sidecar` goes through the real writer, which always emits every column and stamps at 1 ms.
# These rows are written by hand because what is under test is what happens to a row the writer would
# never produce — a missing column, a zero counter, a sub-millisecond device stamp.
# ---------------------------------------------------------------------------------------------------

_RAW_HDR = "Phone timestamp;device;meas;first_sensor_ns;last_sensor_ns;n_samples"


def _raw_sidecar(path, rows):
    """`rows` are already-formatted field lists, so a field can be absent rather than empty."""
    with open(path, "w", newline="") as fh:
        fh.write(_RAW_HDR + "\n")
        for r in rows:
            fh.write(";".join(r) + "\n")


def _stamp(dev_ns, extra_ms, base_ns=None):
    """The host stamp a packet carrying `dev_ns` would get, `extra_ms` late. 1 ms in the text, as the
    writer emits it — a sub-ms delay has to be planted on the DEVICE side, which has ns resolution."""
    base_ns = _BASE_NS if base_ns is None else base_ns
    arr = _T0 + _dt.timedelta(milliseconds=(dev_ns - base_ns) / 1e6 + extra_ms)
    return arr.strftime("%Y-%m-%dT%H:%M:%S.") + "%03d" % (arr.microsecond // 1000)


def test_a_row_lacking_last_sensor_ns_falls_back_to_the_FIRST(tmp_path):
    """The packet-fill argument in the docstring says pair against the last sample. The fallback exists
    because the ring's writer fills both columns identically and a row must not be DROPPED for lacking a
    column its own device never writes — so an empty `last` is not an absent measurement, it is a
    measurement to read from the other column. `or` and not `and`: chaining `and ""` makes the fallback
    evaluate to empty and drops every such row silently, which is the whole night for that stream."""
    import nightqc

    rows = [
        (_stamp(_BASE_NS + i * 77_000_000, 400.0), "dev", "ECG", str(_BASE_NS + i * 77_000_000), "", "10")
        for i in range(120)
    ]
    _raw_sidecar(os.path.join(tmp_path, "Tepna_fb_PMDARRIVAL.csv"), rows)
    out = nightqc.arrival_quality(str(tmp_path))
    assert len(out) == 1 and out[0]["rows"] == 120, out


def test_a_zero_counter_row_is_SKIPPED_and_does_not_abandon_the_file(tmp_path):
    """§∅ and the docstring's own measurement: the Verity's `ppi` stream carries `last_sensor_ns` 0 on
    all 4864 packets and the ring writes zeros too, so a zero row is the COMMON case, not a torn tail.
    `continue`, never `break` — breaking would silently truncate the night at the first zero and report
    the prefix as if it were the whole recording. The sentinel is 0: a counter of 1 ns is absurd but it
    is a reading, and a guard that swallowed it would be deciding by plausibility, not by absence."""
    import nightqc

    rows = []
    for i in range(122):
        dev_ns = _BASE_NS + i * 77_000_000
        ns = {0: "0", 1: "1"}.get(i, str(dev_ns))  # row 0 absent, row 1 the 1 ns edge
        rows.append((_stamp(dev_ns, 400.0), "dev", "ECG", ns, ns, "10"))
    _raw_sidecar(os.path.join(tmp_path, "Tepna_z_PMDARRIVAL.csv"), rows)
    out = nightqc.arrival_quality(str(tmp_path))
    assert len(out) == 1, out
    assert out[0]["rows"] == 121, ("the zero row is dropped and every later row still measured", out)


def test_the_floor_verdict_and_its_spread_are_pinned_AT_five_milliseconds(tmp_path):
    """`floor_ok` is `spread < 5.0` — a spread OF exactly 5 ms is already a smear, and the number beside
    it is published at 0.1 ms. Both are read by a consumer deciding whether to spend the floor as an
    offset, so both are contract: the quantile is `vals[int(0.01*n)]`, which these rows place exactly."""
    import nightqc

    for label, spread_ms, ok, published in (("at", 5.0, False, 5.0), ("under", 4.55, True, 4.6)):
        d = os.path.join(tmp_path, label)
        os.mkdir(d)
        rows = []
        for i in range(200):
            #  the two lowest delays coincide, the third sits `spread_ms` above: spread = v[2] - v[0]
            extra = 400.0 + (0.0 if i < 2 else spread_ms + (i - 2) * 3.0)
            dev_ns = _BASE_NS + i * 77_000_000
            # the fraction rides on the DEVICE counter, which has ns resolution; the stamp has ms
            frac_ns = int(round((extra % 1.0) * 1e6))
            rows.append(
                (
                    _stamp(dev_ns, extra - (extra % 1.0)),
                    "dev",
                    "ECG",
                    str(dev_ns - frac_ns),
                    str(dev_ns - frac_ns),
                    "10",
                )
            )
        _raw_sidecar(os.path.join(d, "Tepna_f_PMDARRIVAL.csv"), rows)
        got = nightqc.arrival_quality(d)[0]
        assert got["floor_ok"] is ok, (label, got)
        assert got["floor_spread_ms"] == published, (label, got)


def test_the_rings_quantum_reaches_the_uncertainty_budget(tmp_path):
    """`u_time`'s quantum term is the stamp resolution over sqrt(12) — 1 ms for a Polar stream and 1 s
    for the ring's `_DURATION_S` axis, three orders apart. `quantised` is what tells it which, so a
    dropped or nulled argument charges the ring a millisecond of quantisation it does not have and the
    budget reads three orders too tight on exactly the stream whose axis is coarsest."""
    import nightqc

    _write_sidecar(
        os.path.join(tmp_path, "Tepna_q_PMDARRIVAL.csv"),
        "OXYLIVE_DURATION_S",
        [400 + d for d in [0, 1, 2, 4, 7, 11, 18, 29, 47, 76] * 30],
    )
    got = nightqc.arrival_quality(str(tmp_path))[0]
    assert got["quantised"] is True, got
    ring = got["u_time"]["components_ms"]["quantum"]
    assert ring > 100.0, ("the ring's 1 s axis, not a 1 ms stamp", got["u_time"])


def test_an_unreadable_arrival_file_names_ITSELF_and_keeps_its_traceback(tmp_path, caplog):
    """Every stream inside a lost file vanishes from the report, and an absent stream reads exactly like
    one that was never recorded — so this warning is the only evidence the night was incomplete. It has
    to say WHICH file (a report with several sidecars is otherwise unactionable) and carry the traceback
    (a permission error and a torn mount need different fixes)."""
    import logging
    import nightqc

    os.mkdir(os.path.join(tmp_path, "Tepna_dir_PMDARRIVAL.csv"))  # a directory: open() raises OSError
    with caplog.at_level(logging.WARNING, logger="nightqc"):
        assert nightqc.arrival_quality(str(tmp_path)) == []
    recs = [r for r in caplog.records if "arrival file" in r.getMessage()]
    assert len(recs) == 1, caplog.records
    assert "Tepna_dir_PMDARRIVAL.csv" in recs[0].getMessage(), recs[0].getMessage()
    assert recs[0].exc_info is not None and issubclass(recs[0].exc_info[0], OSError), recs[0].exc_info


def test_each_stream_is_told_its_OWN_adev_and_not_its_PARTNERS(tmp_path):
    """`adev` is published beside `corr` "for scale", and the scale meant is that stream's own.

    The symmetry test above asserts the two values DIFFER, which stays true when the labelling is
    swapped — both records simply receive each other's magnitude, and `corr`, `gcov` and `partner` all
    still read correctly. So the plant has to make the right answer knowable without reference to the
    implementation: a planted 4x noise ratio means the noisier stream must carry the larger number.
    """
    import nightqc

    a, b = _clock_plus_noise()
    b = [v * 4.0 for v in b]  # `acc` is the noisy one, by construction
    _write_two_streams(os.path.join(tmp_path, "Tepna_own_PMDARRIVAL.csv"), a, b)
    rows = {r["meas"]: r["transport"] for r in nightqc.arrival_quality(str(tmp_path)) if r.get("transport")}
    assert set(rows) == {"ecg", "acc"}, rows
    assert rows["acc"]["adev"] > 2.0 * rows["ecg"]["adev"], rows


def test_a_sidecar_whose_HEADER_omits_the_identity_columns_is_reported_UNNAMED(tmp_path):
    """The `.get` defaults for `device` and `meas` are reachable only this way. `DictReader` gives a
    SHORT row the key with a `None` value, so the default is taken when the column is missing from the
    header — a per-file property, never a per-row one.

    Such a file still carries real arrival stamps and a real device counter, so the module's own rule
    applies: a dropped row publishes nothing, and reporting a stream that cannot be named is more honest
    than discarding the measurement or crashing on a `None` where a name was expected. The identity is
    then visibly EMPTY rather than invented, which is what a reader needs to see.
    """
    import nightqc

    rows = []
    for i in range(120):
        dev_ns = _BASE_NS + i * 77_000_000
        rows.append((_stamp(dev_ns, 400.0), str(dev_ns), str(dev_ns), "10"))
    with open(os.path.join(tmp_path, "Tepna_anon_PMDARRIVAL.csv"), "w", newline="") as fh:
        fh.write("Phone timestamp;first_sensor_ns;last_sensor_ns;n_samples\n")
        for r in rows:
            fh.write(";".join(r) + "\n")
    got = nightqc.arrival_quality(str(tmp_path))
    assert len(got) == 1, got
    assert got[0]["device"] == "" and got[0]["meas"] == "", got[0]
    assert got[0]["rows"] == 120 and got[0]["quantised"] is False, got[0]


def test_the_sidecar_is_read_as_UTF8_WHATEVER_the_boxs_locale_is(tmp_path):
    """A renamed sensor puts non-ASCII in the `device` column, and `errors="replace"` means a read under
    the wrong codec does not raise — it silently substitutes U+FFFD, so the stream is reported under a
    name that is not its own and two hosts disagree about which stream is which. The daemon inherits
    whatever `LC_CTYPE` its unit was started with, so the encoding is named rather than left to it: under
    `LC_CTYPE=C` a default-encoding read of this file decodes as ASCII and mangles the name.
    """
    import locale
    import nightqc

    name = "Polar H10 réveil"
    rows = [
        (
            _stamp(_BASE_NS + i * 77_000_000, 400.0),
            name,
            "ECG",
            str(_BASE_NS + i * 77_000_000),
            str(_BASE_NS + i * 77_000_000),
            "10",
        )
        for i in range(120)
    ]
    with open(os.path.join(tmp_path, "Tepna_u_PMDARRIVAL.csv"), "w", newline="", encoding="utf-8") as fh:
        fh.write(_RAW_HDR + "\n")
        for r in rows:
            fh.write(";".join(r) + "\n")
    before = locale.setlocale(locale.LC_CTYPE)
    try:
        locale.setlocale(locale.LC_CTYPE, "C")  # the narrowest locale the box could be started in
        got = nightqc.arrival_quality(str(tmp_path))
    finally:
        locale.setlocale(locale.LC_CTYPE, before)
    assert len(got) == 1, got
    assert got[0]["device"] == name, ascii(got[0]["device"])


# ---------------------------------------------------------------------------------------------------
# EQUIVALENCE PROBES — the arguments recorded in tools/mutate-equivalence.json, made re-checkable.
#
# These do not kill a mutant; they pin the PROPERTY each equivalence claim rests on, so a change that
# makes one of those mutants distinguishable fails here instead of silently leaving a stale claim.
# ---------------------------------------------------------------------------------------------------


def test_probe_every_unusable_row_shape_is_excluded_by_ONE_mechanism_OR_THE_OTHER(tmp_path):
    """The blank-stamp guard and the parse handler below it cover the same rows.

    `if not ns or not ts: continue` pre-empts what `int(ns)` and `fromisoformat(ts)` would raise two
    lines later, which is why weakening that `or` to an `and` changes no output: the row is dropped
    either way, only by the other mechanism. The guard is kept because it STATES that blank is absent
    (§∅) rather than leaving a reader to infer it from an exception handler — so what has to hold is
    that every unusable shape is excluded, not which line does it.
    """
    import nightqc

    good = [
        (
            _stamp(_BASE_NS + i * 77_000_000, 400.0),
            "dev",
            "ECG",
            str(_BASE_NS + i * 77_000_000),
            str(_BASE_NS + i * 77_000_000),
            "10",
        )
        for i in range(140)
    ]
    shapes = {
        "ns blank": (_stamp(_BASE_NS, 400.0), "dev", "ECG", "", "", "10"),
        "ts blank": ("", "dev", "ECG", str(_BASE_NS), str(_BASE_NS), "10"),
        "both blank": ("", "dev", "ECG", "", "", "10"),
        "ns zero": (_stamp(_BASE_NS, 400.0), "dev", "ECG", "0", "0", "10"),
        "ts garbage": ("not-a-stamp", "dev", "ECG", str(_BASE_NS), str(_BASE_NS), "10"),
        "ns garbage": (_stamp(_BASE_NS, 400.0), "dev", "ECG", "seven", "seven", "10"),
    }
    for label, bad in shapes.items():
        d = os.path.join(tmp_path, label.replace(" ", "_"))
        os.mkdir(d)
        _raw_sidecar(os.path.join(d, "Tepna_p_PMDARRIVAL.csv"), good + [bad])
        got = nightqc.arrival_quality(d)
        assert len(got) == 1 and got[0]["rows"] == 140, (label, got)


def test_probe_the_stability_curve_is_invariant_under_any_POSITIVE_AFFINE_map_of_sample_times(tmp_path):
    """`sample_times` reaches `allan.stability` only through `segments_by_gap`, which breaks a run where
    a gap exceeds `k x` the MEDIAN of the same gaps. Both sides of that comparison scale together, so the
    segmentation — and therefore the whole curve — is unchanged by any positive scaling or shift of the
    axis. The seconds passed in are for the reader's sake; the unit is not load-bearing here.

    If that ever stops being true (an absolute tau comparison, a fixed-second threshold), this fails and
    the four recorded equivalence claims on that line have to be re-argued rather than quietly kept.
    """
    import json
    import random
    import allan
    import nightqc

    rnd = random.Random(11)
    pairs, h, ns = [], 1_790_000_000_000.0, 843_900_000_000_000_000
    for i in range(900):
        h += 1000.0 if i != 400 else 90_000.0  # one real hole, so there IS a segmentation to change
        pairs.append((h, 264.2 + rnd.gauss(0, 0.4), ns + i * 10**9))
    diffs = [d for _, d, _ in pairs]
    tau0 = nightqc._tau0_of(pairs)
    t = [p[0] for p in pairs]
    forms = [
        [(x - t[0]) / 1000.0 for x in t],  # as the code passes it
        [(x - t[0]) * 1000.0 for x in t],  # scaled by 1e6
        [(x + t[0]) / 1000.0 for x in t],  # shifted by +2 t0
        [(x - pairs[0][1]) / 1000.0 for x in t],  # shifted by a different constant
        [(x - t[0]) / 1001.0 for x in t],
    ]  # scaled by 0.999
    assert len(allan.segments_by_gap(forms[0])) == 2, "the probe must exercise a real cut"
    ref = json.dumps(allan.stability(diffs, tau0, 1.0, sample_times=forms[0]), sort_keys=True, default=str)
    for i, st in enumerate(forms[1:], 1):
        got = json.dumps(allan.stability(diffs, tau0, 1.0, sample_times=st), sort_keys=True, default=str)
        assert got == ref, "form %d changed the curve" % i
        assert len(allan.segments_by_gap(st)) == 2


def test_the_switch_minute_is_the_WRITERS_civil_minute_in_any_reader_zone(monkeypatch):
    """The host instant 2026-09-21 14:13:20Z goes back down by the frame that raised it: the writer's
    offset first (5 h west reads 09:13), else the zone the resolver read (Tokyo reads 23:13). The
    reader's own zone, pinned 5 h west here, never stands in for the Tokyo writer."""
    import time
    from zoneinfo import ZoneInfo

    import nightqc

    monkeypatch.setenv("TZ", "XXX5")
    time.tzset()
    pairs = _epoch_pairs(0.0, n=1) + [(1_790_000_000_000.0, 4.0e10, 0)]

    def at(**frame):
        return nightqc.device_epoch_state(pairs, quantised=False, stamp_frozen=False, **frame)["switched_at"]

    assert at(offset_sec=18000.0) == "09:13"
    assert at(zone=ZoneInfo("Asia/Tokyo")) == "23:13"
    assert at() == "09:13", "no offset and no zone: the process zone, as the resolver reads it"


@pytest.mark.parametrize(
    ("offset_east", "tz"),
    [("32400", ""), ("", "Asia/Tokyo")],
    ids=["the-writer-offset-alone", "the-night-zone-alone"],
)
def test_a_night_stamps_its_switch_at_the_minute_its_writer_wrote(tmp_path, monkeypatch, offset_east, tz):
    """A Tokyo writer stamped the resync at 22:00. The reader sits 5 h west and names no capture zone, so
    the night's own STARTS.csv carries the frame: its offset alone, or its zone alone. Either way the
    switch reads 22:00, never the reader's minute for that instant."""
    import time

    import nightqc

    monkeypatch.setenv("TZ", "XXX5")
    monkeypatch.delenv("TEPNA_CAPTURE_TZ", raising=False)
    time.tzset()
    row = f"2026-08-11 21:59:00.000;1;abc123;no;hci0;{offset_east};{tz}\n"
    (tmp_path / writers.STARTS_NAME).write_text(writers._STARTS_HEADER + row, encoding="utf-8")
    w = PmdArrivalLogWriter(os.path.join(tmp_path, "Tepna_sw_PMDARRIVAL.csv"), fsync=False)
    for i in range(300):
        base = _FIRMWARE_DEFAULT_NS if i < 150 else _BASE_NS  # the resync lands at packet 150
        dev_ns = base + (i % 150) * 77_000_000
        w.write(_T0 + _dt.timedelta(milliseconds=i * 77.0 + 400.0), "dev", "ECG", dev_ns, dev_ns + 69_000_000, 10)
    w.close()
    ep = nightqc.arrival_quality(str(tmp_path))[0]["device_epoch"]
    assert (ep["switched_to"], ep["switched_at"]) == ("plausible", "22:00"), ep


# ── F4 of read 15: a sidecar that stops AFTER its first row (two polls) ─────────────────────────────


def _polar(rows_ecg, arr, **more):
    return {"connected": True, "rows_0": rows_ecg, "arrival_rows": arr, **more}


def test_canary_fires_when_samples_grow_and_the_sidecar_does_not():
    import alerts

    got = alerts.arrival_canary({}, {"Polar H10": _polar(1500, 40)}, {"Polar H10": (1000, 40)})
    assert got == ["Polar H10 — writing samples but the arrival sidecar stopped at 40 rows"], got


def test_canary_fires_on_one_more_sample_row():
    import alerts

    got = alerts.arrival_canary({}, {"Polar H10": _polar(1001, 40)}, {"Polar H10": (1000, 40)})
    assert len(got) == 1 and "stopped at 40 rows" in got[0], got


def test_canary_is_silent_when_the_sidecar_grows_with_the_samples():
    import alerts

    assert alerts.arrival_canary({}, {"Polar H10": _polar(1500, 41)}, {"Polar H10": (1000, 40)}) == []


def test_canary_is_silent_when_the_samples_do_not_grow():
    import alerts

    assert alerts.arrival_canary({}, {"Polar H10": _polar(1000, 40)}, {"Polar H10": (1000, 40)}) == []


def test_canary_reads_a_lower_count_as_a_new_session():
    import alerts

    prev = {"Polar H10": (1000, 40)}
    assert alerts.arrival_canary({}, {"Polar H10": _polar(200, 40)}, prev) == []
    assert alerts.arrival_canary({}, {"Polar H10": _polar(1500, 3)}, prev) == []


def test_canary_needs_the_poll_before_for_the_second_test():
    import alerts

    live = {"Polar H10": _polar(1500, 40)}
    assert alerts.arrival_canary({}, live) == []
    assert alerts.arrival_canary({}, live, {}) == []
    assert alerts.arrival_canary({}, live, {"Other": (1000, 40)}) == []
    assert alerts.arrival_canary({}, live, {"Polar H10": (None, 40)}) == []
    assert alerts.arrival_canary({}, live, {"Polar H10": (1000, None)}) == []
    assert alerts.arrival_canary({}, {"Polar H10": _polar(1500, None)}, {"Polar H10": (1000, 40)}) == []
    assert alerts.arrival_canary({}, {"COOSPO": {"connected": True}}, {"COOSPO": (1000, 40)}) == []


def test_canary_gives_one_message_for_a_sidecar_with_no_rows_at_two_polls():
    import alerts

    got = alerts.arrival_canary({}, {"Polar H10": _polar(1500, 0)}, {"Polar H10": (1000, 0)})
    assert got == ["Polar H10 — writing samples but the arrival sidecar has no rows"], got


def test_canary_keeps_scanning_after_a_device_with_no_poll_before():
    import alerts

    live = {"Ring": {"connected": True, "rows": 9, "arrival_rows": 9}, "Polar H10": _polar(1500, 40)}
    got = alerts.arrival_canary({}, live, {"Polar H10": (1000, 40)})
    assert len(got) == 1 and got[0].startswith("Polar H10"), got


def test_canary_reads_the_stream_rows_of_a_polar_device():
    """A Polar status holds `rows_<measurement number>` and no `rows`, so the first test read no samples."""
    import alerts

    got = alerts.arrival_canary({}, {"Polar H10": _polar(500, 0, rows_2=10)})
    assert got == ["Polar H10 — writing samples but the arrival sidecar has no rows"], got


def test_sample_rows_adds_the_sample_counts_only():
    import alerts

    st = {"rows": 5, "rows_0": 2, "rows_lost": 9, "arrival_rows": 7, "rows_x": 4, "rows_1": True, "rows_2": -1, 3: 1}
    assert alerts.sample_rows(st) == 7
    assert alerts.sample_rows({"rows_lost": 9, "arrival_rows": 7}) is None
    assert alerts.sample_rows({"rows": 0}) == 0
    assert alerts.sample_rows({"rows": 2.0, "rows_": 4}) is None


def test_arrival_snapshot_holds_the_connected_devices_only():
    import alerts

    live = {
        "Polar H10": _polar(1500, 40, rows_2=10),
        "Ring": {"connected": True, "rows": 9, "arrival_rows": True},
        "Down": {"connected": False, "rows": 4, "arrival_rows": 4},
        "Unknown": None,
        "Bad": "connected",
    }
    assert alerts.arrival_snapshot(live) == {"Polar H10": (1510, 40), "Ring": (9, None)}
    assert alerts.arrival_snapshot(None) == {}


def _two_streams(ecg, ecg_arr, acc, acc_arr):
    return {
        "connected": True,
        "rows_0": ecg,
        "arrival_rows_0": ecg_arr,
        "rows_2": acc,
        "arrival_rows_2": acc_arr,
        "arrival_rows": ecg_arr + acc_arr,
    }


def test_canary_finds_a_stop_of_one_stream_while_a_second_stream_adds_rows():
    import alerts

    prev = alerts.arrival_snapshot({"H10": _two_streams(1000, 40, 500, 20)})
    live = {"H10": _two_streams(2000, 80, 600, 20)}
    got = alerts.arrival_canary({}, live, prev)
    assert got == ["H10 — writing ACC samples but its arrival sidecar stopped at 20 rows"], got


def test_canary_finds_one_stream_with_no_sidecar_row_at_the_first_poll():
    import alerts

    got = alerts.arrival_canary({}, {"H10": _two_streams(1000, 40, 500, 0)})
    assert got == ["H10 — writing ACC samples but its arrival sidecar has no rows"], got


def test_canary_names_each_stream_that_stopped_while_a_third_adds_rows():
    import alerts

    prev = alerts.arrival_snapshot({"S": {**_two_streams(10, 4, 10, 5), "rows_1": 7, "arrival_rows_1": 1}})
    live = {"S": {**_two_streams(20, 4, 20, 5), "rows_1": 9, "arrival_rows_1": 3, "arrival_rows": 12}}
    assert alerts.arrival_canary({}, live, prev) == [
        "S — writing ECG samples but its arrival sidecar stopped at 4 rows",
        "S — writing ACC samples but its arrival sidecar stopped at 5 rows",
    ]


def test_canary_gives_one_message_when_the_whole_sidecar_stops_and_still_reads_the_next_device():
    import alerts

    before = {"H10": _two_streams(1000, 40, 500, 20), "Sense": _two_streams(1000, 40, 500, 20)}
    live = {"H10": _two_streams(2000, 40, 600, 20), "Sense": _two_streams(2000, 80, 600, 20)}
    assert alerts.arrival_canary({}, live, alerts.arrival_snapshot(before)) == [
        "H10 — writing samples but the arrival sidecar stopped at 60 rows",
        "Sense — writing ACC samples but its arrival sidecar stopped at 20 rows",
    ]


def test_canary_is_silent_for_streams_that_add_rows_pause_or_start_again():
    import alerts

    prev = alerts.arrival_snapshot({"H10": _two_streams(1000, 40, 500, 20)})
    for acc, acc_arr in ((600, 21), (500, 20), (30, 2)):
        live = {"H10": _two_streams(2000, 80, acc, acc_arr)}
        assert alerts.arrival_canary({}, live, prev) == [], (acc, acc_arr)


def test_canary_is_silent_for_a_stream_with_no_sample_row_yet():
    import alerts

    assert alerts.arrival_canary({}, {"H10": _two_streams(1000, 40, 0, 0)}) == []
    assert alerts.arrival_canary({}, {"H10": _two_streams(0, 0, 0, 0)}) == []


def test_canary_reads_no_stop_from_a_count_that_is_absent():
    import alerts

    prev = {"H10": (1000, 40), "Ring": (1000, None)}
    live = {"H10": {"connected": True, "arrival_rows": 40}, "Ring": {"connected": True, "rows": 1500}}
    assert alerts.arrival_canary({}, live, prev) == []


def test_a_stream_that_the_measurement_table_does_not_hold_keeps_its_number():
    import alerts

    st = {"connected": True, "rows_77": 5, "arrival_rows_77": 0, "rows_x": 5, "arrival_rows_x": 0}
    assert alerts.arrival_canary({}, {"D": {**st, "arrival_rows": 9}}) == [
        "D — writing 77 samples but its arrival sidecar has no rows",
        "D — writing x samples but its arrival sidecar has no rows",
    ]


def test_arrival_snapshot_holds_each_stream_beside_its_device():
    import alerts

    live = {"H10": {**_two_streams(1000, 40, 500, 20), 3: "no text key", "arrival_rows_1": True}}
    assert alerts.arrival_snapshot(live) == {
        "H10": (1500, 60),
        ("H10", "0"): (1000, 40),
        ("H10", "2"): (500, 20),
        ("H10", "1"): (None, None),
    }


def test_the_writer_counts_each_measurement_and_a_refused_row_counts_nowhere(tmp_path):
    w = PmdArrivalLogWriter(str(tmp_path / "a.csv"), fsync=False)
    for meas in ("ecg", "acc", "ecg"):
        w.write(_dt.datetime(2026, 8, 11, 22, 0, 0), "H10", meas, 1, 2, 3)
    assert (w.rows, w.rows_by) == (3, {"ecg": 2, "acc": 1})
    w._fh.close()  # a write that does not land
    w.write(_dt.datetime(2026, 8, 11, 22, 0, 1), "H10", "acc", 1, 2, 3)
    assert (w.rows, w.rows_by) == (3, {"ecg": 2, "acc": 1})
