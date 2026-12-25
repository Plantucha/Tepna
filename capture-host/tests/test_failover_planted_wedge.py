# tepna-capture — tests/test_failover_planted_wedge.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""SEEN TO FAIL OVER, not assumed — the last item on the failover brief's Done-when list.

`failover_target` has been tested as a pure decision since P1.5, and `link_distress` tests the signal.
Neither drives the LADDER. This plants a wedge on the pinned radio and asserts the whole path: the
recovery ladder escalates, a healthy spare is chosen, the process-wide pin actually MOVES, the
sensors are re-bonded there, and the switch leaves an EVENT carrying its cause.

🔴 WHY AN END-TO-END TEST AND NOT MORE UNIT TESTS. Every piece of this was already covered
individually and the wiring between them still had a hole — `_set_active_adapter` moves a process
global that nothing asserted, and the event emission was added blind. A ladder whose rungs are each
tested but which was never climbed is the shape this repo keeps finding.
"""

import capture
import pytest
from test_capture_runners import _dev, _run, _stop_after

PINNED = "AA:BB:CC:DD:E0:24"  # Sena — the radio we wedge
SPARE = "AA:BB:CC:DD:E0:38"  # Intel — up, addressable, not pinned


@pytest.fixture(autouse=True)
def _isolate():
    capture._STOP.clear()
    capture._RADIO_EVENTS.clear()
    capture._SPARE_QUARANTINE.clear()  # a refusal is module state; it must not leak between tests
    capture.STATUS.pop("radio_switches", None)
    before = capture.ADAPTER
    yield
    capture.ADAPTER = before
    capture._STOP.clear()
    capture._RADIO_EVENTS.clear()
    capture._SPARE_QUARANTINE.clear()


def _wedge(monkeypatch, *, spares=((SPARE, True),), bond_ok=True, spare_responds=True):
    """Pin a radio, hold it DOWN, and offer `spares` to `list_adapters`.

    `spare_responds` is the SPARE's answer to the HCI round trip `_pick_live_spare` asks before
    migrating onto it. True is the healthy case these tests were written for; False plants the
    2026-09-11 failure — a radio that reads `UP RUNNING` and answers nothing. The PINNED radio's
    verdict stays `None` (undeterminable), which is what the real probe returns wherever `hciconfig`
    is absent, so the wedge these tests plant still comes from `_adapter_is_up` alone."""
    bonded = []

    async def hci():
        return "hci1"

    async def is_up(_h):
        return False  # the wedge: the pinned adapter is DOWN, every poll

    async def adapters():
        return [{"hci": "hci1", "mac": PINNED, "up": False}] + [
            {"hci": f"hci{i + 2}", "mac": m, "up": u} for i, (m, u) in enumerate(spares)
        ]

    async def responds(h):
        return None if h == "hci1" else spare_responds

    async def btctl(_script, timeout=6):
        return ""

    async def ensure_bonded(addr, mac, force=False):
        bonded.append((addr, mac))
        return bond_ok

    async def restart_radio():
        return None

    monkeypatch.setattr(capture, "adapter_hci", hci)
    monkeypatch.setattr(capture, "_adapter_is_up", is_up)
    monkeypatch.setattr(capture, "_adapter_responds", responds)
    monkeypatch.setattr(capture, "list_adapters", adapters)
    monkeypatch.setattr(capture.bonding, "_btctl", btctl)
    monkeypatch.setattr(capture.bonding, "ensure_bonded", ensure_bonded)
    monkeypatch.setattr(capture, "_restart_radio", restart_radio)
    return bonded


def _cfg(**over):
    w = {
        "enabled": True,
        "interval_sec": 1,
        "grace_checks": 1,
        "max_adapter_cycles": 1,
        "recover_checks": 1,
        "max_failovers": 3,
    }
    w.update(over)
    return {"watchdog": w, "devices": [_dev(name="H10")]}


def _run_watchdog(monkeypatch, cfg, polls=6):
    capture.STATUS["devices"]["H10"] = {
        "connected": False,
        "address": "AA:BB:CC:DD:E0:1A",
        "last_error": "TimeoutError",
    }
    _stop_after(monkeypatch, polls)
    _run(capture.adapter_watchdog(PINNED, cfg))


def test_a_planted_wedge_MIGRATES_the_pin_to_a_healthy_spare(monkeypatch):
    """The whole point: the process-wide pin has to actually move, because every device task resolves
    ADAPTER -> hciN fresh on each reconnect. Asserting the decision alone would pass against a
    failover that decided correctly and then changed nothing."""
    bonded = _wedge(monkeypatch)
    capture.ADAPTER = PINNED
    _run_watchdog(monkeypatch, _cfg())
    assert capture.ADAPTER == SPARE, "the ladder escalated but the pin never moved"
    assert bonded and bonded[0][1] == SPARE, "the sensors were not re-bonded on the spare"


def test_a_DEAF_spare_is_REFUSED_and_the_pin_stays_put(monkeypatch):
    """The 2026-09-11 radio, planted: `UP RUNNING` to the kernel, silent to an HCI round trip.

    Before the round trip the ladder migrated on the cached flag alone, so this box would have
    disconnected every wearable, re-bonded them and cut a hole in the recording to reach a radio that
    answers nothing — and then reset its own reset budget as though it had recovered. Staying on a
    wedged radio is not a good outcome; it is the LESS bad one, and it leaves the flap cap unspent."""
    bonded = _wedge(monkeypatch, spare_responds=False)
    capture.ADAPTER = PINNED
    _run_watchdog(monkeypatch, _cfg())
    assert capture.ADAPTER == PINNED, "migrated onto a radio that answered no HCI command"
    assert not any(mac == SPARE for _addr, mac in bonded), "re-bonded sensors onto a deaf radio"
    assert SPARE in capture._SPARE_QUARANTINE, "the deaf spare was not quarantined"


def test_L2_is_REFUSED_for_a_pin_bluez_cannot_address_and_the_episode_goes_to_L3(monkeypatch, caplog):
    """🔴 The rung that owns an absent pin must not be the rung that cannot reach it.

    `absent_pin_action` hands a poll where the pin is absent AND wedged to the ladder as
    `ladder-owns-it`. L2 power-cycles through `select <addr>`, which aims at the wedged radio only
    while BlueZ LISTS that address; otherwise bluetoothctl falls through to the DEFAULT controller, so
    the rung would cycle a HEALTHY radio and then reset its own budget as though it had tried
    (Tern batch 32 row A3). L2 is refused, and L3 re-points the pin instead.

    `max_adapter_cycles=3` is the point: with a budget in hand the old code power-cycled three times
    before it ever reached the spare, and every one of those cycles hit the wrong radio."""
    bonded = _wedge(monkeypatch)
    scripts = []

    async def rec(script, timeout=6):
        scripts.append(script)
        return ""

    async def unlisted(_mac):
        return False

    monkeypatch.setattr(capture.bonding, "_btctl", rec)
    monkeypatch.setattr(capture.bonding, "bluez_lists", unlisted)
    capture.ADAPTER = PINNED
    _run_watchdog(monkeypatch, _cfg(max_adapter_cycles=3))
    assert not any("power" in sc for sc in scripts), f"power-cycled a radio `select` could not aim at: {scripts!r}"
    assert capture.ADAPTER == SPARE, "L2 was refused and L3 never ran — the pin stayed on a dead radio"
    assert bonded and bonded[0][1] == SPARE, "the sensors were not re-bonded on the spare"
    ev = (capture.STATUS.get("radio_switches") or [])[-1]
    assert "could not aim" in (ev["detail"] or ""), (
        f"the event claims power-cycles that never happened: {ev['detail']!r}"
    )
    assert any("REFUSING the L2 power-cycle" in r.message for r in caplog.records), "the refusal was taken in silence"


def test_the_switch_leaves_an_EVENT_carrying_its_cause(monkeypatch):
    """A `log.critical` is not a surface. Radio churn has to reach something that survives the night."""
    _wedge(monkeypatch)
    capture.ADAPTER = PINNED
    _run_watchdog(monkeypatch, _cfg())
    evs = capture.STATUS.get("radio_switches") or []
    assert evs, "a failover happened and left no event"
    ev = evs[-1]
    assert ev["from"] == PINNED and ev["to"] == SPARE
    assert ev["cause"] == "wedged" and "ladder spent" in (ev["detail"] or "")


def test_the_event_records_where_it_came_FROM_not_where_it_went(monkeypatch):
    """🔴 `adapter_mac` is reassigned inside the try, so an event built after the repoint would report
    the spare as both endpoints — a switch log that cannot tell you which radio failed."""
    _wedge(monkeypatch)
    capture.ADAPTER = PINNED
    _run_watchdog(monkeypatch, _cfg())
    ev = (capture.STATUS.get("radio_switches") or [])[-1]
    assert ev["from"] != ev["to"], "the event lost the radio it failed away from"


def test_NO_HEALTHY_SPARE_means_no_switch_and_no_event(monkeypatch):
    """A down spare is no spare. Moving onto an adapter we could not confirm UP is worse than staying
    on the wedged one, and it must not be reported as a recovery either."""
    _wedge(monkeypatch, spares=((SPARE, False),))
    capture.ADAPTER = PINNED
    _run_watchdog(monkeypatch, _cfg())
    assert capture.ADAPTER == PINNED, "failed over onto an adapter that was not up"
    assert not (capture.STATUS.get("radio_switches") or [])


def test_failover_DISABLED_by_config_does_not_switch(monkeypatch):
    _wedge(monkeypatch)
    capture.ADAPTER = PINNED
    _run_watchdog(monkeypatch, _cfg(failover=False))
    assert capture.ADAPTER == PINNED and not (capture.STATUS.get("radio_switches") or [])


def test_a_FAILED_re_bond_does_not_abort_the_migration(monkeypatch):
    """The spare is already pinned by then. Refusing to finish because one bond failed would leave the
    box on a radio nothing is bonded to — worse than the wedge."""
    _wedge(monkeypatch, bond_ok=False)
    capture.ADAPTER = PINNED
    _run_watchdog(monkeypatch, _cfg())
    assert capture.ADAPTER == SPARE
    assert capture.STATUS.get("radio_switches") or [], "the switch happened but was not recorded"


# ── the CPAP's dedicated radio is not collateral ──────────────────────────────────────────────────
# `config.example.yaml` calls `cpap.ble_stream.adapter` "the FREE radio — never the one the wearables
# capture on", and the split exists for 2.4 GHz coexistence (measured 2026-07-26: a transmitter beside
# recording sensors cost 5-7 dB and 17 reconnects across three devices). Until `reserved` was wired,
# a wedged wearable radio failed over ONTO that free radio by first-match ordering — silently
# re-creating the contention the split prevents, with nothing in the log naming it.
_WEARABLE = "00:1A:7D:AA:AA:AA"
_CPAP = "28:0C:50:BB:BB:BB"
_SPARE = "AA:BB:CC:DD:EE:FF"


def _ad(mac, hci, up=True):
    return {"mac": mac, "hci": hci, "up": up}


def _three():
    return [_ad(_WEARABLE, "hci0"), _ad(_CPAP, "hci1"), _ad(_SPARE, "hci2")]


def test_THE_CPAP_RADIO_IS_NOT_TAKEN_WHILE_ANY_OTHER_SPARE_EXISTS():
    got = capture.failover_target(_WEARABLE, _three(), reserved=(_CPAP,))
    assert got == _SPARE, f"failover took a reserved radio with {_SPARE} sitting free"


def test_A_RESERVATION_WORKS_WHETHER_CONFIGURED_AS_A_MAC_OR_AN_hciN():
    # `cpap.ble_stream.adapter` may legitimately be either form — the config's own comment prefers a
    # MAC because hci indices re-enumerate, but a bare hciN is still valid and must protect the same
    # radio. A reservation that understood only one form would silently protect nothing.
    assert capture.failover_target(_WEARABLE, _three(), reserved=("hci1",)) == _SPARE
    assert capture.failover_target(_WEARABLE, _three(), reserved=(_CPAP.lower(),)) == _SPARE


def test_IT_IS_A_PREFERENCE_NOT_A_PROHIBITION_WHEN_NOTHING_ELSE_IS_LEFT():
    """In extremis, commandeering the CPAP radio is the RIGHT trade — the wearables are the primary
    signal and the CPAP live stream is off by default. Refusing outright would trade a recoverable
    capture for a tidy rule. What must not happen is taking it *silently*."""
    only = [_ad(_WEARABLE, "hci0"), _ad(_CPAP, "hci1")]
    assert capture.failover_target(_WEARABLE, only, reserved=(_CPAP,)) == _CPAP


def test_A_DOWN_RESERVED_RADIO_IS_STILL_NO_SPARE():
    only = [_ad(_WEARABLE, "hci0"), _ad(_CPAP, "hci1", up=False)]
    assert capture.failover_target(_WEARABLE, only, reserved=(_CPAP,)) is None


def test_WITHOUT_A_RESERVATION_THE_OLD_BEHAVIOUR_IS_UNCHANGED():
    # The parameter defaults to empty, so every existing caller and every prior expectation holds.
    assert capture.failover_target(_WEARABLE, _three()) == _CPAP


def test_AN_EMPTY_OR_NONE_RESERVATION_IS_NOT_A_RESERVATION():
    # `cpap.ble_stream.adapter` is absent on a box with no CPAP; a None must not become a reservation
    # of the empty string and quietly hold back a radio whose mac failed to parse.
    assert capture.failover_target(_WEARABLE, _three(), reserved=()) == _CPAP
    assert capture.failover_target(_WEARABLE, _three(), reserved=(None, "")) == _CPAP


def test_COMMANDEERING_THE_CPAP_RADIO_IS_ANNOUNCED_NOT_QUIET(monkeypatch, caplog):
    """The end-to-end of the branch that used to happen by accident.

    Wearable radio wedged, and the CPAP's reserved radio is the ONLY spare. Taking it is the right
    trade — the wearables are the primary signal — but it must be SAID, because from this moment the
    two share one radio and the 2.4 GHz contention the split exists to prevent is back."""
    import logging

    _wedge(monkeypatch, spares=((_CPAP, True),))
    cfg = _cfg()
    cfg["cpap"] = {"ble_stream": {"adapter": _CPAP}}
    with caplog.at_level(logging.CRITICAL, logger="tepna-capture"):
        _run_watchdog(monkeypatch, cfg)

    assert capture.ADAPTER == _CPAP, "the only available spare was not taken"
    msgs = " ".join(r.getMessage() for r in caplog.records)
    assert "RESERVED radio" in msgs, (
        "a dedicated radio was commandeered with nothing in the log naming it — which is exactly the "
        "silence this change exists to end"
    )
    assert "contention" in msgs


def test_A_PLAIN_FAILOVER_DOES_NOT_CLAIM_A_RADIO_WAS_COMMANDEERED(monkeypatch, caplog):
    # The mirror: taking an ordinary spare must NOT emit the reserved warning, or the message stops
    # meaning anything the night it matters.
    import logging

    _wedge(monkeypatch, spares=((SPARE, True),))
    cfg = _cfg()
    cfg["cpap"] = {"ble_stream": {"adapter": _CPAP}}
    with caplog.at_level(logging.CRITICAL, logger="tepna-capture"):
        _run_watchdog(monkeypatch, cfg)

    assert capture.ADAPTER == SPARE
    assert "RESERVED radio" not in " ".join(r.getMessage() for r in caplog.records)


# ── the DISTRESS cause (part (a), 2026-09-01) — same dance, different decision ──────────────────────
# The adapter is UP and answering — nothing wedged — and simply cannot hold its links: the 08-29 ring
# storm shape. The verdict that may move the pin is the ADAPTER-level fold (≥2 rated links distressed
# together), gated behind `watchdog.distress_failover` DEFAULT OFF. Three behaviors, each the
# inverse of a way this could go wrong.


def _healthy(monkeypatch, *, spares=((SPARE, True),)):
    """A clean radio: every poll healthy, a spare on offer. The wedge never fires."""
    bonded = []

    async def hci():
        return "hci1"

    async def is_up(_h):
        return True

    async def adapters():
        return [{"mac": PINNED, "up": True}] + [{"mac": m, "up": u} for m, u in spares]

    async def btctl(_script, timeout=6):
        return ""

    async def ensure_bonded(addr, mac, force=False):
        bonded.append((addr, mac))
        return True

    monkeypatch.setattr(capture, "adapter_hci", hci)
    monkeypatch.setattr(capture, "_adapter_is_up", is_up)
    monkeypatch.setattr(capture, "list_adapters", adapters)
    monkeypatch.setattr(capture.bonding, "_btctl", btctl)
    monkeypatch.setattr(capture.bonding, "ensure_bonded", ensure_bonded)
    return bonded


def _distress_scan(monkeypatch, verdicts, *, on_adapter=PINNED):
    """ADAPTER-AWARE, like the real scan: `_LINK_DISTRESS_SEEN` is keyed `(adapter, device)`, so
    after a switch the new adapter's histories start EMPTY and the verdicts go absent — that keying,
    the 900 s hysteresis, and `max_failovers` are the three flap brakes. An adapter-blind fake
    bypasses all three and manufactures a ping-pong the production scan cannot produce in one poll
    (measured while writing this test: two opposite switches in four polls). The fake must model the
    keying or it tests a machine that does not exist."""

    def fake(adapter_mac, devices, baselines, now_s):
        return dict(verdicts) if adapter_mac == on_adapter else {}

    monkeypatch.setattr(capture, "link_distress_scan", fake)


def _run_healthy_watchdog(monkeypatch, cfg, polls=4):
    capture.STATUS["devices"]["H10"] = {"connected": True, "address": "AA:BB:CC:DD:E0:1A"}
    _stop_after(monkeypatch, polls)
    _run(capture.adapter_watchdog(PINNED, cfg))


def test_ADAPTER_LEVEL_DISTRESS_migrates_the_pin_when_armed(monkeypatch):
    """Two rated links distressed together + the flag on → the same migration the wedge takes, with
    the event naming the cause, the links, and the worst link's numbers."""
    bonded = _healthy(monkeypatch)
    _distress_scan(
        monkeypatch,
        {
            "Ring": {"state": "distressed", "observed": 13.7, "band": 8.0, "detail": "over band"},
            "H10": {"state": "distressed", "observed": 9.1, "band": 8.0, "detail": "over band"},
        },
    )
    _run_healthy_watchdog(monkeypatch, _cfg(distress_failover=True))
    assert capture.ADAPTER == SPARE, "the pin must move on an armed adapter-level verdict"
    assert bonded, "the sensors must be re-bonded on the spare"
    (ev,) = capture._RADIO_EVENTS[-1:]
    assert ev["cause"] == "reconnect-rate" and ev["to"] == SPARE
    assert "Ring" in ev["device"] and "H10" in ev["device"]
    assert ev["observed_per_h"] == 13.7, "the worst link's numbers must ride the event"
    assert "adapter-wide" in ev["detail"]


def test_DEFAULT_OFF_means_report_only_however_distressed(monkeypatch):
    """🔴 THE PIN THIS UNIT SHIPS UNDER. Absent flag = report-only: the fold is published (visible in
    /api/state) and NOTHING moves — arming is the owner's, against the brief's pre-stated criterion."""
    _healthy(monkeypatch)
    _distress_scan(
        monkeypatch,
        {
            "Ring": {"state": "distressed", "observed": 13.7, "detail": "over band"},
            "H10": {"state": "distressed", "observed": 9.1, "detail": "over band"},
        },
    )
    _run_healthy_watchdog(monkeypatch, _cfg())  # no distress_failover key at all — the default
    assert capture.ADAPTER != SPARE, "an unarmed verdict must not switch"
    assert capture._RADIO_EVENTS == []
    av = capture.STATUS.get("radio_distress_adapter") or {}
    assert av.get("state") == "distressed", "report-only still means REPORTED"


def test_ARMED_DISTRESS_with_NO_SPARE_reports_and_stays_put(monkeypatch):
    """The armed verdict with nowhere to go: no switch, no event, no crash — and the report still
    stands, because a verdict that evaporates when it cannot act is the silent-healing shape from
    the opposite direction."""
    _healthy(monkeypatch, spares=())
    _distress_scan(
        monkeypatch,
        {
            "Ring": {"state": "distressed", "observed": 13.7, "detail": "over band"},
            "H10": {"state": "distressed", "observed": 9.1, "detail": "over band"},
        },
    )
    _run_healthy_watchdog(monkeypatch, _cfg(distress_failover=True))
    assert capture.ADAPTER != SPARE and capture._RADIO_EVENTS == []
    assert (capture.STATUS.get("radio_distress_adapter") or {}).get("state") == "distressed"


def test_ONE_distressed_link_does_not_switch_even_armed(monkeypatch):
    """The corroboration rule, end to end: a single storming link is a device/link pathology that
    moves with the device — relocating the healthy siblings for it is the category mismatch the
    per-device verdicts stayed report-only to avoid."""
    _healthy(monkeypatch)
    _distress_scan(
        monkeypatch,
        {
            "Ring": {"state": "distressed", "observed": 13.7, "detail": "over band"},
            "H10": {"state": "ok", "observed": 0.2, "detail": "within band"},
        },
    )
    _run_healthy_watchdog(monkeypatch, _cfg(distress_failover=True))
    assert capture.ADAPTER != SPARE and capture._RADIO_EVENTS == []
    av = capture.STATUS.get("radio_distress_adapter") or {}
    assert av.get("state") == "ok" and "device-local" in (av.get("detail") or "")


# ── the ABSENT-PIN cause (residue 2026-11-01-a-vanished-radio-reconnects-on-the-bluez-default) ──────
# The pinned radio LEAVES THE BUS: a pulled dongle, or a Zephyr board that came back on a new ttyACM.
# `adapter_hci()` degrades to the BlueZ default on every reconnect and the owner keeps that degrade,
# so the sensors keep streaming — which is exactly why no pre-existing signal fires. The wedge rung
# needs `not any_streaming`, and the distress fold needs rated links over band. Measured on vigil
# 2026-10-26: the wearables took the CPAP's reserved radio and no commandeer line printed.


@pytest.mark.parametrize(
    "over,expected",
    [
        ({"pin_configured": False}, None),
        ({"pin_resolved": True}, None),
        ({"wedged": True}, "ladder-owns-it"),
        ({"armed": False}, "disarmed"),
        ({"failovers": 3}, "budget-spent"),
        ({}, "migrate"),
    ],
)
def test_absent_pin_action_names_every_outcome(over, expected):
    """Each outcome is NAMED, and the order of the guards is the point: a wedge outranks arming, and
    arming outranks the budget. A bare boolean could not say which of the four held."""
    base = {
        "pin_configured": True,
        "pin_resolved": False,
        "wedged": False,
        "armed": True,
        "failovers": 0,
        "max_failovers": 3,
    }
    assert capture.absent_pin_action(**{**base, **over}) == expected


def test_every_absent_pin_outcome_has_a_sentence(monkeypatch):
    """The rising-edge line reads `ABSENT_PIN_SAID[_absent]`, so a new outcome with no sentence would
    raise inside the watchdog rather than print a worse line. This is the guard for that."""
    named = set(capture.ABSENT_PIN_SAID)
    reached = set()
    for over in ({"wedged": True}, {"armed": False}, {"failovers": 3}, {}):
        base = {
            "pin_configured": True,
            "pin_resolved": False,
            "wedged": False,
            "armed": True,
            "failovers": 0,
            "max_failovers": 3,
        }
        reached.add(capture.absent_pin_action(**{**base, **over}))
    assert reached == named, "every reachable outcome must carry a sentence, and no sentence may be dead"


def _absent(monkeypatch, *, spares=((SPARE, True),), resolves_after=None):
    """The pin VANISHES: `adapter_hci()` resolves nothing, and the vanished radio is not enumerated.

    `resolves_after` makes the pin come BACK after that many polls, which is how the rising-edge
    latch gets tested — a latch that never clears says nothing about the second episode."""
    bonded = []
    polls = {"n": 0}

    async def hci():
        polls["n"] += 1
        if resolves_after is not None and polls["n"] > resolves_after:
            return "hci1"
        return None

    async def is_up(_h):
        return True

    async def adapters():
        return [{"mac": m, "up": u} for m, u in spares]

    async def btctl(_script, timeout=6):
        return ""

    async def ensure_bonded(addr, mac, force=False):
        bonded.append((addr, mac))
        return True

    monkeypatch.setattr(capture, "adapter_hci", hci)
    monkeypatch.setattr(capture, "_adapter_is_up", is_up)
    monkeypatch.setattr(capture, "list_adapters", adapters)
    monkeypatch.setattr(capture.bonding, "_btctl", btctl)
    monkeypatch.setattr(capture.bonding, "ensure_bonded", ensure_bonded)
    return bonded


def _absent_lines(caplog):
    return [r.getMessage() for r in caplog.records if "ABSENT from the bus" in r.getMessage()]


def test_ABSENT_PIN_migrates_onto_a_CHOSEN_spare_when_armed(monkeypatch, caplog):
    """The fix. The degrade stays, but the radio the night lands on is now a DECISION: picked from the
    live roster, past the reservation and the cooldown, recorded as an event that outlives the night."""
    caplog.set_level("INFO")
    bonded = _absent(monkeypatch)
    _run_healthy_watchdog(monkeypatch, _cfg(absent_pin_failover=True))
    assert capture.ADAPTER == SPARE, "an armed absent pin must be re-pointed at a live spare"
    assert bonded, "the sensors must be re-bonded on the spare"
    (ev,) = [e for e in capture._RADIO_EVENTS if e["cause"] == "pin-absent"]
    assert ev["to"] == SPARE and ev["from"] == PINNED
    assert PINNED in ev["detail"], "the event must name the radio that left"


def test_ABSENT_PIN_DEFAULT_IS_ARMED_so_an_UNCONFIGURED_box_migrates(monkeypatch, caplog):
    """🔴 THE PIN THIS SHIPS UNDER, AND THE OWNER CHOSE IT. Board #2912, 2026-11-02: arm the failover
    now. This unit proposed report-only and the owner overruled it, so a box that configures nothing
    migrates onto a chosen spare. The key's ABSENCE is what this pins — `test_..._when_armed` above
    already covers an explicit `true`, and the two must not drift apart."""
    caplog.set_level("INFO")
    _absent(monkeypatch)
    _run_healthy_watchdog(monkeypatch, _cfg())
    assert capture.ADAPTER == SPARE, "an unconfigured box must migrate — the owner armed this switch"
    assert [e["cause"] for e in capture._RADIO_EVENTS] == ["pin-absent"], "one named switch event"
    # The fake leaves the SPARE unresolvable too, so a later poll opens a SECOND episode about the
    # new pin. That is the harness, not a flap, and the single switch event above is what bounds it.
    assert "chosen spare" in _absent_lines(caplog)[0], "the first line must name what it did"


def test_ABSENT_PIN_DISARMED_BY_CONFIG_is_report_only_and_says_so_ONCE(monkeypatch, caplog):
    """The one way back to report-only is an explicit `false`, now that the owner has armed the
    default. The silence is what this holds: one critical line per episode, not a line every 25 s
    and not the nothing that ran the 2026-10-26 night."""
    caplog.set_level("INFO")
    _absent(monkeypatch)
    _run_healthy_watchdog(monkeypatch, _cfg(absent_pin_failover=False))
    assert capture.ADAPTER != SPARE, "an unarmed decision must not move the pin"
    assert [e for e in capture._RADIO_EVENTS if e["cause"] == "pin-absent"] == []
    said = _absent_lines(caplog)
    assert len(said) == 1, f"one line per episode over four polls, got {len(said)}"
    assert "report-only" in said[0], "the line must name why nothing moved"


def test_ABSENT_PIN_ARMED_with_NO_SPARE_reports_and_stays_put(monkeypatch, caplog):
    """Armed with nowhere to go. No switch, no event, no crash — and the report still stands, because
    a decision that evaporates when it cannot act is the silent-healing shape from the other side."""
    caplog.set_level("INFO")
    _absent(monkeypatch, spares=())
    _run_healthy_watchdog(monkeypatch, _cfg(absent_pin_failover=True))
    assert capture.ADAPTER != SPARE
    assert [e for e in capture._RADIO_EVENTS if e["cause"] == "pin-absent"] == []
    assert len(_absent_lines(caplog)) == 1


def test_ABSENT_PIN_LATCH_CLEARS_when_the_radio_comes_back(monkeypatch, caplog):
    """A replugged board resolves again, so the latch must clear. Otherwise the second episode of the
    night is silent, which is the defect this whole unit is about."""
    caplog.set_level("INFO")
    _absent(monkeypatch, resolves_after=1)
    _run_healthy_watchdog(monkeypatch, _cfg(absent_pin_failover=False))
    assert len(_absent_lines(caplog)) == 1, "it spoke for the first episode"
    assert capture.ADAPTER != SPARE, "report-only holds the pin, so the latch is what this measures"


def test_ABSENT_PIN_defers_to_the_LADDER_when_nothing_is_streaming(monkeypatch, caplog):
    """Two owners for one radio is how a reset races a migration. With no device streaming the wedge
    rung fires, so this cause stands down and says which owner has it."""
    caplog.set_level("INFO")
    _absent(monkeypatch)
    capture.STATUS["devices"]["H10"] = {"connected": False, "address": "AA:BB:CC:DD:E0:1A"}
    _stop_after(monkeypatch, 4)
    _run(capture.adapter_watchdog(PINNED, _cfg(absent_pin_failover=True)))
    assert [e for e in capture._RADIO_EVENTS if e["cause"] == "pin-absent"] == []
    said = _absent_lines(caplog)
    assert len(said) == 1 and "recovery ladder" in said[0], "it must name the ladder as the owner"


# ── a pinned radio that is UP in the kernel and that BlueZ does not list (vigil 2026-12-24) ───────
def _unlisted(monkeypatch, answers, *, only=None):
    """A clean radio by every kernel probe. `answers` is what BlueZ says of the pin on each poll, the
    last one repeated; `only` names the radios the answers hold for, and each other radio is listed."""
    bonded = _healthy(monkeypatch)
    left = list(answers)

    async def adapters():
        return [{"mac": PINNED, "up": True, "hci": "hci1"}, {"mac": SPARE, "up": True, "hci": "hci2"}]

    async def responds(_h):
        return True

    async def radio_unlisted(hci):
        if hci not in (only or ("hci1",)):
            return False
        return left.pop(0) if len(left) > 1 else left[0]

    monkeypatch.setattr(capture, "list_adapters", adapters)
    monkeypatch.setattr(capture, "_adapter_responds", responds)
    monkeypatch.setattr(capture.bonding, "radio_unlisted", radio_unlisted)
    return bonded


def _pin_events():
    return [e for e in capture._RADIO_EVENTS if e["cause"] == "pin-absent"]


def test_a_pin_BLUEZ_DOES_NOT_LIST_migrates_though_every_kernel_probe_reads_healthy(monkeypatch, caplog):
    caplog.set_level("INFO")
    bonded = _unlisted(monkeypatch, [True])
    _run_healthy_watchdog(monkeypatch, _cfg(grace_checks=2))
    assert capture.ADAPTER == SPARE and bonded
    ev = _pin_events()[0]
    assert ev["from"] == PINNED and ev["to"] == SPARE
    assert "not listed by BlueZ" in ev["detail"]
    said = [r.getMessage() for r in caplog.records if "BlueZ does not list it" in r.getMessage()]
    assert len(said) == 1 and PINNED in said[0]
    assert _absent_lines(caplog) == [], "the radio is on the bus, so the line must not say it left"


def test_ONE_poll_without_the_pin_in_BlueZ_moves_nothing(monkeypatch, caplog):
    """A bluetoothd restart empties the list for a moment, so the misses must be in a row."""
    caplog.set_level("INFO")
    _unlisted(monkeypatch, [True, False, True, False])
    _run_healthy_watchdog(monkeypatch, _cfg(grace_checks=2))
    assert capture.ADAPTER != SPARE and _pin_events() == []


def test_an_UNKNOWN_answer_is_not_a_miss(monkeypatch):
    _unlisted(monkeypatch, [None])
    _run_healthy_watchdog(monkeypatch, _cfg(grace_checks=1))
    assert _pin_events() == []


def test_an_UNKNOWN_answer_between_two_misses_does_not_clear_the_count(monkeypatch):
    _unlisted(monkeypatch, [True, None, True, False])
    _run_healthy_watchdog(monkeypatch, _cfg(grace_checks=2))
    assert len(_pin_events()) == 1


def test_the_count_starts_again_on_the_new_radio(monkeypatch):
    """The spare is missing for one poll after the move. One miss is below the grace of two."""
    seen = {"hci2": 0}
    _unlisted(monkeypatch, [True])
    pinned_now = capture.adapter_hci

    async def hci():
        return "hci2" if capture.ADAPTER == SPARE else await pinned_now()

    async def radio_unlisted(h):
        if h == "hci1":
            return True
        seen["hci2"] += 1
        return seen["hci2"] == 2  # call 1 is the check of the spare; call 2 is the first poll on it

    monkeypatch.setattr(capture, "adapter_hci", hci)
    monkeypatch.setattr(capture.bonding, "radio_unlisted", radio_unlisted)
    _run_healthy_watchdog(monkeypatch, _cfg(grace_checks=2), polls=6)
    assert seen["hci2"] >= 3, "the watchdog must have polled the new radio"
    assert [(e["from"], e["to"]) for e in _pin_events()] == [(PINNED, SPARE)]


def test_a_SPARE_that_BlueZ_does_not_list_is_not_taken(monkeypatch, caplog):
    caplog.set_level("INFO")
    _unlisted(monkeypatch, [True], only=("hci1", "hci2"))
    _run_healthy_watchdog(monkeypatch, _cfg(grace_checks=1))
    assert capture.ADAPTER != SPARE and _pin_events() == []
    assert SPARE in capture._SPARE_QUARANTINE
    assert any("reads UP but BlueZ does not list it" in r.getMessage() for r in caplog.records)
