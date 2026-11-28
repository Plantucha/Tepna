"""The CPAP clock companion — one JSON file per night beside the card's EDFs (board #9602, #9603, #9613).

The box measures the AS11 clock, but only box code read it. These tests pin the sign, the fixed
device zone, the window, the absence rules and the host sync summary the Integrator's ladder reads."""

import datetime as dt
import json
import os
import time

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
