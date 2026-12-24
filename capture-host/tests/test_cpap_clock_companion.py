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
from zoneinfo import ZoneInfo

import pytest

import as11_clock
import capture
import cpap_clock_companion as C
import writers

HDR = "host_wall;host_epoch_s;device_iso;device_epoch_s;offset_s"
AHEAD_S = 1300.0  # the AS11 reads ~21.7 min FAST — measured on this box (#9613: +1292 → +1306 s)
NIGHT = "20261127"
EDFS = ["20261128_010457_CSL.edf", "20261128_010506_BRP.edf", "Identification.json"]
# 2026-11-28 01:04:57 device civil at UTC−4 → device epoch
DEV0 = dt.datetime(2026, 11, 28, 1, 4, 57, tzinfo=dt.timezone.utc).timestamp() + 240 * 60
DEV1 = DEV0 + 9.0
# Each EDF's header span: one hour of therapy per file.
SPANS = {EDFS[0]: 3600.0, EDFS[1]: 3600.0}
# What the device clock read when the box first saw Therapy: the file stamp itself, so the zone is −240.
ON = [DEV0]
JHDR = "host_ms;prior_state;state;transition;action;trigger;confidence;reachable;fg_state;last_therapy_use;mask_pressure;baseline_use"


def _jrow(host_s, fg, reachable="True"):
    return f"{int(round(host_s * 1000))};idle;idle;;;t;c;{reachable};{fg};;;"


def _journal(onset_host_s=DEV0 - AHEAD_S):
    """A session journal with one witnessed start: Standby one poll before Therapy."""
    return "\n".join([JHDR, _jrow(onset_host_s - 30.0, "Standby"), _jrow(onset_host_s, "Therapy")]) + "\n"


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
    doc = C.night_companion(NIGHT, EDFS, _around(), [], onset_readings=ON)
    assert doc["offsetSec"] == AHEAD_S
    assert as11_clock.analyze(_around())["offset_s"] == -AHEAD_S
    assert doc["sign"].startswith("offsetSec = deviceEpochS - hostEpochS")
    assert doc["reason"] is None and doc["schema"] == "tepna.cpap-clock/1"


def test_a_slow_device_is_negative():
    assert C.night_companion(NIGHT, EDFS, _around(ahead=-45.0), [], onset_readings=ON)["offsetSec"] == -45.0


def test_the_EDF_stamp_is_device_civil_at_a_FIXED_UTC_minus_4():
    """#9613: 37/39 SD headers match UTC−4 on both sides of the 2026-11-01 change; 0/39 match UTC−5."""
    assert C.DEVICE_ZONE_MIN == -240
    assert C.edf_device_starts(EDFS) == [DEV0, DEV1]
    assert C.night_companion(NIGHT, EDFS, _around(), [], onset_readings=ON)["deviceZoneMin"] == -240


def test_a_name_with_no_stamp_or_an_impossible_day_is_skipped_never_guessed():
    assert C.edf_device_starts(["20261131_010000_BRP.edf", "STR.edf", "x.txt"]) == []
    assert C.night_companion(NIGHT, ["20261131_010000_BRP.edf", "STR.edf"], _around(), [], onset_readings=ON) is None


def test_an_OPEN_window_writes_nothing_yet():
    """The detector takes anchors only while the stream is idle. Until an anchor exists past the
    window's end, the night's after-therapy anchors are not in, so the value would be half a window."""
    hi = DEV1 + C.PAD_S
    assert C.night_companion(NIGHT, EDFS, _anchors(DEV0 - 3600, hi - 1), [], onset_readings=ON) is None
    assert C.night_companion(NIGHT, EDFS, [], [], onset_readings=ON) is None
    assert (
        C.night_companion(NIGHT, EDFS, _anchors(DEV0 - 3600, hi - 1) + [(hi - AHEAD_S, hi)], [], onset_readings=ON)
        is not None
    )


LONG = {EDFS[0]: 8 * 3600.0, EDFS[1]: 8 * 3600.0}  # one session of 8 h, past the 6 h pad of its start


def _doc_long(anchors, spans=LONG, onsets=ON):
    return C.night_companion(NIGHT, EDFS, anchors, [], onset_readings=onsets, edf_spans=spans)


def test_the_window_of_a_LONG_session_reaches_past_its_END():
    """The end of the later file is DEV1 + 8 h, so the window closes 1 h after that and not at 6 h."""
    doc = _doc_long(_anchors(DEV0 - 3600, DEV1 + 12 * 3600))
    assert doc["windowDeviceEpochS"] == [DEV0 - 6 * 3600, DEV1 + 9 * 3600]


def test_a_night_with_anchors_only_AFTER_a_long_session_gets_its_offset():
    """The detector takes no anchor while the machine streams. The box came up during this night, so its
    first anchors stand after the therapy: at 6 h past the start the window held none of them."""
    doc = _doc_long(_anchors(DEV1 + 8 * 3600 + 60, DEV1 + 12 * 3600))
    assert doc["offsetSec"] == AHEAD_S and doc["reason"] is None


def test_a_long_session_waits_for_an_anchor_past_its_own_window():
    before = _anchors(DEV0 - 3600, DEV0)
    hi = DEV1 + 9 * 3600
    assert _doc_long(before + [(hi - 1 - AHEAD_S, hi - 1)]) is None
    assert _doc_long(before + [(hi - AHEAD_S, hi)]) is not None


def test_a_night_with_no_zone_waits_for_the_end_of_the_LONG_session_too():
    """No zone: the latest end that any zone gives is the end at UTC−12, so the wait is 12 h longer."""
    hi = (DEV1 - 240 * 60) + 9 * 3600 + 12 * 3600
    assert _doc_long([(hi - 1 - AHEAD_S, hi - 1)], onsets=[]) is None
    assert _doc_long([(hi - AHEAD_S, hi)], onsets=[])["deviceZoneMin"] is None


def test_a_SHORT_session_keeps_the_pad_of_its_start_and_an_UNREAD_span_moves_nothing():
    around = _anchors(DEV0 - 3600, DEV1 + 12 * 3600)
    for spans in (SPANS, None, {}, {EDFS[0]: 8 * 3600.0, EDFS[1]: None}):
        assert _doc_long(around, spans=spans)["windowDeviceEpochS"][1] == DEV1 + 6 * 3600, spans


def test_a_closed_window_with_no_anchors_inside_is_NULL_with_a_reason_never_zero():
    far = [(DEV1 + 30 * 3600 - AHEAD_S, DEV1 + 30 * 3600)]
    doc = C.night_companion(NIGHT, EDFS, far, [], onset_readings=ON)
    assert doc["offsetSec"] is None and doc["reason"] == "no-anchors-in-window" and doc["anchors"] == 0
    one = [(DEV0 - AHEAD_S, DEV0)] + far
    doc = C.night_companion(NIGHT, EDFS, one, [], onset_readings=ON)
    assert doc["offsetSec"] is None and doc["anchors"] == 1
    assert doc["spanS"] is None and doc["measuredAtMs"] is None and doc["hostSync"] is None


def test_an_analyze_refusal_is_null_with_its_own_reason():
    for res in ({"ok": False}, {"ok": True, "offset_s": None}):
        doc = C.night_companion(NIGHT, EDFS, _around(), [], analyze_fn=lambda _r, res=res: res, onset_readings=ON)
        assert doc["offsetSec"] is None and doc["reason"] == "analyze-refused"


def test_only_anchors_INSIDE_the_window_move_the_value():
    """Anchors a week away carry a different offset; the median must not see them."""
    stale = _anchors(DEV0 - 7 * 86400, DEV0 - 6 * 86400, ahead=AHEAD_S - 20.0)
    doc = C.night_companion(NIGHT, EDFS, stale + _around(), [], onset_readings=ON)
    assert doc["offsetSec"] == AHEAD_S
    lo, hi = doc["windowDeviceEpochS"]
    assert (lo, hi) == (DEV0 - C.PAD_S, DEV1 + C.PAD_S)
    assert doc["anchors"] == sum(1 for _, d in _around() if lo <= d <= hi)
    edge = [(lo - AHEAD_S, lo), (hi - AHEAD_S, hi)]
    assert C.night_companion(NIGHT, EDFS, edge, [], onset_readings=ON)["anchors"] == 2


def test_measured_at_is_the_NEWEST_scoped_anchor_in_floating_ms_and_span_is_published():
    a = _around()
    doc = C.night_companion(NIGHT, EDFS, a, [], onset_readings=ON, host_zone=UTC)
    lo, hi = doc["windowDeviceEpochS"]
    hs = [h for h, d in a if lo <= d <= hi]
    assert doc["measuredAtMs"] == max(hs) * 1000.0
    assert doc["spanS"] == max(hs) - min(hs)
    assert doc["edfFiles"] == 2


def test_the_stamp_is_FLOATING_in_the_zone_the_NIGHT_states_not_the_readers(monkeypatch):
    """TZ-4: `measuredAtMs` is a civil time, so a reader in another zone must publish the same number.
    The old read went through `_time.localtime`, which answered for the machine."""
    a = _around()
    hs = [h for h, d in a if DEV0 - C.PAD_S <= d <= DEV1 + C.PAD_S]
    exp = dt.datetime.fromtimestamp(max(hs), tz=NY).replace(tzinfo=dt.timezone.utc).timestamp() * 1000.0
    for tz in ("Asia/Tokyo", "UTC"):
        monkeypatch.setenv("TZ", tz)
        time.tzset()
        doc = C.night_companion(NIGHT, EDFS, a, [], onset_readings=ON, host_zone=NY)
        assert doc["measuredAtMs"] == exp, tz
        assert doc["hostZoneStartMin"] == -300, tz


def test_host_zone_is_the_zone_the_NIGHT_states_over_the_therapy():
    doc = C.night_companion(NIGHT, EDFS, _around(), [], onset_readings=ON, edf_spans=SPANS, host_zone=NY)
    assert doc["hostZoneMin"] == -300 and doc["hostZoneStartMin"] == doc["hostZoneEndMin"] == -300
    assert doc["crossesZoneChange"] is False and doc["hostZoneReason"] is None
    utc = C.night_companion(NIGHT, EDFS, _around(), [], onset_readings=ON, edf_spans=SPANS, host_zone=UTC)
    assert utc["hostZoneMin"] == 0


def test_a_night_that_states_NO_zone_publishes_the_absence_under_its_own_name():
    """TZ-4, row 2026-12-04-the-stated-capture-zone-reaches-no-deployed-unit. The zone is a fact about
    the night. With none stated every zone-bearing field is null, and the offset still stands: it is a
    difference of two clocks and needs no zone."""
    doc = C.night_companion(
        NIGHT, EDFS, _around(), [CLK], onset_readings=ON, edf_spans=SPANS, host_zone_reason="no-sidecar"
    )
    assert doc["hostZoneStated"] is False and doc["hostZoneSource"] == "no-sidecar"
    assert doc["hostZoneMin"] is None and doc["hostZoneStartMin"] is None and doc["hostZoneEndMin"] is None
    assert doc["crossesZoneChange"] is None and doc["hostZoneReason"] == "host-zone-unstated"
    assert doc["measuredAtMs"] is None
    # A sync read folds civil stamps, so it does not run at all without a stated zone.
    assert doc["hostSync"] is None and doc["hostSyncReason"] == "host-zone-unstated"
    assert doc["offsetSec"] == AHEAD_S and doc["reason"] is None


def test_the_zone_helpers_ANSWER_NULL_with_no_stated_zone():
    assert C._zone_min_at(_fl("2026-11-28T01:00:00")) is None
    assert C._floating_ms_in(_fl("2026-11-28T01:00:00")) is None
    assert C._zone_min_at(_fl("2026-11-28T01:00:00"), UTC) == 0
    assert C._zone_min_at(_fl("2026-11-28T01:00:00"), NY) == -300
    assert C._floating_ms_in(_fl("2026-11-28T01:00:00"), UTC) == _fl("2026-11-28T01:00:00") * 1000.0
    assert C._floating_ms_in(_fl("2026-11-28T01:00:00"), NY) == _fl("2026-11-27T20:00:00") * 1000.0


LO_H = DEV0 - AHEAD_S - 60.0
HI_H = DEV1 + 3600.0 - AHEAD_S + 60.0


def test_the_floating_stamp_keeps_the_SUB_SECOND_part_of_the_host_instant():
    """A sub-second read is a measurement, and a stamp that drops it moves the night by up to a second.
    The helper folds the whole instant, microseconds included, in each zone."""
    t = _fl("2026-11-28T01:00:00")
    assert C._floating_ms_in(t + 0.25, UTC) == (t + 0.25) * 1000.0
    assert C._floating_ms_in(t + 0.25, NY) == (_fl("2026-11-27T20:00:00") + 0.25) * 1000.0
    assert C._zone_min_at(t + 0.25, NY) == -300


def test_an_unstated_zone_leaves_the_SYNC_unread_even_when_the_fallback_would_resolve_it(monkeypatch):
    """TZ-4. `host_sync` with no zone asks `localstamp.capture_zone()`, which is this box's own
    configuration and not a fact about the night. Here the fallback names the very zone that wrote
    these rows, so a reader that still called it would publish a summary. This one reads nothing."""
    monkeypatch.setenv("TEPNA_CAPTURE_TZ", "UTC")
    log = "\n".join([CLK, _clk("2026-11-28T05:00:00")])
    doc = C.night_companion(
        NIGHT, EDFS, _around(), [log], onset_readings=ON, edf_spans=SPANS, host_zone_reason="no-sidecar"
    )
    assert _hs([log], LO_H, HI_H)["rows"] == 1  # the fallback zone WOULD have resolved the row
    assert doc["hostSync"] is None and doc["hostSyncReason"] == "host-zone-unstated"


def test_the_sync_read_folds_its_rows_in_the_STATED_zone_not_the_boxs_fallback(monkeypatch):
    """TZ-4. The row falls inside the therapy only when a reader folds it in the zone the night states.
    A reader that passed no zone would fold it in this box's configured zone, nine hours away, and
    would report no host clock row at all."""
    monkeypatch.setenv("TEPNA_CAPTURE_TZ", "Asia/Tokyo")
    log = "\n".join([CLK, _clk("2026-11-28T05:00:00")])
    doc = C.night_companion(
        NIGHT,
        EDFS,
        _around(),
        [log],
        onset_readings=ON,
        edf_spans=SPANS,
        host_zone=UTC,
        host_zone_reason="stated",
    )
    assert doc["hostSync"]["rows"] == 1 and doc["hostSyncReason"] is None
    # CONTROL · the same rows, read in the fallback zone, fall outside the span entirely.
    assert C.host_sync([log], LO_H, HI_H) is None


class _StepZone(dt.tzinfo):
    """A stated zone that leaves UTC−4 for UTC−5 at host second `at_s`, logging each read in `seen`.

    The builder now takes the night's zone as an argument, so a test states a zone object where it
    once patched the clock library of the process (TZ-4)."""

    def __init__(self, at_s, seen):
        self.at_s, self.seen = at_s, seen

    def utcoffset(self, when):
        t = when.replace(tzinfo=dt.timezone.utc).timestamp()
        self.seen.append(t)
        return dt.timedelta(seconds=-14400 if t < self.at_s else -18000)

    def dst(self, when):
        return dt.timedelta(0)


def test_a_zone_change_INSIDE_the_therapy_is_a_clock_seam_and_refuses(monkeypatch):
    """C-1: the box zone changed between the first EDF start and the last EDF end. One `hostZoneMin`
    puts half the night 60 min off, so the file carries both ends and no single zone."""
    seen = []
    start_h, end_h = DEV0 - AHEAD_S, DEV1 + 3600.0 - AHEAD_S
    zone = _StepZone(start_h + 1800.0, seen)
    doc = C.night_companion(NIGHT, EDFS, _around(), [], onset_readings=ON, edf_spans=SPANS, host_zone=zone)
    hs = [h for h, d in _around() if DEV0 - C.PAD_S <= d <= DEV1 + C.PAD_S]
    # Both ends of the therapy, then the stamp: every host instant folds in the STATED zone.
    assert seen == [start_h, end_h, max(hs)]
    assert (doc["hostZoneStartMin"], doc["hostZoneEndMin"]) == (-240, -300)
    assert doc["crossesZoneChange"] is True and doc["hostZoneMin"] is None
    assert doc["hostZoneReason"] == "clock-seam"


def test_a_zone_change_AFTER_the_last_EDF_end_does_not_reach_the_night(monkeypatch):
    """The newest anchor sits up to PAD_S past the last EDF. A change there is not the night's zone."""
    seen = []
    zone = _StepZone(DEV1 + 3600.0 - AHEAD_S + 1.0, seen)
    doc = C.night_companion(NIGHT, EDFS, _around(), [], onset_readings=ON, edf_spans=SPANS, host_zone=zone)
    assert doc["hostZoneMin"] == -240 and doc["crossesZoneChange"] is False and doc["hostZoneReason"] is None


def test_the_end_is_the_LATEST_start_plus_its_span_not_the_longest_span():
    seen = []
    spans = {EDFS[0]: 7200.0, EDFS[1]: 60.0}
    C.night_companion(NIGHT, EDFS, _around(), [], onset_readings=ON, edf_spans=spans, host_zone=_StepZone(0.0, seen))
    assert seen[1] == DEV0 + 7200.0 - AHEAD_S


@pytest.mark.parametrize(
    "spans",
    [None, {}, {EDFS[0]: 3600.0}, {EDFS[0]: 3600.0, EDFS[1]: -1.0}, {EDFS[0]: 3600.0, EDFS[1]: True}],
)
def test_an_unread_span_leaves_the_end_UNREAD_never_the_start_zone_borrowed(spans):
    doc = C.night_companion(NIGHT, EDFS, _around(), [], onset_readings=ON, edf_spans=spans, host_zone=UTC)
    assert doc["hostZoneStartMin"] == 0 and doc["hostZoneEndMin"] is None
    assert doc["crossesZoneChange"] is None and doc["hostZoneMin"] is None
    assert doc["hostZoneReason"] == "edf-span-unread" and doc["offsetSec"] == AHEAD_S


def test_edf_device_end_reads_only_stamped_names():
    assert C.edf_device_end(EDFS, -240, SPANS) == DEV1 + 3600.0
    assert C.edf_device_end(EDFS, 0, SPANS) == DEV1 + 3600.0 - 240 * 60
    assert C.edf_device_end(["Identification.json"], -240, None) is None
    assert C.edf_device_end([EDFS[0]], -240, {EDFS[0]: 0}) == DEV0
    assert C.edf_device_end([EDFS[0]], -240, None) is None


def test_edf_device_end_skips_an_unstamped_name_and_keeps_reading():
    """`continue`, never `break`: a name with no stamp BEFORE a stamped EDF still yields its end."""
    assert C.edf_device_end(["Identification.json", EDFS[0]], -240, SPANS) == DEV0 + 3600.0
    assert C.edf_device_end(["20261131_010000_BRP.edf", EDFS[1]], -240, SPANS) == DEV1 + 3600.0


def test_edf_span_s_reads_the_256_byte_main_header_only(tmp_path, monkeypatch):
    """An EDF can hold tens of MB. The span sits in the main header, so the reader asks for 256 bytes."""
    asked = []
    real = open

    class _Fh:
        def __init__(self, fh):
            self.fh = fh

        def __enter__(self):
            return self

        def __exit__(self, *a):
            self.fh.close()

        def read(self, size=-1):
            asked.append(size)
            return self.fh.read(size)

        def fileno(self):
            return self.fh.fileno()

    p = tmp_path / "a.edf"
    p.write_bytes(_edf_head(b"60", b"60") + b"\0" * 4096)
    monkeypatch.setattr(C, "open", lambda path, mode="r": _Fh(real(path, mode)), raising=False)
    assert C.edf_span_s(str(p)) == 3600.0
    assert asked == [256, 256], "the main header and the one signal header, never a sample"


def _edf_head(n=b"60", dur=b"60", body=None):
    """A main header, one signal header of one sample per record, and the body the count states."""
    raw = bytearray(b" " * 512)
    raw[184:187] = b"512"
    raw[236 : 236 + len(n)] = n
    raw[244 : 244 + len(dur)] = dur
    raw[252:253] = b"1"
    raw[256 + 216 : 256 + 217] = b"1"
    if body is None:
        body = 2 * int(n) if n.lstrip(b"-").isdigit() and int(n) > 0 else 0
    return bytes(raw) + b"\0" * body


def test_edf_span_s_is_records_times_duration_from_the_header(tmp_path):
    p = tmp_path / "a.edf"
    p.write_bytes(_edf_head(b"60", b"60") + b"\0" * 99)
    assert C.edf_span_s(str(p)) == 3600.0
    p.write_bytes(_edf_head(b"7", b"0.5"))
    assert C.edf_span_s(str(p)) == 3.5
    p.write_bytes(_edf_head(b"0", b"60"))
    assert C.edf_span_s(str(p)) == 0.0


def test_edf_span_s_is_NONE_for_an_absent_short_torn_or_negative_header(tmp_path):
    p = tmp_path / "a.edf"
    assert C.edf_span_s(str(p)) is None
    p.write_bytes(_edf_head()[:255])
    assert C.edf_span_s(str(p)) is None
    p.write_bytes(_edf_head(b"x", b"60"))
    assert C.edf_span_s(str(p)) is None
    p.write_bytes(_edf_head(b"60", b"y"))
    assert C.edf_span_s(str(p)) is None
    p.write_bytes(_edf_head(b"-1", b"60"))
    assert C.edf_span_s(str(p)) is None


def test_edf_span_s_is_NONE_for_a_span_that_no_night_has(tmp_path):
    """A broken duration field gave a span of a week, or no number at all. The window then ended after every
    anchor of the night, so the companion waited for ever."""
    p = tmp_path / "a.edf"
    for dur in (b"nan", b"inf", b"1441"):
        p.write_bytes(_edf_head(b"60", dur))
        assert C.edf_span_s(str(p)) is None, dur
    p.write_bytes(_edf_head(b"60", b"1440"))
    assert C.edf_span_s(str(p)) == 86400.0, "one whole day still reads"


def test_WXT13_edf_span_s_is_NONE_for_a_header_over_a_short_body(tmp_path):
    """Shrike 855 S2: a write cut after the header keeps a whole main header. The span is unread."""
    p = tmp_path / "a.edf"
    p.write_bytes(_edf_head(b"60", b"60", body=119))
    assert C.edf_span_s(str(p)) is None
    p.write_bytes(_edf_head(b"60", b"60", body=120))
    assert C.edf_span_s(str(p)) == 3600.0, "ANTI-VACUITY: the whole body reads"
    p.write_bytes(_edf_head(b"60", b"60")[:500])
    assert C.edf_span_s(str(p)) is None, "a torn signal header"
    raw = bytearray(_edf_head(b"60", b"60"))
    raw[184:187] = b"768"
    p.write_bytes(bytes(raw))
    assert C.edf_span_s(str(p)) is None, "a header-bytes field that disagrees with the signal count"


CLK = (
    "Phone timestamp;trust;absolute_ok;synchronized;server;stratum;reference;root_dispersion_ms;jitter_us;"
    "packet_count;reason;chrony_skew_ppm;timebase;capture_absorbed_sec"
)


def _clk(stamp, ok="1", stratum="1", ref="PPS", disp="0.08", absorbed="0.0"):
    return f"{stamp};disciplined;{ok};1;;{stratum};{ref};{disp};30;;synced;0.7;host-disciplined;{absorbed}"


UTC = ZoneInfo("UTC")
NY = ZoneInfo("America/New_York")


def _fl(stamp):
    """A zone-less stamp read in UTC → real epoch seconds."""
    return dt.datetime.fromisoformat(stamp).replace(tzinfo=dt.timezone.utc).timestamp()


def _hs(logs, lo, hi, zone=UTC):
    return C.host_sync(logs, lo, hi, zone=zone)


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
    got = _hs([log, "", "a;b\n1;2", None], _fl("2026-11-27T22:00:00"), _fl("2026-11-28T06:00:00"))
    assert got == {
        "rows": 3,
        "absoluteOkRows": 3,
        "held": True,
        "references": ["GPS", "PPS"],
        "stratumMax": 2.0,
        "rootDispersionMsMax": 0.20,
        "absorbedUnknownRows": 0,
    }


def test_host_sync_reads_REAL_seconds_across_a_fall_back_night():
    """C-2: on 2026-11-01 New York repeats 01:00–02:00. Floating ms put the span's ends out of order
    and the repeated hour on top of the first. Real seconds keep every row, each once, in order."""
    stamps = ["00:30", "01:00", "01:30", "01:00", "01:30", "02:00"]
    log = "\n".join([CLK] + [_clk(f"2026-11-01T{s}:00") for s in stamps])
    lo = dt.datetime(2026, 11, 1, 4, 30, tzinfo=dt.timezone.utc).timestamp()  # 00:30 EDT
    hi = dt.datetime(2026, 11, 1, 7, 0, tzinfo=dt.timezone.utc).timestamp()  # 02:00 EST
    assert _hs([log], lo, hi, zone=NY)["rows"] == 6
    # Only the SECOND 01:00 and 01:30 (EST, 06:00Z and 06:30Z) fall in the second pass of the hour.
    lo2 = dt.datetime(2026, 11, 1, 6, 0, tzinfo=dt.timezone.utc).timestamp()
    hi2 = dt.datetime(2026, 11, 1, 6, 30, tzinfo=dt.timezone.utc).timestamp()
    assert _hs([log], lo2, hi2, zone=NY)["rows"] == 2


def test_host_sync_adds_capture_absorbed_sec_to_reach_civil_time():
    """C-3: a session open over the fall-back keeps stamping its pre-change frame. `03:30` with
    −3600 absorbed is 02:30 EST, 07:30Z; read as written it is 08:30Z, outside the span."""
    lo = dt.datetime(2026, 11, 1, 7, 0, tzinfo=dt.timezone.utc).timestamp()
    hi = dt.datetime(2026, 11, 1, 8, 0, tzinfo=dt.timezone.utc).timestamp()
    held = "\n".join([CLK, _clk("2026-11-01T03:30:00", absorbed="-3600.0")])
    got = _hs([held], lo, hi, zone=NY)
    assert got["rows"] == 1 and got["absorbedUnknownRows"] == 0
    assert _hs(["\n".join([CLK, _clk("2026-11-01T03:30:00")])], lo, hi, zone=NY) is None
    # 02:30 EST is 07:30Z, inside the span. +3600 moves it to 08:30Z: the sign is stamp PLUS absorbed.
    assert _hs(["\n".join([CLK, _clk("2026-11-01T02:30:00")])], lo, hi, zone=NY)["rows"] == 1
    ahead = "\n".join([CLK, _clk("2026-11-01T02:30:00", absorbed="3600.0")])
    assert _hs([ahead], lo, hi, zone=NY) is None


def test_a_row_with_no_absorbed_value_is_read_as_written_and_COUNTED():
    """§∅: an old log has no `capture_absorbed_sec` column, and a blank cell means the poller never set
    it. Both rows are read as written, and the count says how many."""
    old = CLK.rsplit(";", 1)[0]
    log_old = "\n".join([old, _clk("2026-11-27T22:00:00").rsplit(";", 1)[0]])
    log_blank = "\n".join([CLK, _clk("2026-11-27T23:00:00", absorbed=""), _clk("2026-11-27T23:30:00")])
    got = _hs([log_old, log_blank], _fl("2026-11-27T21:00:00"), _fl("2026-11-28T01:00:00"))
    assert got["rows"] == 3 and got["absorbedUnknownRows"] == 2


def test_host_sync_skips_a_row_with_no_stamp_and_keeps_reading():
    """`continue`, never `break`: a stampless row BEFORE a good row in the same log still yields it."""
    log = "\n".join([CLK, _clk("not a stamp"), _clk("2026-13-28T00:30:00"), _clk("2026-11-27T22:00:00")])
    assert _hs([log], _fl("2026-11-27T21:00:00"), _fl("2026-11-28T01:00:00"))["rows"] == 1


def test_one_row_without_absolute_time_breaks_held():
    log = "\n".join([CLK, _clk("2026-11-27T22:00:00"), _clk("2026-11-27T23:00:00", ok="0")])
    got = _hs([log], _fl("2026-11-27T21:00:00"), _fl("2026-11-28T01:00:00"))
    assert got["held"] is False and got["absoluteOkRows"] == 1 and got["rows"] == 2


def test_host_sync_with_blank_numbers_reports_none_not_zero():
    log = "\n".join([CLK, _clk("2026-11-27T22:00:00", stratum="", disp="")])
    got = _hs([log], _fl("2026-11-27T21:00:00"), _fl("2026-11-28T01:00:00"))
    assert got["stratumMax"] is None and got["rootDispersionMsMax"] is None and got["references"] == ["PPS"]


def test_no_host_clock_row_in_the_span_is_NULL_with_a_reason():
    assert _hs([CLK], 0.0, 1e15) is None
    doc = C.night_companion(NIGHT, EDFS, _around(), [CLK], onset_readings=ON, host_zone=UTC)
    assert doc["hostSync"] is None and doc["hostSyncReason"] == "no-host-clock-rows"


def test_the_companion_reads_the_host_rows_over_the_anchor_span():
    a = _around()
    lo, hi = DEV0 - C.PAD_S, DEV1 + C.PAD_S
    hs = [h for h, d in a if lo <= d <= hi]
    # The stamps are civil in the night's stated zone, and the companion resolves them there.
    inside = dt.datetime.fromtimestamp(min(hs) + 60, tz=UTC).strftime("%Y-%m-%dT%H:%M:%S")
    outside = dt.datetime.fromtimestamp(max(hs) + 3600, tz=UTC).strftime("%Y-%m-%dT%H:%M:%S")
    log = "\n".join([CLK, _clk(inside), _clk(outside, ok="0")])
    doc = C.night_companion(NIGHT, EDFS, a, [log], onset_readings=ON, host_zone=UTC)
    assert doc["hostSync"]["rows"] == 1 and doc["hostSync"]["held"] is True
    assert doc["hostSyncReason"] is None


def test_the_NO_ANCHORS_document_carries_EVERY_KEY_a_consumer_reads():
    """:166-:171 write six null fields, and a consumer that reads a MISSING key cannot tell it from
    a measured absence. The key set is the contract, so it is asserted whole (Tern row CCC-2,
    board #11098). The keys above them ride along: a dropped `night` is the same defect."""
    far = [(DEV1 + 30 * 3600 - AHEAD_S, DEV1 + 30 * 3600)]
    doc = C.night_companion(NIGHT, EDFS, far, [], onset_readings=ON)
    assert set(doc) == {
        "schema",
        "night",
        "generation",
        "sign",
        "deviceZoneMin",
        "deviceZoneReason",
        "deviceZoneExpectedMin",
        "deviceZoneAsExpected",
        "deviceZoneStamps",
        "deviceZoneResidualS",
        "windowDeviceEpochS",
        "edfFiles",
        "anchors",
        "offsetSec",
        "spanS",
        "measuredAtMs",
        "hostZoneMin",
        "hostZoneStartMin",
        "hostZoneEndMin",
        "crossesZoneChange",
        "hostZoneReason",
        "hostZoneStated",
        "hostZoneSource",
        "hostSync",
        "hostSyncReason",
        "reason",
    }
    nulls = (
        "offsetSec",
        "spanS",
        "measuredAtMs",
        "hostZoneMin",
        "hostZoneStartMin",
        "hostZoneEndMin",
        "crossesZoneChange",
        "hostZoneReason",
        "hostSync",
        "hostSyncReason",
    )
    assert [doc[k] for k in nulls] == [None] * 10
    assert doc["reason"] == "no-anchors-in-window"


# ── the writer ─────────────────────────────────────────────────────────────────────────────────


def _box(tmp_path, nights=(NIGHT,), anchors=None, journal=None, zone="UTC"):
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
    for n in nights if zone is not None else ():
        # The night's own `STARTS.csv`, as `writers._RunSidecar` leaves it: the zone travels with the
        # night, so the reader never answers from its own (TZ-4).
        d = caps / f"{n[:4]}-{n[4:6]}-{n[6:]}"
        d.mkdir(exist_ok=True)
        row = f"2026-11-27 21:00:00.000;1;abc123;no;hci0;0;{zone}\n"
        (d / writers.STARTS_NAME).write_text(writers._STARTS_HEADER + row, encoding="utf-8")
    jrnl = tmp_path / "SESSIONDETECT.csv"
    jrnl.write_text(_journal() if journal is None else journal)
    return str(dest), str(clock), str(caps), str(jrnl)


def test_the_writer_puts_one_file_in_the_night_folder_and_a_rerun_writes_nothing(tmp_path):
    dest, clock, caps, jrnl = _box(tmp_path)
    (tmp_path / "cpap" / "DATALOG" / "STRAY.txt").write_text("x")
    assert C.write_companions(dest, clock, caps, jrnl) == 1
    path = os.path.join(dest, "DATALOG", NIGHT, C.FILENAME)
    doc = json.loads(open(path).read())
    assert doc["offsetSec"] == AHEAD_S and doc["night"] == NIGHT
    assert not os.path.exists(path + ".tmp")
    assert C.write_companions(dest, clock, caps, jrnl) == 0


def test_the_writer_reads_each_EDF_header_span_for_the_end_zone(tmp_path, monkeypatch):
    dest, clock, caps, jrnl = _box(tmp_path)
    night = tmp_path / "cpap" / "DATALOG" / NIGHT
    path = os.path.join(dest, "DATALOG", NIGHT, C.FILENAME)
    for e in EDFS[:2]:
        (night / e).write_bytes(_edf_head(b"60", b"60"))
    seen = []
    real = C.night_companion
    monkeypatch.setattr(C, "night_companion", lambda *a, **k: seen.append(k["edf_spans"]) or real(*a, **k))
    assert C.write_companions(dest, clock, caps, jrnl) == 1
    assert seen == [SPANS]
    doc = json.loads(open(path).read())
    assert doc["hostZoneMin"] == 0 and doc["crossesZoneChange"] is False and doc["hostZoneEndMin"] == 0


def test_host_zone_of_reads_the_nights_OWN_capture_folder(tmp_path, monkeypatch):
    """TZ-4: the capture folder rolls on the recording's local start date (`writers.night_dir`), which
    is the night key's own date. A name that is not a night names no folder to read."""
    monkeypatch.delenv("TEPNA_CAPTURE_TZ", raising=False)
    caps = tmp_path / "captures"
    day = caps / "2026-11-27"
    day.mkdir(parents=True)
    row = "2026-11-27 21:00:00.000;1;abc123;no;hci0;32400;Asia/Tokyo\n"
    (day / writers.STARTS_NAME).write_text(writers._STARTS_HEADER + row, encoding="utf-8")
    zone, why = C.host_zone_of(str(caps), NIGHT)
    assert why == "stated" and C._zone_min_at(_fl("2026-11-28T01:00:00"), zone) == 540
    assert C.host_zone_of(str(caps), "20261129") == (None, "no-sidecar")
    # a date folder with no start in it was written by the daemon of the 27th
    (caps / "2026-11-29").mkdir()
    zone, why = C.host_zone_of(str(caps), "20261129")
    assert why == "carried" and C._zone_min_at(_fl("2026-11-30T01:00:00"), zone) == 540
    assert C.host_zone_of(str(caps), "STR") == (None, "no-night-folder")


def test_the_writer_states_the_zone_THE_NIGHT_recorded_and_says_so_when_none_does(tmp_path, monkeypatch):
    """The acceptance of the row: a box that travels writes each night's zone beside the night, and an
    off-box reader folds that night by the stated value or by nothing at all."""
    monkeypatch.delenv("TEPNA_CAPTURE_TZ", raising=False)
    dest, clock, caps, jrnl = _box(tmp_path, zone="Asia/Tokyo")
    assert C.write_companions(dest, clock, caps, jrnl) == 1
    doc = json.loads(open(os.path.join(dest, "DATALOG", NIGHT, C.FILENAME)).read())
    assert doc["hostZoneStated"] is True and doc["hostZoneSource"] == "stated"
    assert doc["hostZoneStartMin"] == 540 and doc["measuredAtMs"] is not None
    dest2, clock2, caps2, jrnl2 = _box(tmp_path / "b", zone=None)
    assert C.write_companions(dest2, clock2, caps2, jrnl2) == 1
    doc2 = json.loads(open(os.path.join(dest2, "DATALOG", NIGHT, C.FILENAME)).read())
    assert doc2["hostZoneStated"] is False and doc2["hostZoneSource"] == "no-sidecar"
    assert doc2["hostZoneReason"] == "host-zone-unstated" and doc2["hostSyncReason"] == "host-zone-unstated"
    assert doc2["measuredAtMs"] is None and doc2["hostZoneStartMin"] is None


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
    dest, clock, caps, jrnl = _box(tmp_path / "a")
    a = _around()
    lo, hi = DEV0 - C.PAD_S, DEV1 + C.PAD_S
    inside = dt.datetime.fromtimestamp(min(h for h, d in a if lo <= d <= hi) + 60, tz=UTC).strftime("%Y-%m-%dT%H:%M:%S")
    day = dt.datetime.strptime(NIGHT, "%Y%m%d").date().isoformat()
    log_dir = os.path.join(caps, day)
    os.makedirs(log_dir, exist_ok=True)  # `_box` already made it, to state the night's zone
    # Non-ASCII in BOTH files: the NTP reference, and the AS11 log's own host_wall label.
    with open(os.path.join(log_dir, "Tepna_1_CLOCK.csv"), "w", encoding="utf-8") as fh:
        fh.write("\n".join([CLK, _clk(inside, ref="PPS-é")]) + "\n")
    with open(clock, encoding="utf-8") as fh:
        rows = fh.read().replace("w;", "wé;")
    with open(clock, "w", encoding="utf-8") as fh:
        fh.write(rows)

    assert any("PPS-é" in t for t in C._clock_logs(caps, NIGHT)), "decoded as UTF-8 here, or the probe compares nothing"
    assert C.write_companions(dest, clock, caps, jrnl) == 1
    doc = json.loads(open(os.path.join(dest, "DATALOG", NIGHT, C.FILENAME)).read())
    assert doc["hostSync"]["rows"] == 1 and doc["offsetSec"] == AHEAD_S

    (tmp_path / "b").mkdir()
    dest2, clock2, caps2, jrnl2 = _box(tmp_path / "b")
    for src, dst in ((os.path.join(caps, day), os.path.join(caps2, day)), (clock, clock2)):
        if os.path.isdir(src):
            os.makedirs(dst, exist_ok=True)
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
        f"print(C.write_companions({dest2!r},{clock2!r},{caps2!r},{jrnl2!r}));"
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

    dest, clock, caps, jrnl = _box(tmp_path)
    a = _around()
    lo, hi = DEV0 - C.PAD_S, DEV1 + C.PAD_S
    inside = dt.datetime.fromtimestamp(min(h for h, d in a if lo <= d <= hi) + 60, tz=UTC).strftime("%Y-%m-%dT%H:%M:%S")
    day = dt.datetime.strptime(NIGHT, "%Y%m%d").date().isoformat()
    os.makedirs(os.path.join(caps, day), exist_ok=True)
    with open(os.path.join(caps, day, "Tepna_1_CLOCK.csv"), "w", encoding="utf-8") as fh:
        fh.write("\n".join([CLK, _clk(inside)]) + "\n")

    real, seen = builtins.open, {}

    def spy(path, mode="r", *a, **kw):
        name = os.path.basename(str(path))
        if name.endswith(".csv") and "r" in mode:
            seen[name] = kw.get("encoding")
        return real(path, mode, *a, **kw)

    monkeypatch.setattr(builtins, "open", spy)
    wrote = C.write_companions(dest, clock, caps, jrnl)
    monkeypatch.undo()
    assert wrote == 1
    # `STARTS.csv` joined the set with TZ-4: the night's own zone is read through `nightqc.night_zone`.
    assert seen == {
        "AS11CLOCK.csv": "utf-8",
        "Tepna_1_CLOCK.csv": "utf-8",
        "SESSIONDETECT.csv": "utf-8",
        "STARTS.csv": "utf-8",
    }


def test_the_writer_skips_an_open_window_and_writes_it_later(tmp_path):
    early = _anchors(DEV0 - 3600, DEV1 + 3600)
    dest, clock, caps, jrnl = _box(tmp_path, anchors=early)
    assert C.write_companions(dest, clock, caps, jrnl) == 0
    with open(clock, "a") as fh:
        for h, d in _anchors(DEV1 + 2 * 3600, DEV1 + 8 * 3600):
            fh.write(f"w;{h};iso;{d};{h - d}\n")
    assert C.write_companions(dest, clock, caps, jrnl) == 1


def test_the_writer_refuses_quietly_on_a_missing_tree_or_clock_log(tmp_path):
    assert C.write_companions(str(tmp_path / "nope"), "x", "y", "z") == 0
    dest, clock, caps, jrnl = _box(tmp_path)
    assert C.write_companions(dest, str(tmp_path / "absent.csv"), caps, jrnl) == 0
    # TZ-2: no session journal means no zone measurement, so the night gets no companion yet.
    assert C.write_companions(dest, clock, caps, str(tmp_path / "absent-journal.csv")) == 0
    assert not os.path.exists(os.path.join(dest, "DATALOG", NIGHT, C.FILENAME))
    assert C.write_companions(dest, clock, caps, jrnl) == 1


def test_the_writer_skips_an_unlistable_night(tmp_path, monkeypatch):
    dest, clock, caps, jrnl = _box(tmp_path, nights=(NIGHT, "20261128"))
    real = os.listdir
    bad = os.path.join(dest, "DATALOG", NIGHT)

    def listdir(p):
        if p == bad:
            raise PermissionError(p)
        return real(p)

    monkeypatch.setattr(C.os, "listdir", listdir)
    assert C.write_companions(dest, clock, caps, jrnl) == 1
    assert not os.path.exists(os.path.join(bad, C.FILENAME))


def test_the_writer_reads_the_host_logs_of_the_days_around_the_night(tmp_path):
    dest, clock, caps, jrnl = _box(tmp_path)
    a = _around()
    lo, hi = DEV0 - C.PAD_S, DEV1 + C.PAD_S
    hs = [h for h, d in a if lo <= d <= hi]
    t = dt.datetime.fromtimestamp(min(hs) + 60, tz=UTC)
    day = os.path.join(caps, t.date().isoformat())
    os.makedirs(day, exist_ok=True)
    with open(os.path.join(day, "Tepna_20261127000143_CLOCK.csv"), "w") as fh:
        fh.write("\n".join([CLK, _clk(t.strftime("%Y-%m-%dT%H:%M:%S"))]) + "\n")
    assert C.write_companions(dest, clock, caps, jrnl) == 1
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

    def fake(dest, clock, caps, jrnl):
        seen.append((dest, clock, caps, jrnl))
        return 2

    monkeypatch.setattr(C, "write_companions", fake)
    with caplog.at_level("INFO"):
        assert capture._cpap_clock_companions("/box", "/dest") == 2
    assert seen == [
        (
            "/dest",
            os.path.join("/box", "AS11CLOCK.csv"),
            os.path.join("/box", "captures"),
            os.path.join("/box", "SESSIONDETECT.csv"),
        )
    ]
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


def test_stamp_is_a_naive_civil_time_and_reads_a_short_fraction_as_tenths():
    """The zone enters later, in the resolver. `.1` is 100 ms, not 1 µs."""
    assert C._stamp("2026-11-27T00:00:00") == dt.datetime(2026, 11, 27)
    assert C._stamp("2026-11-27T00:00:00.1") == dt.datetime(2026, 11, 27, 0, 0, 0, 100000)
    assert C._stamp(" 2026-11-27T00:00:00.123456 ").tzinfo is None
    assert C._stamp("2026-02-30T00:00:00") is None and C._stamp("nope") is None


def test_host_sync_skips_a_foreign_text_and_a_torn_line_but_keeps_reading():
    t = "2026-11-27T00:00:00"
    good = CLK + "\n" + _clk(t)
    at = _fl(t)
    assert _hs(["not a clock log", good], at, at)["rows"] == 1
    assert _hs([CLK + "\ntorn\n" + _clk(t)], at, at)["rows"] == 1


def test_host_sync_includes_a_row_exactly_at_the_span_end():
    lo, hi = _fl("2026-11-27T00:00:00"), _fl("2026-11-27T06:00:00")
    assert _hs([CLK + "\n" + _clk("2026-11-27T06:00:00")], lo, hi)["rows"] == 1


def test_the_window_ends_at_the_LAST_start_not_the_second():
    late = "20261128_030000_BRP.edf"
    dev2 = DEV0 + (3 * 3600 - (1 * 3600 + 4 * 60 + 57))
    a = _anchors(DEV0 - 8 * 3600, dev2 + 8 * 3600)
    doc = C.night_companion(NIGHT, EDFS + [late], a, [], onset_readings=ON)
    assert doc["windowDeviceEpochS"] == [DEV0 - C.PAD_S, dev2 + C.PAD_S]


def test_TWO_scoped_anchors_are_enough_to_measure():
    seen = []

    def analyze(scoped):
        seen.append(len(scoped))
        return {"ok": True, "offset_s": -AHEAD_S}

    a = [(DEV0 - AHEAD_S, DEV0), (DEV1 - AHEAD_S, DEV1), (DEV1 + C.PAD_S + 60 - AHEAD_S, DEV1 + C.PAD_S + 60)]
    doc = C.night_companion(NIGHT, EDFS, a, [], analyze_fn=analyze, onset_readings=ON)
    assert seen == [2] and doc["anchors"] == 2
    assert doc["reason"] is None and doc["offsetSec"] == AHEAD_S


def test_host_zone_is_an_INTEGER_minute_count_read_at_the_therapy():
    doc = C.night_companion(NIGHT, EDFS, _around(), [], onset_readings=ON, edf_spans=SPANS, host_zone=UTC)
    zone = doc["hostZoneMin"]
    assert zone == 0 and isinstance(zone, int)
    # The zone AT the therapy, never at another instant. A stated zone that steps 30 h later still
    # answers UTC−4 for this night, and TZ-4 leaves no read of "now" to get wrong.
    seen = []
    later = _StepZone(DEV1 + 30 * 3600, seen)
    both = C.night_companion(NIGHT, EDFS, _around(), [], onset_readings=ON, edf_spans=SPANS, host_zone=later)
    assert both["hostZoneMin"] == -240 and isinstance(both["hostZoneMin"], int)
    assert seen and max(seen) < later.at_s


def test_clock_logs_replaces_a_bad_byte_and_reads_past_an_unreadable_path(tmp_path):
    day = tmp_path / "2026-11-26"
    day.mkdir()
    (day / "Tepna_1_CLOCK.csv").mkdir()  # sorts first, open() raises, skipped
    (day / "Tepna_2_CLOCK.csv").write_bytes(b"ok\xff")
    assert C._clock_logs(str(tmp_path), NIGHT) == ["ok�"]


def test_the_writer_replaces_a_bad_byte_in_the_clock_log(tmp_path):
    dest, clock, caps, jrnl = _box(tmp_path)
    with open(clock, "ab") as fh:
        fh.write(b"w;\xff;torn\n")
    assert C.write_companions(dest, clock, caps, jrnl) == 1


def test_the_writer_never_reads_the_clock_log_when_every_night_is_done(tmp_path, monkeypatch):
    """A stray FILE in DATALOG is not a night, so it never makes work."""
    dest, clock, caps, jrnl = _box(tmp_path)
    assert C.write_companions(dest, clock, caps, jrnl) == 1
    (tmp_path / "cpap" / "DATALOG" / "STRAY.txt").write_text("x")
    reads = []
    monkeypatch.setattr(C.as11_clock, "anchor_rows", lambda text: reads.append(1) or [])
    assert C.write_companions(dest, clock, caps, jrnl) == 0
    assert reads == []


def test_the_writer_counts_every_night_and_skips_one_with_no_stamped_EDF(tmp_path):
    dest, clock, caps, jrnl = _box(tmp_path, nights=(NIGHT, "20261128"))
    (tmp_path / "cpap" / "DATALOG" / "20261126").mkdir()  # sorts first, no EDF: no document
    assert C.write_companions(dest, clock, caps, jrnl) == 2
    assert not os.path.exists(os.path.join(dest, "DATALOG", "20261126", C.FILENAME))


def test_the_writer_stages_the_file_in_the_night_folder_and_writes_sorted_one_space_JSON(tmp_path, monkeypatch):
    dest, clock, caps, jrnl = _box(tmp_path)
    nd = os.path.join(dest, "DATALOG", NIGHT)
    moves = []
    real = os.replace
    monkeypatch.setattr(C.os, "replace", lambda s, d: moves.append((s, d)) or real(s, d))
    assert C.write_companions(dest, clock, caps, jrnl) == 1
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
    doc = _hs(["\n".join([GEO, "# second note", CLK, _clk(t)])], at, at)
    assert doc is not None and doc["rows"] == 1 and doc["held"] is True


def test_host_sync_skips_a_log_of_comment_lines_only():
    assert _hs([GEO + "\n# x\n"], 0.0, 1e18) is None


def test_the_writer_reads_a_geo_clock_log(tmp_path):
    dest, clock, caps, jrnl = _box(tmp_path)
    a = _around()
    lo, hi = DEV0 - C.PAD_S, DEV1 + C.PAD_S
    hs = [h for h, d in a if lo <= d <= hi]
    t = dt.datetime.fromtimestamp(min(hs) + 60, tz=UTC)
    day = os.path.join(caps, t.date().isoformat())
    os.makedirs(day, exist_ok=True)
    with open(os.path.join(day, "Tepna_20261127000143_CLOCK.csv"), "w") as fh:
        fh.write("\n".join([GEO, CLK, _clk(t.strftime("%Y-%m-%dT%H:%M:%S"))]) + "\n")
    assert C.write_companions(dest, clock, caps, jrnl) == 1
    doc = json.loads(open(os.path.join(dest, "DATALOG", NIGHT, C.FILENAME)).read())
    assert doc["hostSync"]["rows"] == 1 and doc["hostSyncReason"] is None


LATE = "20261128_053000_BRP.edf"  # a later session of the same night, copied by a later harvest


def test_a_night_that_grew_gets_a_new_companion_with_the_wider_window(tmp_path):
    """CC2: a part-copied night wrote a companion with a short window, and no run revised it."""
    late = DEV0 + (4 * 3600 + 25 * 60 + 3)  # 05:30:00 − 01:04:57
    dest, clock, caps, jrnl = _box(tmp_path, anchors=_anchors(DEV0 - 8 * 3600, late + 8 * 3600))
    assert C.write_companions(dest, clock, caps, jrnl) == 1
    path = os.path.join(dest, "DATALOG", NIGHT, C.FILENAME)
    first = json.loads(open(path).read())
    assert first["edfFiles"] == 2
    open(os.path.join(dest, "DATALOG", NIGHT, LATE), "w").write("x")
    assert C.write_companions(dest, clock, caps, jrnl) == 1
    doc = json.loads(open(path).read())
    assert doc["edfFiles"] == 3
    assert doc["windowDeviceEpochS"] == [DEV0 - C.PAD_S, late + C.PAD_S]
    assert C.write_companions(dest, clock, caps, jrnl) == 0, "a current companion is left alone"


def test_a_grown_night_with_an_open_window_keeps_its_old_companion(tmp_path):
    dest, clock, caps, jrnl = _box(tmp_path)
    assert C.write_companions(dest, clock, caps, jrnl) == 1
    path = os.path.join(dest, "DATALOG", NIGHT, C.FILENAME)
    before = open(path).read()
    open(os.path.join(dest, "DATALOG", NIGHT, LATE), "w").write("x")
    assert C.write_companions(dest, clock, caps, jrnl) == 0, "no anchor past the new window's end yet"
    assert open(path).read() == before


def test_a_companion_that_found_no_start_record_is_written_again_once_the_night_names_a_zone(tmp_path, monkeypatch):
    """2026-12-18: the daemon ran all day, so the companion said `no-sidecar` and no reader could use it."""
    monkeypatch.delenv("TEPNA_CAPTURE_TZ", raising=False)
    dest, clock, caps, jrnl = _box(tmp_path, zone=None)
    path = os.path.join(dest, "DATALOG", NIGHT, C.FILENAME)
    assert C.write_companions(dest, clock, caps, jrnl) == 1
    first = json.loads(open(path).read())
    assert (first["hostZoneSource"], first["hostZoneStated"]) == ("no-sidecar", False)
    assert C.write_companions(dest, clock, caps, jrnl) == 0, "the night still names no zone"
    folder = f"{NIGHT[:4]}-{NIGHT[4:6]}-{NIGHT[6:]}"
    os.makedirs(os.path.join(caps, folder))
    before = os.path.join(caps, "2026-11-01")
    os.makedirs(before)
    with open(os.path.join(before, writers.STARTS_NAME), "w", encoding="utf-8") as fh:
        fh.write(writers._STARTS_HEADER + "2026-11-01 21:00:00.000;1;abc123;no;hci0;32400;Asia/Tokyo\n")
    assert C.write_companions(dest, clock, caps, jrnl) == 1
    doc = json.loads(open(path).read())
    assert (doc["hostZoneSource"], doc["hostZoneStated"], doc["edfFiles"]) == ("carried", True, first["edfFiles"])
    assert C.write_companions(dest, clock, caps, jrnl) == 0, "a companion with a zone is current"


def test_only_the_no_sidecar_word_asks_the_night_for_its_zone(tmp_path, monkeypatch):
    """A companion that another reason refused keeps its bytes, and its night is not read again."""
    asked = []
    monkeypatch.setattr(C, "host_zone_of", lambda caps, night: asked.append((caps, night)) or ("a zone", "carried"))
    for i, source in enumerate(("stated", "zone-changed", None)):
        nd, names = _companion_with(
            tmp_path / str(i), json.dumps({"generation": C.GENERATION, "edfFiles": 2, "hostZoneSource": source})
        )
        assert C._companion_current(nd, names, "caps") is True, source
    assert asked == []
    nd, names = _companion_with(
        tmp_path / "n", json.dumps({"generation": C.GENERATION, "edfFiles": 2, "hostZoneSource": "no-sidecar"})
    )
    assert C._companion_current(nd, names, "caps") is False
    assert asked == [("caps", NIGHT)]


def test_a_new_file_that_is_no_stamped_EDF_does_not_rewrite(tmp_path, monkeypatch):
    dest, clock, caps, jrnl = _box(tmp_path)
    assert C.write_companions(dest, clock, caps, jrnl) == 1
    open(os.path.join(dest, "DATALOG", NIGHT, "notes.txt"), "w").write("x")
    reads = []
    monkeypatch.setattr(C.as11_clock, "anchor_rows", lambda text: reads.append(1) or [])
    assert C.write_companions(dest, clock, caps, jrnl) == 0
    assert reads == []


def _companion_with(tmp_path, text):
    dest, clock, caps, jrnl = _box(tmp_path)
    nd = os.path.join(dest, "DATALOG", NIGHT)
    open(os.path.join(nd, C.FILENAME), "w").write(text)
    return nd, os.listdir(nd)


def test_a_companion_with_a_lower_count_is_not_current(tmp_path):
    nd, names = _companion_with(tmp_path, json.dumps({"generation": C.GENERATION, "edfFiles": 1}))
    assert C._companion_current(nd, names, "no-captures") is False


def test_a_companion_with_an_equal_count_is_current(tmp_path):
    nd, names = _companion_with(tmp_path, json.dumps({"generation": C.GENERATION, "edfFiles": 2}))
    assert C._companion_current(nd, names, "no-captures") is True


def test_a_companion_this_code_cannot_read_is_left_alone(tmp_path):
    for i, text in enumerate(("{torn", "[1, 2]", json.dumps({"edfFiles": "2"}), json.dumps({"edfFiles": True}), "{}")):
        nd, names = _companion_with(tmp_path / str(i), text)
        assert C._companion_current(nd, names, "no-captures") is True, text


def test_an_unreadable_companion_is_left_alone(tmp_path, monkeypatch):
    nd, names = _companion_with(tmp_path, json.dumps({"generation": C.GENERATION, "edfFiles": 1}))
    real = open

    def boom(p, *a, **k):
        if str(p).endswith(C.FILENAME):
            raise PermissionError(p)
        return real(p, *a, **k)

    monkeypatch.setattr("builtins.open", boom)
    assert C._companion_current(nd, names, "no-captures") is True


def test_a_folder_with_no_companion_is_not_current(tmp_path):
    dest, clock, caps, jrnl = _box(tmp_path)
    nd = os.path.join(dest, "DATALOG", NIGHT)
    assert C._companion_current(nd, os.listdir(nd), "no-captures") is False


def test_the_companion_is_read_as_utf8_and_never_in_the_host_locale(tmp_path, monkeypatch):
    nd, names = _companion_with(tmp_path, json.dumps({"generation": C.GENERATION, "edfFiles": 2}))
    seen = []
    real = open

    def spy(path, *a, **k):
        seen.append(k.get("encoding"))
        return real(path, *a, **k)

    monkeypatch.setattr(C, "open", spy, raising=False)
    assert C._companion_current(nd, names, "no-captures") is True
    assert seen == ["utf-8"]


def test_a_file_that_sorts_before_the_nights_does_not_end_the_walk(tmp_path):
    dest, clock, caps, jrnl = _box(tmp_path)
    (tmp_path / "cpap" / "DATALOG" / "000.txt").write_text("x")
    assert C.write_companions(dest, clock, caps, jrnl) == 1
    assert os.path.exists(os.path.join(dest, "DATALOG", NIGHT, C.FILENAME))


# ── TZ-2: the device zone is measured per night (brief VIGIL-ZONE-TRAVELS) ─────────────────────

CIV0 = DEV0 - 240 * 60  # the first file stamp, read as if UTC
CIV1 = CIV0 + 9.0
JAPAN_MIN = 9 * 60
DEVJ0 = CIV0 - JAPAN_MIN * 60  # what a device at UTC+9 reads when it stamps that file


def test_a_session_start_is_witnessed_only_after_a_recent_row_out_of_therapy():
    j = "\n".join([JHDR, _jrow(1000.0, "Standby"), _jrow(1030.5, "Therapy"), _jrow(1060.0, "Therapy")])
    assert C.witnessed_onsets_s(j) == [1030.5]
    # The poll was away for longer than the witness span: nobody saw this start.
    edge = "\n".join([JHDR, _jrow(1000.0, "Standby"), _jrow(1000.0 + C.ONSET_WITNESS_S, "Therapy")])
    late = "\n".join([JHDR, _jrow(1000.0, "Standby"), _jrow(1000.001 + C.ONSET_WITNESS_S, "Therapy")])
    assert C.witnessed_onsets_s(edge) == [1000.0 + C.ONSET_WITNESS_S]
    assert C.witnessed_onsets_s(late) == []
    assert C.witnessed_onsets_s(late, witness_s=C.ONSET_WITNESS_S + 1.0) == [1000.001 + C.ONSET_WITNESS_S]
    assert C.ONSET_WITNESS_S == 120.0


def test_a_journal_that_opens_in_therapy_names_no_start():
    j = "\n".join([JHDR, _jrow(1000.0, "Therapy"), _jrow(1030.0, "Therapy")])
    assert C.witnessed_onsets_s(j) == []
    assert C.witnessed_onsets_s("") == [] and C.witnessed_onsets_s(JHDR) == []


def test_two_sessions_give_two_starts_and_an_outage_inside_one_gives_none():
    rows = [
        _jrow(1000.0, "Standby"),
        _jrow(1030.0, "Therapy"),
        _jrow(1060.0, "Standby", reachable="False"),  # the poll never reached the machine
        _jrow(1090.0, "Therapy"),
        _jrow(1120.0, "Standby"),
        _jrow(1150.0, "Therapy"),
    ]
    assert C.witnessed_onsets_s("\n".join([JHDR] + rows)) == [1030.0, 1150.0]


def test_the_device_reading_at_a_start_comes_from_the_anchor_nearest_in_host_time():
    a = [(200.0, 250.0), (100.0, 110.0)]  # file order is not host order
    assert C.onset_device_readings(a, [140.0]) == [150.0]  # nearer 100: device − host = +10
    assert C.onset_device_readings(a, [160.0]) == [210.0]  # nearer 200: device − host = +50
    assert C.onset_device_readings(a, [150.0]) == [160.0]  # a tie takes the older anchor
    assert C.onset_device_readings(a, [50.0, 300.0]) == [60.0, 350.0]  # before the first, after the last
    assert C.onset_device_readings(a, [100.0, 200.0]) == [110.0, 250.0]  # a start ON an anchor
    assert C.onset_device_readings([], [140.0]) == []


def test_a_start_with_no_anchor_in_reach_has_no_reading():
    a = [(1000.0, 2300.0)]
    reach = C.ANCHOR_REACH_S
    assert reach == as11_clock.ENVELOPE_WINDOW_S == 12 * 3600.0
    assert C.onset_device_readings(a, [1000.0 + reach]) == [2300.0 + reach]
    assert C.onset_device_readings(a, [1000.0 + reach + 1.0]) == []
    assert C.onset_device_readings(a, [1000.0 - reach - 1.0, 1000.0 - reach]) == [2300.0 - reach]
    assert C.onset_device_readings(a, [1060.0], reach_s=59.0) == []
    assert C.onset_device_readings(a, [1060.0], reach_s=60.0) == [2360.0]


def test_the_zone_is_the_file_stamp_minus_the_device_reading_on_the_quarter_hour_grid():
    z = C.device_zone(EDFS, ON)
    assert z == {"zoneMin": -240, "reason": None, "stamps": 2, "residualS": 9.0}
    # TZ-2 acceptance: a device clock planted at UTC+9.
    assert C.device_zone(EDFS, [DEVJ0]) == {"zoneMin": 540, "reason": None, "stamps": 2, "residualS": 9.0}
    # Nepal is UTC+5:45, so the grid is the quarter hour and not the half hour.
    assert C.device_zone(EDFS, [CIV0 - 345 * 60])["zoneMin"] == 345
    assert (C.ZONE_GRID_MIN, C.ZONE_LO_MIN, C.ZONE_HI_MIN, C.ZONE_TOL_S) == (15, -720, 840, 60.0)


def test_the_residual_is_a_distance_on_either_side_of_the_grid():
    one = ["20261128_010457_BRP.edf"]
    assert C.device_zone(one, [DEV0 + 20.0]) == {"zoneMin": -240, "reason": None, "stamps": 1, "residualS": 20.0}
    assert C.device_zone(one, [DEV0 - 20.0]) == {"zoneMin": -240, "reason": None, "stamps": 1, "residualS": 20.0}
    # Two files with one stamp are one stamp.
    assert C.device_zone(one + ["20261128_010457_PLD.edf"], ON)["stamps"] == 1


def test_an_off_grid_difference_refuses_with_its_own_reason_never_the_constant():
    one = ["20261128_010457_BRP.edf"]
    refused = {"zoneMin": None, "reason": "device-zone-off-grid", "stamps": 0, "residualS": None}
    assert C.device_zone(one, [DEV0 + 7 * 60]) == refused
    assert C.device_zone(one, [DEV0 + C.ZONE_TOL_S + 0.5]) == refused
    assert C.device_zone(one, [DEV0 + C.ZONE_TOL_S])["zoneMin"] == -240, "the tolerance is inclusive"
    assert C.device_zone(one, [DEV0 + 59.0], tol_s=58.0) == refused
    assert C.device_zone(one, [DEV0 + 59.0], tol_s=59.0)["residualS"] == 59.0
    assert C.device_zone(one, [DEV0 + 0.0004])["residualS"] == 0.0, "published to the millisecond"
    assert C.device_zone(one, [DEV0 + 0.0026])["residualS"] == 0.003


def test_no_reading_in_the_zone_range_is_no_witnessed_start():
    one = ["20261128_010457_BRP.edf"]
    absent = {"zoneMin": None, "reason": "no-witnessed-session-start", "stamps": 0, "residualS": None}
    assert C.device_zone(one, []) == absent
    assert C.device_zone(["STR.edf"], ON) == absent
    # A start a day away belongs to another night. It is on the grid and out of the range.
    assert C.device_zone(one, [DEV0 + 86400.0]) == absent
    assert C.device_zone(one, [CIV0 + 720 * 60])["zoneMin"] == -720, "UTC−12 is inside"
    assert C.device_zone(one, [CIV0 + 735 * 60]) == absent
    assert C.device_zone(one, [CIV0 - 840 * 60])["zoneMin"] == 840, "UTC+14 is inside"
    assert C.device_zone(one, [CIV0 - 855 * 60]) == absent


def test_a_foreign_start_near_the_grid_never_outvotes_or_replaces_the_last_measured_zone():
    """Board #19180. A start 17 h before the session reads as UTC+13, and it is near the grid."""
    one = ["20261128_010457_BRP.edf"]
    foreign = DEV0 - 17 * 3600 - 20.0
    ok = {"zoneMin": -240, "reason": None, "stamps": 1, "residualS": 0.0}
    assert C.device_zone(one, [DEV0, foreign], prior_min=-240) == ok
    refused = {"zoneMin": None, "reason": "device-zone-off-prior", "stamps": 0, "residualS": None}
    assert C.device_zone(one, [foreign], prior_min=-240) == refused
    # No zone was measured before the night: the rule stays as it was.
    assert C.device_zone(one, [DEV0, foreign])["reason"] == "device-zone-ambiguous"
    assert C.device_zone(one, [foreign])["zoneMin"] == 780
    assert C.device_zone(one, [foreign], prior_min=0) == refused, "UTC is a measured zone"
    # A prior changes no refusal that comes before it.
    assert C.device_zone(one, [], prior_min=-240)["reason"] == "no-witnessed-session-start"
    assert C.device_zone(one, [DEV0 + 7 * 60], prior_min=-240)["reason"] == "device-zone-off-grid"


def test_a_clock_change_of_one_hour_is_inside_the_prior_and_a_quarter_more_is_not():
    one = ["20261128_010457_BRP.edf"]
    for prior in (-300, -240, -180):
        assert C.device_zone(one, ON, prior_min=prior)["zoneMin"] == -240, prior
    for prior in (-315, -165):
        assert C.device_zone(one, ON, prior_min=prior)["reason"] == "device-zone-off-prior", prior


def test_a_zone_far_from_the_prior_needs_two_sessions():
    """A clock set anew moves every later night. Two sessions say so, and one alone does not."""
    two = ["20261128_010457_BRP.edf", "20261128_040457_BRP.edf"]
    both = [DEV0, DEV0 + 3 * 3600]
    assert C.device_zone(two, both, prior_min=540)["zoneMin"] == -240
    # Two files of one session and one start: two stamps support the zone, and one session does.
    near = ["20261128_010457_CSL.edf", "20261128_010506_BRP.edf"]
    assert C.device_zone(near, ON, prior_min=540)["reason"] == "device-zone-off-prior"
    # A mask put back on within two tolerances is one session. The limit is exclusive.
    one = ["20261128_010457_BRP.edf"]
    apart = [DEV0 - C.ZONE_TOL_S, DEV0 + C.ZONE_TOL_S]
    assert C.device_zone(one, apart, prior_min=540)["reason"] == "device-zone-off-prior"
    pair = ["20261128_010457_CSL.edf", "20261128_010458_BRP.edf"]
    apart = [DEV0 - C.ZONE_TOL_S, DEV0 + 1.0 + C.ZONE_TOL_S]
    assert C.device_zone(pair, apart, prior_min=540)["zoneMin"] == -240
    # A zone near the prior wins, whatever the far one holds.
    assert C.device_zone(two, both + [DEV0 - 13 * 3600], prior_min=540)["zoneMin"] == 540


def test_two_sessions_in_one_night_agree_on_the_zone_their_own_starts_give():
    two = ["20261128_010457_BRP.edf", "20261128_040457_BRP.edf"]  # a second session 3 h later
    # Each stamp also pairs with the other session's start, 3 h off: on the grid, and outvoted.
    z = C.device_zone(two, [DEV0, DEV0 + 3 * 3600])
    assert z == {"zoneMin": -240, "reason": None, "stamps": 2, "residualS": 0.0}
    # The outvoted pair's larger residual must not leak into the winner's.
    z = C.device_zone(two, [DEV0, DEV0 + 3 * 3600 + 40.0])
    assert z == {"zoneMin": -240, "reason": None, "stamps": 2, "residualS": 40.0}
    three = two + ["20261128_070457_BRP.edf"]
    z = C.device_zone(three, [DEV0 + 5.0, DEV0 + 3 * 3600 + 40.0, DEV0 + 6 * 3600 + 55.0])
    assert z == {"zoneMin": -240, "reason": None, "stamps": 3, "residualS": 55.0}
    # Three starts and two files: two grid values hold two stamps each, and neither wins.
    z = C.device_zone(two, [DEV0 + 5.0, DEV0 + 3 * 3600 + 40.0, DEV0 + 6 * 3600 + 55.0])
    assert z["zoneMin"] is None and z["reason"] == "device-zone-ambiguous"


def test_the_residual_is_the_largest_among_the_winning_pairs_and_no_other():
    two = ["20261128_010457_BRP.edf", "20261128_040457_BRP.edf"]
    # The larger distance belongs to the FIRST stamp: the last pair read must not overwrite it.
    assert C.device_zone(two, [DEV0 + 40.0, DEV0 + 3 * 3600 + 5.0])["residualS"] == 40.0
    # A third reading puts each stamp 50 s from a grid value that one stamp alone supports.
    z = C.device_zone(two, [DEV0 + 5.0, DEV0 + 3 * 3600 + 5.0, DEV0 - 850.0])
    assert z == {"zoneMin": -240, "reason": None, "stamps": 2, "residualS": 5.0}


def test_two_zones_with_equal_support_refuse_as_ambiguous():
    one = ["20261128_010457_BRP.edf"]
    z = C.device_zone(one, [DEV0, DEV0 + 3600.0])
    assert z == {"zoneMin": None, "reason": "device-zone-ambiguous", "stamps": 0, "residualS": None}


def test_a_night_at_UTC_plus_9_carries_its_measured_zone_and_trips_the_wire():
    a = _anchors(DEVJ0 - 8 * 3600, DEVJ0 + 9.0 + 8 * 3600)
    doc = C.night_companion(NIGHT, EDFS, a, [], onset_readings=[DEVJ0])
    assert doc["deviceZoneMin"] == 540 and doc["deviceZoneReason"] is None
    assert doc["deviceZoneExpectedMin"] == -240 and doc["deviceZoneAsExpected"] is False
    assert doc["deviceZoneStamps"] == 2 and doc["deviceZoneResidualS"] == 9.0
    assert doc["windowDeviceEpochS"] == [DEVJ0 - C.PAD_S, DEVJ0 + 9.0 + C.PAD_S]
    assert doc["offsetSec"] == AHEAD_S and doc["reason"] is None
    # The same anchors under the constant's window would be 13 h away from the night.
    assert C.night_companion(NIGHT, EDFS, a, [], onset_readings=ON) is None


def test_a_night_in_the_expected_zone_says_so():
    doc = C.night_companion(NIGHT, EDFS, _around(), [], onset_readings=ON)
    assert doc["deviceZoneMin"] == -240 and doc["deviceZoneAsExpected"] is True
    assert doc["deviceZoneExpectedMin"] == C.DEVICE_ZONE_MIN and doc["deviceZoneReason"] is None
    assert doc["deviceZoneStamps"] == 2 and doc["deviceZoneResidualS"] == 9.0
    assert doc["windowDeviceEpochS"] == [DEV0 - C.PAD_S, DEV1 + C.PAD_S]


def test_a_night_with_no_measured_zone_is_NULL_with_the_reason_and_borrows_no_constant():
    end = CIV1 + 12 * 3600 + C.PAD_S
    far = _anchors(DEV0 - 8 * 3600, end) + [(end - AHEAD_S, end)]
    doc = C.night_companion(NIGHT, EDFS, far, [])
    assert doc["deviceZoneMin"] is None and doc["deviceZoneAsExpected"] is None
    assert doc["deviceZoneReason"] == doc["reason"] == "no-witnessed-session-start"
    assert doc["deviceZoneExpectedMin"] == -240, "the expectation is stated, and it is not the answer"
    assert doc["deviceZoneStamps"] == 0 and doc["deviceZoneResidualS"] is None
    assert doc["windowDeviceEpochS"] is None and doc["anchors"] is None
    assert doc["offsetSec"] is None and doc["spanS"] is None and doc["hostZoneMin"] is None
    assert doc["edfFiles"] == 2 and doc["night"] == NIGHT
    off = C.night_companion(NIGHT, EDFS, far, [], onset_readings=[DEV0 + 7 * 60])
    assert off["deviceZoneMin"] is None and off["reason"] == off["deviceZoneReason"] == "device-zone-off-grid"


def test_a_night_with_no_measured_zone_waits_for_the_latest_end_any_zone_gives():
    """With no zone the night has no window of its own. UTC−12 gives the latest device epoch for a
    stamp, so an anchor past that end, plus the pad, closes the night under every zone."""
    end = CIV1 + 12 * 3600 + C.PAD_S
    assert C.night_companion(NIGHT, EDFS, [(end - 1.0 - AHEAD_S, end - 1.0)], []) is None
    assert C.night_companion(NIGHT, EDFS, [(end - AHEAD_S, end)], []) is not None
    assert C.night_companion(NIGHT, EDFS, [], []) is None
    # A shorter pad moves the end with it.
    assert (
        C.night_companion(NIGHT, EDFS, [(end - 3600.0 - AHEAD_S, end - 3600.0)], [], pad_s=C.PAD_S - 3600.0) is not None
    )
    assert C.night_companion(NIGHT, EDFS, [(end - 3601.0 - AHEAD_S, end - 3601.0)], [], pad_s=C.PAD_S - 3600.0) is None


def test_the_writer_measures_a_box_whose_cpap_clock_was_set_to_UTC_plus_9(tmp_path):
    a = _anchors(DEVJ0 - 8 * 3600, DEVJ0 + 9.0 + 8 * 3600)
    dest, clock, caps, jrnl = _box(tmp_path, anchors=a, journal=_journal(DEVJ0 - AHEAD_S))
    assert C.write_companions(dest, clock, caps, jrnl) == 1
    doc = json.loads(open(os.path.join(dest, "DATALOG", NIGHT, C.FILENAME), encoding="utf-8").read())
    assert doc["deviceZoneMin"] == 540 and doc["deviceZoneAsExpected"] is False
    assert doc["offsetSec"] == AHEAD_S


def _zone_file(dest, night, text):
    d = os.path.join(dest, "DATALOG", night)
    os.makedirs(d, exist_ok=True)
    with open(os.path.join(d, C.FILENAME), "w", encoding="utf-8") as fh:
        fh.write(text)


def test_the_prior_zone_is_the_newest_measured_one_before_the_night(tmp_path):
    datalog = str(tmp_path / "DATALOG")
    texts = {"20261120": '{"deviceZoneMin": -300}', "20261121": '{"deviceZoneMin": -240}'}
    # None of these states a zone: a refusal, a boolean, a list, a torn file and an absent one.
    texts |= {"20261122": '{"deviceZoneMin": null}', "20261123": '{"deviceZoneMin": true}'}
    texts |= {"20261124": "[]", "20261125": "{"}
    for n, text in texts.items():
        _zone_file(str(tmp_path), n, text)
    _zone_file(str(tmp_path), "20261128", '{"deviceZoneMin": 540}')
    nights = sorted(texts) + ["20261126", NIGHT, "20261128"]
    assert C._prior_zone(datalog, nights, NIGHT) == -240
    assert C._prior_zone(datalog, nights, "20261121") == -300, "the night itself is not before itself"
    assert C._prior_zone(datalog, nights, "20261120") is None


def test_the_writer_holds_a_night_against_the_zone_of_the_night_before(tmp_path):
    foreign = _journal(DEV0 - 17 * 3600 - 20.0 - AHEAD_S)
    a = _anchors(DEV0 - 18 * 3600, DEV1 + 16 * 3600)
    dest, clock, caps, jrnl = _box(tmp_path, anchors=a, journal=foreign)
    _zone_file(dest, "20261126", '{"deviceZoneMin": -240}')
    assert C.write_companions(dest, clock, caps, jrnl) >= 1
    doc = json.loads(open(os.path.join(dest, "DATALOG", NIGHT, C.FILENAME), encoding="utf-8").read())
    assert doc["deviceZoneMin"] is None and doc["deviceZoneReason"] == "device-zone-off-prior"
    assert doc["offsetSec"] is None


def test_the_writer_writes_the_refusal_of_a_night_nobody_saw_start_and_leaves_it(tmp_path):
    end = CIV1 + 12 * 3600 + C.PAD_S
    far = _anchors(DEV0 - 8 * 3600, end) + [(end - AHEAD_S, end)]
    opens_in_therapy = "\n".join([JHDR, _jrow(DEV0 - AHEAD_S, "Therapy")]) + "\n"
    dest, clock, caps, jrnl = _box(tmp_path, anchors=far, journal=opens_in_therapy)
    assert C.write_companions(dest, clock, caps, jrnl) == 1
    doc = json.loads(open(os.path.join(dest, "DATALOG", NIGHT, C.FILENAME), encoding="utf-8").read())
    assert doc["deviceZoneMin"] is None and doc["reason"] == "no-witnessed-session-start"
    assert doc["offsetSec"] is None
    assert C.write_companions(dest, clock, caps, jrnl) == 0


def test_the_zone_range_ends_at_UTC_minus_12_and_UTC_plus_14_to_the_second():
    """A reading 30 s past either end is on the grid of the end value. Only the range refuses it."""
    one = ["20261128_010457_BRP.edf"]
    absent = {"zoneMin": None, "reason": "no-witnessed-session-start", "stamps": 0, "residualS": None}
    assert C.device_zone(one, [CIV0 + 720 * 60 + 30.0]) == absent
    assert C.device_zone(one, [CIV0 + 720 * 60 - 30.0])["zoneMin"] == -720
    assert C.device_zone(one, [CIV0 - 840 * 60 - 30.0]) == absent
    assert C.device_zone(one, [CIV0 - 840 * 60 + 30.0])["zoneMin"] == 840


def test_a_reading_that_does_not_count_does_not_hide_the_reading_after_it():
    one = ["20261128_010457_BRP.edf"]
    measured = {"zoneMin": -240, "reason": None, "stamps": 1, "residualS": 0.0}
    # Out of the zone range first, then the night's own start.
    assert C.device_zone(one, [DEV0 + 86400.0, DEV0]) == measured
    # Off the grid first, then the night's own start.
    assert C.device_zone(one, [DEV0 + 7 * 60, DEV0]) == measured


def test_a_file_stamp_reads_as_if_UTC_under_any_box_zone(monkeypatch):
    """The box zone shifts a stamp and the window by one amount, so a night document hides it."""
    one = ["20261128_010457_BRP.edf"]
    for tz in ("Asia/Tokyo", "America/New_York", "UTC"):
        monkeypatch.setenv("TZ", tz)
        time.tzset()
        assert C.edf_device_starts(one, 0) == [CIV0], tz
        assert C.edf_device_starts(one) == [DEV0], tz
        assert C.device_zone(one, ON)["zoneMin"] == -240, tz


def test_a_night_with_no_measured_zone_waits_on_its_LAST_stamp():
    three = EDFS + ["20261128_040457_BRP.edf"]  # a second session 3 h later: three distinct stamps
    end = CIV0 + 3 * 3600 + 12 * 3600 + C.PAD_S
    assert C.night_companion(NIGHT, three, [(end - 1.0 - AHEAD_S, end - 1.0)], []) is None
    assert C.night_companion(NIGHT, three, [(end - AHEAD_S, end)], [])["edfFiles"] == 3
    # One stamp is its own last stamp.
    one = ["20261128_010457_BRP.edf"]
    end = CIV0 + 12 * 3600 + C.PAD_S
    assert C.night_companion(NIGHT, one, [(end - AHEAD_S, end)], [])["reason"] == "no-witnessed-session-start"


def test_a_start_with_no_anchor_at_all_has_no_reading_for_any_start():
    assert C.onset_device_readings([], []) == []
    assert C.onset_device_readings([], [140.0, 150.0, 160.0]) == []
    # One anchor is in reach of each start on either side of it.
    assert C.onset_device_readings([(100.0, 110.0)], [90.0, 120.0]) == [100.0, 130.0]


def test_the_writer_reads_a_journal_with_a_torn_byte_and_still_writes(tmp_path):
    dest, clock, caps, jrnl = _box(tmp_path)
    with open(jrnl, "ab") as fh:
        fh.write(b"17;\xff;torn\n")
    assert C.write_companions(dest, clock, caps, jrnl) == 1
    doc = json.loads(open(os.path.join(dest, "DATALOG", NIGHT, C.FILENAME), encoding="utf-8").read())
    assert doc["deviceZoneMin"] == -240 and doc["offsetSec"] == AHEAD_S


# ── U26-2 (Dipper #19455): a companion of an older build is rewritten, once ──


def test_a_companion_of_an_older_build_is_not_current_and_a_newer_one_is(tmp_path):
    """The first layout holds a count and no generation, so the count alone called it current."""
    for i, (gen, want) in enumerate(
        ((C.GENERATION - 1, False), (C.GENERATION, True), (C.GENERATION + 1, True), (None, False), ("9", False))
    ):
        nd, names = _companion_with(tmp_path / str(i), json.dumps({"edfFiles": 2, "generation": gen}))
        assert C._companion_current(nd, names, "no-captures") is want, gen
    nd, names = _companion_with(tmp_path / "absent", json.dumps({"edfFiles": 2}))
    assert C._companion_current(nd, names, "no-captures") is False


def test_an_old_layout_companion_is_rewritten_by_one_run_and_left_alone_by_the_next(tmp_path):
    """Dipper's proof: the old file stated a zone that no start measured, and no run replaced it."""
    dest, clock, caps, jrnl = _box(tmp_path)
    path = os.path.join(dest, "DATALOG", NIGHT, C.FILENAME)
    old = {"schema": C.SCHEMA, "night": NIGHT, "edfFiles": 2, "deviceZoneMin": -240, "offsetSec": 1.5, "reason": None}
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(old, fh)
    assert C.write_companions(dest, clock, caps, jrnl) == 1
    with open(path, encoding="utf-8") as fh:
        doc = json.load(fh)
    assert doc["generation"] == C.GENERATION
    assert doc["deviceZoneStamps"] > 0 and doc["offsetSec"] != 1.5
    assert C.write_companions(dest, clock, caps, jrnl) == 0


def _no_file_in(monkeypatch, night):
    """Refuse each write in the folder of `night`. A mode bit would not refuse a run as root."""
    real = C._write_doc

    def write(night_dir, doc):
        if os.path.basename(night_dir) == night:
            raise PermissionError(13, "Permission denied")
        real(night_dir, doc)

    monkeypatch.setattr(C, "_write_doc", write)


def test_a_night_that_takes_no_file_does_not_stop_the_nights_after_it(tmp_path, monkeypatch, caplog):
    """The write had no `except`, so each harvest stopped at the same night and no later night had a file."""
    made = {"generation": C.GENERATION, "edfFiles": 99, "hostZoneSource": "zone-name"}
    nights = ("20261126", "20261127", "20261128")
    dest, clock, caps, jrnl = _box(tmp_path, nights=nights)
    monkeypatch.setattr(C, "night_companion", lambda night, *a, **k: {**made, "night": night})
    has = lambda: [os.path.exists(os.path.join(dest, "DATALOG", n, C.FILENAME)) for n in nights]  # noqa: E731
    with monkeypatch.context() as m, caplog.at_level("WARNING", logger="tepna.cpap"):
        _no_file_in(m, nights[1])
        assert C.write_companions(dest, clock, caps, jrnl) == 2
    assert has() == [True, False, True]
    assert [r.getMessage() for r in caplog.records] == [
        "cpap clock companion: night 20261127 takes no file: [Errno 13] Permission denied"
    ]
    # With the permission back, the next harvest writes that night too.
    assert C.write_companions(dest, clock, caps, jrnl) == 1
    assert has() == [True, True, True]
