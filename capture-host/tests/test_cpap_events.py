# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""cpap_events — the AS11's own session-boundary witness (SubscribeEvent → EventNotification), recorded
beside the stream and compared with the trigger the box already has.

Shape: the parser and the recorder are pinned pure (no transport); then the pull loop is driven against
the same fake AS11 the stream tests use, pinning ORDER (SubscribeEvent before StartStream), NON-FATALITY
(a declined or timed-out subscription is recorded and the stream proceeds) and ROUTING (an
EventNotification is counted as its own frame kind and handed to the recorder, never yielded as a batch);
then the pump and the controller forward the recorder additively; then the daemon's factory is
config-gated and OFF by default. Every absent measurement is None — a delta over a missing edge is not
0 s of agreement (§∅)."""

import asyncio
import collections
import json
import logging
import os

import pytest

import as11_link as L
import as11_pull as P
import cpap_events as E
import cpap_stream as CS
from cpap_ingest import FrameKind, GapCounters, classify_frame

PAIR_KEY = b"K" * 32
NONCE = bytes.fromhex("00112233445566778899aabbccddeeff")
_START_ID = 16


def _run(coro):
    return asyncio.run(coro)


def _seal(p):
    return p


def _unseal(w):
    return w


def _enc(obj):
    return (L.VCID_ENC_RX, json.dumps(obj).encode())


def _plain(obj):
    return (L.VCID_PLAIN_RX, json.dumps(obj).encode())


class FakeAS11:
    def __init__(self, frames):
        self._frames = collections.deque(frames)
        self.written = []

    async def write(self, frame):
        self.written.append(frame)

    async def recv_frame(self):
        return self._frames.popleft()


def _ack(rpc_id=_START_ID, stream_id=1):
    return _enc(
        {
            "id": rpc_id,
            "result": {
                "dataIds": [{"dataId": "PatientFlow", "valid": True}, {"dataId": "MaskPressure", "valid": True}],
                "streamId": stream_id,
            },
        }
    )


def _sub_ack(rpc_id=_START_ID + 1):
    return _enc({"id": rpc_id, "result": {"dataIds": [{"dataId": "_ZLE", "valid": True}]}})


def _stream_data(flow=(0.1, 0.2), pressure=(5.0, 5.1), stream_id=1):
    return _enc(
        {
            "jsonrpc": "2.0",
            "method": "StreamData",
            "params": {
                "data": [{"PatientFlow": list(flow)}, {"MaskPressure": list(pressure)}],
                "intervalMs": 40,
                "startTime": "2026-08-23T01:30:28.730Z",
                "streamId": stream_id,
            },
        }
    )


def _event(data_id, events):
    return _enc({"jsonrpc": "2.0", "method": "EventNotification", "params": {"dataId": data_id, "events": events}})


def _zle(value, rt="2026-09-19T22:01:02.000Z"):
    return {"value": value, "reportTime": rt}


def _sent(dev, skip=0):
    """The JSON-RPC requests the core wrote, decoded from the framed identity-cipher wire bytes."""
    return [json.loads(L.fig_unframe(f)[1]) for f in dev.written[skip:]]


# ══════════════════════════════════════════════════════════════════════════════════════════════════
# THE BUILDER — as11_link.subscribe_event
# ══════════════════════════════════════════════════════════════════════════════════════════════════
def test_subscribe_event_is_a_versioned_rpc_with_the_ids_verbatim_and_a_distinct_default_id():
    msg = json.loads(L.subscribe_event(["UsageEvents-TherapyStatusEvents", "_ZLE"]))
    assert msg["method"] == "SubscribeEvent"
    assert msg["params"] == {"dataIds": ["UsageEvents-TherapyStatusEvents", "_ZLE"]}
    assert msg["id"] == 17 and msg["jsonrpc"] == "1.0", "the encrypted-channel RPC version, like StartStream"
    assert json.loads(L.subscribe_event(["_ZLE"], rpc_id=99))["id"] == 99
    # the id must not collide with StartStream's default, or the two acks are indistinguishable
    assert json.loads(L.start_stream(["PatientFlow"]))["id"] != json.loads(L.subscribe_event(["_ZLE"]))["id"]


@pytest.mark.parametrize("bad", [[], [""], ["_ZLE", 3], ["x"] * 31, "not-a-list-of-ids"])
def test_subscribe_event_refuses_an_unusable_id_list(bad):
    with pytest.raises(ValueError):
        L.subscribe_event(bad if bad != "not-a-list-of-ids" else [None])


# ══════════════════════════════════════════════════════════════════════════════════════════════════
# THE FRAME KIND — an EventNotification is neither a batch nor a defect
# ══════════════════════════════════════════════════════════════════════════════════════════════════
def test_an_event_notification_is_its_OWN_kind_and_is_counted_apart_from_malformed():
    msg = {"jsonrpc": "2.0", "method": "EventNotification", "params": {"dataId": "_ZLE", "events": []}}
    assert classify_frame(msg, 1) is FrameKind.EVENT
    assert classify_frame({"method": "HeartBeat"}, 1) is FrameKind.NOTIFICATION, "not ours, not a loss"
    c = GapCounters()
    c.note_frame(FrameKind.EVENT)
    c.note_frame(FrameKind.EVENT)
    c.note_frame(FrameKind.MALFORMED)
    assert (c.events, c.malformed, c.frames_ok) == (2, 1, 0)
    assert c.summary()["events"] == 2
    assert c.total_lost == 1, "an event is not a loss — it never enters total_lost"


# ══════════════════════════════════════════════════════════════════════════════════════════════════
# THE PARSER — pure, never raises, never fabricates
# ══════════════════════════════════════════════════════════════════════════════════════════════════
def test_parse_yields_one_row_per_event_with_BOTH_slots_and_both_stamps():
    rows = E.parse_event_notification(
        {
            "dataId": "UsageEvents-TherapyStatusEvents",
            "events": [
                {"event": "TherapyStart", "reportTime": "2026-09-19T22:00:00.000Z"},
                {"event": "MaskOn", "reportTime": "2026-09-19T22:00:01.000Z"},
            ],
        },
        1000.5,
    )
    assert rows == [
        {
            "host_epoch": 1000.5,
            "data_id": "UsageEvents-TherapyStatusEvents",
            "event": "TherapyStart",
            "value": None,
            "report_time": "2026-09-19T22:00:00.000Z",
        },
        {
            "host_epoch": 1000.5,
            "data_id": "UsageEvents-TherapyStatusEvents",
            "event": "MaskOn",
            "value": None,
            "report_time": "2026-09-19T22:00:01.000Z",
        },
    ]
    zle = E.parse_event_notification({"dataId": "_ZLE", "events": [_zle(1)]}, 7.0)
    assert zle == [
        {"host_epoch": 7.0, "data_id": "_ZLE", "event": None, "value": 1, "report_time": "2026-09-19T22:01:02.000Z"}
    ]


@pytest.mark.parametrize(
    "params",
    [
        None,
        "x",
        [],
        {},
        {"dataId": "_ZLE"},
        {"events": []},
        {"dataId": 3, "events": []},
        {"dataId": "_ZLE", "events": "nope"},
        {"dataId": "_ZLE", "events": [1, "a", None]},
    ],
)
def test_parse_of_anything_not_of_the_wire_shape_yields_NO_rows_and_never_raises(params):
    assert E.parse_event_notification(params, 1.0) == []


def test_parse_keeps_a_bool_or_string_value_OUT_of_the_numeric_slot():
    """`True` is an int in Python; a device that ever sent one must not read as `_ZLE=1`."""
    rows = E.parse_event_notification(
        {"dataId": "_ZLE", "events": [{"value": True}, {"value": "1"}, {"value": 0, "reportTime": 5}]}, 1.0
    )
    assert [r["value"] for r in rows] == [None, None, 0]
    assert rows[2]["report_time"] is None, "a non-string reportTime is absent, not coerced"


def test_a_BAD_element_costs_ITSELF_and_every_later_event_in_the_same_notification_still_parses():
    """`continue` at `cpap_events.py:94`, never `break`. Every element of the refusal fixture above
    is bad, so `break` reads the same there: a device that sent one junk element first would lose
    the whole notification, and the suite would stay green (Tern E3, board #10966)."""
    rows = E.parse_event_notification({"dataId": "_ZLE", "events": [1, _zle(0, "a"), None, _zle(1, "b"), "x"]}, 2.0)
    assert [r["report_time"] for r in rows] == ["a", "b"], "the junk elements cost themselves only"
    assert [r["value"] for r in rows] == [0, 1]
    r = E.EventRecorder()
    r.mark_trigger("start", host_epoch=1.0)
    r.note({"dataId": "_ZLE", "events": ["junk", _zle(0, "a"), _zle(1, "b")]}, host_epoch=2.0)
    assert r.snapshot()["witness_start_delta_s"] == 1.0, "the edge behind the junk still moved"


# ══════════════════════════════════════════════════════════════════════════════════════════════════
# THE RECORDER — edges, levels, deltas, the sidecar
# ══════════════════════════════════════════════════════════════════════════════════════════════════
def test_the_first_zle_value_is_a_LEVEL_not_an_edge():
    """A session subscribed while `_ZLE` is already 1 has no rising edge to report; fabricating one at
    subscribe time would be a stamp nobody took."""
    r = E.EventRecorder()
    r.note({"dataId": "_ZLE", "events": [_zle(1)]}, host_epoch=100.0)
    assert r.zle_value == 1 and r.zle_edges == 0 and r.zle_rising_host is None
    r.note({"dataId": "_ZLE", "events": [_zle(1)]}, host_epoch=101.0)  # same level, still no edge
    assert r.zle_edges == 0


def test_rising_is_the_FIRST_edge_and_falling_the_LAST_and_deltas_are_signed_seconds():
    r = E.EventRecorder()
    r.mark_trigger("start", host_epoch=100.0)
    r.note({"dataId": "_ZLE", "events": [_zle(0, "a")]}, host_epoch=100.5)  # level
    r.note({"dataId": "_ZLE", "events": [_zle(1, "b")]}, host_epoch=103.25)  # ↑ first rising
    r.note({"dataId": "_ZLE", "events": [_zle(0, "c")]}, host_epoch=110.0)  # ↓ a mask-fit blip
    r.note({"dataId": "_ZLE", "events": [_zle(1, "d")]}, host_epoch=111.0)  # ↑ second rising — NOT recorded
    r.note({"dataId": "_ZLE", "events": [_zle(0, "e")]}, host_epoch=500.0)  # ↓ last falling
    r.mark_trigger("stop", host_epoch=620.0)
    s = r.snapshot()
    assert (s["zle_edges"], s["zle_rising_host"], s["zle_rising_report"]) == (4, 103.25, "b")
    assert (s["zle_falling_host"], s["zle_falling_report"]) == (500.0, "e")
    assert s["witness_start_delta_s"] == 3.25, "device rose 3.25 s AFTER the trigger"
    assert s["witness_stop_delta_s"] == -120.0, "device fell 120 s BEFORE the trigger stopped"
    assert s["events_notifications"] == 5 and s["events_rows"] == 5


def test_a_delta_over_a_missing_edge_is_None_never_zero():
    r = E.EventRecorder()
    r.mark_trigger("start", host_epoch=1.0)
    r.mark_trigger("stop", host_epoch=2.0)
    s = r.snapshot()
    assert s["witness_start_delta_s"] is None and s["witness_stop_delta_s"] is None
    assert s["zle_rising_host"] is None and s["zle_falling_host"] is None
    assert s["events_subscribe"] == "not-requested", "the pump never reported; say so"
    r2 = E.EventRecorder()
    r2.note({"dataId": "_ZLE", "events": [_zle(0), _zle(1)]}, host_epoch=5.0)
    assert r2.snapshot()["witness_start_delta_s"] is None, "no trigger mark ⇒ no delta"


def test_the_snapshot_carries_EXACTLY_the_keys_a_reader_JOINS_ON():
    """The gap-accounting line and the acquisition envelope read this record by KEY. A renamed key
    is an absent measurement to every consumer, and it raises nothing (Tern E1 and E2)."""
    r = E.EventRecorder()
    r.mark_trigger("start", host_epoch=100.0)
    r.mark_trigger("stop", host_epoch=200.0)
    s = r.snapshot()
    assert set(s) == {
        "events_subscribe",
        "events_notifications",
        "events_rows",
        "events_record_error",
        "events_record_errors",
        "zle_edges",
        "zle_rising_edges",
        "zle_first_value",
        "zle_value",
        "zle_start_lag_s",
        "zle_rising_host",
        "zle_falling_host",
        "zle_rising_report",
        "zle_falling_report",
        "trigger_start_host",
        "trigger_stop_host",
        "witness_start_host",
        "witness_start_source",
        "witness_stop_host",
        "witness_stop_source",
        "witness_start_delta_s",
        "witness_stop_delta_s",
    }
    assert (s["trigger_start_host"], s["trigger_stop_host"]) == (100.0, 200.0), "both marks, named"


def test_a_DELTA_is_rounded_to_the_MILLISECOND_and_not_to_the_float_it_came_from():
    """`round(b - a, 3)`. A delta is read against a stream whose stamps are milliseconds, so the
    third decimal is the last one that measures anything. Two decimals throw a measured millisecond
    away, and four publish a float artifact as a measurement (Tern E4)."""
    r = E.EventRecorder()
    r.mark_trigger("start", host_epoch=0.0)
    r.note({"dataId": "_ZLE", "events": [_zle(0), _zle(1)]}, host_epoch=0.12345)
    assert r.snapshot()["witness_start_delta_s"] == 0.123, "0.12 drops a ms, 0.1235 invents one"


def _status(name, rt="2026-09-19T22:00:00.000Z"):
    return {"dataId": "UsageEvents-TherapyStatusEvents", "events": [{"event": name, "reportTime": rt}]}


def test_a_mask_PAUSE_is_neither_the_start_nor_the_stop_of_the_session():
    """The session opened and ended at level 1, with one mask pause between. The rising edge of the pause
    read as the start (3700 s late) and its falling edge as the stop (7 h early), both from `_ZLE`, while
    the therapy rows stood 1 s from each trigger."""
    r = E.EventRecorder()
    r.mark_trigger("start", host_epoch=1000.0)
    r.note({"dataId": "_ZLE", "events": [_zle(1)]}, host_epoch=1000.5)
    r.note(_status("TherapyStart"), host_epoch=1001.0)
    r.note({"dataId": "_ZLE", "events": [_zle(0)]}, host_epoch=4600.0)
    r.note({"dataId": "_ZLE", "events": [_zle(1)]}, host_epoch=4700.0)
    r.note(_status("TherapyStop"), host_epoch=29799.0)
    r.mark_trigger("stop", host_epoch=29800.0)
    s = r.snapshot()
    assert (s["witness_start_delta_s"], s["witness_stop_delta_s"]) == (1.0, -1.0)
    assert s["witness_start_source"].endswith(":TherapyStart") and s["witness_stop_source"].endswith(":TherapyStop")
    assert (s["zle_first_value"], s["zle_value"], s["zle_rising_edges"], s["zle_edges"]) == (1, 1, 1, 2)
    assert (s["zle_rising_host"], s["zle_falling_host"]) == (4700.0, 4600.0), "the raw edges stay in the record"


def test_a_pause_inside_a_session_with_clean_edges_leaves_the_edges_as_the_witness():
    """The control. The levels agree with the edges, so the first rise and the last fall are the ends."""
    r = E.EventRecorder()
    r.mark_trigger("start", host_epoch=1000.0)
    for level, at in ((0, 1000.5), (1, 1002.0), (0, 4600.0), (1, 4700.0), (0, 29798.0)):
        r.note({"dataId": "_ZLE", "events": [_zle(level)]}, host_epoch=at)
    r.mark_trigger("stop", host_epoch=29800.0)
    s = r.snapshot()
    assert (s["witness_start_delta_s"], s["witness_stop_delta_s"]) == (2.0, -2.0)
    assert s["witness_start_source"] == s["witness_stop_source"] == "_ZLE"
    assert (s["zle_first_value"], s["zle_rising_edges"]) == (0, 2)


@pytest.mark.parametrize(
    "rise_at, source, delta",
    [
        (1002.0, "_ZLE", 2.0),
        (1061.0, "_ZLE", 61.0),  # 60 s after the row: the limit itself still reads as the start
        (1061.5, "UsageEvents-TherapyStatusEvents:TherapyStart", 1.0),
        (1300.0, "UsageEvents-TherapyStatusEvents:TherapyStart", 1.0),
    ],
)
def test_a_recorder_that_opens_in_a_mask_pause_takes_the_start_from_the_therapy_row(rise_at, source, delta):
    """Level 0 first, the therapy row, then one rise minutes later. The rise ends the pause. One rise and
    a first level of 0 is also the normal night, so only the distance to the row separates the two."""
    r = E.EventRecorder()
    r.mark_trigger("start", host_epoch=1000.0)
    r.note({"dataId": "_ZLE", "events": [_zle(0)]}, host_epoch=1000.5)
    r.note(_status("TherapyStart"), host_epoch=1001.0)
    r.note({"dataId": "_ZLE", "events": [_zle(1)]}, host_epoch=rise_at)
    s = r.snapshot()
    assert (s["witness_start_source"], s["witness_start_delta_s"]) == (source, delta)
    assert s["zle_start_lag_s"] == rise_at - 1001.0, "the conflict has a number, and the edge keeps its own field"
    assert s["zle_rising_host"] == rise_at


def test_an_edge_before_the_therapy_row_stays_the_start():
    r = E.EventRecorder()
    r.mark_trigger("start", host_epoch=1000.0)
    r.note({"dataId": "_ZLE", "events": [_zle(0)]}, host_epoch=1000.5)
    r.note({"dataId": "_ZLE", "events": [_zle(1)]}, host_epoch=1002.0)
    r.note(_status("TherapyStart"), host_epoch=1200.0)
    s = r.snapshot()
    assert (s["witness_start_source"], s["witness_start_delta_s"], s["zle_start_lag_s"]) == ("_ZLE", 2.0, -198.0)


def test_a_pause_with_no_therapy_row_leaves_both_ends_ABSENT():
    r = E.EventRecorder()
    r.mark_trigger("start", host_epoch=1000.0)
    for level, at in ((1, 1000.5), (0, 4600.0), (1, 4700.0)):
        r.note({"dataId": "_ZLE", "events": [_zle(level)]}, host_epoch=at)
    r.mark_trigger("stop", host_epoch=29800.0)
    s = r.snapshot()
    assert (s["witness_start_delta_s"], s["witness_stop_delta_s"]) == (None, None)
    assert (s["witness_start_source"], s["witness_stop_source"]) == (None, None)


def test_a_single_ZLE_report_falls_back_to_the_therapy_status_witness_and_NAMES_it():
    """The measured 2026-10-19 night: one `_ZLE` report over 6 h 18 m, so `_note_zle` saw a level and
    no edge, while a TherapyStop row and a MaskOff row sat in the sidecar. Both deltas read None."""
    r = E.EventRecorder()
    r.mark_trigger("start", host_epoch=1000.0)
    r.note(_status("TherapyStart"), host_epoch=1002.0)
    r.note(_status("MaskOn"), host_epoch=1003.0)
    r.note({"dataId": "_ZLE", "events": [_zle(1)]}, host_epoch=1004.0)  # the only report: a LEVEL
    r.note(_status("TherapyStop"), host_epoch=3400.0)
    r.note(_status("MaskOff"), host_epoch=3401.0)
    r.mark_trigger("stop", host_epoch=3518.0)
    s = r.snapshot()
    assert s["zle_edges"] == 0 and s["zle_rising_host"] is None and s["zle_falling_host"] is None
    assert s["witness_start_source"] == "UsageEvents-TherapyStatusEvents:TherapyStart"
    assert s["witness_stop_source"] == "UsageEvents-TherapyStatusEvents:TherapyStop"
    assert (s["witness_start_host"], s["witness_stop_host"]) == (1002.0, 3400.0)
    assert s["witness_start_delta_s"] == 2.0, "therapy started 2 s AFTER the trigger"
    assert s["witness_stop_delta_s"] == -118.0, "therapy stopped 118 s BEFORE the trigger"


def test_the_fallback_is_per_EDGE_and_not_gated_on_the_edge_COUNT():
    """A night with one rising edge carries `zle_edges` 1 and still has no falling edge. Gating the
    fallback on the counter would leave that night's stop boundary exactly as uncomputed."""
    r = E.EventRecorder()
    r.mark_trigger("start", host_epoch=10.0)
    r.note({"dataId": "_ZLE", "events": [_zle(0), _zle(1)]}, host_epoch=12.0)  # level, then ↑
    r.note(_status("TherapyStop"), host_epoch=99.0)
    r.mark_trigger("stop", host_epoch=100.0)
    s = r.snapshot()
    assert s["zle_edges"] == 1, "the counter is not 0, and the stop edge is still absent"
    assert s["witness_start_source"] == "_ZLE" and s["witness_start_delta_s"] == 2.0
    assert s["witness_stop_source"] == "UsageEvents-TherapyStatusEvents:TherapyStop"
    assert s["witness_stop_delta_s"] == -1.0


def test_the_ZLE_edge_WINS_when_both_witnesses_reported():
    r = E.EventRecorder()
    r.note(_status("TherapyStart"), host_epoch=1.0)
    r.note(_status("TherapyStop"), host_epoch=2.0)
    r.note({"dataId": "_ZLE", "events": [_zle(0), _zle(1), _zle(0)]}, host_epoch=5.0)
    s = r.snapshot()
    assert (s["witness_start_source"], s["witness_stop_source"]) == ("_ZLE", "_ZLE")
    assert (s["witness_start_host"], s["witness_stop_host"]) == (5.0, 5.0)


def test_Mask_is_the_SECOND_choice_and_only_where_Therapy_never_reported():
    """`Therapy*` is what this data id exists to report; the mask seal is a different quantity. So a
    night that carries only `MaskOn`/`MaskOff` still gets a witness, and the source says which."""
    r = E.EventRecorder()
    r.note(_status("MaskOn"), host_epoch=7.0)
    r.note(_status("MaskOff"), host_epoch=8.0)
    s = r.snapshot()
    assert s["witness_start_source"] == "UsageEvents-TherapyStatusEvents:MaskOn"
    assert s["witness_stop_source"] == "UsageEvents-TherapyStatusEvents:MaskOff"
    assert (s["witness_start_host"], s["witness_stop_host"]) == (7.0, 8.0)


def test_a_witness_absent_on_BOTH_sources_is_null_with_NO_borrowed_source():
    r = E.EventRecorder()
    r.mark_trigger("start", host_epoch=1.0)
    r.mark_trigger("stop", host_epoch=2.0)
    r.note(_status("AutoOnDetected"), host_epoch=1.5)  # a name the fallback does not read
    s = r.snapshot()
    assert (s["witness_start_source"], s["witness_stop_source"]) == (None, None)
    assert (s["witness_start_host"], s["witness_stop_host"]) == (None, None)
    assert s["witness_start_delta_s"] is None and s["witness_stop_delta_s"] is None
    assert r.status_first == {"AutoOnDetected": 1.5}, "an unread name is still recorded, not dropped"


def test_the_start_witness_is_the_FIRST_status_row_and_the_stop_witness_the_LAST():
    r = E.EventRecorder()
    for host, name in ((10.0, "TherapyStart"), (20.0, "TherapyStop"), (30.0, "TherapyStart"), (40.0, "TherapyStop")):
        r.note(_status(name), host_epoch=host)
    s = r.snapshot()
    assert (s["witness_start_host"], s["witness_stop_host"]) == (10.0, 40.0)


def test_a_status_row_with_no_event_NAME_is_not_a_witness_and_an_unrelated_id_is_ignored():
    r = E.EventRecorder()
    r.note({"dataId": "UsageEvents-TherapyStatusEvents", "events": [{"event": 7, "reportTime": "x"}]}, host_epoch=1.0)
    r.note({"dataId": "SomeOtherStream", "events": [{"event": "TherapyStop", "reportTime": "x"}]}, host_epoch=2.0)
    assert r.status_first == {} and r.status_last == {}
    assert r.snapshot()["witness_stop_source"] is None, "a stop name on another data id is not a witness"
    assert len(r.rows) == 2, "both rows are still recorded verbatim; only the witness declines them"


def test_a_fresh_recorder_reports_ABSENCE_as_null_and_never_as_an_empty_string():
    """§∅ on the recorder's own initial state: an unmeasured device stamp is None. An empty string is
    a value a consumer cannot tell from a stamp the device sent, which is the defect, not the default."""
    r = E.EventRecorder()
    s = r.snapshot()
    assert s["zle_rising_report"] is None and s["zle_falling_report"] is None
    assert r.zle_value is None, "no `_ZLE` report has arrived, so there is no level either"


def test_a_ZLE_row_with_NO_numeric_value_is_recorded_VERBATIM_and_moves_no_edge():
    """The value slot holds a number or nothing (`parse_event_notification` refuses a bool or a string),
    so the recorder must read the SLOT and not the data id alone. The row is still written: the sidecar
    is verbatim, and only the witness declines it."""
    r = E.EventRecorder()
    r.note({"dataId": "_ZLE", "events": [{"value": "nope", "reportTime": "x"}]}, host_epoch=3.0)
    assert len(r.rows) == 1 and r.rows[0]["value"] is None
    assert r.rows[0]["host_epoch"] == 3.0, "the host stamp the caller gave, not the one `note` invented"
    assert r.zle_value is None and r.zle_edges == 0


def test_the_sidecar_LINE_IS_COMPACT_and_holds_ONE_notification(tmp_path):
    """The separators are the published format, not an accident. A night is one line per notification
    and the file is read back by `tail`, so a re-spaced dump rewrites every line of every sidecar."""
    path = tmp_path / "cpap-events-compact.jsonl"
    r = E.EventRecorder(str(path))
    r.note({"dataId": "_ZLE", "events": [_zle(1, "x")]}, host_epoch=9.0)
    r.close()
    assert path.read_text(encoding="utf-8") == (
        '{"host_epoch":9.0,"params":{"dataId":"_ZLE","events":[{"value":1,"reportTime":"x"}]}}\n'
    )


def test_the_SIDECAR_DECLARES_ITS_ENCODING(tmp_path):
    """The sidecar `open()` asserted on the CALL. `-X warn_default_encoding` with
    `-W error::EncodingWarning` makes an unset — or explicitly None — `encoding` raise, so a night
    recorded on the box reads the same here whatever the machine's locale.

    The in-process recorder first is NOT redundant: mutmut picks a mutant's tests from COVERAGE and a
    subprocess is invisible to the tracer, so without it this mutant reads unkillable."""
    import subprocess
    import sys

    path = tmp_path / "cpap-events-enc.jsonl"
    r = E.EventRecorder(str(path))
    r.note({"dataId": "_ZLE", "events": [_zle(1, "x")]}, host_epoch=1.0)
    r.close()
    src = (
        "import cpap_events as E\n"
        f"r = E.EventRecorder({str(path)!r})\n"
        "r.note({'dataId': '_ZLE', 'events': [{'value': 1, 'reportTime': 'x'}]}, host_epoch=1.0)\n"
        "r.close()\n"
    )
    out = subprocess.run(
        [sys.executable, "-X", "warn_default_encoding", "-W", "error::EncodingWarning", "-c", src],
        capture_output=True,
        text=True,
        cwd=os.path.dirname(os.path.abspath(E.__file__)),
    )
    assert out.returncode == 0, out.stderr
    assert "EncodingWarning" not in out.stderr, out.stderr


def test_mark_trigger_rejects_an_unknown_mark_and_stamps_the_host_clock_when_none_given():
    r = E.EventRecorder()
    with pytest.raises(ValueError, match=r"unknown trigger mark: 'pause'"):
        r.mark_trigger("pause")  # the message NAMES the mark; an operator reads it in the log
    r.mark_trigger("start")
    assert isinstance(r.trigger_start_host, float) and r.trigger_start_host > 1.7e9


def test_the_sidecar_is_VERBATIM_JSONL_with_the_host_stamp_and_survives_a_malformed_notification(tmp_path):
    path = str(tmp_path / "ev" / "cpap-events-x.jsonl")
    r = E.EventRecorder(path)
    r.note({"dataId": "_ZLE", "events": [_zle(1)]}, host_epoch=10.0)
    r.note("garbage-the-device-sent", host_epoch=11.0)  # recorded too — evidence
    r.note_subscribed("ok")
    r.close()
    lines = [json.loads(ln) for ln in open(path, encoding="utf-8")]
    assert lines == [
        {"host_epoch": 10.0, "params": {"dataId": "_ZLE", "events": [_zle(1)]}},
        {"host_epoch": 11.0, "params": "garbage-the-device-sent"},
    ]
    assert r.notifications == 2 and len(r.rows) == 1
    assert r.snapshot()["events_subscribe"] == "ok"
    r.close()  # idempotent


def test_a_sidecar_write_failure_is_RECORDED_and_does_not_end_the_night(tmp_path):
    path = str(tmp_path / "cpap-events-y.jsonl")
    r = E.EventRecorder(path)
    r._fh.close()  # the disk went away under us
    rows = r.note({"dataId": "_ZLE", "events": [_zle(1)]}, host_epoch=1.0)
    assert rows and r.zle_value == 1, "the in-memory witness is intact"
    assert r.record_error == "ValueError" and r.record_errors == 1
    r.close()


def test_a_recorder_with_no_path_records_in_memory_only():
    r = E.EventRecorder(None, data_ids=["_ZLE"])
    assert r._fh is None and r.data_ids == ("_ZLE",)
    r.note({"dataId": "_ZLE", "events": [_zle(0)]}, host_epoch=1.0)
    assert r.rows and r.snapshot()["events_rows"] == 1
    r.close()


def test_a_BARE_filename_writes_in_the_WORKING_directory_and_asks_for_no_empty_one(tmp_path, monkeypatch):
    """`os.path.dirname("x.jsonl")` is `""`, and `os.makedirs("")` raises FileNotFoundError. The
    daemon passes an absolute path today, so the `or "."` is unexercised and free (Tern E6)."""
    monkeypatch.chdir(tmp_path)
    r = E.EventRecorder("cpap-events-bare.jsonl")
    r.note({"dataId": "_ZLE", "events": [_zle(1)]}, host_epoch=10.0)
    r.close()
    written = (tmp_path / "cpap-events-bare.jsonl").read_text(encoding="utf-8")
    assert json.loads(written) == {"host_epoch": 10.0, "params": {"dataId": "_ZLE", "events": [_zle(1)]}}


# ══════════════════════════════════════════════════════════════════════════════════════════════════
# THE PULL LOOP — order, non-fatality, routing
# ══════════════════════════════════════════════════════════════════════════════════════════════════
def _collect(agen):
    async def go():
        out = []
        async for b in agen:
            out.append(b)
        return out

    return _run(go())


def test_SubscribeEvent_goes_out_BEFORE_StartStream_and_its_ack_is_consumed_first():
    rec = E.EventRecorder()
    dev = FakeAS11([_sub_ack(), _ack(), _stream_data()])
    batches = _collect(
        P.stream(
            dev.write,
            dev.recv_frame,
            _seal,
            _unseal,
            ["PatientFlow", "MaskPressure"],
            start_id=_START_ID,
            max_batches=1,
            subscribe=["_ZLE"],
            on_event=rec.note,
            on_subscribed=rec.note_subscribed,
        )
    )
    assert len(batches) == 1
    sent = _sent(dev)
    assert [m["method"] for m in sent] == ["SubscribeEvent", "StartStream"]
    assert sent[0]["id"] == _START_ID + 1, "the subscribe id sits beside start_id"
    assert sent[0]["params"] == {"dataIds": ["_ZLE"]}
    assert rec.subscribe_status == "ok"


def test_a_subscribe_ERROR_from_the_device_is_recorded_and_the_stream_still_runs():
    rec = E.EventRecorder()
    dev = FakeAS11(
        [_enc({"id": _START_ID + 1, "error": {"code": -32601, "message": "no such method"}}), _ack(), _stream_data()]
    )
    batches = _collect(
        P.stream(
            dev.write,
            dev.recv_frame,
            _seal,
            _unseal,
            ["PatientFlow", "MaskPressure"],
            start_id=_START_ID,
            max_batches=1,
            subscribe=["_ZLE"],
            on_event=rec.note,
            on_subscribed=rec.note_subscribed,
        )
    )
    assert len(batches) == 1, "the night is not lost to a declined witness"
    assert rec.subscribe_status.startswith("failed:"), rec.subscribe_status
    assert "As11Error" in rec.subscribe_status


def test_a_subscribe_TIMEOUT_is_recorded_as_such_and_the_stream_still_runs():
    """A device that never answers SubscribeEvent: the wait is bounded, the outcome named, the stream
    proceeds. (Simulated with a transport that hangs on the FIRST read only.)"""
    rec = E.EventRecorder()
    inner = FakeAS11([_ack(), _stream_data()])
    hung = {"once": True}

    async def recv_frame():
        if hung["once"]:
            hung["once"] = False
            # 0.5 s: TEN TIMES the 0.05 s budget below, so the wait is unambiguously bounded by the
            # budget — and 0.5 s rather than 10 s because the HANG IS WHAT THE MUTATION GATE MEASURES.
            # `subscribe_timeout_s` → `None` makes this wait unbounded, so the mutant's cost is this
            # sleep. mutmut bounds each mutant at `(sum of the covering tests' BASELINE durations + 1)
            # x 3`; this test's baseline is 0.051 s (the budget fires and abandons the sleep), so the
            # bound for `as11_pull.x_stream` was 3.21 s and a 10 s sleep blew it. The mutant then read
            # UNDECIDED — unmeasured, not killed — and `mutate_diff` refused. At 0.5 s the same mutant
            # fails the assertion below in half a second (measured 2026-10-19).
            await asyncio.sleep(0.5)
        return await inner.recv_frame()

    batches = _collect(
        P.stream(
            inner.write,
            recv_frame,
            _seal,
            _unseal,
            ["PatientFlow", "MaskPressure"],
            start_id=_START_ID,
            max_batches=1,
            subscribe_timeout_s=0.05,
            subscribe=["_ZLE"],
            on_event=rec.note,
            on_subscribed=rec.note_subscribed,
        )
    )
    assert len(batches) == 1
    assert rec.subscribe_status == "failed:TimeoutError"


def test_the_SUBSCRIBE_FRAME_CARRIES_THE_ID_THE_PUMP_THEN_AWAITS():
    """The subscribe id is DERIVED from `start_id`, and the test above cannot see that.

    `as11_link.subscribe_event`'s own default id is 17, which is exactly `start_id + 1` for the default
    `start_id` of 16. So every test that opens the stream at 16 reads the same bytes whether the pump
    passes its id or omits it. Measured 2026-10-19: `as11_pull.x_stream__mutmut_16` drops `rpc_id=sub_id`
    from the call and the whole suite stayed green. Opened at 42, the frame on the wire must say 43.
    """
    rec = E.EventRecorder()
    dev = FakeAS11([_sub_ack(rpc_id=43), _ack(rpc_id=42), _stream_data()])
    batches = _collect(
        P.stream(
            dev.write,
            dev.recv_frame,
            _seal,
            _unseal,
            ["PatientFlow", "MaskPressure"],
            start_id=42,
            max_batches=1,
            subscribe=["_ZLE"],
            on_event=rec.note,
            on_subscribed=rec.note_subscribed,
        )
    )
    assert len(batches) == 1 and rec.subscribe_status == "ok"
    sent = _sent(dev)
    assert sent[0]["method"] == "SubscribeEvent"
    assert sent[0]["id"] == 43, "the id on the wire is the one the pump awaits, not the builder's default"


def test_the_SUBSCRIBE_BUDGET_DEFAULTS_TO_TEN_SECONDS(monkeypatch):
    """The default budget is a number no test can afford to SPEND: a test that let it run would wait
    ten seconds, and a test that shortens it reads back its own value. So the budget is observed where
    it is HANDED OVER, by watching the call the pump makes.

    Not read off the signature. Measured 2026-10-19: `inspect.signature(P.stream)` under the mutation
    gate describes mutmut's dispatcher, not the mutant, so a signature assertion cannot see
    `as11_pull.x_stream__mutmut_3` move the default to 11.0 — it survived a test that fails on the
    same mutant applied by hand."""
    seen = []
    real = asyncio.wait_for

    async def spy(aw, timeout=None):
        seen.append(timeout)
        return await real(aw, timeout=timeout)

    monkeypatch.setattr(asyncio, "wait_for", spy)
    rec = E.EventRecorder()
    dev = FakeAS11([_sub_ack(), _ack(), _stream_data()])
    batches = _collect(
        P.stream(
            dev.write,
            dev.recv_frame,
            _seal,
            _unseal,
            ["PatientFlow", "MaskPressure"],
            start_id=_START_ID,
            max_batches=1,
            subscribe=["_ZLE"],
            on_event=rec.note,
            on_subscribed=rec.note_subscribed,
        )
    )
    assert len(batches) == 1 and rec.subscribe_status == "ok"
    assert seen == [10.0], "the subscribe wait is handed the default budget, ten seconds"


def test_a_MALFORMED_frame_is_NEVER_handed_to_the_recorder():
    """Routing is a CONJUNCTION: an EVENT frame, AND a recorder to hand it to.

    A mutant reading the second half as an alternative hands every non-OK frame to the recorder once a
    recorder exists. A malformed StreamData then enters the sidecar as a notification with no rows, and
    the JSONL carries an arrival the device never reported. Measured 2026-10-19:
    `as11_pull.x_stream__mutmut_109` turns the `and` into an `or` and no test saw it."""
    rec = E.EventRecorder()
    c = GapCounters()
    bad = _enc({"jsonrpc": "2.0", "method": "StreamData", "params": {"data": "not-a-list", "streamId": 1}})
    dev = FakeAS11([_ack(), bad, _stream_data()])
    batches = _collect(
        P.stream(
            dev.write,
            dev.recv_frame,
            _seal,
            _unseal,
            ["PatientFlow", "MaskPressure"],
            start_id=_START_ID,
            max_batches=1,
            counters=c,
            on_event=rec.note,
        )
    )
    assert len(batches) == 1
    assert (c.malformed, c.events) == (1, 0), "a malformed frame is malformed, not an event"
    assert rec.notifications == 0 and rec.rows == []


def test_an_EventNotification_is_ROUTED_to_the_recorder_counted_as_an_event_and_never_yielded():
    rec = E.EventRecorder()
    c = GapCounters()
    dev = FakeAS11(
        [
            _sub_ack(),
            _ack(),
            _event("_ZLE", [_zle(0)]),
            _event("UsageEvents-TherapyStatusEvents", [{"event": "TherapyStart", "reportTime": "t"}]),
            _stream_data(),
            _event("_ZLE", [_zle(1, "rise")]),
            _stream_data(),
        ]
    )
    batches = _collect(
        P.stream(
            dev.write,
            dev.recv_frame,
            _seal,
            _unseal,
            ["PatientFlow", "MaskPressure"],
            start_id=_START_ID,
            max_batches=2,
            counters=c,
            subscribe=["UsageEvents-TherapyStatusEvents", "_ZLE"],
            on_event=rec.note,
            on_subscribed=rec.note_subscribed,
        )
    )
    assert len(batches) == 2, "events never become batches"
    assert (c.events, c.malformed, c.frames_ok) == (3, 0, 2)
    assert rec.notifications == 3 and [r["event"] for r in rec.rows] == [None, "TherapyStart", None]
    assert rec.zle_edges == 1 and rec.zle_rising_report == "rise"


def test_a_recorder_that_raises_does_not_end_the_stream():
    def bad(params):
        raise RuntimeError("recorder bug")

    c = GapCounters()
    dev = FakeAS11([_sub_ack(), _ack(), _event("_ZLE", [_zle(1)]), _stream_data()])
    batches = _collect(
        P.stream(
            dev.write,
            dev.recv_frame,
            _seal,
            _unseal,
            ["PatientFlow", "MaskPressure"],
            start_id=_START_ID,
            max_batches=1,
            counters=c,
            subscribe=["_ZLE"],
            on_event=bad,
        )
    )
    assert len(batches) == 1 and c.events == 1


def test_without_subscribe_the_loop_sends_only_StartStream_and_an_unsolicited_event_is_still_counted():
    """The additive contract: no subscribe ⇒ no SubscribeEvent on the wire and no on_subscribed call. An
    EventNotification that arrives anyway (a device that pushes unasked) is counted, not malformed, and
    with no on_event it goes nowhere — silently, which is the pre-existing behaviour for extra frames."""
    c = GapCounters()
    dev = FakeAS11([_ack(), _event("_ZLE", [_zle(1)]), _stream_data()])
    batches = _collect(
        P.stream(
            dev.write,
            dev.recv_frame,
            _seal,
            _unseal,
            ["PatientFlow", "MaskPressure"],
            start_id=_START_ID,
            max_batches=1,
            counters=c,
        )
    )
    assert len(batches) == 1 and [m["method"] for m in _sent(dev)] == ["StartStream"]
    assert c.events == 1 and c.malformed == 0


# ══════════════════════════════════════════════════════════════════════════════════════════════════
# THE PUMP — the recorder rides stream_to_bus and lands on both surfaces
# ══════════════════════════════════════════════════════════════════════════════════════════════════
def _identity_factory(session_key):
    assert isinstance(session_key, bytes) and len(session_key) == 32
    return (lambda p: p), (lambda w: w)


def _handshake():
    return [
        _plain({"id": 10, "result": {"challenge": b"chal-16-bytes!!!".hex(), "nonce": NONCE.hex()}}),
        _plain({"id": 11, "result": {"confirmation": True}}),
    ]


class _Bus:
    def __init__(self):
        self.pushed = []

    def register(self, key, label, unit, fs, chans=1, labels=()):
        pass

    def push(self, stream, values, fs=None, dev_ns=None):
        self.pushed.append((stream, list(values), fs))


class _RawStub:
    def open(self, channels, fs):
        pass

    def on_batch(self, batch):
        pass

    def close(self):
        pass

    def acq_facts(self):
        return {
            "session_id": "s",
            "device_id": "d",
            "path": None,
            "size": None,
            "records": 0,
            "first_device_start": None,
            "closed_cleanly": True,
        }


def test_the_pump_marks_the_trigger_merges_the_witness_into_the_gap_line_and_the_envelope(caplog, tmp_path):
    rec = E.EventRecorder(str(tmp_path / "cpap-events-z.jsonl"))
    envelopes = []
    dev = FakeAS11(
        _handshake() + [_sub_ack(), _ack(), _event("_ZLE", [_zle(0)]), _event("_ZLE", [_zle(1, "up")]), _stream_data()]
    )
    with caplog.at_level(logging.INFO, logger="tepna.cpap"):
        _run(
            CS.stream_to_bus(
                _Bus(),
                dev.write,
                dev.recv_frame,
                PAIR_KEY,
                "cid",
                cipher_factory=_identity_factory,
                max_batches=1,
                extra_sinks=[_RawStub()],
                acq_evidence_out=envelopes.append,
                events=rec,
            )
        )
    assert [m["method"] for m in _sent(dev, skip=2)] == ["SubscribeEvent", "StartStream"]
    assert rec.trigger_start_host is not None and rec.trigger_stop_host is not None
    assert rec.trigger_start_host <= rec.zle_rising_host <= rec.trigger_stop_host
    assert rec._fh is None, "closed with the sinks"
    ev = envelopes[-1].provenance["events"]
    assert ev["events_subscribe"] == "ok" and ev["zle_edges"] == 1 and ev["zle_rising_report"] == "up"
    assert isinstance(ev["witness_start_delta_s"], float) and ev["witness_stop_delta_s"] is None
    lines = [r.getMessage() for r in caplog.records if "gap accounting" in r.getMessage()]
    assert any("'events_subscribe': 'ok'" in ln and "'zle_edges': 1" in ln for ln in lines), lines
    assert os.path.getsize(rec.path) > 0


def test_the_pump_without_a_recorder_is_byte_identical_to_before(caplog):
    envelopes = []
    dev = FakeAS11(_handshake() + [_ack(), _stream_data()])
    with caplog.at_level(logging.INFO, logger="tepna.cpap"):
        _run(
            CS.stream_to_bus(
                _Bus(),
                dev.write,
                dev.recv_frame,
                PAIR_KEY,
                "cid",
                cipher_factory=_identity_factory,
                max_batches=1,
                extra_sinks=[_RawStub()],
                acq_evidence_out=envelopes.append,
            )
        )
    assert [m["method"] for m in _sent(dev, skip=2)] == ["StartStream"]
    assert envelopes[-1].provenance["events"] is None
    assert not any("events_subscribe" in r.getMessage() for r in caplog.records)


def test_the_stop_mark_lands_even_when_the_link_drops():
    rec = E.EventRecorder()
    dev = FakeAS11(_handshake() + [_sub_ack(), _ack(), _stream_data()])  # deque runs dry → IndexError
    with pytest.raises(IndexError):
        _run(
            CS.stream_to_bus(
                _Bus(),
                dev.write,
                dev.recv_frame,
                PAIR_KEY,
                "cid",
                cipher_factory=_identity_factory,
                extra_sinks=[_RawStub()],
                events=rec,
            )
        )
    assert rec.trigger_stop_host is not None and rec._fh is None


# ══════════════════════════════════════════════════════════════════════════════════════════════════
# THE CONTROLLER + THE DAEMON FACTORY — additive, config-gated, OFF by default
# ══════════════════════════════════════════════════════════════════════════════════════════════════
def test_the_controller_builds_ONE_recorder_per_session_and_forwards_it_under_events():
    from test_cpap_stream import _ControllerBus, _connector, _creds, _idle_devices

    seen = []
    built = []

    async def pump(bus, write, recv_frame, pk, cid, *, channels=None, should_stop=None, events=None):
        seen.append(events)
        while should_stop is None or not should_stop.is_set():
            await asyncio.sleep(0.005)
        return 0

    def factory():
        r = E.EventRecorder(None)
        built.append(r)
        return r

    async def go():
        connect, _ = _connector()
        c = CS.LiveStreamController(_ControllerBus(), connect, _creds, _idle_devices, pump=pump, events_factory=factory)
        await c.op("start")
        await asyncio.sleep(0.02)
        await c.op("stop")
        await c.op("start")
        await asyncio.sleep(0.02)
        await c.op("stop")

    _run(go())
    assert len(built) == 2 and seen == built and built[0] is not built[1]


def test_the_controller_without_a_factory_never_passes_events():
    from test_cpap_stream import _ControllerBus, _connector, _creds, _idle_devices

    seen = []

    async def pump(bus, write, recv_frame, pk, cid, *, channels=None, should_stop=None, **kw):
        seen.append(sorted(kw))
        while should_stop is None or not should_stop.is_set():
            await asyncio.sleep(0.005)
        return 0

    async def go():
        connect, _ = _connector()
        c = CS.LiveStreamController(_ControllerBus(), connect, _creds, _idle_devices, pump=pump)
        await c.op("start")
        await asyncio.sleep(0.02)
        await c.op("stop")

    _run(go())
    assert seen and "events" not in seen[0]


def test_the_daemon_factory_is_OFF_by_default_and_says_so(caplog):
    import capture

    with caplog.at_level(logging.INFO, logger=capture.log.name):
        assert capture._cpap_events_factory({}, None) is None
        assert capture._cpap_events_factory({"events": {"enabled": False}}, "/x") is None
    assert any("event subscription: OFF" in r.getMessage() for r in caplog.records)


def test_the_daemon_factory_when_ARMED_writes_a_host_stamped_jsonl_beside_the_raw_record(tmp_path, caplog):
    import capture

    with caplog.at_level(logging.INFO, logger=capture.log.name):
        f = capture._cpap_events_factory({"events": {"enabled": True}}, str(tmp_path))
    assert any("event subscription ARMED" in r.getMessage() for r in caplog.records)
    r = f()
    assert r.data_ids == E.EVENT_DATA_IDS_DEFAULT
    assert os.path.dirname(r.path) == str(tmp_path) and os.path.basename(r.path).startswith("cpap-events-")
    assert r.path.endswith(".jsonl") and os.path.exists(r.path)
    r.close()
    # a custom id list reaches the recorder verbatim; no sidecar root ⇒ in-memory recorder
    r2 = capture._cpap_events_factory({"events": {"enabled": True, "data_ids": ["_ZLE"]}}, None)()
    assert r2.data_ids == ("_ZLE",) and r2.path is None
    with pytest.raises(ValueError):
        capture._cpap_events_factory({"events": {"enabled": True, "data_ids": [""]}}, None)


def test_the_builder_wires_the_factory_only_when_configured(tmp_path):
    import capture

    off = capture._build_cpap_controller(object(), {"cpap": {}}, str(tmp_path / "config.yaml"))
    assert off._events_factory is None
    on = capture._build_cpap_controller(
        object(), {"cpap": {"ble_stream": {"events": {"enabled": True}}}}, str(tmp_path / "config.yaml")
    )
    assert callable(on._events_factory)
    assert on._events_factory().path is None, "no raw_record_dir / edf_dir ⇒ in-memory"


def test_config_example_documents_the_key_OFF():
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    text = open(os.path.join(here, "config.example.yaml"), encoding="utf-8").read()
    i = text.index("# events:")
    block = text[i : i + 200]
    assert "enabled: false" in block and "_ZLE" in block


# ── Tern batch 25, unit C2 ─────────────────────────────────────────────────────────────────────────
# E-1: `snapshot()` did not publish the `_ZLE` level. E-2: a sidecar write error wrote over
# `subscribe_status`.


def test_the_snapshot_of_a_fresh_recorder_is_exact():
    """Every key, every absent value None. An extra key, a lost key or a 0 for an absence turns it red."""
    assert E.EventRecorder(None).snapshot() == {
        "events_subscribe": "not-requested",
        "events_notifications": 0,
        "events_rows": 0,
        "events_record_error": None,
        "events_record_errors": 0,
        "zle_value": None,
        "zle_first_value": None,
        "zle_edges": 0,
        "zle_rising_edges": 0,
        "zle_start_lag_s": None,
        "zle_rising_host": None,
        "zle_falling_host": None,
        "zle_rising_report": None,
        "zle_falling_report": None,
        "trigger_start_host": None,
        "trigger_stop_host": None,
        "witness_start_host": None,
        "witness_start_source": None,
        "witness_stop_host": None,
        "witness_stop_source": None,
        "witness_start_delta_s": None,
        "witness_stop_delta_s": None,
    }


@pytest.mark.parametrize("value", [0, 1])
def test_one_zle_report_publishes_its_level_with_no_edge(value):
    """One report is a level, not an edge. The snapshot must still tell it from a night with no report."""
    r = E.EventRecorder(None)
    r.note({"dataId": "_ZLE", "events": [_zle(value)]}, host_epoch=1.0)
    s = r.snapshot()
    assert s["zle_value"] == value and s["zle_edges"] == 0
    assert E.EventRecorder(None).snapshot()["zle_value"] is None


def test_the_snapshot_publishes_the_LAST_zle_level():
    r = E.EventRecorder(None)
    for t, v in ((1.0, 0), (2.0, 1), (3.0, 0)):
        r.note({"dataId": "_ZLE", "events": [_zle(v)]}, host_epoch=t)
    s = r.snapshot()
    assert s["zle_value"] == 0 and s["zle_edges"] == 2


def test_a_sidecar_write_error_keeps_the_subscription_result(tmp_path):
    r = E.EventRecorder(str(tmp_path / "cpap-events-z.jsonl"))
    r.note_subscribed("ok")
    r._fh.close()  # the disk went away under us
    r.note({"dataId": "_ZLE", "events": [_zle(1)]}, host_epoch=1.0)
    r.note({"dataId": "_ZLE", "events": [_zle(0)]}, host_epoch=2.0)
    s = r.snapshot()
    assert s["events_subscribe"] == "ok", "a write error is no subscription result"
    assert s["events_record_error"] == "ValueError" and s["events_record_errors"] == 2
    assert s["events_notifications"] == 2 and s["zle_edges"] == 1
    r.close()


def test_a_clean_sidecar_reports_no_record_error(tmp_path):
    r = E.EventRecorder(str(tmp_path / "cpap-events-c.jsonl"))
    r.note({"dataId": "_ZLE", "events": [_zle(1)]}, host_epoch=1.0)
    s = r.snapshot()
    assert s["events_record_error"] is None and s["events_record_errors"] == 0
    r.close()


def test_a_non_finite_event_value_is_absent_and_the_notification_still_reaches_the_sidecar(tmp_path):
    """A JSON decoder yields NaN and Infinity by default. Neither is a measured value: the row carries
    None, the level witness never sees it, and the raw notification still reaches the sidecar."""
    side = tmp_path / "events.jsonl"
    r = E.EventRecorder(str(side))
    r.note({"dataId": E.ZLE, "events": [_zle(1)]}, host_epoch=100.0)
    for bad in (float("nan"), float("inf"), float("-inf")):
        rows = r.note({"dataId": E.ZLE, "events": [_zle(bad)]}, host_epoch=101.0)
        assert [row["value"] for row in rows] == [None]
    assert (r.zle_value, r.zle_edges, r.record_errors) == (1, 0, 0)
    r.close()
    assert len(side.read_text().splitlines()) == 4


def test_a_level_that_is_not_0_or_1_is_an_edge_with_no_direction():
    """2 is a whole number, so it is a level and a change. It states no start and no end of the data."""
    r = E.EventRecorder()
    r.note({"dataId": E.ZLE, "events": [_zle(1)]}, host_epoch=100.0)
    r.note({"dataId": E.ZLE, "events": [_zle(2)]}, host_epoch=101.0)
    s = r.snapshot()
    assert (s["zle_value"], s["zle_edges"], s["zle_rising_edges"]) == (2, 1, 0)
    assert s["zle_rising_host"] is None and s["zle_falling_host"] is None


def test_a_fractional_zle_value_records_no_edge():
    """_ZLE is a whole-number level; int() would truncate 0.5 to 0 and record a falling edge."""
    r = E.EventRecorder()
    r.note({"dataId": E.ZLE, "events": [_zle(1)]}, host_epoch=100.0)
    rows = r.note({"dataId": E.ZLE, "events": [_zle(0.5)]}, host_epoch=101.0)
    assert [row["value"] for row in rows] == [0.5], "the row keeps what the device sent"
    assert (r.zle_value, r.zle_edges, r.zle_falling_host) == (1, 0, None)
    r.note({"dataId": E.ZLE, "events": [_zle(0.0)]}, host_epoch=102.0)
    assert (r.zle_value, r.zle_edges, r.zle_falling_host) == (0, 1, 102.0), "a whole float is a level"
