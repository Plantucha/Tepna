# tepna-capture — tests/test_starts_sidecar.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# STARTS.csv — the night's daemon starts, and how many landed inside a capture
# (residue 2026-09-10-daemon-restarts-are-idle-gated).
#
# OBSERVABILITY, NOT A FIX, and the tests are shaped by that. An earlier row read a high restart COUNT
# as evidence of fragmentation; the harm was then measured and was not there — 9 restarts in capture
# hours over four nights, 0 of them inside a live capture, because the deploy path gates on idleness.
# What remained true is that nothing REPORTED the count, so the next person to suspect fragmentation
# had to re-derive it from journalctl. So the count now ships — and it never ships alone, because a
# bare count is exactly what misled. Every assertion below pins the pair, not the number.

import calendar
import logging
import datetime as dt
import os

import capture
import night_report
import nightqc
import writers
import datetime as _wrapdt


# ── THESE FIXTURES DECLARE THEIR FRAME RATHER THAN HAVING IT INFERRED ──────────────────────────────────
#
# They build a file's start from a floating civil stamp and its mtime from `.timestamp()`, so the two are
# already in ONE frame — the reader's — by construction. `nightqc.summarize` otherwise RECOVERS the
# writer's UTC offset from the files (`recover_writer_offset`), and a synthetic file carrying no usable
# clock casts no vote, so the night refuses and publishes no span: a failure the fixture invented rather
# than one the behaviour under test is about.
#
# Declaring it states the premise instead of making the module re-derive it from invented file contents,
# and it is PUBLISHED as `basis: "declared"` so a reader can never mistake it for a measurement. The tests
# that exercise the recovery and the refusal themselves call `nightqc.summarize` / `timeline.build`
# directly and must keep doing so.
def _declared_reader_frame(night):
    """`declared_offset(...)` for the reader's own UTC offset at this night — the frame these fixtures
    build in. Read off a real filename stamp rather than from `time.timezone`, so it is the offset in
    force ON THAT DATE and a fixture dated across a DST boundary stays correct."""
    for f in nightqc.scan_night(night):
        if f.get("session") is None:
            continue
        stamp = f["file"].split("_")[-2]
        try:
            absolute = _wrapdt.datetime.strptime(stamp, "%Y%m%d%H%M%S").timestamp()
        except ValueError:
            continue  # not a 14-digit stamp — try the next file; a legacy name states no frame
        return nightqc.declared_offset(absolute - f["session"])
    return nightqc.declared_offset(0.0)


def _summarize(night, devices, wear=None):
    return nightqc.summarize(night, devices, wear, writer_offset=_declared_reader_frame(night))


WHEN = dt.datetime(2026, 9, 10, 5, 12, 39)


def _start(tmp_path, **over):
    kw = dict(pid=4242, git="b89c192", dirty=False, adapter="AA:BB:CC:DD:EE:FF")
    kw.update(over)
    ok = writers.append_daemon_start(str(tmp_path), WHEN, **kw)
    return ok, os.path.join(str(tmp_path), "captures", "2026-09-10", writers.STARTS_NAME)


# ── the writer ────────────────────────────────────────────────────────────────────────────────────


def _summarize_floating(night, devices, wear=None):
    """`_night` builds every stamp AND its mtime as floating civil time (see the `os.utime` note there),
    so the writer offset is 0 by construction and is declared rather than recovered — a one-file night
    casts a single vote and cannot state a zone on its own."""
    return nightqc.summarize(night, devices, wear, writer_offset=nightqc.declared_offset(0.0))


def test_one_header_then_a_row_per_start_and_the_pid_separates_two_in_one_second(tmp_path):
    _start(tmp_path)
    ok, path = _start(tmp_path, pid=4243)
    assert ok
    lines = open(path, encoding="utf-8").read().splitlines()
    assert len(lines) == 3 and lines[0].startswith("Phone timestamp;pid;git;dirty;adapter")
    assert lines[1].split(";")[1] == "4242" and lines[2].split(";")[1] == "4243", (
        "two starts inside one second are two rows, told apart by pid"
    )


def test_dirty_is_a_TRISTATE_and_unknown_is_blank_never_clean(tmp_path):
    _start(tmp_path, dirty=None)
    _start(tmp_path, dirty=True)
    _start(tmp_path, dirty=False, git=None)
    rows = [ln.split(";") for ln in open(_start(tmp_path)[1], encoding="utf-8").read().splitlines()[1:]]
    assert [r[3] for r in rows[:3]] == ["", "yes", "no"], "git could not tell us is not a clean tree"
    assert rows[2][2] == "", "an absent sha is blank, not a fabricated one"


def test_no_root_and_an_unwritable_root_both_return_false_and_never_raise(tmp_path):
    assert writers.append_daemon_start("", WHEN, pid=1, git=None, dirty=None, adapter=None) is False
    d = tmp_path / "ro"
    d.mkdir()
    os.chmod(d, 0o500)
    try:
        assert _start(d)[0] is False
    finally:
        os.chmod(d, 0o700)


# ── the reader: the COUNT and the harm term, together ─────────────────────────────────────────────


def _night(tmp_path, stamps, *, rows_in_file=True, span=(5 * 60, 7 * 60)):
    """A night dir with one data file whose span is `span` minutes past midnight, and `stamps`
    (minutes past midnight) as daemon starts."""
    night = tmp_path / "captures" / "2026-09-10"
    night.mkdir(parents=True, exist_ok=True)
    base = dt.datetime(2026, 9, 10)
    name = "Polar_VeritySense_0C301E3F_%s_PPG.txt" % (base + dt.timedelta(minutes=span[0])).strftime("%Y%m%d%H%M%S")
    p = night / name
    p.write_text(
        "Phone timestamp;sensor timestamp [ns];channel 0\n" + ("x;1;2\n" if rows_in_file else ""), encoding="utf-8"
    )
    # FLOATING, like everything else this fixture writes. The filename stamp is civil components and
    # `writers.append_daemon_start` writes `_phone_ts`, which is documented "local civil time, zone-free"
    # — so an mtime from `.timestamp()` put ONE value in the reader's absolute frame and the rest in civil
    # time. It only ever agreed because the reader resolved the sidecar back through the same zone,
    # cancelling the error; now that stamps are read as written (§🔒 §1) the fixture has to be consistent,
    # or a start 8 h past midnight reads as falling inside a file that stopped at 7 h.
    os.utime(p, (float(calendar.timegm((base + dt.timedelta(minutes=span[1])).timetuple())),) * 2)
    for i, m in enumerate(stamps):
        writers.append_daemon_start(
            str(tmp_path), base + dt.timedelta(minutes=m), pid=100 + i, git="b89c192", dirty=False, adapter=None
        )
    return str(night)


def test_a_start_INSIDE_a_capturing_file_span_is_counted_and_one_outside_is_not(tmp_path):
    d = _night(tmp_path, [4 * 60, 6 * 60, 8 * 60])  # before · inside · after
    got = nightqc.daemon_starts(d)
    assert got["starts"] == 3 and got["inside_capture"] == 1
    assert len(got["stamps"]) == 3 and got["stamps"] == sorted(got["stamps"])


def test_a_file_that_carried_NO_ROWS_is_not_a_capture_to_interrupt(tmp_path):
    d = _night(tmp_path, [6 * 60], rows_in_file=False)
    got = nightqc.daemon_starts(d)
    assert got["starts"] == 1 and got["inside_capture"] == 0


def test_an_absent_sidecar_is_NULL_not_zero(tmp_path):
    """A night whose daemon predates the sidecar did not restart zero times — it did not say."""
    night = tmp_path / "captures" / "2026-09-10"
    night.mkdir(parents=True)
    assert nightqc.daemon_starts(str(night)) == {"starts": None, "inside_capture": None, "stamps": []}


def test_a_torn_row_and_an_unparseable_stamp_are_dropped_not_dated_now(tmp_path):
    d = _night(tmp_path, [6 * 60])
    with open(os.path.join(d, writers.STARTS_NAME), "a", encoding="utf-8") as fh:
        fh.write("torn;row\n")
        fh.write("not-a-stamp;7;abc;no;\n")
    got = nightqc.daemon_starts(d)
    assert got["starts"] == 1, "a start we cannot place is not a start at this instant"
    assert nightqc._parse_phone_ts("nonsense") is None


def test_the_summary_carries_it_without_walking_the_night_twice(tmp_path):
    d = _night(tmp_path, [6 * 60])
    summ = _summarize_floating(d, [])
    assert summ["daemon"]["starts"] == 1 and summ["daemon"]["inside_capture"] == 1


# ── the report: the pair in the FILE, never in the one-line digest ────────────────────────────────


def test_the_report_renders_the_count_WITH_its_harm_term(tmp_path):
    rep = night_report.build("2026-09-10", {"daemon": {"starts": 9, "inside_capture": 0}}, None)
    assert rep["restarts"] == "9 (0 inside a capture)"
    assert "restarts" not in rep["line"], "§2.4: the one-line digest stays what it is"
    rendered = [ln for ln in night_report.render(rep).splitlines() if ln.startswith("restarts")]
    assert rendered == ["restarts     9 (0 inside a capture)"], rendered
    bare = night_report.build("2026-09-10", {}, None)
    assert bare["restarts"] == night_report.UNKNOWN, "no sidecar is unknown, not a clean 0"


# ── the emitter: a real startup writes one row ────────────────────────────────────────────────────


def test_starting_the_daemon_lands_exactly_one_row(tmp_path, monkeypatch):
    from test_capture_runners import _main_with_cfg

    cfg = {"root": str(tmp_path), "web": {"enabled": False}, "devices": []}
    _main_with_cfg(tmp_path, monkeypatch, cfg)
    found = [os.path.join(r, n) for r, _d, ns in os.walk(str(tmp_path)) for n in ns if n == writers.STARTS_NAME]
    assert len(found) == 1, f"one row per start, in tonight's night dir: {found}"
    rows = open(found[0], encoding="utf-8").read().splitlines()
    assert len(rows) == 2 and rows[1].split(";")[1] == str(os.getpid())
    capture._STOP.clear()


# ── the drain for #3286: survivors my UTC-offset edit pulled in with the whole function ───────────
#
# The mutation unit is the FUNCTION, so adding the `utc_offset_sec` column put every pre-existing line
# of `append_daemon_start` in scope. None of these are about the offset; they are the row's other
# columns, its freshness test and its failure path, none of which any test observed.


def test_a_NON_EMPTY_file_is_not_fresh_so_the_header_is_written_exactly_once(tmp_path):
    """`fresh` is "no whole line", and the boundary is one line of one byte.

    A test that only ever appends to an absent-then-present file cannot see the bound move: the second
    append's file is already large. So this plants one newline — the smallest whole line —
    and asserts no second header appears. A torn byte is no line; `test_torn_tail` holds that case."""
    _ok, path = _start(tmp_path)  # creates the night dir and a real sidecar
    os.remove(path)
    with open(path, "w", encoding="utf-8") as fh:
        fh.write("\n")  # one byte: a whole line, and NOT a header
    assert os.path.getsize(path) == 1
    ok, _ = _start(tmp_path)
    assert ok is True
    text = open(path, encoding="utf-8").read()
    assert text.startswith("\n"), "the existing byte must survive an append"
    assert writers._STARTS_HEADER not in text, (
        "a non-empty file is not fresh — a header appended here would corrupt the row set: " + repr(text)
    )


def test_the_ADAPTER_column_carries_the_adapter_and_blanks_only_when_absent(tmp_path):
    """`str(adapter or "")` has two failure directions and each needs its own input.

    An absent adapter must be BLANK, never the string "None" — a reader cannot tell a stringified None
    from an adapter named None, which is §∅ at the CSV layer. And a present adapter must survive: a
    mutant that always writes "" passes any test that only ever checks the absent case."""
    _ok, path = _start(tmp_path, adapter="AA:BB:CC:DD:EE:FF")
    head = open(path, encoding="utf-8").read().split("\n")[0].split(";")
    col = head.index("adapter")
    present = open(path, encoding="utf-8").read().split("\n")[1].split(";")[col]
    assert present == "AA:BB:CC:DD:EE:FF", f"a present adapter must round-trip, got {present!r}"

    os.remove(path)
    _ok, path = _start(tmp_path, adapter=None)
    absent = open(path, encoding="utf-8").read().split("\n")[1].split(";")[col]
    assert absent == "", f"an absent adapter is BLANK, never 'None' (§∅ at the CSV layer): {absent!r}"


def test_the_failure_path_LOGS_the_exception_it_swallowed(tmp_path, caplog):
    """`append_daemon_start` never raises into the daemon, so the log line is the only trace the
    failure leaves — and nothing observed it, which is four surviving mutants on one line.

    The trigger is a `pid` that is not intable: `int(pid)` raises TypeError INSIDE the try, after the
    file is open, so this exercises the real except branch rather than a missing directory. Both the
    message and the ARGUMENT are asserted, because dropping either still logs something: a mutant that
    logs `%r` with no argument, or the exception as the format string, leaves a line with no exception
    in it — which is a trace that cannot be acted on.

    The level is pinned at WARNING, not DEBUG: `journal_logging.py` installs the daemon's root logger
    at INFO, so this line spoke to nobody until 2026-11-08 (residue
    2026-11-07-the-writer-append-family-logs-failures-at-debug-only)."""
    caplog.set_level(logging.WARNING, logger=writers._log.name)
    ok, path = _start(tmp_path, pid=object())
    assert ok is False, "a bad pid must be swallowed, not raised into the daemon"
    assert "STARTS append failed" in caplog.text, f"the message names what failed: {caplog.text!r}"
    assert path in caplog.text, f"and the file it happened to: {caplog.text!r}"
    assert "TypeError" in caplog.text, (
        f"the SWALLOWED EXCEPTION must appear — a line without it says only that something went wrong: {caplog.text!r}"
    )
