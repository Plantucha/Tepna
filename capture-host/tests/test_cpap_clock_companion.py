"""The CPAP clock companion — one JSON file per night beside the card's EDFs (board #9602, #9603, #9613).

The box measures the AS11 clock, but only box code read it. These tests pin the sign, the fixed
device zone, the window, the absence rules and the host sync summary the Integrator's ladder reads."""

import calendar
import datetime as dt
import json
import os
import pathlib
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
        "anchorsLeftOut",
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


# ── the offset arms: a night that names no zone (#21331, #21394) ─────────────────────────────────
#
# Every file here is made up. The therapy is one night at UTC−4, 2026-10-15 02:00 → 10:00 UTC.

T0 = _fl("2026-10-15T02:00:00")
T1 = _fl("2026-10-15T10:00:00")
HOUR = 3600.0
OLD_HEAD = "Phone timestamp;pid;git;dirty;adapter;utc_offset_sec\n"


def _civil(utc_s, east_min):
    t = dt.datetime.fromtimestamp(utc_s + east_min * 60.0, tz=dt.timezone.utc)
    return t.strftime("%Y-%m-%dT%H:%M:%S.") + f"{t.microsecond // 1000:03d}"


def _start(caps, utc_s, east_min, *, stamp=None, day=None):
    """One daemon start, in the folder of its own civil date, from before the `tz` column."""
    stamp = stamp or _civil(utc_s, east_min)
    folder = caps / (day or stamp[:10])
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / writers.STARTS_NAME
    with open(path, "a", encoding="utf-8") as fh:
        if path.stat().st_size == 0:
            fh.write(OLD_HEAD)
        fh.write(f"{stamp};1;abc;no;hci0;{int(east_min * 60)}\n")


def _file(caps, last_utc_s, east_min, *, lag=5.0, day=None, tag="ECG", opened=None):
    """One data file: its first row at `opened`, its last row, then its close `lag` seconds later."""
    stamp = _civil(last_utc_s, east_min)
    folder = caps / (day or stamp[:10])
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"Polar_H10_X{len(list(folder.iterdir()))}_{tag}.txt"
    first = "" if opened is None else f"{_civil(opened, east_min)};1\n"
    path.write_text(f"Phone timestamp;ecg\n{first}{stamp};1\n", encoding="utf-8")
    os.utime(path, (last_utc_s + lag, last_utc_s + lag))
    return folder.name, path.name


def _five(caps, last_utc_s, east_min, **kw):
    for k in range(5):
        _file(caps, last_utc_s + k, east_min, **kw)


def _controlled(caps, east_min=-240):
    """A date in September with two agreeing start rows and files between them: a control that holds.

    The second row is more than one hour after the files, so it speaks against an offset one hour away."""
    base = _fl("2026-09-20T12:00:00")
    _start(caps, base, east_min)
    _five(caps, base + HOUR, east_min)
    _start(caps, base + 3 * HOUR, east_min)


def _answer(caps, day="2026-10-14", start=T0, end=T1):
    return C.OffsetArms(str(caps)).answer(day, start, end)


def test_east_min_holds_the_SIGN_west_and_east_and_refuses_what_no_zone_has():
    assert [C.east_min(s) for s in (-14400, 32400, 20700, 0, -0.0)] == [-240, 540, 345, 0, 0]
    assert [C.east_min(s) for s in (-12 * HOUR, 14 * HOUR)] == [-720, 840]
    assert [C.east_min(s) for s in (-12.25 * HOUR, 14.25 * HOUR, 100, float("nan"), float("inf"))] == [None] * 5


def test_start_offsets_places_each_row_in_UTC_by_its_OWN_offset():
    rows = ["2026-10-14T21:00:00.000;1;a;no;h;-14400", "2026-10-15T09:00:00.000;1;a;no;h;32400"]
    want = [(_fl("2026-10-15T01:00:00"), -240), (_fl("2026-10-15T00:00:00"), 540)]
    assert C.start_offsets(OLD_HEAD + "\n".join(rows)) == want


def test_start_offsets_reads_no_blank_torn_or_impossible_row_and_goes_on():
    rows = [
        "2026-10-14T20:00:00.000;1;a;no;h;",  # a blank is not a zero
        "2026-10-14T20:00:00.000;1;a",
        "2026-10-14T20:00:00.000;1;a;no;h",  # torn at the offset itself
        "2026-10-14T20:00:00.000;1;a;no;h;x",
        "2026-10-14T20:00:00.000;1;a;no;h;77",
        "2026-11-31T20:00:00.000;1;a;no;h;0",
        "2026-10-14T20:00:00.000;1;a;no;h;0",
    ]
    assert C.start_offsets(OLD_HEAD + "\n".join(rows)) == [(_fl("2026-10-14T20:00:00"), 0)]


def test_start_offsets_reads_its_columns_by_NAME():
    moved = "utc_offset_sec;pid;Phone timestamp\n0;1;2026-10-14T20:00:00.000\n"
    assert C.start_offsets(moved) == [(_fl("2026-10-14T20:00:00"), 0)]
    assert C.start_offsets("") == []
    assert C.start_offsets("Phone timestamp;pid\n2026-10-14T20:00:00.000;0\n") == []
    assert C.start_offsets("pid;utc_offset_sec\n2026-10-14T20:00:00.000;0\n") == []


def _vote(root, day, name):
    times = C.file_times(str(root), day, name)
    return times and C.file_voter(day, name, times)


@pytest.mark.parametrize("east", [-240, 540])
@pytest.mark.parametrize(
    "lag,votes", [(0.0, True), (5.25, True), (60.0, True), (60.5, False), (-0.5, False), (-0.0001, True), (900.0, True)]
)
def test_only_a_file_closed_within_a_minute_of_its_last_row_votes(tmp_path, east, lag, votes):
    day, name = _file(tmp_path, T0, east, lag=lag)
    got = _vote(tmp_path, day, name)
    assert (got is not None) is votes
    if votes:
        # A lag of one whole quarter hour cannot be told from a zone: that is what the control is for.
        at = pytest.approx(T0 + (900.0 if lag == 900.0 else 0.0), abs=1e-3)
        assert (got[0], got[1].pop("opened")) == (at, at)
        assert got[1] == {
            "file": f"{day}/{name}",
            "rows": 1,
            "mtime": os.stat(tmp_path / day / name).st_mtime,
            "east": east - (15 if lag == 900.0 else 0),
        }


def test_a_sidecar_an_unparsed_name_and_a_file_with_no_stamp_cast_no_vote(tmp_path):
    day, name = _file(tmp_path, T0, -240, tag="CLOCK")
    assert _vote(tmp_path, day, name) is None
    (tmp_path / day / "notes").write_text("x")
    (tmp_path / day / "Polar_H10_Y_ECG.txt").write_text("Phone timestamp;ecg\n")
    assert _vote(tmp_path, day, "notes") is None
    assert _vote(tmp_path, day, "Polar_H10_Y_ECG.txt") is None


@pytest.mark.parametrize("east", [-240, 540])
def test_two_agreeing_start_rows_state_the_recorded_offset(tmp_path, east):
    _start(tmp_path, T0 - HOUR, east)
    _start(tmp_path, T1 + 3 * HOUR, east)
    assert _answer(tmp_path) == (east, None, "offset-recorded")


def test_the_two_witnesses_that_DIFFER_are_a_clock_seam_and_no_vote_is_asked(tmp_path, monkeypatch):
    monkeypatch.setattr(C.OffsetArms, "_cast", lambda *a: pytest.fail("the vote was asked"))
    _start(tmp_path, T0 - HOUR, -240)
    _start(tmp_path, T1 + 3 * HOUR, -300)
    assert _answer(tmp_path) == (None, "clock-seam", "offset-recorded")


@pytest.mark.parametrize("at", [T0 + HOUR, T1 + HOUR])
def test_a_start_row_BETWEEN_the_witnesses_that_does_not_agree_is_a_clock_seam(tmp_path, at):
    for t, m in ((T0 - HOUR, -240), (at, -300), (T1 + 3 * HOUR, -240)):
        _start(tmp_path, t, m)
    assert _answer(tmp_path) == (None, "clock-seam", "offset-recorded")


def test_two_recorded_offsets_in_the_nights_OWN_folder_refuse(tmp_path):
    for t, m in ((T0 - 9 * HOUR, -300), (T0 - HOUR, -240), (T1 + 3 * HOUR, -240)):
        _start(tmp_path, t, m)
    assert _answer(tmp_path) == (None, "clock-seam", "offset-recorded")
    assert _answer(tmp_path, day="2026-10-13") == (-240, None, "offset-recorded")


@pytest.mark.parametrize(
    "before,after,want",
    [
        (T0, T1 + 2 * HOUR, (-240, None, "offset-recorded")),
        (T0 - 48 * HOUR, T1 + 48 * HOUR, (-240, None, "offset-recorded")),
        (T0 - 48 * HOUR - 1, T1 + 2 * HOUR, (None, "zone-one-end", "offset-recorded")),
        (T0, T1 + 48 * HOUR + 1, (None, "zone-one-end", "offset-recorded")),
        (T0, T1 + 2 * HOUR - 1, (None, "zone-one-end", "offset-recorded")),
        (T0 + 1, T1 + 2 * HOUR, (None, "zone-one-end", "offset-recorded")),
        (T0 - 49 * HOUR, T1 + 49 * HOUR, None),
    ],
)
def test_a_witness_sits_within_48_h_and_the_later_one_2_h_after_the_therapy(tmp_path, before, after, want):
    _start(tmp_path, before, -240)
    _start(tmp_path, after, -240)
    assert _answer(tmp_path) == want


def test_the_NEAREST_row_on_each_side_is_the_witness(tmp_path):
    """A zone change two days before the therapy, and one two days after it, are not in the night."""
    for t, m in ((T0 - 40 * HOUR, 0), (T0 - 30 * HOUR, -240), (T1 + 3 * HOUR, -240), (T1 + 40 * HOUR, 60)):
        _start(tmp_path, t, m)
    assert _answer(tmp_path) == (-240, None, "offset-recorded")


def test_the_night_of_the_CHANGE_refuses_with_a_start_row_in_the_second_pass_of_the_hour(tmp_path):
    """2026-11-01: the row at 01:30 of the second pass records the SUMMER offset (`_utc_offset_sec` reads
    no fold), so it agrees with the evening before. A therapy that ends just before that row must not take
    it as the witness of its end: the first row 2 h after the end records the winter offset."""
    start, end = _fl("2026-11-01T02:00:00"), _fl("2026-11-01T06:10:00")
    _start(tmp_path, start - HOUR, -240)
    _start(tmp_path, None, -240, stamp="2026-11-01T01:30:00.000")  # truly 06:30 UTC, reads as 05:30
    _start(tmp_path, _fl("2026-11-01T15:00:00"), -300)
    assert _answer(tmp_path, "2026-10-31", start, end) == (None, "clock-seam", "offset-recorded")
    # A therapy that ended before the first pass reads that row AFTER its end, 40 min late.
    end = _fl("2026-11-01T04:50:00")
    assert _answer(tmp_path, "2026-10-31", start, end) == (None, "clock-seam", "offset-recorded")


def _three_dates(caps, *, recorded, lag):
    """Tern's table: five files a day at UTC−4 for three days round the therapy, each closed `lag` late."""
    if recorded:
        base = _fl("2026-09-20T12:00:00")
        _start(caps, base, -240)
        _five(caps, base + HOUR, -240, lag=lag)
        _start(caps, base + 9 * HOUR, -240)
    for last in (T0 - 5 * HOUR, T1, T1 + 20 * HOUR):
        _five(caps, last, -240, lag=lag)


@pytest.mark.parametrize(
    "lag,recorded,want,control",
    [
        (5.0, True, (-240, None, "offset-voted"), (1, 0)),
        (5.0, False, None, (0, 0)),  # nothing to hold the vote against
        (2 * HOUR, True, None, (0, 1)),  # copied 2 h later: the remainder passes, the control does not
        (2 * HOUR + 30.0, True, None, (0, 1)),
        (24 * 60.0, True, None, (0, 0)),  # copied 24 min later: no file has a vote
    ],
)
def test_a_vote_from_COPIED_file_times_states_no_zone(tmp_path, caplog, lag, recorded, want, control):
    _three_dates(tmp_path, recorded=recorded, lag=lag)
    arms = C.OffsetArms(str(tmp_path))
    with caplog.at_level("WARNING", logger="tepna.cpap"):
        assert arms.answer("2026-10-14", T0, T1) == want
    assert arms.control == control
    assert [r.getMessage() for r in caplog.records] == (
        []
        if want
        else [
            "cpap clock companion: the vote of the file times is off: %d date(s) agree with the recorded "
            "offset, %d differ" % control
        ]
    )


def test_ONE_date_that_differs_turns_the_vote_off(tmp_path):
    _three_dates(tmp_path, recorded=True, lag=5.0)
    base = _fl("2026-09-25T12:00:00")
    _start(tmp_path, base, -240)
    _five(tmp_path, base + HOUR, -240, lag=2 * HOUR)
    _start(tmp_path, base + 9 * HOUR, -240)
    arms = C.OffsetArms(str(tmp_path))
    assert arms.control == (1, 1)
    assert arms.answer("2026-10-14", T0, T1) is None


@pytest.mark.parametrize("hours", [2, 7, 8, 9, 12, 24, 72])
def test_a_date_that_a_copy_moved_by_ANY_whole_hours_turns_the_vote_off(tmp_path, hours):
    """From 8 h on at UTC-4 the difference is an offset that no zone has. It counts as a date that differs."""
    _three_dates(tmp_path, recorded=True, lag=5.0)
    base = _fl("2026-09-25T12:00:00")
    _start(tmp_path, base, -240)
    _five(tmp_path, base + HOUR, -240, lag=hours * HOUR)
    _start(tmp_path, base + 9 * HOUR, -240)
    arms = C.OffsetArms(str(tmp_path))
    assert arms.control == (1, 1)
    assert arms.answer("2026-10-14", T0, T1) is None


@pytest.mark.parametrize(
    "easts,want",
    [
        ([-240], None),
        ([-240, -240], -240),
        ([-240, -300], None),
        ([-240, -240, -300], -240),
        ([-240, -240, -300, -300], None),
        ([-1680, -1680], -1680),
        ([-240, -1680, -3120], None),  # files with random new times agree on nothing
    ],
)
def test_a_date_speaks_with_more_than_half_of_its_files(easts, want):
    assert C._majority(easts) == want


def test_a_date_with_a_zone_change_or_with_one_start_row_is_no_control(tmp_path):
    base = _fl("2026-09-20T12:00:00")
    _five(tmp_path, base - HOUR, -240)  # before the first row
    _start(tmp_path, base, -240)
    _five(tmp_path, base + HOUR, -300)  # between two offsets
    _start(tmp_path, base + 9 * HOUR, -300)
    _five(tmp_path, base + 10 * HOUR, -300)  # after the last row
    assert C.OffsetArms(str(tmp_path)).control == (0, 0)


def _changed(caps):
    """Start rows at UTC-4, a change to UTC-5, and the first start row after it at `at`."""
    at = _fl("2026-11-01T10:50:00")
    for t, m in ((at - 24 * HOUR, -240), (at - 10 * HOUR, -240), (at, -300), (at + 10 * HOUR, -300)):
        _start(caps, t, m)
    return at


@pytest.mark.parametrize("opened,closed", [(8 * HOUR, 420.0), (1800.0, 420.0)])
def test_a_file_that_ended_just_before_a_change_of_the_offset_is_no_control(tmp_path, opened, closed):
    """The night of 2026-10-31 in the archive (#22150). At -300 the last row lies between two -300 rows."""
    at = _changed(tmp_path)
    for k in range(3):
        _file(tmp_path, at - closed + k, -240, opened=at - opened)
    assert C.OffsetArms(str(tmp_path)).control == (0, 0)


@pytest.mark.parametrize("after,east", [(-12 * HOUR, -240), (3 * HOUR, -300)])
def test_a_file_between_two_start_rows_of_one_offset_is_a_control(tmp_path, after, east):
    _five(tmp_path, _changed(tmp_path) + after, east)
    assert C.OffsetArms(str(tmp_path)).control == (1, 0)


def test_a_file_that_ran_across_the_change_is_no_control(tmp_path):
    at = _changed(tmp_path)
    for k in range(3):
        _file(tmp_path, at + 3 * HOUR + k, -240, opened=at - 3 * HOUR)
    assert C.OffsetArms(str(tmp_path)).control == (0, 0)


@pytest.mark.parametrize(
    "rows, want",
    [
        # The last start row before the file came 30 s before it, so an older row of another offset is out of reach.
        ([(-HOUR, 60), (-30, 120), (3 * HOUR, 120)], 120),
        # The first start row after the file has another offset, and a row in its last minute does not hide it.
        ([(-HOUR, 120), (570, 120), (660, 60), (720, 120), (3 * HOUR, 120)], None),
        # The very first start row of the archive is the one before the file, and it has another offset.
        ([(-60, 60), (660, 120), (3 * HOUR, 120)], None),
        # No start row comes before the file, or none after it: one side is no proof.
        ([(660, 120), (3 * HOUR, 120)], None),
        ([(-60, 120)], None),
        ([(-60, 120), (660, 120)], 120),
    ],
)
def test_the_start_rows_beside_a_file_prove_its_offset(tmp_path, rows, want):
    """The file runs for 10 minutes from UTC second `H0`. Its rows are floating, two hours east."""
    arms = C.OffsetArms(str(tmp_path))
    arms.rows = [(H0 + t, m, "2026-09-10") for t, m in rows]
    assert arms._recorded(H0 + 2 * HOUR, H0 + 2 * HOUR + 600) == want


def test_a_majority_that_is_not_unanimous_needs_the_higher_floor(monkeypatch):
    assert C._majority([-240, 60, -240]) == -240
    assert C._majority([-240, 60]) is None
    monkeypatch.setattr(C.nightqc, "_OFFSET_MIN_VOTERS", 4)
    assert C._majority([-240, 60, -240]) is None
    assert C._majority([-240, -240]) == -240


def test_a_file_whose_first_row_has_no_stamp_is_no_control(tmp_path, monkeypatch):
    _controlled(tmp_path)
    monkeypatch.setattr(C, "file_first_row_floating_s", lambda _p: None)
    assert C.OffsetArms(str(tmp_path)).control == (0, 0)


def test_a_control_date_under_the_floor_of_the_vote_neither_agrees_nor_differs(tmp_path):
    base = _fl("2026-09-20T12:00:00")
    _start(tmp_path, base, -240)
    _file(tmp_path, base + HOUR, -240)
    _start(tmp_path, base + 9 * HOUR, -240)
    assert C.OffsetArms(str(tmp_path)).control == (0, 0)


def test_the_control_holds_east_of_UTC_too(tmp_path):
    _controlled(tmp_path, 540)
    for last in (T0 - 5 * HOUR, T1 + 3 * HOUR):
        _five(tmp_path, last, 540)
    assert _answer(tmp_path) == (540, None, "offset-voted")


def test_a_file_of_the_NEXT_folder_that_ends_before_the_therapy_ends_is_no_witness(tmp_path):
    """The folder changes at midnight, so the next folder holds files of the night itself."""
    _controlled(tmp_path)
    _five(tmp_path, T0 - 5 * HOUR, -240)
    for last in (T1 - HOUR, T1 + HOUR):
        _five(tmp_path, last, -240, day="2026-10-15")
    assert _answer(tmp_path) == (None, "zone-one-end", "offset-voted")
    _five(tmp_path, T1 + 3 * HOUR, -240, day="2026-10-15")
    assert _answer(tmp_path) == (-240, None, "offset-voted")


def test_one_witness_at_the_END_alone_is_one_end_too(tmp_path):
    _controlled(tmp_path)
    _five(tmp_path, T1 + 3 * HOUR, -240)
    assert _answer(tmp_path) == (None, "zone-one-end", "offset-voted")


def test_a_vote_witness_reaches_48_h_and_no_further(tmp_path):
    _controlled(tmp_path)
    _five(tmp_path, T0 - 49 * HOUR, -240)
    _five(tmp_path, T1 + 49 * HOUR, -240)
    assert _answer(tmp_path) is None


def test_a_zone_change_that_the_open_file_ABSORBED_is_a_clock_seam(tmp_path):
    """The open recording keeps the old offset, and the files of the next day vote the new one."""
    _controlled(tmp_path)
    _five(tmp_path, T0 - 5 * HOUR, -240)
    _five(tmp_path, T1, -240)
    _five(tmp_path, T1 + 5 * HOUR, -300)
    assert _answer(tmp_path) == (None, "clock-seam", "offset-voted")


def test_the_files_of_the_NIGHT_must_agree_with_two_equal_witnesses(tmp_path):
    _controlled(tmp_path)
    _five(tmp_path, T0 - 5 * HOUR, -240)
    _five(tmp_path, T1, -300)
    _five(tmp_path, T1 + 5 * HOUR, -240)
    assert _answer(tmp_path) == (None, "clock-seam", "offset-voted")


CHANGE = _fl("2026-11-01T06:00:00")  # −240 → −300 inside a therapy of 02:00 to 10:00 UTC
C0, C1 = CHANGE - 4 * HOUR, CHANGE + 4 * HOUR


@pytest.mark.parametrize(
    "old,new,want",
    [
        (0, 5, "clock-seam"),
        (2, 5, "clock-seam"),
        (3, 3, "clock-seam"),
        (4, 3, "clock-seam"),
        (5, 3, "clock-seam"),
        (5, 1, "clock-seam"),
        (5, 0, "zone-one-end"),
    ],
)
def test_files_that_stayed_OPEN_over_a_zone_change_never_carry_the_old_zone_to_the_end(tmp_path, old, new, want):
    """Avocet's table (#21834). `capture.py` keeps the old offset until no sample file is open, so a file
    of the night can close 2 h or more after the therapy and vote the zone of before the change."""
    _controlled(tmp_path)
    _five(tmp_path, C0 - 5 * HOUR, -240)
    for k in range(old):
        _file(tmp_path, C1 + 3 * HOUR + k, -240, opened=C0 - HOUR)
    for k in range(new):
        _file(tmp_path, C1 + 6 * HOUR + k, -300, opened=C1 + 5 * HOUR)
    assert _answer(tmp_path, "2026-10-31", C0, C1) == (None, want, "offset-voted")


@pytest.mark.parametrize("opened,want", [(T1 - 1.0, (None, "zone-one-end")), (T1, (-240, None))])
def test_a_witness_of_the_end_OPENED_after_the_therapy(tmp_path, opened, want):
    _controlled(tmp_path)
    _five(tmp_path, T0 - 5 * HOUR, -240, opened=T0 - 9 * HOUR)
    _five(tmp_path, T1 + 3 * HOUR, -240, opened=opened)
    assert _answer(tmp_path) == (*want, "offset-voted")


def test_a_file_with_no_first_stamp_is_no_witness_of_the_end(tmp_path, monkeypatch):
    _controlled(tmp_path)
    _five(tmp_path, T0 - 5 * HOUR, -240)
    _five(tmp_path, T1 + 3 * HOUR, -240)
    real = C.file_first_row_floating_s  # the files of the control keep their first row
    monkeypatch.setattr(C, "file_first_row_floating_s", lambda p: real(p) if "2026-09-20" in p else None)
    assert _answer(tmp_path) == (None, "zone-one-end", "offset-voted")


@pytest.mark.parametrize("at", [T0 - 47 * HOUR, T0 - HOUR, T0 + HOUR, T1 + HOUR, T1 + 47 * HOUR])
def test_ONE_file_that_differs_in_reach_of_the_witnesses_is_a_clock_seam(tmp_path, at):
    _controlled(tmp_path)
    _five(tmp_path, T0 - 5 * HOUR, -240)
    _five(tmp_path, T1 + 3 * HOUR, -240)
    _file(tmp_path, at, -300)
    assert _answer(tmp_path) == (None, "clock-seam", "offset-voted")


def test_a_file_copied_a_DAY_later_has_no_vote_and_is_no_seam(tmp_path):
    day, name = _file(tmp_path, T0, -240, lag=24 * HOUR)
    assert _vote(tmp_path, day, name) is None


@pytest.mark.parametrize(
    "text,want",
    [
        ("# elevation_m=1\n\nx;Phone timestamp \r\n1\n1;torn\n1;2026-10-15T02:00:00.500\n", T0 + 0.5),
        ("Phone timestamp;ecg\n", None),
        ("ecg\n1\n", None),
        ("", None),
        ("# only\n", None),
        ("Phone timestamp\n" + "x\n" * 5000 + "2026-10-15T02:00:00.000\n", None),
    ],
)
def test_the_first_stamp_of_a_file(tmp_path, text, want):
    (tmp_path / "f").write_text(text)
    assert C.file_first_row_floating_s(str(tmp_path / "f")) == want


def _log(
    caps, at_utc_s, east_min, shift, *, name="Tepna_HOST_1_CLOCK.csv", head="Phone timestamp;x;capture_absorbed_sec"
):
    folder = caps / _civil(at_utc_s, east_min)[:10]
    folder.mkdir(parents=True, exist_ok=True)
    (folder / name).write_text(f"# elevation_m=1\n{head}\ntorn\n{_civil(at_utc_s, east_min)};1;{shift}\nx;1;-3600.0\n")


@pytest.mark.parametrize("arm", ["offset-voted", "offset-recorded"])
@pytest.mark.parametrize(
    "at,shift,seam",
    [
        (T0 + HOUR, "-3600.0", True),
        (T0 + HOUR, "3600.0", True),
        (T0 + HOUR, "-450.0", True),
        (T0 + HOUR, "-449.9", False),  # a step of the clock and not a zone
        (T0 + HOUR, "0.0", False),
        (T0 + HOUR, "", False),
        (T0 - 60 * HOUR, "-3600.0", False),
        (T1 + 60 * HOUR, "-3600.0", False),
    ],
)
def test_an_ABSORBED_shift_between_the_witnesses_is_a_clock_seam(tmp_path, arm, at, shift, seam):
    """Files that overlap can hand the old offset on past the therapy, so every one of them agrees."""
    if arm == "offset-voted":
        _controlled(tmp_path)
        _five(tmp_path, T0 - 5 * HOUR, -240)
        _five(tmp_path, T1 + 3 * HOUR, -240)
    else:
        _start(tmp_path, T0 - 5 * HOUR, -240)
        _start(tmp_path, T1 + 3 * HOUR, -240)
    _log(tmp_path, at, -240, shift)
    assert _answer(tmp_path) == ((None, "clock-seam", arm) if seam else (-240, None, arm))


def test_a_shift_is_placed_by_the_offset_of_its_own_stamps(tmp_path):
    """The stamp of a shifted row sits in the old zone: at UTC+9 a row 1 h before the first witness is out."""
    _start(tmp_path, T0 - 5 * HOUR, 540)
    _start(tmp_path, T1 + 3 * HOUR, 540)
    _log(tmp_path, T0 - 6 * HOUR, 540, "3600.0")
    assert _answer(tmp_path) == (540, None, "offset-recorded")
    _log(tmp_path, T0 - 5 * HOUR, 540, "3600.0")
    assert _answer(tmp_path) == (None, "clock-seam", "offset-recorded")


def test_a_clock_log_with_no_such_column_or_that_does_not_open_states_no_shift(tmp_path):
    _log(tmp_path, T0, -240, "-3600.0", name="Tepna_A_CLOCK.csv", head="Phone timestamp;x;other")
    _log(tmp_path, T0, -240, "-3600.0", name="Tepna_B_CLOCK.csv", head="other;x;capture_absorbed_sec")
    day = tmp_path / _civil(T0, -240)[:10]
    (day / "Tepna_C_CLOCK.csv").mkdir()
    (day / "Tepna_D_CLOCK.csv").write_text("")
    assert C.OffsetArms(str(tmp_path)).shifts == []
    _log(tmp_path, T0, -240, "-3600.0", name="Tepna_E_CLOCK.csv")
    assert C.OffsetArms(str(tmp_path)).shifts == [T0 - 4 * HOUR]


@pytest.mark.parametrize("row_at,vote_at", [(T0 - HOUR, T1 + 5 * HOUR), (T1 + 5 * HOUR, T0 - 5 * HOUR)])
@pytest.mark.parametrize("vote,want", [(-240, (-240, None)), (-300, (None, "clock-seam"))])
def test_a_row_at_one_end_and_a_vote_at_the_other_carry_the_WEAKER_word(tmp_path, row_at, vote_at, vote, want):
    _controlled(tmp_path)
    _start(tmp_path, T0 - 60 * HOUR, -300)  # out of reach: the box moved, and a start row says so
    _start(tmp_path, row_at, -240)
    _five(tmp_path, vote_at, vote)
    assert _answer(tmp_path, day="none") == (*want, "offset-voted")


def test_a_start_row_INSIDE_the_therapy_must_agree_with_the_votes(tmp_path):
    _controlled(tmp_path)
    _five(tmp_path, T0 - 5 * HOUR, -240)
    _five(tmp_path, T1 + 5 * HOUR, -240)
    _start(tmp_path, T0 + HOUR, -300)
    assert _answer(tmp_path) == (None, "clock-seam", "offset-voted")


def test_an_archive_that_does_not_open_has_no_witness(tmp_path):
    assert _answer(tmp_path / "absent") is None
    (tmp_path / "2026-10-14").write_text("a file with the name of a date")
    (tmp_path / "2026-10-15").mkdir()
    (tmp_path / "summary").mkdir()
    arms = C.OffsetArms(str(tmp_path))
    assert (arms.days, arms.rows, arms.voters) == (["2026-10-14", "2026-10-15"], [], [])


# ── the arms inside the document ───────────────────────────────────────────────────────────────


def _offset_box(tmp_path, *rows, spans=True):
    """The box of `_box` with no zone name: `rows` are `(UTC second, minutes east)` start rows."""
    dest, clock, caps, jrnl = _box(tmp_path, zone=None)
    if spans:
        for e in EDFS[:2]:
            (tmp_path / "cpap" / "DATALOG" / NIGHT / e).write_bytes(_edf_head(b"60", b"60"))
    for t, m in rows:
        _start(tmp_path / "captures", t, m)
    return dest, clock, caps, jrnl


H0 = DEV0 - AHEAD_S  # the host instant of the first EDF start; the last EDF ends 3609 s later
NIGHT_DIR = "2026-11-27"


def _doc_of(dest, night=NIGHT):
    return json.loads(open(os.path.join(dest, "DATALOG", night, C.FILENAME)).read())


@pytest.mark.parametrize("east", [-300, 540])
def test_a_night_with_a_recorded_offset_publishes_its_zone_and_names_the_arm(tmp_path, monkeypatch, east):
    monkeypatch.setenv("TEPNA_CAPTURE_TZ", "Asia/Kolkata")
    dest, clock, caps, jrnl = _offset_box(tmp_path, (H0 - HOUR, east), (H0 + 4 * HOUR, east))
    log = "\n".join([CLK, _clk(_civil(H0, east))]) + "\n"
    (tmp_path / "captures" / _civil(H0, east)[:10] / "Tepna_HOST_1_CLOCK.csv").write_text(log)
    assert C.write_companions(dest, clock, caps, jrnl) == 1
    doc = _doc_of(dest)
    assert [doc[k] for k in ("hostZoneMin", "hostZoneStartMin", "hostZoneEndMin")] == [east] * 3
    assert (doc["hostZoneReason"], doc["crossesZoneChange"]) == (None, False)
    assert (doc["hostZoneSource"], doc["hostZoneStated"]) == ("offset-recorded", False)
    # The sync read folds its rows in the proved offset, so the row at the start lies in the span.
    assert doc["hostSync"]["rows"] == 1 and doc["hostSyncReason"] is None
    last_host = doc["windowDeviceEpochS"][0] + doc["spanS"] - AHEAD_S
    assert abs(doc["measuredAtMs"] / 1000.0 - east * 60.0 - last_host) <= 600.0
    assert C.write_companions(dest, clock, caps, jrnl) == 0


@pytest.mark.parametrize(
    "rows,reason,source,crosses",
    [
        (((H0 - HOUR, -300), (H0 + 4 * HOUR, -240)), "clock-seam", "offset-recorded", True),
        (((H0 - HOUR, -300),), "zone-one-end", "offset-recorded", None),
        ((), "host-zone-unstated", "no-sidecar", None),
    ],
)
def test_a_night_that_an_arm_refuses_is_NULL_under_the_reason_of_the_arm(tmp_path, rows, reason, source, crosses):
    dest, clock, caps, jrnl = _offset_box(tmp_path, *rows)
    assert C.write_companions(dest, clock, caps, jrnl) == 1
    doc = _doc_of(dest)
    nulls = ("hostZoneMin", "hostZoneStartMin", "hostZoneEndMin", "measuredAtMs", "hostSync")
    assert [doc[k] for k in nulls] == [None] * 5
    assert (doc["hostZoneReason"], doc["hostSyncReason"]) == (reason, reason)
    assert (doc["hostZoneSource"], doc["crossesZoneChange"]) == (source, crosses)
    assert doc["offsetSec"] == AHEAD_S and doc["reason"] is None


def test_the_arm_gets_the_HOST_instants_of_the_therapy():
    seen = []
    kw = {"onset_readings": ON, "edf_spans": SPANS, "host_zone_reason": "absent"}
    C.night_companion(NIGHT, EDFS, _around(), [], offset_arm=lambda *a: seen.append(a), **kw)
    assert seen == [(H0, DEV1 + 3600.0 - AHEAD_S)]


def test_no_arm_is_asked_when_the_night_states_a_zone_or_its_end_is_unread():
    ask = lambda *a: pytest.fail("the arm was asked")  # noqa: E731
    kw = {"onset_readings": ON, "offset_arm": ask}
    doc = C.night_companion(NIGHT, EDFS, _around(), [], edf_spans=SPANS, host_zone=NY, host_zone_reason="stated", **kw)
    assert (doc["hostZoneMin"], doc["hostZoneSource"]) == (-300, "stated")
    doc = C.night_companion(NIGHT, EDFS, _around(), [], edf_spans={}, host_zone_reason="absent", **kw)
    assert (doc["hostZoneReason"], doc["hostZoneSource"]) == ("host-zone-unstated", "absent")


@pytest.mark.parametrize("names,why", [((str(NY), "UTC"), "zone-changed"), (("Not/AZone",), "zone-unloadable")])
def test_no_arm_overrules_a_night_whose_zone_NAMES_refuse(tmp_path, names, why):
    dest, clock, caps, jrnl = _offset_box(tmp_path)
    folder = tmp_path / "captures" / NIGHT_DIR
    folder.mkdir()
    rows = [f"{_civil(t, -300)};1;a;no;h;-18000;{names[0]}\n" for t in (H0 - HOUR, H0 + 4 * HOUR)]
    rows += [f"{_civil(H0 - HOUR, -300)};1;a;no;h;-18000;{n}\n" for n in names]
    (folder / writers.STARTS_NAME).write_text(writers._STARTS_HEADER + "".join(rows))
    assert C.write_companions(dest, clock, caps, jrnl) == 1
    doc = _doc_of(dest)
    assert (doc["hostZoneMin"], doc["hostZoneReason"], doc["hostZoneSource"]) == (None, "host-zone-unstated", why)


def test_the_CONFIGURED_zone_never_answers_for_an_old_night(tmp_path, monkeypatch):
    monkeypatch.setenv("TEPNA_CAPTURE_TZ", "America/New_York")
    (tmp_path / NIGHT_DIR).mkdir()
    assert C.host_zone_of(str(tmp_path), NIGHT) == (None, "no-sidecar")
    (tmp_path / NIGHT_DIR / writers.STARTS_NAME).write_text(OLD_HEAD)
    assert C.host_zone_of(str(tmp_path), NIGHT) == (None, "absent")


# ── a new write after the capture folder is gone ───────────────────────────────────────────────


def _aged(tmp_path, *, gone=True, **old):
    """A box that wrote its companion, aged by one generation, with its capture folders removed."""
    dest, clock, caps, jrnl = _offset_box(tmp_path, (H0 - HOUR, -300), (H0 + 4 * HOUR, -300))
    log = "\n".join([CLK, _clk(_civil(H0, -300))]) + "\n"
    (tmp_path / "captures" / NIGHT_DIR / "Tepna_HOST_1_CLOCK.csv").write_text(log)
    assert C.write_companions(dest, clock, caps, jrnl) == 1
    first = _doc_of(dest)
    path = os.path.join(dest, "DATALOG", NIGHT, C.FILENAME)
    with open(path, "w") as fh:
        json.dump({**first, "generation": C.GENERATION - 1, **old}, fh)
    for folder in sorted((tmp_path / "captures").iterdir()):
        for f in folder.iterdir():
            f.unlink()
        if gone or folder.name != NIGHT_DIR:
            folder.rmdir()
    assert C.write_companions(dest, clock, caps, jrnl) == 1
    return first, _doc_of(dest)


@pytest.mark.parametrize("word", ["stated", "carried", "offset-recorded", "offset-voted"])
def test_a_new_write_keeps_the_zone_of_a_night_whose_folder_is_GONE(tmp_path, word):
    first, new = _aged(tmp_path, hostZoneSource=word)
    assert first["hostZoneMin"] == -300 and first["hostSync"]["rows"] == 1
    assert new == {**first, "hostZoneSource": word}


@pytest.mark.parametrize("moved,kept", [(1.0, True), (-1.0, True), (1.5, False), (-1.5, False)])
def test_the_old_zone_holds_only_beside_the_SAME_device_offset(tmp_path, moved, kept):
    _first, new = _aged(tmp_path, offsetSec=AHEAD_S + moved)
    assert (new["hostZoneMin"], new["offsetSec"]) == (-300 if kept else None, AHEAD_S)


@pytest.mark.parametrize(
    "old",
    [
        {"hostZoneSource": "configured"},
        {"hostZoneSource": None},  # an old build, with the zone of its reader
        {"hostZoneMin": None},
        {"hostZoneMin": True},
        {"hostZoneMin": "-300"},
        {"offsetSec": None},
    ],
)
def test_an_old_zone_that_was_no_fact_of_the_night_is_not_kept(tmp_path, old):
    _first, new = _aged(tmp_path, **old)
    assert (new["hostZoneMin"], new["hostZoneReason"]) == (None, "host-zone-unstated")


@pytest.mark.parametrize(
    "word,kept", [("stated", True), ("carried", True), ("offset-recorded", True), ("offset-voted", False)]
)
def test_a_night_whose_WITNESS_folder_is_gone_keeps_a_zone_that_was_no_vote(tmp_path, word, kept):
    """The night's own folder is there. The files in it can vote again, so an old vote does not hold."""
    first, new = _aged(tmp_path, gone=False, hostZoneSource=word)
    assert new["hostZoneMin"] == (first["hostZoneMin"] if kept else None)


def test_a_folder_that_names_TWO_zones_overrules_the_old_zone(tmp_path, monkeypatch):
    monkeypatch.setattr(C, "host_zone_of", lambda *_a: (None, "zone-changed"))
    _first, new = _aged(tmp_path, gone=False, hostZoneSource="stated")
    assert (new["hostZoneMin"], new["hostZoneSource"]) == (None, "zone-changed")


def test_witnesses_that_disagree_overrule_the_old_zone(tmp_path):
    dest, clock, caps, jrnl = _offset_box(tmp_path, (H0 - HOUR, -300), (H0 + 4 * HOUR, -240))
    assert C.write_companions(dest, clock, caps, jrnl) == 1
    path = os.path.join(dest, "DATALOG", NIGHT, C.FILENAME)
    old = {**_doc_of(dest), "generation": C.GENERATION - 1, "hostZoneMin": -300, "hostZoneReason": None}
    with open(path, "w") as fh:
        json.dump(old, fh)
    assert C.write_companions(dest, clock, caps, jrnl) == 1
    assert (_doc_of(dest)["hostZoneMin"], _doc_of(dest)["hostZoneReason"]) == (None, "clock-seam")


@pytest.mark.parametrize("gone", [True, False])
def test_an_old_seam_keeps_its_reason(tmp_path, gone):
    seam = {"hostZoneMin": None, "hostZoneReason": "clock-seam", "hostZoneStartMin": -240, "crossesZoneChange": True}
    _first, new = _aged(tmp_path, gone=gone, hostZoneSource="stated", **seam)
    assert {k: new[k] for k in seam} == seam


def test_a_night_with_ONE_witness_reads_the_witness_that_comes_later(tmp_path):
    box = dest, clock, caps, jrnl = _offset_box(tmp_path, (H0 - HOUR, -300))
    assert C.write_companions(*box) == 1
    assert _doc_of(dest)["hostZoneReason"] == "zone-one-end"
    path = os.path.join(dest, "DATALOG", NIGHT, C.FILENAME)
    late = os.stat(path).st_mtime + 60.0
    os.utime(path, (late, late))
    assert C.write_companions(*box) == 0, "no file changed since"
    _start(tmp_path / "captures", H0 + 4 * HOUR, -300)
    os.utime(path, (1.0, 1.0))
    assert C.write_companions(*box) == 1
    assert (_doc_of(dest)["hostZoneMin"], _doc_of(dest)["hostZoneReason"]) == (-300, None)
    os.utime(path, (1.0, 1.0))
    assert C.write_companions(*box) == 0, "a night with a zone is complete"


def test_a_harvest_that_finds_nothing_new_leaves_the_companion_as_it_is(tmp_path):
    """The capture folder changes all day, so a night with one witness is computed at each harvest. A write of the
    same bytes said that the night had changed, and the Nights list showed a finished night as open (2026-12-28)."""
    box = dest, _clock, caps, _jrnl = _offset_box(tmp_path, (H0 - HOUR, -300))
    assert C.write_companions(*box) == 1
    path = os.path.join(dest, "DATALOG", NIGHT, C.FILENAME)
    with open(path, "rb") as fh:
        body = fh.read()
    assert body.endswith(b"}\n") and json.loads(body)["hostZoneReason"] == "zone-one-end"
    os.utime(path, (1.0, 1.0))
    assert not C._companion_current(os.path.dirname(path), os.listdir(os.path.dirname(path)), caps), "it is computed"
    assert C.write_companions(*box) == 0
    assert os.stat(path).st_mtime == 1.0
    with open(path, "ab") as fh:
        fh.write(b" ")
    os.utime(path, (1.0, 1.0))
    assert C.write_companions(*box) == 1, "one byte differs"
    with open(path, "rb") as fh:
        assert fh.read() == body
    assert os.stat(path).st_mtime > 1.0


@pytest.mark.parametrize("day,seen", [("11-26", False), ("11-27", True), ("11-30", True), ("12-01", False)])
def test_a_later_witness_is_looked_for_in_the_days_in_reach(tmp_path, day, seen):
    (tmp_path / f"2026-{day}").mkdir()
    f = tmp_path / f"2026-{day}" / "x"
    f.write_text("x")
    at = f.stat().st_mtime
    assert C._witness_later(str(tmp_path), NIGHT, at - 1.0) is seen
    assert C._witness_later(str(tmp_path), NIGHT, at) is False, "a file of the same instant was read"
    assert C._witness_later(str(tmp_path), "SETTINGS", 0.0) is False


def test_a_gone_night_with_no_old_companion_keeps_nothing(tmp_path):
    doc = {"offsetSec": 1.0}
    C._keep_zone(str(tmp_path), doc)
    (tmp_path / C.FILENAME).write_text("{}")
    C._keep_zone(str(tmp_path), doc)
    (tmp_path / C.FILENAME).write_text("[")
    C._keep_zone(str(tmp_path), doc)
    assert doc == {"offsetSec": 1.0}


# ── the command for the rig ────────────────────────────────────────────────────────────────────


def _argv(tmp_path, box, out="out"):
    dest, clock, caps, jrnl = box
    pairs = {"--cpap": f"{dest}/DATALOG", "--clock": clock, "--captures": caps, "--journal": jrnl}
    return [x for kv in pairs.items() for x in kv] + ["--out", str(tmp_path / out)]


def _tree(root):
    return {str(p.relative_to(root)): p.read_bytes() for p in sorted(root.rglob("*")) if p.is_file()}


def test_the_rig_command_writes_a_NEW_folder_and_leaves_the_archive_as_it_was(tmp_path, capsys):
    box = _offset_box(tmp_path, (H0 - HOUR, -300), (H0 + 4 * HOUR, -300))
    card = tmp_path / "cpap" / "DATALOG"
    (card / NIGHT / C.FILENAME).write_text("an old companion")
    (card / "20261128").mkdir()  # no EDF: no document
    (card / "20260101").mkdir()
    (card / "20260101" / "20260102_010000_BRP.edf").write_text("x")  # nobody saw it start
    (card / "notes").mkdir()
    before = _tree(tmp_path)
    assert C.main(_argv(tmp_path, box)) == 0
    out = tmp_path / "out"
    assert {k: v for k, v in _tree(tmp_path).items() if not k.startswith("out/")} == before
    doc = json.loads((out / NIGHT / C.FILENAME).read_text())
    assert (doc["hostZoneMin"], doc["hostZoneSource"]) == (-300, "offset-recorded")
    assert sorted(p.name for p in out.iterdir()) == ["20260101", NIGHT]
    assert sorted(p.name for p in (out / NIGHT).iterdir()) == sorted([*EDFS, C.FILENAME])
    assert os.readlink(out / NIGHT / EDFS[0]) == str(card / NIGHT / EDFS[0])
    assert json.loads(capsys.readouterr().out) == {
        "nights": 3,
        "control": [0, 0],
        "no document": 1,
        "refused no-witnessed-session-start": 1,
        "zone offset-recorded": 1,
    }


def test_the_rig_command_counts_a_refused_ZONE_under_its_reason(tmp_path, capsys):
    box = _offset_box(tmp_path, (H0 - HOUR, -300))
    assert C.main(_argv(tmp_path, box)) == 0
    assert json.loads(capsys.readouterr().out) == {"nights": 1, "control": [0, 0], "refused zone-one-end": 1}


def test_the_rig_command_prints_what_the_CONTROL_of_the_vote_found(tmp_path, capsys):
    """A vote that is off and a night with no evidence give the same refusal, so the report says which."""
    box = _offset_box(tmp_path)
    _controlled(tmp_path / "captures")
    assert C.main(_argv(tmp_path, box)) == 0
    assert json.loads(capsys.readouterr().out) == {"nights": 1, "control": [1, 0], "refused host-zone-unstated": 1}


def test_the_rig_command_holds_a_night_against_the_zone_it_wrote_for_the_night_before(tmp_path, monkeypatch):
    nights = ("20261126", "20261127")
    box = _box(tmp_path, nights=nights)
    seen = []

    def made(night, *a, **k):
        seen.append(k["prior_zone_min"])
        return {"deviceZoneMin": -240, "hostZoneMin": 0, "hostZoneSource": "stated"}

    monkeypatch.setattr(C, "night_companion", made)
    assert C.main(_argv(tmp_path, box)) == 0
    assert seen == [None, -240]


@pytest.mark.parametrize("where", ["cpap/DATALOG/new", "captures/new"])
def test_the_rig_command_refuses_a_folder_INSIDE_an_input(tmp_path, capsys, where):
    box = _box(tmp_path)
    assert C.main(_argv(tmp_path, box, where)) == 2
    assert "--out lies inside" in capsys.readouterr().err
    assert not (tmp_path / where).exists()


def test_the_rig_command_refuses_an_old_folder_and_each_absent_input(tmp_path, capsys):
    box = _box(tmp_path)
    (tmp_path / "out").symlink_to(tmp_path / "nowhere")
    assert C.main(_argv(tmp_path, box)) == 2
    assert capsys.readouterr().err == (
        f"cpap_clock_companion: refused, nothing written: --out {tmp_path / 'out'} exists\n"
    )
    gone = (str(tmp_path / "a"), str(tmp_path / "b"), str(tmp_path / "c"), str(tmp_path / "d"))
    assert C.main(_argv(tmp_path, gone, "new")) == 2
    err = capsys.readouterr().err
    want = ("a/DATALOG is not a folder", "c is not a folder", "b is not a file", "d is not a file")
    assert all(w in err for w in want)
    assert not (tmp_path / "new").exists()


def test_a_companion_of_generation_2_that_stated_no_zone_is_written_again_with_its_offset(tmp_path):
    """The nights before December hold such a companion. Only a higher generation reaches them."""
    dest, clock, caps, jrnl = _offset_box(tmp_path, (H0 - HOUR, -300), (H0 + 4 * HOUR, -300))
    old = {"generation": 2, "edfFiles": 2, "hostZoneMin": None, "hostZoneSource": "absent"}
    (tmp_path / "cpap" / "DATALOG" / NIGHT / C.FILENAME).write_text(json.dumps(old))
    assert C.write_companions(dest, clock, caps, jrnl) == 1
    assert (_doc_of(dest)["generation"], _doc_of(dest)["hostZoneMin"]) == (5, -300)


# ── the survivors of the mutation gate on the offset arms (#8669) ─────────────────────────────────────


def test_a_bad_byte_in_the_first_rows_does_not_hide_the_first_stamp(tmp_path):
    (tmp_path / "f").write_bytes(b"Phone timestamp;x\n2026-10-14T20:00:00.000;\xff\n")
    assert C.file_first_row_floating_s(str(tmp_path / "f")) == _fl("2026-10-14T20:00:00")


def test_the_reach_of_the_vote_INCLUDES_both_of_its_ends(tmp_path):
    _controlled(tmp_path)
    _file(tmp_path, T0, -240)
    _file(tmp_path, T1, -240)
    assert [t for t, _f in C.OffsetArms(str(tmp_path))._cast(T0, T1)] == [T0, T1]


def test_a_file_that_ends_AT_an_end_of_the_therapy_votes_for_that_end(tmp_path):
    _controlled(tmp_path)
    for at in (T0, T1 + C.WITNESS_AFTER_S):
        for _k in range(5):
            _file(tmp_path, at, -240)
    assert _answer(tmp_path, day="none") == (-240, None, "offset-voted")


def test_a_start_row_ends_the_reach_of_the_vote_BEFORE_the_therapy(tmp_path):
    """The files before the last start row can sit in another zone. The row is the nearer witness."""
    _controlled(tmp_path)
    _start(tmp_path, T0 - 60 * HOUR, -300)
    _five(tmp_path, T0 - 10 * HOUR, -300)
    _start(tmp_path, T0 - HOUR, -240)
    _five(tmp_path, T1 + 5 * HOUR, -240)
    assert _answer(tmp_path, day="none") == (-240, None, "offset-voted")


def test_a_start_row_ends_the_reach_of_the_vote_AFTER_the_therapy(tmp_path):
    _controlled(tmp_path)
    _five(tmp_path, T0 - 5 * HOUR, -240)
    _start(tmp_path, T1 + 3 * HOUR, -240)
    _five(tmp_path, T1 + 10 * HOUR, -300)
    _start(tmp_path, T1 + 60 * HOUR, -300)
    assert _answer(tmp_path, day="none") == (-240, None, "offset-voted")


@pytest.mark.parametrize("row_at,files_at", [(T0 - 2 * HOUR, T0 - HOUR), (T1 + 4 * HOUR, T1 + 3 * HOUR)])
def test_an_end_with_a_start_row_asks_no_vote_so_the_word_stays_recorded(tmp_path, row_at, files_at):
    _controlled(tmp_path)
    _start(tmp_path, row_at, -240)
    _five(tmp_path, files_at, -240)
    assert _answer(tmp_path, day="none") == (None, "zone-one-end", "offset-recorded")


def test_a_shift_AT_the_witness_after_the_therapy_is_a_clock_seam(tmp_path):
    _start(tmp_path, T0 - 5 * HOUR, -240)
    _start(tmp_path, T1 + 3 * HOUR, -240)
    _log(tmp_path, T1 + 3 * HOUR, -240, "-3600.0")
    assert _answer(tmp_path) == (None, "clock-seam", "offset-recorded")


def test_the_zone_of_a_night_never_asks_the_configured_zone(tmp_path, monkeypatch):
    asked = []
    monkeypatch.setattr(C.nightqc, "night_zone", lambda d, **kw: asked.append((d, kw)) or (None, "absent"))
    assert C.host_zone_of(str(tmp_path), NIGHT) == (None, "absent")
    assert asked == [(str(tmp_path / NIGHT_DIR), {"configured": False})]


def test_each_night_gets_the_zone_of_the_WRITTEN_nights_and_an_arm_for_its_own_date(tmp_path, monkeypatch):
    dest, clock, caps, jrnl = _offset_box(tmp_path)
    prior, arm = [], []
    monkeypatch.setattr(C, "_prior_zone", lambda folder, nights, n: prior.append((folder, nights, n)))
    monkeypatch.setattr(C, "night_companion", lambda *_a, **kw: arm.append(kw["offset_arm"].args))
    assert C.write_companions(dest, clock, caps, jrnl) == 0
    card = os.path.join(dest, "DATALOG")
    assert prior == [(card, [NIGHT], NIGHT)]
    assert arm == [(NIGHT_DIR,)]


def test_the_rig_command_counts_EACH_night_and_goes_on_after_one_with_no_document(tmp_path, monkeypatch, capsys):
    box = _offset_box(tmp_path)
    docs = {"20261101": None, "20261102": None, "20261103": "zone-one-end", "20261104": "zone-one-end"}
    monkeypatch.setattr(C, "_nights", lambda _d: [(n, []) for n in docs])
    made = [(n, w and {"hostZoneMin": None, "reason": None, "hostZoneReason": w}) for n, w in docs.items()]
    monkeypatch.setattr(C, "_documents", lambda *_a: iter(made))
    assert C.main(_argv(tmp_path, box)) == 0
    want = {"nights": 4, "control": [0, 0], "no document": 2, "refused zone-one-end": 2}
    assert json.loads(capsys.readouterr().out) == want


def test_the_rig_command_states_two_refusals_in_one_line(tmp_path, capsys):
    dest, clock, caps, jrnl = _offset_box(tmp_path)
    assert C.main(_argv(tmp_path, (dest, str(tmp_path / "x"), caps, str(tmp_path / "y")))) == 2
    assert capsys.readouterr().err == (
        f"cpap_clock_companion: refused, nothing written: {tmp_path / 'x'} is not a file; "
        f"{tmp_path / 'y'} is not a file\n"
    )


@pytest.mark.parametrize("flag", ["--cpap", "--clock", "--journal", "--captures", "--out"])
def test_the_rig_command_needs_every_argument(tmp_path, capsys, flag):
    argv = _argv(tmp_path, _offset_box(tmp_path))
    at = argv.index(flag)
    with pytest.raises(SystemExit) as stop:
        C.main(argv[:at] + argv[at + 2 :])
    assert stop.value.code == 2
    assert f"the following arguments are required: {flag}\n" in capsys.readouterr().err
    assert not (tmp_path / "out").exists()


def test_the_help_of_the_rig_command_says_what_it_does_and_what_each_argument_is(monkeypatch, capsys):
    monkeypatch.setenv("COLUMNS", "200")
    with pytest.raises(SystemExit) as stop:
        C.main(["--help"])
    assert stop.value.code == 0
    text = " ".join(capsys.readouterr().out.split())
    assert text.startswith("usage: cpap_clock_companion ")
    for part in (
        "Write the companion of each night of an ARCHIVE into a NEW folder.",
        "--cpap CPAP the DATALOG folder: one YYYYMMDD folder per night",
        "--clock CLOCK AS11CLOCK.csv",
        "--journal JOURNAL SESSIONDETECT.csv",
        "--captures CAPTURES the captures folder: one YYYY-MM-DD folder per date",
        "--out OUT a folder that does not exist yet",
    ):
        assert part in text


# ── a step of the clocks in the night ──────────────────────────────────────────────────────────


def _moved_at(dev_s, rows=None, by=60.0):
    """The rows of a normal night, where each row from `dev_s` on has another offset."""
    return [(h - by, d) if d >= dev_s else (h, d) for h, d in (rows or _anchors(DEV0 - 8 * 3600, DEV1 + 12 * 3600))]


@pytest.mark.parametrize("hours", [-5, 0, 3, 8, 9])
def test_a_step_in_the_window_refuses_the_offset_under_its_own_word(hours):
    """The median of both sides is the offset of no moment, and it read as a measured one."""
    doc = _doc_long(_moved_at(DEV0 + hours * 3600))
    assert (doc["offsetSec"], doc["spanS"], doc["reason"]) == (None, None, "clock-seam")
    assert doc["anchors"] > 80 and doc["anchorsLeftOut"] == 0 and doc["deviceZoneMin"] == -240


@pytest.mark.parametrize("hours, ahead", [(-7, AHEAD_S + 60.0), (10, AHEAD_S)])
def test_a_step_before_or_after_the_window_leaves_the_offset_of_the_night(hours, ahead):
    doc = _doc_long(_moved_at(DEV0 + hours * 3600))
    assert (doc["offsetSec"], doc["reason"]) == (ahead, None)


def test_a_step_between_the_rows_around_the_therapy_refuses_with_rows_on_one_side_only():
    """The box saw no clock row from before the window to the end of the therapy. The therapy can lie on
    either side of the step, so the offset of the rows after it proves nothing."""
    end = DEV1 + 8 * 3600
    old = _anchors(DEV0 - 9 * 3600, DEV0 - 7 * 3600)
    assert _doc_long(_moved_at(DEV0, old + _anchors(end - 1, end + 4 * 3600)))["reason"] == "clock-seam"
    # The first row comes with the start of the therapy, so all of the therapy lies after the step.
    doc = _doc_long(_moved_at(DEV0 - 1, old + _anchors(DEV0, end + 4 * 3600)))
    assert (doc["offsetSec"], doc["reason"]) == (AHEAD_S + 60.0, None)
    # The same at the other end: the last row before the step comes with the end of the therapy.
    late = _anchors(end + 7200, end + 4 * 3600)
    for last, reason in ((end, None), (end - 1, "clock-seam")):
        rows = [(d - AHEAD_S, d) for d in (last - 1200, last - 600, last)] + late
        assert _doc_long(_moved_at(end + 7200, rows))["reason"] == reason, last


def test_an_unread_span_puts_the_end_of_the_therapy_at_the_end_of_the_window():
    """The rows end 1 h after the therapy and the step comes after the window. With no span the end of the
    therapy is not known, so the rows do not show that it came before the step."""
    after = DEV1 + 12 * 3600
    rows = [(d - AHEAD_S, d) for d in (DEV0 - 600, DEV0, DEV1 + 2 * 3600)] + _anchors(after, after + 3600)
    assert _doc_long(_moved_at(after, rows), spans=SPANS)["offsetSec"] == AHEAD_S
    assert _doc_long(_moved_at(after, rows), spans=None)["reason"] == "clock-seam"


def test_a_device_clock_set_back_one_year_leaves_the_nights_from_before_it():
    """The row before the step has a later device time than the row after it. No night lies between them."""
    year = 365 * 86400.0
    rows = _around() + [(h + 86400.0, d + 86400.0 - year) for h, d in _around()]
    assert C.night_companion(NIGHT, EDFS, rows, [], onset_readings=ON)["offsetSec"] == AHEAD_S


def test_a_bad_row_is_left_out_and_counted_in_the_night_that_holds_it():
    rows = _around()
    i = next(k for k, (_h, d) in enumerate(rows) if d >= DEV0)
    outside = next(k for k, (_h, d) in enumerate(rows) if d >= DEV1 + C.PAD_S + 1200)
    bad = [(rows[k][0] + 1, rows[k][1] + 5000.0) for k in (i, i + 1, outside)]
    rows[i + 1 : i + 1] = bad[:1]
    rows[i + 3 : i + 3] = bad[1:2]
    rows[outside + 3 : outside + 3] = bad[2:]
    doc = C.night_companion(NIGHT, EDFS, rows, [], onset_readings=ON)
    good = C.night_companion(NIGHT, EDFS, _around(), [], onset_readings=ON)
    assert (doc["anchorsLeftOut"], good["anchorsLeftOut"]) == (2, 0)
    assert {**doc, "anchorsLeftOut": 0} == good


def test_a_last_row_that_jumped_does_not_close_the_window():
    """No row says yet if it is a bad one. The next harvest has the row after it."""
    hi = DEV1 + C.PAD_S
    before = _anchors(DEV0 - 3600, hi - 1)
    assert C.night_companion(NIGHT, EDFS, before + [(hi, hi + 9000.0)], [], onset_readings=ON) is None


def test_the_writer_takes_no_zone_from_a_bad_row_and_no_offset_across_a_step(tmp_path):
    """The bad row stands nearest to the start of the session, so its reading gave the zone of the night."""
    onset = DEV0 - AHEAD_S
    rows = [r for r in _around() if r[0] != onset]
    k = next(i for i, (h, _d) in enumerate(rows) if h > onset)
    rows.insert(k, (onset, onset + 9000.0))
    dest, clock, caps, jrnl = _box(tmp_path, anchors=rows)
    assert C.write_companions(dest, clock, caps, jrnl) == 1
    path = pathlib.Path(dest, "DATALOG", NIGHT, C.FILENAME)
    doc = json.loads(path.read_text())
    assert (doc["deviceZoneMin"], doc["offsetSec"], doc["anchorsLeftOut"]) == (-240, AHEAD_S, 1)
    path.unlink()
    pathlib.Path(clock).write_text(
        "\n".join([HDR] + [f"w;{h};iso;{d};{h - d}" for h, d in _moved_at(DEV0 + 7200, _around())]) + "\n"
    )
    assert C.write_companions(dest, clock, caps, jrnl) == 1
    assert json.loads(path.read_text())["reason"] == "clock-seam"


def test_the_rows_are_split_one_time_for_all_the_nights(tmp_path, monkeypatch):
    """The file holds each read since August, and a new generation writes each night again."""
    calls = []
    real = as11_clock.split_steps
    monkeypatch.setattr(as11_clock, "split_steps", lambda rows: (calls.append(len(rows)), real(rows))[1])
    dest, clock, caps, jrnl = _box(tmp_path, nights=(NIGHT, "20261126"))
    assert C.write_companions(dest, clock, caps, jrnl) == 2
    assert calls == [len(_around())]


def _night(anchors):
    return C.night_companion(NIGHT, EDFS, anchors, [], onset_readings=ON)


def test_a_step_between_the_first_two_rows_of_the_window_is_a_seam():
    """The window starts hours before the therapy, and its offset rests on each row in it."""
    lo = _night(_around())["windowDeviceEpochS"][0]
    rows = [(h if d <= lo else h - 45.0, d) for h, d in _around()]
    assert sum(d == lo for _, d in rows) == 1, "the first row of the window must be the last one before the step"
    assert _night(rows)["reason"] == "clock-seam"
    # A step before that row leaves the window whole.
    assert _night([(h if d < lo else h - 45.0, d) for h, d in _around()])["reason"] is None


def test_a_step_in_a_gap_that_ends_after_the_FIRST_therapy_file_starts_is_a_seam():
    """No row lies in the window before the step, so only the start of the therapy can place it."""
    lo = _night(_around())["windowDeviceEpochS"][0]
    before = _anchors(DEV0 - 8 * 3600, lo - 1.0)
    after = _anchors(DEV0 + 5.0, DEV1 + 8 * 3600, ahead=AHEAD_S + 45.0)
    assert _night(before + after)["reason"] == "clock-seam"


@pytest.mark.parametrize("end", [0, 1])
def test_a_bad_row_at_either_end_of_the_window_is_counted(end):
    at = _night(_around())["windowDeviceEpochS"][end]
    rows = [r for r in _around() if r[1] != at]
    good = (at - AHEAD_S, at)
    bad = (good[0] + 1.0, at + 5000.0)
    rows = sorted([*rows, good], key=lambda r: r[1])
    rows.insert(rows.index(good) + 1, bad)
    got = _night(rows)
    assert (got["reason"], got["anchorsLeftOut"]) == (None, 1)
