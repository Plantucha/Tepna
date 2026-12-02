"""The CPAP clock companion — one JSON file per night beside the card's EDFs (board #9602, #9603, #9613).

The box measures the AS11 clock, but only box code read it. These tests pin the sign, the fixed
device zone, the window, the absence rules and the host sync summary the Integrator's ladder reads."""

import calendar
import datetime as dt
import json
import os
import subprocess
import sys
import time

import pytest

import as11_clock
import capture
import cpap_clock_companion as C

HDR = "host_wall;host_epoch_s;device_iso;device_epoch_s;offset_s"
AHEAD_S = 1300.0  # the AS11 reads ~21.7 min FAST — measured on this box (#9613: +1292 → +1306 s)
NIGHT = "20261127"
EDFS = ["20261128_010457_CSL.edf", "20261128_010506_BRP.edf", "Identification.json"]
# 2026-11-28 01:04:57 device civil at UTC−4 → device epoch
DEV0 = dt.datetime(2026, 11, 28, 1, 4, 57, tzinfo=dt.timezone.utc).timestamp() + 240 * 60
DEV1 = DEV0 + 9.0


def _anchors(dev_from, dev_to, step=600.0, ahead=AHEAD_S):
    out, d = [], dev_from
    while d <= dev_to:
        out.append((d - ahead, d))
        d += step
    return out


def _around(ahead=AHEAD_S):
    """Anchors from 8 h before the night to 8 h after it: the window closed, and anchors on both sides."""
    return _anchors(DEV0 - 8 * 3600, DEV1 + 8 * 3600, ahead=ahead)


def test_THE_SIGN_device_ahead_is_POSITIVE_and_analyze_disagrees():
    """🔴 analyze gives host − device (negative here); the companion gives device − host. A magnitude-only
    assertion passes under both conventions, so this pins the sign of each."""
    doc = C.night_companion(NIGHT, EDFS, _around(), [])
    assert doc["offsetSec"] == AHEAD_S
    assert as11_clock.analyze(_around())["offset_s"] == -AHEAD_S
    assert doc["sign"].startswith("offsetSec = deviceEpochS - hostEpochS")
    assert doc["reason"] is None and doc["schema"] == "tepna.cpap-clock/1"


def test_a_slow_device_is_negative():
    assert C.night_companion(NIGHT, EDFS, _around(ahead=-45.0), [])["offsetSec"] == -45.0


def test_the_EDF_stamp_is_device_civil_at_a_FIXED_UTC_minus_4():
    """#9613: 37/39 SD headers match UTC−4 on both sides of the 2026-11-01 change; 0/39 match UTC−5."""
    assert C.DEVICE_ZONE_MIN == -240
    assert C.edf_device_starts(EDFS) == [DEV0, DEV1]
    assert C.night_companion(NIGHT, EDFS, _around(), [])["deviceZoneMin"] == -240


def test_a_name_with_no_stamp_or_an_impossible_day_is_skipped_never_guessed():
    assert C.edf_device_starts(["20261131_010000_BRP.edf", "STR.edf", "x.txt"]) == []
    assert C.night_companion(NIGHT, ["20261131_010000_BRP.edf", "STR.edf"], _around(), []) is None


def test_an_OPEN_window_writes_nothing_yet():
    """The detector takes anchors only while the stream is idle. Until an anchor exists past the
    window's end, the night's after-therapy anchors are not in, so the value would be half a window."""
    hi = DEV1 + C.PAD_S
    assert C.night_companion(NIGHT, EDFS, _anchors(DEV0 - 3600, hi - 1), []) is None
    assert C.night_companion(NIGHT, EDFS, [], []) is None
    assert C.night_companion(NIGHT, EDFS, _anchors(DEV0 - 3600, hi - 1) + [(hi - AHEAD_S, hi)], []) is not None


def test_a_closed_window_with_no_anchors_inside_is_NULL_with_a_reason_never_zero():
    far = [(DEV1 + 30 * 3600 - AHEAD_S, DEV1 + 30 * 3600)]
    doc = C.night_companion(NIGHT, EDFS, far, [])
    assert doc["offsetSec"] is None and doc["reason"] == "no-anchors-in-window" and doc["anchors"] == 0
    one = [(DEV0 - AHEAD_S, DEV0)] + far
    doc = C.night_companion(NIGHT, EDFS, one, [])
    assert doc["offsetSec"] is None and doc["anchors"] == 1
    assert doc["spanS"] is None and doc["measuredAtMs"] is None and doc["hostSync"] is None


def test_an_analyze_refusal_is_null_with_its_own_reason():
    for res in ({"ok": False}, {"ok": True, "offset_s": None}):
        doc = C.night_companion(NIGHT, EDFS, _around(), [], analyze_fn=lambda _r, res=res: res)
        assert doc["offsetSec"] is None and doc["reason"] == "analyze-refused"


def test_only_anchors_INSIDE_the_window_move_the_value():
    """Anchors a week away carry a different offset; the median must not see them."""
    stale = _anchors(DEV0 - 7 * 86400, DEV0 - 6 * 86400, ahead=AHEAD_S - 20.0)
    doc = C.night_companion(NIGHT, EDFS, stale + _around(), [])
    assert doc["offsetSec"] == AHEAD_S
    lo, hi = doc["windowDeviceEpochS"]
    assert (lo, hi) == (DEV0 - C.PAD_S, DEV1 + C.PAD_S)
    assert doc["anchors"] == sum(1 for _, d in _around() if lo <= d <= hi)
    edge = [(lo - AHEAD_S, lo), (hi - AHEAD_S, hi)]
    assert C.night_companion(NIGHT, EDFS, edge, [])["anchors"] == 2


def test_measured_at_is_the_NEWEST_scoped_anchor_in_floating_ms_and_span_is_published():
    a = _around()
    doc = C.night_companion(NIGHT, EDFS, a, [])
    lo, hi = doc["windowDeviceEpochS"]
    hs = [h for h, d in a if lo <= d <= hi]
    assert doc["measuredAtMs"] == as11_clock._host_epoch_to_floating_ms(max(hs))
    assert doc["spanS"] == max(hs) - min(hs)
    assert doc["edfFiles"] == 2


def test_host_zone_is_the_box_zone_at_the_newest_anchor(monkeypatch):
    monkeypatch.setenv("TZ", "America/New_York")
    time.tzset()
    assert C.night_companion(NIGHT, EDFS, _around(), [])["hostZoneMin"] == -300
    monkeypatch.setenv("TZ", "UTC")
    time.tzset()
    assert C.night_companion(NIGHT, EDFS, _around(), [])["hostZoneMin"] == 0


CLK = (
    "Phone timestamp;trust;absolute_ok;synchronized;server;stratum;reference;root_dispersion_ms;jitter_us;"
    "packet_count;reason;chrony_skew_ppm;timebase;capture_absorbed_sec"
)


def _clk(stamp, ok="1", stratum="1", ref="PPS", disp="0.08"):
    return f"{stamp};disciplined;{ok};1;;{stratum};{ref};{disp};30;;synced;0.7;host-disciplined;0.0"


def _fl(stamp):
    return C._floating_ms(stamp)


def test_host_sync_summarises_the_rows_inside_the_span():
    log = "\n".join(
        [
            CLK,
            _clk("2026-11-27T21:59:59.000"),  # before the span
            _clk("2026-11-27T22:00:00.000", disp="0.05"),
            _clk("2026-11-27T23:00:00.5", stratum="2", ref="GPS", disp="0.20"),
            _clk("2026-11-28T00:00:00", stratum="", ref="", disp=""),
            "2026-11-28T00:30:00;torn",
            _clk("not a stamp"),
            _clk("2026-13-28T00:30:00"),  # an impossible month
            _clk("2026-11-28T06:00:00.001"),  # after the span
        ]
    )
    got = C.host_sync([log, "", "a;b\n1;2", None], _fl("2026-11-27T22:00:00"), _fl("2026-11-28T06:00:00"))
    assert got == {
        "rows": 3,
        "absoluteOkRows": 3,
        "held": True,
        "references": ["GPS", "PPS"],
        "stratumMax": 2.0,
        "rootDispersionMsMax": 0.20,
    }


def test_one_row_without_absolute_time_breaks_held():
    log = "\n".join([CLK, _clk("2026-11-27T22:00:00"), _clk("2026-11-27T23:00:00", ok="0")])
    got = C.host_sync([log], _fl("2026-11-27T21:00:00"), _fl("2026-11-28T01:00:00"))
    assert got["held"] is False and got["absoluteOkRows"] == 1 and got["rows"] == 2


def test_host_sync_with_blank_numbers_reports_none_not_zero():
    log = "\n".join([CLK, _clk("2026-11-27T22:00:00", stratum="", disp="")])
    got = C.host_sync([log], _fl("2026-11-27T21:00:00"), _fl("2026-11-28T01:00:00"))
    assert got["stratumMax"] is None and got["rootDispersionMsMax"] is None and got["references"] == ["PPS"]


def test_no_host_clock_row_in_the_span_is_NULL_with_a_reason():
    assert C.host_sync([CLK], 0.0, 1e15) is None
    doc = C.night_companion(NIGHT, EDFS, _around(), [CLK])
    assert doc["hostSync"] is None and doc["hostSyncReason"] == "no-host-clock-rows"


def test_the_companion_reads_the_host_rows_over_the_anchor_span():
    a = _around()
    lo, hi = DEV0 - C.PAD_S, DEV1 + C.PAD_S
    hs = [h for h, d in a if lo <= d <= hi]
    inside = dt.datetime.fromtimestamp(min(hs) + 60).strftime("%Y-%m-%dT%H:%M:%S")
    outside = dt.datetime.fromtimestamp(max(hs) + 3600).strftime("%Y-%m-%dT%H:%M:%S")
    log = "\n".join([CLK, _clk(inside), _clk(outside, ok="0")])
    doc = C.night_companion(NIGHT, EDFS, a, [log])
    assert doc["hostSync"]["rows"] == 1 and doc["hostSync"]["held"] is True
    assert doc["hostSyncReason"] is None


def test_the_NO_ANCHORS_document_carries_EVERY_KEY_a_consumer_reads():
    """:166-:171 write six null fields, and a consumer that reads a MISSING key cannot tell it from
    a measured absence. The key set is the contract, so it is asserted whole (Tern row CCC-2,
    board #11098). The keys above them ride along: a dropped `night` is the same defect."""
    far = [(DEV1 + 30 * 3600 - AHEAD_S, DEV1 + 30 * 3600)]
    doc = C.night_companion(NIGHT, EDFS, far, [])
    assert set(doc) == {
        "schema",
        "night",
        "sign",
        "deviceZoneMin",
        "windowDeviceEpochS",
        "edfFiles",
        "anchors",
        "offsetSec",
        "spanS",
        "measuredAtMs",
        "hostZoneMin",
        "hostSync",
        "hostSyncReason",
        "reason",
    }
    nulls = ("offsetSec", "spanS", "measuredAtMs", "hostZoneMin", "hostSync", "hostSyncReason")
    assert [doc[k] for k in nulls] == [None] * 6
    assert doc["reason"] == "no-anchors-in-window"


# ── the writer ─────────────────────────────────────────────────────────────────────────────────


def _box(tmp_path, nights=(NIGHT,), anchors=None):
    dest = tmp_path / "cpap"
    for n in nights:
        (dest / "DATALOG" / n).mkdir(parents=True)
        for e in EDFS:
            (dest / "DATALOG" / n / e).write_text("x")
    a = _around() if anchors is None else anchors
    clock = tmp_path / "AS11CLOCK.csv"
    clock.write_text("\n".join([HDR] + [f"w;{h};iso;{d};{h - d}" for h, d in a]) + "\n")
    caps = tmp_path / "captures"
    caps.mkdir()
    return str(dest), str(clock), str(caps)


def test_the_writer_puts_one_file_in_the_night_folder_and_a_rerun_writes_nothing(tmp_path):
    dest, clock, caps = _box(tmp_path)
    (tmp_path / "cpap" / "DATALOG" / "STRAY.txt").write_text("x")
    assert C.write_companions(dest, clock, caps) == 1
    path = os.path.join(dest, "DATALOG", NIGHT, C.FILENAME)
    doc = json.loads(open(path).read())
    assert doc["offsetSec"] == AHEAD_S and doc["night"] == NIGHT
    assert not os.path.exists(path + ".tmp")
    assert C.write_companions(dest, clock, caps) == 0


def test_BOTH_readers_declare_UTF_8_and_do_not_inherit_the_boxes_locale(tmp_path):
    """:215 reads the box's CLOCK log and :241 reads the AS11 clock log. The NTP `reference` column
    carries a server name, and the `host_wall` column a label, so either file can hold non-ASCII
    bytes. Under an ASCII locale an undeclared reader raises UnicodeDecodeError, which no `except
    OSError` here catches, and the night loses its companion (Tern row CCC-1, board #11098).

    The in-process call comes FIRST so the mutation selector records it: a kill that happens only
    in a subprocess is invisible to mutmut, which selects by the trampoline hits of the test
    process. The subprocess is the witness for what only another interpreter can show — the
    ambient encoding — on the probe shape of test_battery_alerts.py:731.
    """
    (tmp_path / "a").mkdir()
    dest, clock, caps = _box(tmp_path / "a")
    a = _around()
    lo, hi = DEV0 - C.PAD_S, DEV1 + C.PAD_S
    inside = dt.datetime.fromtimestamp(min(h for h, d in a if lo <= d <= hi) + 60).strftime("%Y-%m-%dT%H:%M:%S")
    day = dt.datetime.strptime(NIGHT, "%Y%m%d").date().isoformat()
    log_dir = os.path.join(caps, day)
    os.mkdir(log_dir)
    # Non-ASCII in BOTH files: the NTP reference, and the AS11 log's own host_wall label.
    with open(os.path.join(log_dir, "Tepna_1_CLOCK.csv"), "w", encoding="utf-8") as fh:
        fh.write("\n".join([CLK, _clk(inside, ref="PPS-é")]) + "\n")
    with open(clock, encoding="utf-8") as fh:
        rows = fh.read().replace("w;", "wé;")
    with open(clock, "w", encoding="utf-8") as fh:
        fh.write(rows)

    assert any("PPS-é" in t for t in C._clock_logs(caps, NIGHT)), "decoded as UTF-8 here, or the probe compares nothing"
    assert C.write_companions(dest, clock, caps) == 1
    doc = json.loads(open(os.path.join(dest, "DATALOG", NIGHT, C.FILENAME)).read())
    assert doc["hostSync"]["rows"] == 1 and doc["offsetSec"] == AHEAD_S

    (tmp_path / "b").mkdir()
    dest2, clock2, caps2 = _box(tmp_path / "b")
    for src, dst in ((os.path.join(caps, day), os.path.join(caps2, day)), (clock, clock2)):
        if os.path.isdir(src):
            os.mkdir(dst)
            name = "Tepna_1_CLOCK.csv"
            with open(os.path.join(src, name), "rb") as r, open(os.path.join(dst, name), "wb") as w:
                w.write(r.read())
        else:
            with open(src, "rb") as r, open(dst, "wb") as w:
                w.write(r.read())
    env = {**os.environ, "LC_ALL": "C", "LANG": "C", "PYTHONUTF8": "0", "PYTHONCOERCECLOCALE": "0"}
    script = (
        f"import json,locale,sys; sys.path.insert(0,{os.path.dirname(os.path.abspath(C.__file__))!r});"
        f"import cpap_clock_companion as C; print(locale.getencoding());"
        f"print(C.write_companions({dest2!r},{clock2!r},{caps2!r}));"
        f"print(json.dumps(json.load(open(__import__('os').path.join({dest2!r},'DATALOG',{NIGHT!r},C.FILENAME))),"
        f" sort_keys=True))"
    )
    r = subprocess.run([sys.executable, "-c", script], capture_output=True, text=True, env=env)
    assert r.returncode == 0, f"the probe itself failed, which says nothing about encoding:\n{r.stderr[-700:]}"
    enc, wrote, got = r.stdout.splitlines()
    if enc.lower().replace("-", "") == "utf8":
        pytest.skip(f"this host forces UTF-8 even under LC_ALL=C ({enc}) — the condition was not reached")
    assert wrote == "1", f"the writer skipped the night under {enc}"
    assert json.loads(got)["hostSync"] == doc["hostSync"], f"the companion changed with the locale ({enc})"


def test_BOTH_clock_readers_PASS_encoding_utf_8_TO_OPEN(tmp_path, monkeypatch):
    """The claim about :241 is about the CALL, not about a value. `errors="replace"` means the read
    never raises, and `as11_clock.anchor_rows` parses only the two numeric columns, so no decoded
    text from the AS11 log reaches a consumer and no output can separate an undeclared read. A spy
    on `builtins.open` reads the keyword off each call instead — the remedy Heron measured on
    #6215. :215 is covered by the locale probe above as well, and by this spy."""
    import builtins

    dest, clock, caps = _box(tmp_path)
    a = _around()
    lo, hi = DEV0 - C.PAD_S, DEV1 + C.PAD_S
    inside = dt.datetime.fromtimestamp(min(h for h, d in a if lo <= d <= hi) + 60).strftime("%Y-%m-%dT%H:%M:%S")
    day = dt.datetime.strptime(NIGHT, "%Y%m%d").date().isoformat()
    os.mkdir(os.path.join(caps, day))
    with open(os.path.join(caps, day, "Tepna_1_CLOCK.csv"), "w", encoding="utf-8") as fh:
        fh.write("\n".join([CLK, _clk(inside)]) + "\n")

    real, seen = builtins.open, {}

    def spy(path, mode="r", *a, **kw):
        name = os.path.basename(str(path))
        if name.endswith(".csv") and "r" in mode:
            seen[name] = kw.get("encoding")
        return real(path, mode, *a, **kw)

    monkeypatch.setattr(builtins, "open", spy)
    wrote = C.write_companions(dest, clock, caps)
    monkeypatch.undo()
    assert wrote == 1
    assert seen == {"AS11CLOCK.csv": "utf-8", "Tepna_1_CLOCK.csv": "utf-8"}


def test_the_writer_skips_an_open_window_and_writes_it_later(tmp_path):
    early = _anchors(DEV0 - 3600, DEV1 + 3600)
    dest, clock, caps = _box(tmp_path, anchors=early)
    assert C.write_companions(dest, clock, caps) == 0
    with open(clock, "a") as fh:
        for h, d in _anchors(DEV1 + 2 * 3600, DEV1 + 8 * 3600):
            fh.write(f"w;{h};iso;{d};{h - d}\n")
    assert C.write_companions(dest, clock, caps) == 1


def test_the_writer_refuses_quietly_on_a_missing_tree_or_clock_log(tmp_path):
    assert C.write_companions(str(tmp_path / "nope"), "x", "y") == 0
    dest, clock, caps = _box(tmp_path)
    assert C.write_companions(dest, str(tmp_path / "absent.csv"), caps) == 0


def test_the_writer_skips_an_unlistable_night(tmp_path, monkeypatch):
    dest, clock, caps = _box(tmp_path, nights=(NIGHT, "20261128"))
    real = os.listdir
    bad = os.path.join(dest, "DATALOG", NIGHT)

    def listdir(p):
        if p == bad:
            raise PermissionError(p)
        return real(p)

    monkeypatch.setattr(C.os, "listdir", listdir)
    assert C.write_companions(dest, clock, caps) == 1
    assert not os.path.exists(os.path.join(bad, C.FILENAME))


def test_the_writer_reads_the_host_logs_of_the_days_around_the_night(tmp_path):
    dest, clock, caps = _box(tmp_path)
    a = _around()
    lo, hi = DEV0 - C.PAD_S, DEV1 + C.PAD_S
    hs = [h for h, d in a if lo <= d <= hi]
    t = dt.datetime.fromtimestamp(min(hs) + 60)
    day = os.path.join(caps, t.date().isoformat())
    os.makedirs(day)
    with open(os.path.join(day, "Tepna_20261127000143_CLOCK.csv"), "w") as fh:
        fh.write("\n".join([CLK, _clk(t.strftime("%Y-%m-%dT%H:%M:%S"))]) + "\n")
    assert C.write_companions(dest, clock, caps) == 1
    doc = json.loads(open(os.path.join(dest, "DATALOG", NIGHT, C.FILENAME)).read())
    assert doc["hostSync"]["rows"] == 1


def test_clock_logs_takes_the_day_before_to_two_days_after(tmp_path):
    for d, body in (("2026-11-25", "far-before"), ("2026-11-26", "a"), ("2026-11-29", "b"), ("2026-11-30", "far")):
        os.makedirs(tmp_path / d)
        (tmp_path / d / "Tepna_1_CLOCK.csv").write_text(body)
    os.makedirs(tmp_path / "2026-11-27" / "Tepna_2_CLOCK.csv")  # a directory: open() raises, skipped
    assert C._clock_logs(str(tmp_path), NIGHT) == ["a", "b"]
    assert C._clock_logs(str(tmp_path), "STR") == []
    assert C._clock_logs(str(tmp_path), "20261131") == []


# ── the daemon seam ────────────────────────────────────────────────────────────────────────────


def test_the_harvest_hook_runs_the_report_then_the_companions(monkeypatch):
    calls = []
    monkeypatch.setattr(capture, "_cpap_inventory_report", lambda *a: calls.append(("report", a)) or {"p": 1})
    monkeypatch.setattr(capture, "_cpap_clock_companions", lambda *a: calls.append(("clock", a)))
    assert capture._cpap_harvest_complete({"r": 1}, {"c": 1}, "/box", "/dest") == {"p": 1}
    assert calls == [("report", ({"r": 1}, {"c": 1}, "/box", "/dest")), ("clock", ("/box", "/dest"))]


def test_the_companion_seam_passes_the_box_roots_and_never_raises(monkeypatch, caplog):
    seen = []

    def fake(dest, clock, caps):
        seen.append((dest, clock, caps))
        return 2

    monkeypatch.setattr(C, "write_companions", fake)
    with caplog.at_level("INFO"):
        assert capture._cpap_clock_companions("/box", "/dest") == 2
    assert seen == [("/dest", os.path.join("/box", "AS11CLOCK.csv"), os.path.join("/box", "captures"))]
    assert "wrote 2 night(s)" in caplog.text
    monkeypatch.setattr(C, "write_companions", lambda *a: 0)
    assert capture._cpap_clock_companions("/box", "/dest") == 0

    def boom(*a):
        raise OSError("disk full")

    monkeypatch.setattr(C, "write_companions", boom)
    assert capture._cpap_clock_companions("/box", "/dest") is None
    assert "clock companion write failed" in caplog.text


# ── the survivors of #6074's first mutation run (sized by the API coder, each one planted by hand) ─


def _utc_ms(*parts):
    return calendar.timegm(dt.datetime(*parts).timetuple()) * 1000.0


def test_a_skipped_name_does_not_end_the_scan():
    """`continue`, never `break`: a junk name or an impossible day BEFORE a real stamp still yields it."""
    assert C.edf_device_starts(["junk", EDFS[0]]) == [DEV0]
    assert C.edf_device_starts(["20261131_010000_BRP.edf", EDFS[0]]) == [DEV0]


def test_floating_ms_is_zone_free_and_reads_a_short_fraction_as_tenths(monkeypatch):
    """The stamp is floating: the box zone never enters. `.1` is 100 ms, not 1 µs."""
    monkeypatch.setenv("TZ", "America/New_York")
    time.tzset()
    try:
        assert C._floating_ms("2026-11-27T00:00:00") == _utc_ms(2026, 11, 27)
    finally:
        monkeypatch.setenv("TZ", "UTC")
        time.tzset()
    assert C._floating_ms("2026-11-27T00:00:00.1") == _utc_ms(2026, 11, 27) + 100.0


def test_host_sync_skips_a_foreign_text_and_a_torn_line_but_keeps_reading():
    t = "2026-11-27T00:00:00"
    good = CLK + "\n" + _clk(t)
    at = _fl(t)
    assert C.host_sync(["not a clock log", good], at, at)["rows"] == 1
    assert C.host_sync([CLK + "\ntorn\n" + _clk(t)], at, at)["rows"] == 1


def test_host_sync_includes_a_row_exactly_at_the_span_end():
    lo, hi = _fl("2026-11-27T00:00:00"), _fl("2026-11-27T06:00:00")
    assert C.host_sync([CLK + "\n" + _clk("2026-11-27T06:00:00")], lo, hi)["rows"] == 1


def test_the_window_ends_at_the_LAST_start_not_the_second():
    late = "20261128_030000_BRP.edf"
    dev2 = DEV0 + (3 * 3600 - (1 * 3600 + 4 * 60 + 57))
    a = _anchors(DEV0 - 8 * 3600, dev2 + 8 * 3600)
    doc = C.night_companion(NIGHT, EDFS + [late], a, [])
    assert doc["windowDeviceEpochS"] == [DEV0 - C.PAD_S, dev2 + C.PAD_S]


def test_TWO_scoped_anchors_are_enough_to_measure():
    seen = []

    def analyze(scoped):
        seen.append(len(scoped))
        return {"ok": True, "offset_s": -AHEAD_S}

    a = [(DEV0 - AHEAD_S, DEV0), (DEV1 - AHEAD_S, DEV1), (DEV1 + C.PAD_S + 60 - AHEAD_S, DEV1 + C.PAD_S + 60)]
    doc = C.night_companion(NIGHT, EDFS, a, [], analyze_fn=analyze)
    assert seen == [2] and doc["anchors"] == 2
    assert doc["reason"] is None and doc["offsetSec"] == AHEAD_S


def test_host_zone_is_an_INTEGER_minute_count_read_at_the_newest_anchor(monkeypatch):
    monkeypatch.setenv("TZ", "UTC")
    time.tzset()
    zone = C.night_companion(NIGHT, EDFS, _around(), [])["hostZoneMin"]
    assert zone == 0 and isinstance(zone, int)
    real = C._time.localtime

    class _Zone:
        def __init__(self, gmtoff):
            self.tm_gmtoff = gmtoff

    # The zone at the anchor (+120 s here) differs from the zone now (+60 s): the file must carry the first.
    monkeypatch.setattr(C._time, "localtime", lambda t=None: _Zone(60) if t is None else _Zone(120))
    try:
        assert C.night_companion(NIGHT, EDFS, _around(), [])["hostZoneMin"] == 2
    finally:
        monkeypatch.setattr(C._time, "localtime", real)


def test_clock_logs_replaces_a_bad_byte_and_reads_past_an_unreadable_path(tmp_path):
    day = tmp_path / "2026-11-26"
    day.mkdir()
    (day / "Tepna_1_CLOCK.csv").mkdir()  # sorts first, open() raises, skipped
    (day / "Tepna_2_CLOCK.csv").write_bytes(b"ok\xff")
    assert C._clock_logs(str(tmp_path), NIGHT) == ["ok�"]


def test_the_writer_replaces_a_bad_byte_in_the_clock_log(tmp_path):
    dest, clock, caps = _box(tmp_path)
    with open(clock, "ab") as fh:
        fh.write(b"w;\xff;torn\n")
    assert C.write_companions(dest, clock, caps) == 1


def test_the_writer_never_reads_the_clock_log_when_every_night_is_done(tmp_path, monkeypatch):
    """A stray FILE in DATALOG is not a night, so it never makes work."""
    dest, clock, caps = _box(tmp_path)
    assert C.write_companions(dest, clock, caps) == 1
    (tmp_path / "cpap" / "DATALOG" / "STRAY.txt").write_text("x")
    reads = []
    monkeypatch.setattr(C.as11_clock, "anchor_rows", lambda text: reads.append(1) or [])
    assert C.write_companions(dest, clock, caps) == 0
    assert reads == []


def test_the_writer_counts_every_night_and_skips_one_with_no_stamped_EDF(tmp_path):
    dest, clock, caps = _box(tmp_path, nights=(NIGHT, "20261128"))
    (tmp_path / "cpap" / "DATALOG" / "20261126").mkdir()  # sorts first, no EDF: no document
    assert C.write_companions(dest, clock, caps) == 2
    assert not os.path.exists(os.path.join(dest, "DATALOG", "20261126", C.FILENAME))


def test_the_writer_stages_the_file_in_the_night_folder_and_writes_sorted_one_space_JSON(tmp_path, monkeypatch):
    dest, clock, caps = _box(tmp_path)
    nd = os.path.join(dest, "DATALOG", NIGHT)
    moves = []
    real = os.replace
    monkeypatch.setattr(C.os, "replace", lambda s, d: moves.append((s, d)) or real(s, d))
    assert C.write_companions(dest, clock, caps) == 1
    assert moves == [(os.path.join(nd, C.FILENAME + ".tmp"), os.path.join(nd, C.FILENAME))]
    text = open(os.path.join(nd, C.FILENAME), encoding="utf-8").read()
    assert text == json.dumps(json.loads(text), indent=1, sort_keys=True) + "\n"
    assert text.startswith('{\n "anchors": ')


# ── Tern batch 33, unit K1 ─────────────────────────────────────────────────────────────────────────
GEO = "# elevation_m=231.5 fix=1 sats=9 hdop=0.9 source=gps"


def test_host_sync_reads_a_clock_log_whose_header_follows_comment_lines():
    """CC1: HostClockLogWriter writes `# elevation_m=` before the header on a box with geo on. Read from
    line 0, every such log was skipped, and the companion said no-host-clock-rows."""
    t = "2026-11-27T00:00:00"
    at = _fl(t)
    doc = C.host_sync(["\n".join([GEO, "# second note", CLK, _clk(t)])], at, at)
    assert doc is not None and doc["rows"] == 1 and doc["held"] is True


def test_host_sync_skips_a_log_of_comment_lines_only():
    assert C.host_sync([GEO + "\n# x\n"], 0.0, 1e18) is None


def test_the_writer_reads_a_geo_clock_log(tmp_path):
    dest, clock, caps = _box(tmp_path)
    a = _around()
    lo, hi = DEV0 - C.PAD_S, DEV1 + C.PAD_S
    hs = [h for h, d in a if lo <= d <= hi]
    t = dt.datetime.fromtimestamp(min(hs) + 60)
    day = os.path.join(caps, t.date().isoformat())
    os.makedirs(day)
    with open(os.path.join(day, "Tepna_20261127000143_CLOCK.csv"), "w") as fh:
        fh.write("\n".join([GEO, CLK, _clk(t.strftime("%Y-%m-%dT%H:%M:%S"))]) + "\n")
    assert C.write_companions(dest, clock, caps) == 1
    doc = json.loads(open(os.path.join(dest, "DATALOG", NIGHT, C.FILENAME)).read())
    assert doc["hostSync"]["rows"] == 1 and doc["hostSyncReason"] is None


LATE = "20261128_053000_BRP.edf"  # a later session of the same night, copied by a later harvest


def test_a_night_that_grew_gets_a_new_companion_with_the_wider_window(tmp_path):
    """CC2: a part-copied night wrote a companion with a short window, and no run revised it."""
    late = DEV0 + (4 * 3600 + 25 * 60 + 3)  # 05:30:00 − 01:04:57
    dest, clock, caps = _box(tmp_path, anchors=_anchors(DEV0 - 8 * 3600, late + 8 * 3600))
    assert C.write_companions(dest, clock, caps) == 1
    path = os.path.join(dest, "DATALOG", NIGHT, C.FILENAME)
    first = json.loads(open(path).read())
    assert first["edfFiles"] == 2
    open(os.path.join(dest, "DATALOG", NIGHT, LATE), "w").write("x")
    assert C.write_companions(dest, clock, caps) == 1
    doc = json.loads(open(path).read())
    assert doc["edfFiles"] == 3
    assert doc["windowDeviceEpochS"] == [DEV0 - C.PAD_S, late + C.PAD_S]
    assert C.write_companions(dest, clock, caps) == 0, "a current companion is left alone"


def test_a_grown_night_with_an_open_window_keeps_its_old_companion(tmp_path):
    dest, clock, caps = _box(tmp_path)
    assert C.write_companions(dest, clock, caps) == 1
    path = os.path.join(dest, "DATALOG", NIGHT, C.FILENAME)
    before = open(path).read()
    open(os.path.join(dest, "DATALOG", NIGHT, LATE), "w").write("x")
    assert C.write_companions(dest, clock, caps) == 0, "no anchor past the new window's end yet"
    assert open(path).read() == before


def test_a_new_file_that_is_no_stamped_EDF_does_not_rewrite(tmp_path, monkeypatch):
    dest, clock, caps = _box(tmp_path)
    assert C.write_companions(dest, clock, caps) == 1
    open(os.path.join(dest, "DATALOG", NIGHT, "notes.txt"), "w").write("x")
    reads = []
    monkeypatch.setattr(C.as11_clock, "anchor_rows", lambda text: reads.append(1) or [])
    assert C.write_companions(dest, clock, caps) == 0
    assert reads == []


def _companion_with(tmp_path, text):
    dest, clock, caps = _box(tmp_path)
    nd = os.path.join(dest, "DATALOG", NIGHT)
    open(os.path.join(nd, C.FILENAME), "w").write(text)
    return nd, os.listdir(nd)


def test_a_companion_with_a_lower_count_is_not_current(tmp_path):
    nd, names = _companion_with(tmp_path, json.dumps({"edfFiles": 1}))
    assert C._companion_current(nd, names) is False


def test_a_companion_with_an_equal_count_is_current(tmp_path):
    nd, names = _companion_with(tmp_path, json.dumps({"edfFiles": 2}))
    assert C._companion_current(nd, names) is True


def test_a_companion_this_code_cannot_read_is_left_alone(tmp_path):
    for i, text in enumerate(("{torn", "[1, 2]", json.dumps({"edfFiles": "2"}), json.dumps({"edfFiles": True}), "{}")):
        nd, names = _companion_with(tmp_path / str(i), text)
        assert C._companion_current(nd, names) is True, text


def test_an_unreadable_companion_is_left_alone(tmp_path, monkeypatch):
    nd, names = _companion_with(tmp_path, json.dumps({"edfFiles": 1}))
    real = open

    def boom(p, *a, **k):
        if str(p).endswith(C.FILENAME):
            raise PermissionError(p)
        return real(p, *a, **k)

    monkeypatch.setattr("builtins.open", boom)
    assert C._companion_current(nd, names) is True


def test_a_folder_with_no_companion_is_not_current(tmp_path):
    dest, clock, caps = _box(tmp_path)
    nd = os.path.join(dest, "DATALOG", NIGHT)
    assert C._companion_current(nd, os.listdir(nd)) is False


def test_the_companion_is_read_as_utf8_and_never_in_the_host_locale(tmp_path, monkeypatch):
    nd, names = _companion_with(tmp_path, json.dumps({"edfFiles": 2}))
    seen = []
    real = open

    def spy(path, *a, **k):
        seen.append(k.get("encoding"))
        return real(path, *a, **k)

    monkeypatch.setattr(C, "open", spy, raising=False)
    assert C._companion_current(nd, names) is True
    assert seen == ["utf-8"]


def test_a_file_that_sorts_before_the_nights_does_not_end_the_walk(tmp_path):
    dest, clock, caps = _box(tmp_path)
    (tmp_path / "cpap" / "DATALOG" / "000.txt").write_text("x")
    assert C.write_companions(dest, clock, caps) == 1
    assert os.path.exists(os.path.join(dest, "DATALOG", NIGHT, C.FILENAME))
