# tepna-capture — tests/test_runner_in_turn.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""One device has one link and one set of files, so its new runner starts after the old one has closed.
A cancel only ASKS a runner to end. The close of the old runner removes a file with no row in it, and that
file could be the one that the new runner writes."""

import asyncio
import logging

import pytest

import capture

A = "AA:BB:CC:DD:E0:10"


class Runners:
    """Made-up runners that take a few turns of the loop to close, and the order in which they did it."""

    def __init__(self):
        self.ending, self.device_tasks, self.tasks, self.cards, self.log = {}, {}, [], {}, []
        self.close = asyncio.Event()

    async def _run(self, tag):
        self.log.append(f"{tag} opens")
        try:
            await asyncio.sleep(3600)
        finally:
            await self.close.wait()
            self.log.append(f"{tag} closed")

    def remember(self, tag, addr=A):
        t = asyncio.create_task(capture.start_in_turn(self.ending, addr, "Ring", lambda: self._run(tag)))
        capture.register_runner(self.device_tasks, self.tasks, addr, t, self.ending)
        return t

    def forget(self, addr=A):
        capture.unregister_runner(self.device_tasks, self.tasks, self.cards, addr, self.ending)

    async def stop(self):
        self.close.set()
        for t in self.tasks:
            t.cancel()
        if self.tasks:
            await asyncio.wait(self.tasks)


def _play(scene):
    """Run one scene. A scene that fails must still let its runners close, or the test hangs."""

    async def go():
        r = Runners()
        try:
            await scene(r)
        finally:
            await r.stop()

    asyncio.run(go())


async def _turns(n=10):
    for _ in range(n):
        await asyncio.sleep(0)


def test_a_second_remember_waits_until_the_old_runner_has_closed():
    async def scene(r):
        r.remember("one")
        await _turns()
        r.remember("two")
        await _turns()
        assert r.log == ["one opens"]
        r.close.set()
        await _turns()
        assert r.log == ["one opens", "one closed", "two opens"]

    _play(scene)


def test_a_third_remember_still_waits_for_the_FIRST_runner():
    """The second one ends at once, because it only waited. The first one still has its files open."""

    async def scene(r):
        r.remember("one")
        await _turns()
        two = r.remember("two")
        await _turns()
        r.remember("three")
        await _turns()
        assert two.cancelled() and r.log == ["one opens"]
        r.close.set()
        await _turns()
        assert r.log == ["one opens", "one closed", "three opens"]

    _play(scene)


def test_a_remember_straight_after_a_forget_waits_too():
    async def scene(r):
        r.remember("one")
        await _turns()
        r.forget()
        r.remember("two")
        await _turns()
        assert r.log == ["one opens"]
        r.close.set()
        await _turns()
        assert r.log == ["one opens", "one closed", "two opens"]

    _play(scene)


def test_another_device_does_not_wait():
    async def scene(r):
        r.remember("one")
        await _turns()
        r.forget()
        r.remember("other", addr="AA:BB:CC:DD:E0:11")
        await _turns()
        assert r.log == ["one opens", "other opens"]

    _play(scene)


def test_a_runner_that_has_ended_is_not_kept():
    async def go():
        ending = {}

        async def nothing():
            return None

        first, second = asyncio.create_task(nothing()), asyncio.create_task(asyncio.sleep(3600))
        await first
        capture._note_ending(ending, A, first)
        assert ending == {}
        capture._note_ending(ending, A, second)
        third = asyncio.create_task(asyncio.sleep(3600))
        second.cancel()
        await asyncio.wait({second})
        capture._note_ending(ending, A, third)
        assert ending == {A: {third}}
        third.cancel()

    asyncio.run(go())


def test_a_runner_that_does_not_end_is_named_and_the_new_one_keeps_waiting(monkeypatch, caplog):
    monkeypatch.setattr(capture, "_RUNNER_END_SAY_S", 0.01)

    async def scene(r):
        r.remember("one")
        await _turns()
        r.remember("two")
        await asyncio.sleep(0.1)
        assert r.log == ["one opens"]
        assert capture.STATUS["devices"]["Ring"]["last_error"] == "waits for the end of the runner before"
        said = [x for x in caplog.records if "has not ended" in x.getMessage()]
        assert len(said) > 1 and {x.levelno for x in said} == {logging.WARNING}
        assert said[0].getMessage().startswith("Ring: ")
        r.close.set()
        await _turns()
        assert r.log[-1] == "two opens"
        assert capture.STATUS["devices"]["Ring"]["last_error"] is None

    with caplog.at_level(logging.INFO, logger=capture.log.name):
        _play(scene)


def test_a_runner_with_nothing_before_it_leaves_the_card_alone():
    async def go():
        ran = []

        async def run():
            ran.append(1)

        await capture.start_in_turn({}, A, "Quiet", run)
        assert ran == [1] and "Quiet" not in capture.STATUS["devices"]

    asyncio.run(go())


@pytest.mark.sets_capture_events
@pytest.mark.parametrize("forget_first", [False, True], ids=["remember twice", "forget, then remember"])
def test_the_daemon_never_has_two_runners_of_one_device_open(tmp_path, monkeypatch, forget_first):
    """The same through `main()`: its Remember and Forget hand the ending runner on."""
    import sys

    import webmon
    import yaml

    dev = {
        "name": "Ring",
        "vendor": "Wellue",
        "model": "O2Ring-S",
        "device_id": "MADEUP",
        "address": A,
        "streams": ["spo2"],
    }
    cfgp = tmp_path / "config.yaml"
    cfgp.write_text(yaml.safe_dump({"root": str(tmp_path), "web": {"host": "127.0.0.1"}, "devices": [dev]}))

    async def none(*_a, **_k):
        return None

    for name in ("status_loop", "adapter_watchdog", "rssi_poller", "clock_watchdog", "host_clock_poller"):
        monkeypatch.setattr(capture, name, none)

    async def hci(_mac, refresh=False):
        return "hci2"

    monkeypatch.setattr(capture.link_rssi, "resolve_hci", hci)
    opened, most = set(), []

    async def ring(_dev, _root):
        me = object()
        opened.add(me)
        most.append(len(opened))
        try:
            await asyncio.sleep(3600)
        finally:
            await asyncio.sleep(0.02)
            opened.discard(me)

    monkeypatch.setattr(capture, "run_oxyii", ring)
    calls = {}

    def make_app(_bus, _cfg, _path, _adapter, _status, spawn, **kw):
        calls.update(spawn=spawn, forget=kw["forget_device"])
        return "APP"

    class Web:
        async def cleanup(self):
            return None

    async def start(_app, _host, _port):
        await asyncio.sleep(0.02)
        if forget_first:
            calls["forget"](A)
        calls["spawn"](dev)
        await asyncio.sleep(0.2)
        capture._STOP.set()
        return Web()

    monkeypatch.setattr(webmon, "make_app", make_app)
    monkeypatch.setattr(webmon, "start", start)
    monkeypatch.setattr(sys, "argv", ["capture.py", "--config", str(cfgp)])
    capture._STOP.clear()
    asyncio.run(capture.main())
    assert most == [1, 1]
