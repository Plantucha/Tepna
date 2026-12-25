# tepna-capture — tests/test_as11_version.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# The AS11 software version: what is kept from the reply, when it is read, and what the night report says.

import asyncio
import collections
import json

import pytest

import as11_link as L
import as11_pull
import as11_version as V
import cpap_shadow_runner as R
import night_report
from cpap_supervisor import CPAPSessionSupervisor

SECRET_HW = "(90)00000(91)0(21)00000000000"
SECRET_UUID = "00000000-0000-0000-0000-000000000000"


def reply(app="SW04600.17.8.6.0"):
    return {
        "FlowGenerator": {
            "IdentificationProfiles": {
                "Software": {
                    "ApplicationIdentifier": app,
                    "BootloaderIdentifier": "SW04601.00.1.1.0",
                    "ConfigurationIdentifier": "CF04600.17.03.00",
                    "DataModelVersionIdentifier": "v2.17.1",
                },
                "Hardware": {"HardwareIdentifier": SECRET_HW},
                "Product": {"UniversalIdentifier": SECRET_UUID},
            },
            "RPC": {"GetVersion": "2.0"},
        },
        "BluetoothModule": {
            "IdentificationProfiles": {
                "Software": {"ApplicationIdentifier": "ST290.2.12"},
                "Hardware": {"HardwareIdentifier": SECRET_HW},
            }
        },
    }


ALL_IDS = {
    "app": "SW04600.17.8.6.0",
    "boot": "SW04601.00.1.1.0",
    "config": "CF04600.17.03.00",
    "data_model": "v2.17.1",
    "bluetooth": "ST290.2.12",
}


class Link:
    def __init__(self, *messages):
        self.frames = collections.deque((L.VCID_ENC_RX, json.dumps(m).encode()) for m in messages)
        self.sent = []

    async def write(self, frame):
        self.sent.append(frame)

    async def recv(self):
        return self.frames.popleft()


def same(payload):
    return payload


def rows(path):
    head, *body = path.read_text(encoding="utf-8").splitlines()
    return [dict(zip(head.split(";"), line.split(";"))) for line in body]


def read(log, link, host_s):
    asyncio.run(log.read(link.write, link.recv, same, same, host_s))


# ── the request and the reply ────────────────────────────────────────────────────────────────────


def test_the_request_carries_no_params():
    assert json.loads(L.get_version()) == {"jsonrpc": "2.0", "method": "GetVersion", "id": 18}


def test_the_pull_sends_the_request_and_skips_an_unrelated_frame():
    link = Link({"method": "HeartBeat"}, {"id": 18, "result": reply()})
    got = asyncio.run(as11_pull.get_version(link.write, link.recv, same, same))
    assert got == reply()
    assert link.sent == [L.fig_frame(L.VCID_ENC_TX, L.get_version(18))]


def test_the_five_software_ids_are_read_by_name():
    assert V.software_ids(reply()) == ALL_IDS


@pytest.mark.parametrize("result", [None, [], "x", {}, {"FlowGenerator": []}, {"FlowGenerator": {"RPC": {}}}])
def test_an_absent_profile_reads_as_absent(result):
    assert V.software_ids(result) == dict.fromkeys(ALL_IDS)


@pytest.mark.parametrize("value", [SECRET_HW, "", " SW1", "SW1;x", "SW1\n", "-SW1", "S" * 65, 17, None])
def test_a_value_that_is_no_identifier_is_refused(value):
    assert V.software_ids(reply(value))["app"] is None


def test_an_identifier_of_the_full_length_is_kept():
    assert V.software_ids(reply("S" * 64))["app"] == "S" * 64


# ── the log ──────────────────────────────────────────────────────────────────────────────────────


def test_a_read_writes_the_ids_and_never_the_serial_or_the_uuid(tmp_path):
    p = tmp_path / V.FILENAME
    read(V.VersionLog(str(p)), Link({"id": 18, "result": reply()}), 1000.0)
    (row,) = rows(p)
    assert {k: row[k] for k in ALL_IDS} == ALL_IDS
    assert row["state"] == "read" and row["host_epoch_s"] == "1000.0" and len(row["host_wall"]) == 19
    text = p.read_text(encoding="utf-8")
    assert "(21)" not in text and SECRET_UUID not in text


def test_a_restart_appends_under_one_header(tmp_path):
    p = tmp_path / V.FILENAME
    for at in (1000.0, 2000.0):
        read(V.VersionLog(str(p)), Link({"id": 18, "result": reply()}), at)
    assert [r["host_epoch_s"] for r in rows(p)] == ["1000.0", "2000.0"]
    assert p.read_text(encoding="utf-8").count("host_wall") == 1


def test_an_empty_file_gets_its_header(tmp_path):
    p = tmp_path / V.FILENAME
    p.write_text("")
    V.VersionLog(str(p))
    assert p.read_text(encoding="utf-8") == V.HEADER + "\n"


def test_a_good_read_is_due_again_after_half_a_day(tmp_path):
    log = V.VersionLog(str(tmp_path / "v"))
    assert log.due(1000.0)
    read(log, Link({"id": 18, "result": reply()}), 1000.0)
    assert not log.due(1000.0 + 43199.0)
    assert log.due(1000.0 + 43200.0)


@pytest.mark.parametrize(
    "message, state",
    [({"id": 18, "error": {"code": -32601}}, "As11Error"), ({"id": 18, "result": {}}, "no-application-id")],
)
def test_a_read_with_no_version_is_a_row_and_is_due_after_an_hour(tmp_path, message, state):
    p = tmp_path / V.FILENAME
    log = V.VersionLog(str(p))
    read(log, Link(message), 1000.0)
    (row,) = rows(p)
    assert row["state"] == state and {row[k] for k in ALL_IDS} == {""}
    assert not log.due(1000.0 + 3599.0)
    assert log.due(1000.0 + 3600.0)


def test_the_error_text_is_not_logged(tmp_path, caplog):
    caplog.set_level("INFO")
    read(V.VersionLog(str(tmp_path / "v")), Link({"id": 18, "error": {"message": SECRET_HW}}), 1.0)
    assert "the AS11 gave no version: As11Error" in caplog.text
    assert "(21)" not in caplog.text


def test_a_full_disk_costs_the_row_and_not_the_poll(tmp_path, caplog):
    p = tmp_path / V.FILENAME
    log = V.VersionLog(str(p))
    kept = log._fh

    class Full:
        def write(self, _row):
            raise OSError(28, "No space left on device")

    log._fh = Full()
    read(log, Link({"id": 18, "result": reply()}), 1000.0)
    assert "the AS11 version row was not written: [Errno 28] No space left on device" in caplog.text
    assert rows(p) == [] and not log.due(1000.0 + 43199.0)
    log._fh = kept
    read(log, Link({"id": 18, "result": reply()}), 90000.0)
    assert len(rows(p)) == 1


def test_a_failure_during_a_cancel_goes_up_to_the_loop(tmp_path):
    p = tmp_path / V.FILENAME

    async def swallow(*_a):
        # a transport that turns a cancel into an ordinary error, as bleak does
        asyncio.current_task().cancel()
        try:
            await asyncio.sleep(0)
        except asyncio.CancelledError:
            raise OSError("link") from None

    with pytest.raises(OSError, match="link"):
        asyncio.run(V.VersionLog(str(p), get_version=swallow).read(None, None, same, same, 1.0))
    assert rows(p) == []


# ── the poll ─────────────────────────────────────────────────────────────────────────────────────


def poll(version, calls):
    async def connect():
        async def disconnect():
            calls.append("disconnect")

        return "W", "R", disconnect

    async def establish(*_a):
        return b"key"

    async def get_items(*_a):
        calls.append("items")
        return {"FGState": "Standby"}

    async def get_date_time(*_a):
        calls.append("clock")
        return "2026-12-17T01:00:00Z"

    return asyncio.run(
        R.poll_cycle(
            connect=connect,
            creds={"masterPairKey": "00ff", "clientId": "c1"},
            supervisor=CPAPSessionSupervisor(),
            host_epoch=lambda: 1000.0,
            establish=establish,
            cipher_factory=lambda _k: ("S", "U"),
            get_items=get_items,
            get_date_time=get_date_time,
            version=version,
        )
    )


def test_the_poll_reads_the_version_last_and_only_when_due(tmp_path):
    calls = []

    async def get_version(*args):
        calls.append(args)
        return reply()

    log = V.VersionLog(str(tmp_path / "v"), get_version=get_version)
    poll(log, calls)
    assert calls == ["items", "items", "clock", ("W", "R", "S", "U"), "disconnect"]
    calls.clear()
    poll(log, calls)
    assert calls == ["items", "items", "clock", "disconnect"]


def test_a_version_failure_costs_the_poll_nothing(tmp_path):
    async def get_version(*_a):
        raise ValueError("an undecodable frame")

    log = V.VersionLog(str(tmp_path / "v"), get_version=get_version)
    decision, anchor, clock_row = poll(log, [])
    assert decision.action != "unreachable" and anchor is not None and clock_row[1] == "2026-12-17T01:00:00Z"
    assert rows(tmp_path / "v")[0]["state"] == "ValueError"


@pytest.mark.parametrize("version", [None, "LOG"])
def test_the_loop_hands_the_log_to_each_poll(version):
    seen = []

    async def fake_poll(**kw):
        seen.append(kw.get("version", "not passed"))
        raise OSError("off")

    async def sleep(_s):
        return None

    class Writer:
        def write(self, *_a):
            pass

    stops = iter([False, True])
    asyncio.run(
        R.run_shadow_loop(
            connect=None,
            creds={"masterPairKey": "aa"},
            supervisor=CPAPSessionSupervisor(),
            is_capturing=lambda: False,
            session_writer=Writer(),
            clock_writer=Writer(),
            host_epoch=lambda: 1.0,
            sleep=sleep,
            poll_interval_s=1,
            should_stop=lambda: next(stops),
            poll_cycle=fake_poll,
            version=version,
        )
    )
    assert seen == [version or "not passed"]


# ── the night ────────────────────────────────────────────────────────────────────────────────────


def journal(*entries):
    return "\n".join([V.HEADER, *(f"{wall};0;{state};{app};;;;" for wall, state, app in entries)])


def test_a_night_takes_the_last_read_before_its_noon_end():
    text = journal(
        ("2026-12-10T09:00:00", "read", "SW1"),
        ("2026-12-11T11:59:59", "read", "SW1"),
        ("2026-12-11T12:00:00", "read", "SW2"),
    )
    assert V.for_night(text, "2026-12-10") == {
        "app": "SW1",
        "read_at": "2026-12-11T11:59:59",
        "changes": [
            {
                "from": "SW1",
                "to": "SW2",
                "last_old_read": "2026-12-11T11:59:59",
                "first_new_read": "2026-12-11T12:00:00",
            }
        ],
    }


def test_a_change_shows_on_each_night_that_its_interval_touches_and_on_no_other():
    """The device changed between two reads. A flag on the night of the first new read alone showed the
    night before as one known version, while 15 h 50 min of that night were inside the interval."""
    text = journal(
        ("2026-12-09T11:59:59", "read", "SW1"),
        ("2026-12-10T20:10:00", "read", "SW1"),
        ("2026-12-11T01:00:00", "As11Error", ""),
        ("2026-12-11T13:30:00", "read", "SW2"),
        ("2026-12-12T02:00:00", "read", "SW2"),
    )
    span = [
        {
            "from": "SW1",
            "to": "SW2",
            "last_old_read": "2026-12-10T20:10:00",
            "first_new_read": "2026-12-11T13:30:00",
        }
    ]
    assert V.for_night(text, "2026-12-09")["changes"] == [], "the interval opens after this night"
    assert V.for_night(text, "2026-12-10") == {"app": "SW1", "read_at": "2026-12-10T20:10:00", "changes": span}
    assert V.for_night(text, "2026-12-11") == {"app": "SW2", "read_at": "2026-12-12T02:00:00", "changes": span}
    assert V.for_night(text, "2026-12-12")["changes"] == [], "the interval closed before this night"


@pytest.mark.parametrize(
    "old, new, flagged",
    [
        ("2026-12-11T11:59:59", "2026-12-11T20:00:00", True),
        ("2026-12-11T12:00:00", "2026-12-11T20:00:00", False),  # the last old read is on the noon end
        ("2026-12-09T09:00:00", "2026-12-10T12:00:00", True),  # the first new read is on the noon start
        ("2026-12-09T09:00:00", "2026-12-10T11:59:59", False),
    ],
)
def test_the_noon_edges_of_the_change_interval(old, new, flagged):
    text = journal(("2026-12-08T09:00:00", "read", "SW1"), (old, "read", "SW1"), (new, "read", "SW2"))
    assert bool(V.for_night(text, "2026-12-10")["changes"]) is flagged


def test_two_changes_in_one_night_both_show():
    text = journal(
        ("2026-12-10T13:00:00", "read", "SW1"),
        ("2026-12-10T20:00:00", "read", "SW2"),
        ("2026-12-11T06:00:00", "read", "SW1"),
    )
    found = V.for_night(text, "2026-12-10")
    assert [(c["from"], c["to"]) for c in found["changes"]] == [("SW1", "SW2"), ("SW2", "SW1")]
    assert V.report_line(found) == (
        "cpap firmware: SW1 (read 2026-12-11T06:00:00)"
        " · CHANGED from SW1 to SW2 between 2026-12-10T13:00:00 and 2026-12-10T20:00:00"
        " · CHANGED from SW2 to SW1 between 2026-12-10T20:00:00 and 2026-12-11T06:00:00"
    )


@pytest.mark.parametrize(
    "text, night",
    [
        (None, "2026-12-10"),
        ("", "2026-12-10"),
        (journal(("2026-12-12T01:00:00", "read", "SW1")), "2026-12-10"),
        (journal(("2026-12-10T01:00:00", "As11Error", "")), "2026-12-10"),
        (journal(("2026-12-10T01:00:00", "read", "")), "2026-12-10"),
        (journal(("torn", "read", "SW1")), "2026-12-10"),
        (journal(("2026-12-10T01:00:00", "read", "SW1")), "not-a-night"),
    ],
)
def test_no_usable_read_is_no_version(text, night):
    assert V.for_night(text, night) is None


def test_a_torn_row_does_not_hide_a_later_read():
    text = journal(("torn", "read", "SW1"), ("x", "As11Error", ""), ("2026-12-10T01:00:00", "read", "SW2"))
    assert V.for_night(text, "2026-12-10")["app"] == "SW2"


def test_the_report_names_the_version_the_change_and_the_absence(tmp_path):
    (tmp_path / "2026-12-10").mkdir()
    line = lambda: night_report.render(night_report.read_night(str(tmp_path), "2026-12-10")).splitlines()  # noqa: E731
    assert "cpap firmware: unknown" in line()
    p = tmp_path / V.FILENAME
    p.write_text(journal(("2026-12-10T09:00:00", "read", "SW1")))
    assert "cpap firmware: SW1 (read 2026-12-10T09:00:00)" in line()
    p.write_text(journal(("2026-12-10T09:00:00", "read", "SW1"), ("2026-12-10T23:00:00", "read", "SW2")))
    assert (
        "cpap firmware: SW2 (read 2026-12-10T23:00:00)"
        " · CHANGED from SW1 to SW2 between 2026-12-10T09:00:00 and 2026-12-10T23:00:00"
    ) in line()


def test_a_changed_version_does_not_touch_the_one_line_digest(tmp_path):
    before = night_report.read_night(str(tmp_path), "2026-12-10")["line"]
    (tmp_path / V.FILENAME).write_text(journal(("2026-12-10T23:00:00", "read", "SW2")))
    assert night_report.read_night(str(tmp_path), "2026-12-10")["line"] == before


def test_the_daemon_hands_its_version_log_to_the_detector(tmp_path, monkeypatch):
    import capture

    kept = []
    monkeypatch.setattr(capture, "keep_running", lambda factory, _label: kept.append(factory))
    monkeypatch.setattr(R, "run_shadow_loop", lambda **kw: kw)
    ctl = type("Ctl", (), {"_busy": staticmethod(lambda: False)})
    capture._maybe_start_as11_shadow(
        {"as11_detector": {"enabled": True}, "cpap": {"ble_stream": {}}},
        str(tmp_path / "cfg.yaml"),
        str(tmp_path),
        ctl,
        [],
        load_creds=lambda _p: {"masterPairKey": "00ff", "clientId": "c1"},
        connect_factory=object(),
        create_task=lambda _c: "TASK",
    )
    log = kept[0]()["version"]
    assert isinstance(log, V.VersionLog) and log.path == str(tmp_path / "SESSIONDETECT.version.csv")
