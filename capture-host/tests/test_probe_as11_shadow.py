# tepna-capture — tests/test_probe_as11_shadow.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# Covers the shadow probe's orchestration glue (run_shadow) with every hardware seam injected:
# connect / establish / cipher / get_items / clock / sleep / writer. The bleak edges (_connect,
# _default_writer) are the pragma'd I/O; establish + get_items themselves are covered in
# test_as11_pull. `main` runs here with a made-up guard, made-up credentials and no link.

import asyncio
import collections
import json

import pytest

import as11_link as L
import as11_pull
import capture
import probe_as11_shadow as probe
from cpap_supervisor import CPAPSessionSupervisor, SessionState

CREDS = {"masterPairKey": "00ff", "clientId": "c1", "ble_addr": "AA:BB"}


def _run(coro):
    return asyncio.run(coro)


class _Writer:
    def __init__(self, _path):
        self.rows = []
        self.closed = False

    def write(self, decision):
        self.rows.append(decision.as_row())

    def close(self):
        self.closed = True


def _seams(calls):
    async def connect():
        async def write(_f):
            return None

        async def recv():
            return (0, b"")

        async def disconnect():
            calls.append("disconnect")

        return write, recv, disconnect

    async def establish(_pk, _cid, _w, _r):
        return b"session-key"

    def cipher_factory(_key):
        return (lambda x: x), (lambda x: x)  # identity

    return connect, establish, cipher_factory


def _make_reader(sequence, ids=None):
    it = iter(sequence)

    async def get_items(_w, _r, _s, _u, _names, *, rpc_id):
        if ids is not None:
            ids.append(rpc_id)
        item = next(it)
        if isinstance(item, Exception):
            raise item
        return item

    return get_items


async def _no_sleep(_s):
    return None


def test_run_shadow_polls_and_journals_then_stops_on_count():
    calls = []
    connect, establish, cipher_factory = _seams(calls)
    writers = {}

    def make_writer(path):
        w = _Writer(path)
        writers["w"] = w
        return w

    reader = _make_reader(
        [
            {"FGState": "Therapy", "MachineMetrics": {"LastTherapyUseDateTime": "2026-08-24T21:00:00Z"}},
            {"FGState": "Therapy", "MachineMetrics": {"LastTherapyUseDateTime": "2026-08-24T23:00:00Z"}},
        ]
    )
    sup = CPAPSessionSupervisor()
    _run(
        probe.run_shadow(
            connect=connect,
            creds=CREDS,
            out_path="x.csv",
            interval_s=5.0,
            count=2,
            make_writer=make_writer,
            supervisor=sup,
            establish=establish,
            cipher_factory=cipher_factory,
            get_items=reader,
            mono=lambda: 1.0,
            sleep=_no_sleep,
        )
    )
    w = writers["w"]
    assert len(w.rows) == 2  # two polls journalled
    assert w.closed is True  # writer closed in finally
    assert calls == ["disconnect"]  # link closed in finally
    # start then device-verdict stop across the two polls
    assert sup.state == SessionState.IDLE


def test_run_shadow_read_error_becomes_unreachable():
    calls = []
    connect, establish, cipher_factory = _seams(calls)
    reader = _make_reader([as11_pull.As11Error("boom")])
    rows = []

    class W:
        def __init__(self, _p):
            pass

        def write(self, d):
            rows.append(d.trigger)

        def close(self):
            pass

    _run(
        probe.run_shadow(
            connect=connect,
            creds=CREDS,
            out_path="x.csv",
            interval_s=1.0,
            count=1,
            make_writer=W,
            establish=establish,
            cipher_factory=cipher_factory,
            get_items=reader,
            mono=lambda: 0.0,
            sleep=_no_sleep,
        )
    )
    assert rows == ["unreachable_hold"]


def test_run_shadow_count_none_loops_until_interrupted():
    # count=None → should_stop always False; a sleep that raises breaks the otherwise-infinite loop
    # after exactly one poll, exercising the count-is-None branch and the finally.
    calls = []
    connect, establish, cipher_factory = _seams(calls)
    reader = _make_reader([{"FGState": "Standby"}])

    async def sleep_boom(_s):
        raise KeyboardInterrupt

    with pytest.raises(KeyboardInterrupt):
        _run(
            probe.run_shadow(
                connect=connect,
                creds=CREDS,
                out_path="x.csv",
                interval_s=1.0,
                count=None,
                make_writer=_Writer,
                establish=establish,
                cipher_factory=cipher_factory,
                get_items=reader,
                mono=lambda: 0.0,
                sleep=sleep_boom,
            )
        )
    assert calls == ["disconnect"]  # finally still ran


def test_run_shadow_writer_none_when_establish_fails():
    # establish raises before the writer is built → finally must skip writer.close but still
    # disconnect (covers the `if writer is not None` False arm).
    calls = []
    connect, _establish, cipher_factory = _seams(calls)

    async def bad_establish(*_a):
        raise as11_pull.As11Error("handshake failed")

    with pytest.raises(as11_pull.As11Error):
        _run(
            probe.run_shadow(
                connect=connect,
                creds=CREDS,
                out_path="x.csv",
                interval_s=1.0,
                count=1,
                establish=bad_establish,
                cipher_factory=cipher_factory,
                get_items=_make_reader([]),
                mono=lambda: 0.0,
                sleep=_no_sleep,
            )
        )
    assert calls == ["disconnect"]


def test_run_shadow_hands_every_seam_its_own_argument_and_the_detector_its_interval():
    """Shrike MUT sweep 2026-12-01: all 12 survivors of this module are an argument of a call whose fake
    accepts it and reads nothing — the defect class `mutation_swallow.py` counts, in the wild.

    `establish` (C1-C4), the session key into `cipher_factory` (C5), the five arguments of `get_items`
    including the polled item list (C6-C10), the writer's own path (C11), and the poll interval the
    detector debounces on (C12). The fakes here read what they are given."""
    calls = []
    seen = {}
    streams = {}

    async def connect():
        async def write(_f):
            return None

        async def recv():
            return (0, b"")

        async def disconnect():
            calls.append("disconnect")

        streams["write"], streams["recv"] = write, recv
        return write, recv, disconnect

    async def establish(pk, cid, w, r):
        seen["establish"] = (pk, cid, w, r)
        return b"session-key"

    def cipher_factory(key):
        seen["key"] = key
        pair = (lambda x: x), (lambda x: x)
        streams["seal"], streams["unseal"] = pair
        return pair

    async def get_items(w, r, s, u, names, *, rpc_id):
        seen["get_items"] = (w, r, s, u, names)
        seen["rpc_id"] = rpc_id
        return {"FGState": "Therapy", "MachineMetrics": {"LastTherapyUseDateTime": "2026-08-24T21:00:00Z"}}

    ticks = iter(range(5))

    async def sleep(interval):
        # The answers here never run out, so a fault in the count of the polls would loop for ever.
        assert next(ticks, None) is not None, "the run did not stop at its count"
        seen["slept"] = interval

    def make_writer(path):
        seen["path"] = path
        return _Writer(path)

    _run(
        probe.run_shadow(
            connect=connect,
            creds=CREDS,
            out_path="SESSIONDETECT-probe.csv",
            interval_s=2.5,
            count=1,
            make_writer=make_writer,
            establish=establish,
            cipher_factory=cipher_factory,
            get_items=get_items,
            mono=lambda: 100.0,
            sleep=sleep,
        )
    )

    assert seen["establish"] == (b"\x00\xff", "c1", streams["write"], streams["recv"])
    assert seen["key"] == b"session-key"
    assert seen["get_items"] == (
        streams["write"],
        streams["recv"],
        streams["seal"],
        streams["unseal"],
        ["FGState", "MaskPressure", "MachineMetrics"],
    )
    # the polled list is the module's own constant, not a list that happens to look like it
    assert seen["get_items"][4] is probe.POLL_ITEMS
    assert seen["rpc_id"] == probe.POLL_RPC_ID_FIRST  # the first poll of a run
    assert seen["path"] == "SESSIONDETECT-probe.csv"
    assert seen["slept"] == 2.5  # the detector's debounce is fed the interval it was asked for
    assert calls == ["disconnect"]


# ── A POLL WITH NO ANSWER, AND A LATE ANSWER (board #27088 point 5) ──────────────────────────────────
THERAPY = {"FGState": "Therapy", "MachineMetrics": {"LastTherapyUseDateTime": "2026-08-24T21:00:00Z"}}


def _triggers(sequence, count, ids=None):
    """Run `count` polls over `sequence`; the trigger of each journalled row, and the disconnect calls."""
    calls, rows = [], []
    connect, establish, cipher_factory = _seams(calls)

    class W:
        def __init__(self, _p):
            pass

        def write(self, d):
            rows.append(d.trigger)

        def close(self):
            pass

    _run(
        probe.run_shadow(
            connect=connect,
            creds=CREDS,
            out_path="x.csv",
            interval_s=1.0,
            count=count,
            make_writer=W,
            establish=establish,
            cipher_factory=cipher_factory,
            get_items=_make_reader(sequence, ids),
            mono=lambda: 0.0,
            sleep=_no_sleep,
        )
    )
    return rows, calls


def test_PLANT_a_poll_with_no_answer_in_time_is_one_empty_poll_and_the_run_continues():
    """The link read gives up with a timeout, which is not an `As11Error`. It ended the run at poll 3 of 6."""
    late = [THERAPY, THERAPY, asyncio.TimeoutError(), THERAPY, THERAPY, THERAPY]
    rows, calls = _triggers(late, 6)
    assert len(rows) == 6 and calls == ["disconnect"]
    # The control: a refused read at the same poll. The two failures journal the same six rows.
    refused = [THERAPY, THERAPY, as11_pull.As11Error("refused"), THERAPY, THERAPY, THERAPY]
    assert _triggers(refused, 6)[0] == rows
    assert rows[2] != rows[1]  # the empty poll is its own row, not a copy of the poll before it


def test_an_error_that_is_no_answer_of_the_device_still_ends_the_run():
    """Only the two named failures are "no answer for this poll". A defect is not hidden as one."""
    with pytest.raises(ZeroDivisionError):
        _triggers([THERAPY, ZeroDivisionError()], 3)


def test_PLANT_each_poll_sends_its_own_request_id():
    ids = []
    _triggers([THERAPY, as11_pull.As11Error("refused"), asyncio.TimeoutError(), THERAPY], 4, ids)
    first = probe.POLL_RPC_ID_FIRST
    assert ids == [first, first + 1, first + 2, first + 3]  # a failed poll uses up its id also
    assert first > 18  # above each fixed id of `as11_pull` (10 to 18)
    # A new run opens a new link, so it starts the count again.
    again = []
    _triggers([THERAPY], 1, again)
    assert again == [first]


class _Link:
    """A made-up device. Each step of the script is `"timeout"` or `(poll, result)`: the reply to the
    request of poll number `poll`, with the id that this poll sent."""

    def __init__(self, script):
        self.script = collections.deque(script)
        self.asked = []

    async def write(self, frame):
        self.asked.append(json.loads(frame[L.FIG_HEADER_LEN :])["id"])

    async def recv(self):
        step = self.script.popleft()
        if step == "timeout":
            raise asyncio.TimeoutError
        poll, result = step
        return (L.VCID_ENC_RX, json.dumps({"id": self.asked[poll], "result": result}).encode())


def test_PLANT_a_late_reply_answers_no_later_poll():
    """Poll 2 gets no answer in time. Its answer arrives while poll 3 waits. With one id for every
    poll, poll 3 took it for its own, and the reply to poll 3 then answered poll 4.

    This test runs the real `as11_pull.get_items` over a made-up link, because the id is what it tests."""
    first, old, new = {"MaskPressure": 1}, {"MaskPressure": 222}, {"MaskPressure": 3}
    link = _Link([(0, first), "timeout", (1, old), (2, new)])
    got = []

    async def connect():
        async def disconnect():
            return None

        return link.write, link.recv, disconnect

    async def establish(_pk, _cid, _w, _r):
        return b"session-key"

    async def get_items(*a, **kw):
        res = await as11_pull.get_items(*a, **kw)
        got.append(res)
        return res

    _run(
        probe.run_shadow(
            connect=connect,
            creds=CREDS,
            out_path="x.csv",
            interval_s=1.0,
            count=3,
            make_writer=_Writer,
            establish=establish,
            cipher_factory=lambda _key: ((lambda x: x), (lambda x: x)),
            get_items=get_items,
            mono=lambda: 0.0,
            sleep=_no_sleep,
        )
    )
    assert len(set(link.asked)) == 3
    assert got == [first, new]  # poll 3 has ITS answer; the late one answered no poll
    assert not link.script  # and poll 3 did read past the late reply


# ── THE COMMAND: THE GUARD COMES BEFORE THE CREDENTIALS AND THE LINK (point 5) ───────────────────────
def _main(monkeypatch, argv, creds=CREDS, guard=None):
    """Run `main(argv)` with a made-up guard, made-up credentials and a made-up run. → `(rc, calls, seen)`."""
    calls, seen = [], {}

    def default_guard():
        calls.append("guard")

    def load(path):
        calls.append("creds")
        seen["creds_path"] = path
        return creds

    async def connect(addr, hci):
        seen["connect"] = (addr, hci)
        return "link"

    async def run_shadow(*, connect, **kw):
        calls.append("run")
        seen["run"] = kw
        seen["link"] = await connect()

    monkeypatch.setattr(probe, "require_free_link", guard or default_guard)
    monkeypatch.setattr(capture, "_load_as11_creds", load)
    monkeypatch.setattr(probe, "_connect", connect)
    monkeypatch.setattr(probe, "run_shadow", run_shadow)
    return _run(probe.main(argv)), calls, seen


def test_PLANT_the_command_asks_the_link_guard_before_the_credentials_and_before_the_link(monkeypatch):
    rc, calls, seen = _main(
        monkeypatch,
        ["--creds", "c.json", "--adapter", "hci9", "--interval", "2.5", "--count", "3", "--out", "o.csv"],
    )
    assert rc == 0 and calls == ["guard", "creds", "run"]
    assert seen["creds_path"] == "c.json"
    assert seen["run"] == {"creds": CREDS, "out_path": "o.csv", "interval_s": 2.5, "count": 3}
    assert isinstance(seen["run"]["count"], int) and isinstance(seen["run"]["interval_s"], float)
    assert seen["connect"] == ("AA:BB", "hci9") and seen["link"] == "link"


def test_a_refusal_of_the_guard_ends_the_command_before_anything_else(monkeypatch):
    calls_seen = []

    def refuse():
        calls_seen.append("guard")
        raise SystemExit(3)

    with pytest.raises(SystemExit) as exit_:
        _main(monkeypatch, [], guard=refuse)
    assert exit_.value.code == 3 and calls_seen == ["guard"]


def test_the_command_has_its_defaults(monkeypatch):
    rc, calls, seen = _main(monkeypatch, [])
    assert rc == 0 and seen["creds_path"] == "as11_creds.json"
    assert seen["run"] == {"creds": CREDS, "out_path": "SESSIONDETECT.csv", "interval_s": 30.0, "count": None}
    assert seen["connect"] == ("AA:BB", None)


def test_the_command_with_no_credentials_says_so_and_opens_no_link(monkeypatch, capsys):
    rc, calls, seen = _main(monkeypatch, [], creds=None)
    assert rc == 1 and calls == ["guard", "creds"] and "run" not in seen
    out = capsys.readouterr()
    assert "no AS11 creds" in out.err and out.out == ""


def test_the_help_of_the_command_explains_the_two_flags_that_need_it(monkeypatch, capsys):
    with pytest.raises(SystemExit) as exit_:
        _main(monkeypatch, ["--help"])
    text = " ".join(capsys.readouterr().out.split())
    assert exit_.value.code == 0
    assert "hciN to pin the free radio" in text and "stop after N polls (default: until Ctrl-C)" in text
