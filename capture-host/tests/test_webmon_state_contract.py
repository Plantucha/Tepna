# tepna-capture — tests/test_webmon_state_contract.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""`GET /api/state` — the WHOLE body, field by field.

`/api/state` is the monitor's only source of truth: every card, dot and number in `monitor.html` is a
field of this response, and the daemon is the only writer. The tests next door assert a handful of them
(`name`, `connected`, `battery`, `rssi`, `link_epoch`) and prove the projection works. What they leave
free is every OTHER key — and the mutation audit measured the size of that gap: 50 surviving mutants in
`_remembered` alone, each one renaming a `status` lookup so the field silently becomes `null`.

That failure is invisible from the daemon's side. Nothing raises; the key is simply absent from the
dict `status` publishes, `.get()` answers `None`, and the card renders empty as though the device had
never reported. `worn`, `charging`, `clock_skew_sec` and `pull_progress` are exactly the fields where an
empty reading is indistinguishable from a real one.

So this asserts the projection as a CONTRACT: the exact key set, and every value round-tripped from a
status block where no two fields share a value — because a test whose fixture uses `True` twice cannot
tell two transposed fields apart.
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from tests.test_webmon_api import _mk, _serve, telemetry, webmon  # noqa: E402

# Every value distinct, and distinct from the CONFIG values below — a transposition has to change
# something for a test to be able to see it.
FULL_STATUS = {
    "presence": "pres_present",
    "presence_reason": "2 sightings >= 2",
    "presence_witness": "stops at probe_attempted (3/10)",
    "connected": True,
    # PER-DEVICE-ADAPTER-PINNING §3.5. The two values DIVERGE here on purpose: config pinned one
    # radio and a failover moved the device to another, which is the one case the pair exists for.
    # A test that left both absent proved only that the keys exist, and a projection that dropped
    # the value would have passed it (Shrike ABS-gate 1035).
    "adapter_pinned": "AA:AA:AA:AA:AA:AA",
    "adapter_effective": "AA:BB:CC:DD:E0:1A",
    # `adapter_pin_spec` stays OUT of this dict: it is non-null only beside a NULL `adapter_pinned`,
    # so a value here would state a combination the resolver cannot produce. Its own test below
    # reads it from a status of its own.
    "battery": 88,
    "rssi": -55,
    "clock_synced": True,
    "device_time": "2026-08-02 14:31:07",
    "clock_skew_sec": -1.25,
    "pull_progress": {"done": 3, "total": 7, "pct": 42},
    "link_epoch": 7,
    "worn": True,
    "worn_why": "worn per hr-contact-bit",
    "worn_optical": False,
    "worn_optical_why": "not worn per ambient-stability",
    "charging": True,
    "charging_why": "rising",
    "last_error": "gatt write failed",
    # The ring's readable clock + gated settings (2026-08-19) — values distinct from everything above.
    "ring_rtc_offset_s": -1.3,
    "ring_rtc_read": "2026-08-19T21:56:12",
    "ring_rtc_push": "2026-08-19T21:56:03",
    "ring_config": {"brightness": 2, "motor": 61},
    "ring_config_verdict": "brightness=2 applied",
    "ring_buzz_at": "2026-08-19T22:41:03.117",
    "ring_rtc_reset_suspect": "2026-08-20T05:02:11",
    # Who answered 0xE1 (audit §6.2 Mitigation C, 2026-09-05): the wire serial, firmware, and the verdict.
    "ring_serial": "2592302100",
    "ring_firmware": "2D010002",  # DEPRECATED alias — the branch code
    "ring_branch_code": "2D010002",
    "ring_firmware_version": "1.13.1.0",  # the two COEXIST on one ring (§3c)
    "ring_identity_mismatch": "connected peer reports '2592302100', config expects '2592399999'",
    # Clause 2: the RUN of connects that answered identity and served nothing, and its verdict.
    "auth_mode": "unknown",
    "auth_reason": "no OP_AUTH reply — encryption undetermined",
    "auth_unknown_links": 2,
    "ring_barren_connects": 3,
    "ring_barren_alert": "3 consecutive connects answered the identity query and delivered no frames",
    # The two OxyII lifecycle axes (charter G4). Journalled to OXYLIFE.csv and written to STATUS from
    # the first G4 night and forwarded by nobody for thirteen nights (2026-08-24 → 09-05).
    "oxy_lifecycle": "idle_unworn",
    "oxy_recording": "end_candidate",
    # The restart-storm block (capture.oxy_storm_status, 2026-09-05). Same class as the two axes
    # above: state the daemon owned and no reader could see.
    "oxy_storm": {
        "trips": ["2026-09-05T22:20:00"],
        "last_trip": "2026-09-05T22:20:00",
        "hold_until": "2026-09-05T22:45:00",
        "hold_remaining_s": 900,
        "restarts_in_window": 0,
        "restarts_total": 61,
    },
}

DEV = {
    "name": "H10",
    "vendor": "Polar",
    "model": "H10",
    "device_id": "12345678",
    "device_id_aliases": ["1234-5678"],
    "name_aliases": ["Polar H10 12345678"],
    "address": "AA:BB:CC:DD:EE:FF",
    "streams": ["ecg", "acc"],
    "rates": {},
}

# The projection's key set, in full. `rates` is deliberately NOT here: it is a config-only concern the
# monitor does not render, and adding it would be a new contract rather than an assertion about this one.
DEVICE_KEYS = {
    "name",
    "vendor",
    "model",
    "device_id",
    "device_id_aliases",
    "name_aliases",
    "address",
    "streams",
    "connected",
    # PER-DEVICE-ADAPTER-PINNING §3.5 — which radio config asked for, which one the device is on, and
    # the spec that resolved to nothing. Null for every device until a config pins one.
    "adapter_pinned",
    "adapter_effective",
    "adapter_pin_spec",
    "battery",
    "rssi",
    "clock_synced",
    "device_time",
    "clock_skew_sec",
    "pull_progress",
    # The measured verdict beside the live reading: the watchdog decides on the floor, so an operator
    # who can see only `clock_skew_sec` cannot explain a re-sync that disagrees with it.
    "clock_skew_floor_sec",
    "clock_skew_n",
    "clock_rate_ppm",
    "clock_rate_span_s",
    "clock_rate_windows",
    "link_epoch",
    "worn",
    "worn_why",
    "worn_optical",
    "worn_optical_why",
    "charging",
    "charging_why",
    "last_error",
    "clock_uncorrectable",
    "rate_unmet",
    # How many of this device's writes and disk syncs have FAILED. Declared here rather than by relaxing
    # the assertion, per the note below: a write-failing device looks healthy on every other field —
    # link up, rows climbing, rate nominal — so this is the only one that can say the night is being
    # lost. Zero on a healthy device; absent (None) before the daemon has reported.
    "flush_failures",
    # Its two siblings (RESOURCE-ORCHESTRATION-AUDIT-2026-09-05 S1/S2): `rows_lost` counts the ROWS a
    # write refused — the loss itself, not the flush that noticed it — and `fsync_max_ms` the slowest
    # disk barrier, off the event loop. `retry` is the runner's current
    # wait {attempt, why, wait_s, next_at_ms}, null outside one, so a backoff no longer reads as a dead link.
    "rows_lost",
    "fsync_max_ms",
    "retry",
    "clock_uncorrectable",
    "last_sample",
    # The ring's readable clock + gated settings (2026-08-19): the RTC-vs-host offset (GET_INFO [24:31]),
    # when it was read, the ring's own 0x00-read-back settings struct, and the last write's verdict.
    "ring_rtc_offset_s",
    "ring_rtc_read",
    # When the host last PUSHED its clock to the ring. The 0xC0 write is unacknowledged, so the
    # push and the agreement are two facts: `clock_synced` says a read agreed, this says we asked.
    # Without it the monitor cannot tell a clock we wrote and have not re-read from one we never
    # wrote, and those two draw the same empty pill.
    "ring_rtc_push",
    "ring_config",
    "ring_config_verdict",
    "ring_buzz_at",
    "ring_rtc_reset_suspect",
    # The ring's IDENTITY as the peer reported it (0xE1 wire serial + firmware) and the §6.2 Mitigation C
    # mismatch verdict. Added deliberately: a wrong ring streams SpO₂ like the right one, so every other
    # key here reads healthy — this is the only one that can say the link is the wrong device, and a
    # STATUS field this list omits is not published (the rule this file exists to enforce).
    "ring_serial",
    "ring_firmware",
    "ring_branch_code",
    "ring_firmware_version",
    "ring_identity_mismatch",
    # …and clause 2, which is the OTHER way that link can be wrong: it answers and serves nothing. The
    # count ships beside the verdict because a zero and an absent field are different facts.
    "ring_barren_connects",
    "ring_barren_alert",
    # The link's encryption verdict from the OP_AUTH reply. "unknown" is the COMMON case here — every
    # ring in this project stays silent on 0xFF — so it must reach the monitor rather than being an
    # absence that reads as clean.
    "auth_mode",
    "auth_reason",
    "auth_unknown_links",
    # The O2Ring PRESENCE axis and its §19 EXECUTION WITNESS (O2RING-AUTONOMOUS-HARVEST §19/§20).
    # Added to this contract DELIBERATELY rather than by relaxing the assertion: the key set IS the
    # monitor's contract, and §20 exists because a field that reaches `/api/state` and no further is
    # not exposed to anybody. `presence_witness` is the load-bearing one — it names where the §19
    # chain STOPS, so an armed-but-never-executed path cannot render as healthy.
    "presence",
    "presence_reason",
    "presence_witness",
    # The OxyII LINK axis (`_oxy_emit`) and RECORDING axis (`_rec_emit`) — charter G4's "liveness states
    # visible in STATUS". They WERE in STATUS; `/api/state` on the live daemon carried neither key
    # (2026-09-05), which is the exact failure the docstring above describes, thirteen nights long.
    "oxy_lifecycle",
    "oxy_recording",
    # The restart-storm hold's ONLY witness outside a log line — a hold that fires overnight is
    # otherwise reconstructable only by grepping the journal for a restart marker.
    "oxy_storm",
    # The last low-battery push (`alert_poller`): {pct, threshold, at}, null until one went out. The
    # Batteries card shows it so an operator can tell a cell that was reported from one that was not.
    "battery_alert",
}


def _state(tmp_path, devices, status):
    app, *_ = _mk(tmp_path, devices=devices, status=status)

    async def go(c):
        return await (await c.get("/api/state")).json()

    return _serve(app, go)


def test_a_device_projects_every_field_it_promises(tmp_path):
    d = _state(tmp_path, [DEV], {"H10": FULL_STATUS})["devices"][0]
    assert set(d) == DEVICE_KEYS, "the device projection's key set is the monitor's contract"
    # config half
    assert d["name"] == "H10" and d["vendor"] == "Polar" and d["model"] == "H10"
    assert d["device_id"] == "12345678"
    assert d["device_id_aliases"] == ["1234-5678"]
    assert d["name_aliases"] == ["Polar H10 12345678"]
    assert d["address"] == "AA:BB:CC:DD:EE:FF"
    assert d["streams"] == ["ecg", "acc"]
    # live half — every one read from `status`, and every one a field the UI renders
    assert d["connected"] is True
    assert d["adapter_pinned"] == "AA:AA:AA:AA:AA:AA"
    assert d["adapter_effective"] == "AA:BB:CC:DD:E0:1A", (
        "the radio the device is ON must arrive beside the one config asked for, or a failover is invisible"
    )
    assert d["battery"] == 88
    assert d["rssi"] == -55
    assert d["clock_synced"] is True
    assert d["device_time"] == "2026-08-02 14:31:07"
    assert d["clock_skew_sec"] == -1.25
    assert d["pull_progress"] == {"done": 3, "total": 7, "pct": 42}
    assert d["link_epoch"] == 7
    assert d["worn"] is True
    # PROVENANCE, not just the verdict. `worn` alone is a bare tri-state: on 2026-08-13 a desk
    # armband read True from its HR contact bit for ten hours with nothing saying where that came
    # from, or that the optical detector disagreed. These three must ARRIVE — a field published into
    # STATUS but not forwarded here is not published at all, and that failure is silent both ways.
    assert d["presence"] == "pres_present"
    assert d["presence_reason"] == "2 sightings >= 2"
    assert d["presence_witness"] == "stops at probe_attempted (3/10)", (
        "the witness must arrive as the SENTENCE, not as a chain the reader has to audit"
    )
    assert d["worn_why"] == "worn per hr-contact-bit"
    assert d["worn_optical"] is False, "the disagreeing opinion must reach the monitor, not just the log"
    assert d["worn_optical_why"] == "not worn per ambient-stability"
    assert d["charging"] is True
    assert d["charging_why"] == "rising"
    assert d["last_error"] == "gatt write failed"
    # The ring's clock and settings read-backs: published into STATUS by the oxyii session, and — the
    # rule this file exists to enforce — forwarded here or not published at all.
    assert d["ring_rtc_offset_s"] == -1.3
    assert d["ring_rtc_read"] == "2026-08-19T21:56:12"
    assert d["ring_rtc_push"] == "2026-08-19T21:56:03", (
        "the unacknowledged write must reach the monitor as its own fact, not as a sync claim"
    )
    assert d["ring_config"] == {"brightness": 2, "motor": 61}
    assert d["ring_config_verdict"] == "brightness=2 applied"
    assert d["ring_buzz_at"] == "2026-08-19T22:41:03.117"
    assert d["ring_rtc_reset_suspect"] == "2026-08-20T05:02:11"
    assert d["ring_serial"] == "2592302100" and d["ring_firmware"] == "2D010002"
    # the branch and the real version travel SEPARATELY now — the whole point of the row
    assert d["ring_branch_code"] == "2D010002" and d["ring_firmware_version"] == "1.13.1.0"
    assert d["ring_identity_mismatch"] == "connected peer reports '2592302100', config expects '2592399999'", (
        "the verdict must arrive as the SENTENCE the journal carries — the monitor draws it verbatim"
    )
    assert d["auth_mode"] == "unknown" and d["auth_unknown_links"] == 2
    assert d["auth_reason"].startswith("no OP_AUTH reply")
    assert d["ring_barren_connects"] == 3
    assert d["ring_barren_alert"].startswith("3 consecutive connects")
    # G4: both axes arrive as the state STRINGS the journal uses, so the monitor draws the same word
    # OXYLIFE.csv records — an operator can match the chip to the row.
    assert d["oxy_lifecycle"] == "idle_unworn"
    assert d["oxy_recording"] == "end_candidate"
    # Forwarded WHOLE, not flattened: the watcher repoints from a journal grep to `restarts_total`,
    # and the monitor needs `hold_remaining_s` beside the deadline.
    assert d["oxy_storm"]["restarts_total"] == 61
    assert d["oxy_storm"]["hold_remaining_s"] == 900
    assert d["oxy_storm"]["trips"] == ["2026-09-05T22:20:00"]


def test_an_unresolvable_adapter_pin_reaches_the_monitor_as_its_own_spec(tmp_path):
    """A pin that matched no radio is NOT the same fact as no pin at all.

    `device_adapter_pinned` answers None for an unresolvable spec, so the monitor sees the same null
    a device with no pin shows. `adapter_pin_spec` carries the spec that resolved to nothing, and the
    two readings call for opposite repairs: a typo in `adapters:`, or a deliberate inherit."""
    st = dict(FULL_STATUS, adapter_pinned=None, adapter_pin_spec="left")
    d = _state(tmp_path, [DEV], {"H10": st})["devices"][0]
    assert d["adapter_pinned"] is None
    assert d["adapter_pin_spec"] == "left", "the spec that matched nothing must arrive beside the null"


def test_an_unreported_device_yields_nulls_not_missing_keys(tmp_path):
    """The empty case must have the SAME shape. A card that reads a key the response never sent gets
    `undefined`, which renders identically to a real null — so the absence has to be impossible, not
    merely unlikely."""
    d = _state(tmp_path, [DEV], {})["devices"][0]
    assert set(d) == DEVICE_KEYS
    assert d["connected"] is False, "never reported is a definite NO, not unknown"
    for k in (
        "battery",
        "rssi",
        "clock_synced",
        "device_time",
        "clock_skew_sec",
        "clock_skew_floor_sec",
        "clock_skew_n",
        "clock_rate_ppm",
        "clock_rate_span_s",
        "clock_rate_windows",
        "pull_progress",
        "link_epoch",
        "worn",
        # `charging` SITS IN THIS LIST, not beside `connected` above. It read `is False` until
        # 2026-10-12, which is the one field in this response where "never reported" was asserted to
        # be a definite no: the daemon cannot know whether an unheard-from device is on its dock.
        "charging",
        "charging_why",
        "last_error",
        "oxy_lifecycle",
        "oxy_recording",
        "ring_serial",
        "ring_firmware",
        "ring_identity_mismatch",
        "ring_barren_connects",
        "ring_barren_alert",
        "ring_rtc_push",
        "auth_mode",
        "auth_reason",
        "auth_unknown_links",
    ):
        assert d[k] is None, f"{k} must be null when the device has never reported"


def test_a_FLAT_BATTERY_null_charging_reaches_the_API_as_a_null(tmp_path):
    """∅ The whole point of the 2026-10-12 ruling, measured at the boundary that nearly ate it.

    `capture.py` writes `charging=None, charging_why="flat-at-full"` when the only thing it has is a
    battery that has not moved — flatness fits a dock and a fresh coin cell equally, so the daemon
    makes no claim. This projection coerced that null with `bool()` until 2026-10-12, and `bool(None)`
    is `False`: every HTTP reader was handed "NOT charging", which is the opposite verdict rather than
    the absence of one. A measured `False` must still arrive as `False`, or the fix would have traded
    one indistinguishable pair for another."""
    unknown = _state(tmp_path, [DEV], {DEV["name"]: {"charging": None}})["devices"][0]
    assert unknown["charging"] is None, "flatness alone proves no charger — the null must survive"
    measured = _state(tmp_path, [DEV], {DEV["name"]: {"charging": False}})["devices"][0]
    assert measured["charging"] is False, "a falling cell IS a verdict and must not become a null"


def test_charging_why_reaches_the_API_beside_charging(tmp_path):
    """∅ `charging: null` is no claim, and `charging_why: "flat-at-full"` is the only field that says which
    silence it is. It was written into STATUS five times in `capture.py` and forwarded by nobody, so the
    monitor could show an unknown and never say what the daemon observed. A why of `None` (a measured
    `False` carries none) must stay `None`."""
    flat = _state(tmp_path, [DEV], {DEV["name"]: {"charging": None, "charging_why": "flat-at-full"}})["devices"][0]
    assert flat["charging"] is None
    assert flat["charging_why"] == "flat-at-full", "the reason for the silence must reach the API"
    dock = _state(tmp_path, [DEV], {DEV["name"]: {"charging": False, "charging_why": "pmd-in-charger"}})["devices"][0]
    assert dock["charging_why"] == "pmd-in-charger"
    off = _state(tmp_path, [DEV], {DEV["name"]: {"charging": False, "charging_why": None}})["devices"][0]
    assert off["charging_why"] is None, "a measured False carries no why — it must not be invented"


def test_status_is_matched_to_a_device_by_NAME_not_by_position(tmp_path):
    """`status['devices']` is keyed by device name. Two configured devices with one status block between
    them is the case that catches a positional read — the unreported one must not inherit the other's
    battery and dot."""
    ring = {
        "name": "Ring",
        "vendor": "Wellue",
        "model": "O2Ring-S",
        "device_id": "S8AW",
        "address": "AA:BB:CC:DD:E0:10",
        "streams": ["spo2"],
        "rates": {},
    }
    devs = _state(tmp_path, [DEV, ring], {"Ring": FULL_STATUS})["devices"]
    by_name = {d["name"]: d for d in devs}
    assert by_name["Ring"]["battery"] == 88 and by_name["Ring"]["connected"] is True
    assert by_name["H10"]["battery"] is None and by_name["H10"]["connected"] is False


def test_the_top_level_blocks_are_projected_verbatim(tmp_path):
    """Each of these is a whole UI panel, and each is null until its poller has run once. Reading the
    wrong status key gives a permanently-empty panel with nothing logged — the same silent shape as the
    per-device fields above."""
    # `_mk` only threads `devices` into status, so build the app directly to set the sibling blocks.
    # Every value distinct, so a lookup reading the wrong key cannot land on the right answer.
    st = {
        "devices": {},
        "host_clock": {"source": "chrony", "stratum": 1},
        "storage": {"free_gb": 83.4},
        "qc": {"nights": 3},
        "host": {"started_at": 1750000000},
        "archive": {"verified": True},
        "cpap": {"state": "ok", "files": 5},
        "live_loss": {"open_files": 4},
        "heartbeat_ms": 1750000123456,
        "seal": {"armed": True, "box_id": "vigil", "key_id": 2, "nights": {}},
        "ble": {"ops": {"connect/H10": {"attempts": 4}}, "retries": {}, "backoff_rate": {}},
        "solid": {
            "night": "2026-09-23",
            "status": "FAIL",
            "reason": "h10 — timebase: -50000 ppm over 21 s",
            "run": "0 solid of 0 nights over 0 days",
            "solid": 0,
            "exit": False,
        },
    }
    cfg = {"root": str(tmp_path), "clock": {"sudo": False}, "devices": [dict(DEV)]}
    app = webmon.make_app(telemetry.TelemetryBus(), cfg, str(tmp_path / "config.yaml"), "AA:AA:AA:AA:AA:AA", st, None)

    async def go(c):
        return await (await c.get("/api/state")).json()

    body = _serve(app, go)
    assert body["adapter"] == "AA:AA:AA:AA:AA:AA"
    assert body["host_clock"] == {"source": "chrony", "stratum": 1}
    assert body["storage"] == {"free_gb": 83.4}
    assert body["qc"] == {"nights": 3}
    assert body["host"] == {"started_at": 1750000000}
    assert body["archive"] == {"verified": True}
    assert body["cpap"] == {"state": "ok", "files": 5}
    assert body["live_loss"] == {"open_files": 4}
    assert body["heartbeat_ms"] == 1750000123456, "the BOX clock the Tonight tile differences the band against"
    assert body["seal"] == st["seal"], "the whole seal block, so the card can tell armed from refused"
    assert body["ble"] == st["ble"], "counters, retries and the windowed backoff rate, all three"
    assert body["solid"] == st["solid"], "the whole verdict, not a re-derived summary"
    assert set(body) == {
        "adapter",
        "adapter_present",
        "adapter_listed",
        "devices",
        "streams",
        "host_clock",
        "storage",
        "qc",
        "host",
        # `alerts` is the ALERT TRANSPORT's own health, not an alert. It belongs on
        # this surface because every other block here is designed to reach the
        # operator by webhook, so a webhook that silently stops turns each of them
        # into "found out next week" — the transport has to be as visible as what it
        # guards. Three states, kept apart: delivered / unproven / failing.
        # `cpap_live` is DELIBERATELY a sibling of `cpap` rather than a key inside
        # it. Merging them was tried first and this very assertion caught it — the
        # verbatim rule above is the guard, and the right response was a new block,
        # not a relaxed contract. The two answer different questions: `cpap` counts
        # harvested FILES on a daily timer, `cpap_live` reads the AS11 shadow
        # detector and is aged at SERVE time.
        # The recorded GATT table, with the one word that says which fact an empty
        # unit map stands for. Declared here rather than by relaxing the assertion.
        "gatt",
        "archive",
        "cpap",
        "cpap_live",
        "alerts",
        # Per-device reconnect distress. Declared here rather than by relaxing the
        # assertion, per the rule above — and it is the second half of a fix whose
        # first half was that this block reached STATUS and no projection at all,
        # so nothing rendered it and nothing could.
        # The only runtime evidence a doff or presence auto-pull ever fired —
        # `trigger` names the scheduler and `drained` the fragments the follow-on
        # ledger sweep recovered. Declared, not assertion-relaxed, per the rule above.
        "autopull",
        "radio_distress",
        # The part-(a) fold at the granularity a failover moves, and every switch as
        # an EVENT with its cause — both previously STATUS-only (the same unrendered
        # shape as radio_distress above; `radio_switches` sat unread since the
        # wedge-cause event landed).
        "radio_distress_adapter",
        "radio_switches",
        # The stored-spool pull — a SECOND scheduled acquisition actor, declared here
        # for the same reason `radio_distress` was: its state previously reached
        # nothing at all. Worse than STATUS-only, in fact — `_maybe_start_cpap_spool_pull`
        # never passed `st`, so the loop took its own `lambda **kw: None` default and
        # published into a no-op while `test_cpap_spool_wire.py` injected a working
        # `st` and asserted on it. Fully covered, entirely inert on the box.
        "cpap_spool",
        # The O2Ring POWER axis (oxy_power): per-ring power state, radio owner, scan
        # policy, strike cache and §21 counters. Declared on the day it was written.
        "power",
        # The daemon's own load and gates (RESOURCE-ORCHESTRATION-AUDIT-2026-09-05):
        # loop lag, held recovery/pause gates, supervised-task crash counts. Same
        # reason as every block above — STATUS-only is unpublished.
        "loop",
        "gates",
        "tasks",
        # The live loss guard's findings + the open-file count it examined. Declared
        # here rather than by relaxing the assertion, per the rule above — and for
        # this block the rule is the whole point: a loss guard nobody can see is the
        # defect it was written to close, one layer up.
        "live_loss",
        # The BLE op counters, per-device retry reasons and the trailing-hour backoff RATE
        # (row 2026-09-16-ble-counters-not-drawn). Declared here rather than by relaxing the
        # assertion, per the rule above. `find_unwired` had an allowlist entry excusing this key
        # precisely BECAUSE nothing read it; the entry is deleted in the same change that wires it.
        "ble",
        # Tonight's SOLID-NIGHT verdict. Declared here rather than by relaxing the
        # assertion, per the rule above — and this set IS the guard the rule names: a
        # STATUS field this projection omits is not published, whatever the daemon
        # writes. `solid` was that field until now (Wren's stamp: "not drawn on the
        # monitor"), so the capture-quality programme's own nightly answer was the
        # one number no operator could see.
        "solid",
        # THE BOX'S OWN CLOCK and THE NIGHT SEAL. Both were published and unforwarded, and both had a
        # READER already written against them, which is what makes this pair different from the blocks
        # above: the Tonight tile's between-nights guard tested `typeof heartbeatMs === 'number'` and
        # always got false, and the seal card read `STATE.seal`, got null on every box, and printed
        # "off" with an invented cause while both CAPTURE-NIGHT-SEAL §13 buttons stayed disabled.
        # `find_unwired.py` cannot see either gap — it counts a key as consumed once `monitor.html`
        # names it, so a reader with no forwarder reads as wired. This set is the guard that is not.
        "heartbeat_ms",
        "seal",
    }


def test_the_top_level_blocks_are_null_before_their_pollers_run(tmp_path):
    body = _state(tmp_path, [DEV], {})
    for k in ("host_clock", "storage", "qc", "host", "archive", "cpap", "alerts", "solid", "heartbeat_ms", "seal"):
        assert k in body, f"{k} must be present-and-null, never absent"
    for k in ("storage", "qc", "host", "archive", "cpap", "solid", "heartbeat_ms", "seal"):
        assert body[k] is None


def test_a_STATUS_field_this_projection_OMITS_is_not_published(tmp_path):
    """The rule the file's own comments state four times, as an executable check rather than prose.

    `/api/state` is an ALLOWLIST, not a passthrough: the daemon can write a key into STATUS every
    status round and it reaches nobody unless this projection names it. That is not a hypothetical —
    `autopull`, `radio_distress`, `radio_switches` and `solid` each sat published-and-unforwarded, and
    in `solid`'s case the unforwarded field was the capture-quality programme's entire nightly answer.
    A decoy proves the check can fail: a key the daemon writes and this projection does not name must
    be ABSENT from the body, so the exhaustive key-set assertion above is what keeps `solid` there."""
    st = {
        "devices": {},
        "solid": {"night": "2026-09-23", "status": "PASS", "reason": None},
        "a_key_no_projection_names": {"written": True},
    }
    cfg = {"root": str(tmp_path), "clock": {"sudo": False}, "devices": [dict(DEV)]}
    app = webmon.make_app(telemetry.TelemetryBus(), cfg, str(tmp_path / "config.yaml"), "AA:AA:AA:AA:AA:AA", st, None)

    async def go(c):
        return await (await c.get("/api/state")).json()

    body = _serve(app, go)
    assert body["solid"] == st["solid"], "named by the projection, so it reaches the monitor"
    assert "a_key_no_projection_names" not in body, (
        "the decoy: STATUS is not the API, so an unnamed key is unpublished — this is the failure "
        "`solid` was an instance of, and the assertion that would have caught it"
    )


def test_clock_uncorrectable_REACHES_the_monitor(tmp_path):
    """⚠️ A VERDICT WITH NO CONSUMER IS NOT PUBLISHED, which is what this field was until now.

    `capture.py` sets `clock_uncorrectable` when the clock watchdog exhausts its give-up budget and
    retracts it on the next successful sync — behaviour pinned by 7 tests. Nothing read it: not this
    projection, not `alerts`, not `nightqc`, not the monitor. For a suite whose Clock Contract rests on
    device time being trustworthy, a night captured under an uncorrectable clock was downstream
    indistinguishable from a good one.

    This asserts the forwarding, which is the half that fails silently — the comment beside `worn_why`
    in `webmon.py` says exactly why: a field that exists in STATUS but is not forwarded here is NOT
    published, and it fails silently in both directions."""
    body = _state(
        tmp_path, [{"name": "H10", "address": "AA"}], {"H10": {"connected": True, "clock_uncorrectable": True}}
    )
    assert body["devices"][0]["clock_uncorrectable"] is True, body["devices"][0]


def test_a_RETRACTED_uncorrectable_verdict_reaches_the_monitor_too(tmp_path):
    """The retraction is the half that matters operationally: a device written off while docked, then
    synced cleanly once off the dock, must stop reading as uncorrectable. Forwarding only the True case
    would leave a stale red pill that nothing could clear."""
    body = _state(
        tmp_path, [{"name": "H10", "address": "AA"}], {"H10": {"connected": True, "clock_uncorrectable": False}}
    )
    assert body["devices"][0]["clock_uncorrectable"] is False, body["devices"][0]


def test_a_device_that_never_reported_gets_None_not_a_fabricated_False(tmp_path):
    """Absent is not the same as "correctable", and the suite's own honesty rule applies: an unknown
    must stay visible as unknown rather than being defaulted into a reassuring answer."""
    body = _state(tmp_path, [{"name": "H10", "address": "AA"}], {"H10": {"connected": True}})
    assert body["devices"][0]["clock_uncorrectable"] is None, body["devices"][0]


def test_rate_unmet_REACHES_the_monitor(tmp_path):
    """⚠️ THE FIELD WHOSE OWN LOG LINE SAID NOBODY WOULD SEE IT.

    `capture.py` warns "configured rate %s Hz was NOT offered by the device — capturing at %s Hz
    instead … The config still says %s; nothing else will tell you it did not happen", then publishes
    `rate_unmet` so something CAN tell you. Nothing read it, so the sentence was literally true.

    It is not cosmetic: the config keeps claiming the rate that was asked for, so a Verity negotiated
    down from 176 Hz to 55 Hz produces a materially different recording that looks correctly configured
    for as long as anyone reads the config instead of this field."""
    body = _state(
        tmp_path,
        [{"name": "Verity", "address": "AA"}],
        {"Verity": {"connected": True, "rate_unmet": {"ppg": {"want": 176, "got": 55}}}},
    )
    got = body["devices"][0]["rate_unmet"]
    assert got == {"ppg": {"want": 176, "got": 55}}, body["devices"][0]


def test_a_device_that_got_every_rate_it_asked_for_reports_None(tmp_path):
    """Absent is not "negotiated down to something" — the honest empty, not a fabricated one."""
    body = _state(tmp_path, [{"name": "Verity", "address": "AA"}], {"Verity": {"connected": True}})
    assert body["devices"][0]["rate_unmet"] is None


def test_cpap_live_is_its_OWN_block_and_leaves_cpap_verbatim(tmp_path):
    """`cpap_live` answers "is therapy running NOW"; `cpap` counts harvested FILES. Two facts about one
    machine, two blocks — and merging them was tried first and broke
    `test_the_top_level_blocks_are_projected_verbatim` above, which is exactly the guard that contract
    exists to be. The verbatim rule wins; the new fact gets its own key."""
    st = {
        "devices": {},
        "cpap": {"state": "ok", "files": 5, "therapy": True, "fg_state": "Therapy", "detector_host_ms": 1000.0},
    }
    cfg = {
        "root": str(tmp_path),
        "clock": {"sudo": False},
        "devices": [dict(DEV)],
        "as11_detector": {"poll_interval_sec": 30},
    }
    app = webmon.make_app(telemetry.TelemetryBus(), cfg, str(tmp_path / "config.yaml"), "AA:AA:AA:AA:AA:AA", st, None)

    async def go(c):
        return await (await c.get("/api/state")).json()

    body = _serve(app, go)
    # `cpap` is untouched — no `live` key smuggled in
    assert body["cpap"] == {
        "state": "ok",
        "files": 5,
        "therapy": True,
        "fg_state": "Therapy",
        "detector_host_ms": 1000.0,
    }
    live = body["cpap_live"]
    assert set(live) == {"state", "therapy", "age_s", "stale_after_s", "fresh"}
    assert live["stale_after_s"] == 90.0, "the threshold must come from the configured poll interval"
    # The stamp is from 1970 in host-ms terms, so the reading is ancient: unknown, with its age shown.
    assert live["state"] == "unknown" and live["fresh"] is False
    assert live["age_s"] is not None, "the age must be reported even when the reading is stale"


def test_cpap_live_is_null_rather_than_absent_when_there_is_no_cpap_block(tmp_path):
    """A missing key and a null are different to a consumer; the other blocks are null-until-polled and
    this one matches them."""
    cfg = {"root": str(tmp_path), "clock": {"sudo": False}, "devices": [dict(DEV)]}
    app = webmon.make_app(
        telemetry.TelemetryBus(), cfg, str(tmp_path / "config.yaml"), "AA:AA:AA:AA:AA:AA", {"devices": {}}, None
    )

    async def go(c):
        return await (await c.get("/api/state")).json()

    body = _serve(app, go)
    assert "cpap_live" in body and body["cpap_live"] is None


def test_a_broken_live_view_omits_the_block_rather_than_taking_the_endpoint_down(tmp_path, monkeypatch):
    """`cpap_live` is a DIAGNOSTIC OVERLAY, not a participant. If it throws, the state endpoint must
    still serve — every other panel on the monitor depends on this response, and losing the whole page
    because a freshness helper raised would be a far worse outcome than a missing sub-block.

    Pinned because the failure is silent by construction: the except branch returns None, which is the
    same value as "no cpap block at all", so nothing downstream can tell the two apart. The log line
    is the only signal, and an untested except branch is one nobody knows is reachable."""
    import cpap_live

    def _boom(*a, **k):
        raise RuntimeError("live view exploded")

    monkeypatch.setattr(cpap_live, "live_view", _boom)
    st = {"devices": {}, "cpap": {"state": "ok", "files": 5}}
    cfg = {"root": str(tmp_path), "clock": {"sudo": False}, "devices": [dict(DEV)]}
    app = webmon.make_app(telemetry.TelemetryBus(), cfg, str(tmp_path / "config.yaml"), "AA:AA:AA:AA:AA:AA", st, None)

    async def go(c):
        return await (await c.get("/api/state")).json()

    body = _serve(app, go)
    assert body["cpap_live"] is None, "a throwing overlay must degrade to null"
    assert body["cpap"] == {"state": "ok", "files": 5}
    # `devices` is built by `_remembered()` from the CONFIG, not echoed from the status dict — my
    # first version of this assertion compared it against the raw `{}` and failed, which was the test
    # being wrong rather than the code. What matters here is only that the endpoint still SERVED.
    assert isinstance(body["devices"], list) and "streams" in body, "the rest of the endpoint must still serve"


def test_the_GATT_block_names_the_STORE_and_the_UNIT_THAT_PUBLISHED_NO_HASH(tmp_path):
    """`gattmap` recorded the per-unit attribute table and this module referenced it nowhere, so an
    operator met nothing here: a unit that publishes no Database Hash falls back to the UUID path
    invisibly, which is the shape a wrong handle presents as (GATT-HANDLE-MAP §1.1).

    The `store` word rides beside the unit map because the map reads `{}` for four different facts,
    one of them a store too corrupt to read."""
    import gattmap  # noqa: PLC0415 - module-level state; keep it out of this file's other tests

    gattmap.reset()
    try:
        gattmap.configure(str(tmp_path / "gattmap.json"))
        gattmap.record(
            "AA:BB:CC:DD:EE:FF",
            None,
            {"0000fd56-0000-1000-8000-00805f9b34fb": 0x10},
            source="probe",
        )
        cfg = {"root": str(tmp_path), "clock": {"sudo": False}, "devices": [dict(DEV)]}
        app = webmon.make_app(
            telemetry.TelemetryBus(),
            cfg,
            str(tmp_path / "config.yaml"),
            "AA:AA:AA:AA:AA:AA",
            {"devices": {}},
            None,
        )

        async def go(c):
            return await (await c.get("/api/state")).json()

        body = _serve(app, go)
        assert body["gatt"]["store"] == "loaded"
        assert body["gatt"]["units"] == {"AA:BB:CC:DD:EE:FF": {"db_hash": None, "chars": 1, "source": "probe"}}
    finally:
        gattmap.reset()


# ── the radio capture is on NOW (API sweep, 2026-12-14, webmon.py `/api/state`) ─────────────────────
def test_the_STATE_ADAPTER_follows_a_failover_and_not_the_start_up_pin(tmp_path):
    """`make_app` binds the config pin once. A failover moves the process pin, and the status loop
    republishes it as `status["adapter"]`. The served field reads that key, so it names the radio
    capture moved to, and the roster says the box lists it."""
    st = {"devices": {}, "adapter": "BB:BB:BB:BB:BB:BB", "adapter_hci": {"BB:BB:BB:BB:BB:BB": {"hci": "hci1"}}}
    cfg = {"root": str(tmp_path), "clock": {"sudo": False}, "devices": [dict(DEV)]}
    app = webmon.make_app(telemetry.TelemetryBus(), cfg, str(tmp_path / "config.yaml"), "AA:AA:AA:AA:AA:AA", st, None)

    async def go(c):
        return await (await c.get("/api/state")).json()

    body = _serve(app, go)
    assert (body["adapter"], body["adapter_present"]) == ("BB:BB:BB:BB:BB:BB", True), body


def test_the_ADAPTER_reads_absent_when_the_roster_lists_the_pin_with_no_controller():
    roster = {"AA:AA:AA:AA:AA:AA": {"hci": "", "pinned": True, "up": None, "responds": None}}
    assert webmon._adapter_now({"adapter_hci": roster}, "aa:aa:aa:aa:aa:aa") == ("aa:aa:aa:aa:aa:aa", False)


def test_the_ADAPTER_presence_is_null_where_nothing_measured_it():
    """No roster yet, a roster with no row for the pin, a row that is not a dict, and no pin at all:
    each reads null, never False."""
    pin = "AA:AA:AA:AA:AA:AA"
    assert webmon._adapter_now({}, pin) == (pin, None)
    assert webmon._adapter_now({"adapter_hci": None}, pin) == (pin, None)
    assert webmon._adapter_now({"adapter_hci": {"CC:CC:CC:CC:CC:CC": {"hci": "hci0"}}}, pin) == (pin, None)
    assert webmon._adapter_now({"adapter_hci": {pin: "hci0"}}, pin) == (pin, None)
    assert webmon._adapter_now({"adapter_hci": {pin: {"hci": "hci0"}}}, None) == (None, None)


def test_a_PUBLISHED_null_adapter_wins_over_the_start_up_pin():
    """The status loop publishes `None` when the process holds no pin. That is the live answer, so the
    start-up value never fills it."""
    assert webmon._adapter_now({"adapter": None}, "AA:AA:AA:AA:AA:AA") == (None, None)


def test_the_ADAPTER_says_whether_bluez_lists_it_and_null_where_nothing_measured_it():
    pin = "AA:AA:AA:AA:AA:AA"

    def said(row):
        return webmon._adapter_listed({"adapter_hci": {pin: row}}, pin.lower())

    assert [said({"hci": "hci1", "bluez_lists": v}) for v in (True, False, None, 0)] == [True, False, None, None]
    assert said({"hci": "hci1"}) is None and said("hci1") is None
    assert webmon._adapter_listed({}, pin) is None and webmon._adapter_listed({"adapter_hci": {}}, None) is None


def test_api_state_carries_the_bluez_answer_for_the_live_radio(tmp_path):
    pin = "BB:BB:BB:BB:BB:BB"
    st = {"adapter": pin, "adapter_hci": {pin: {"hci": "hci1", "up": True, "responds": True, "bluez_lists": False}}}
    app = webmon.make_app(
        telemetry.TelemetryBus(), {"clock": {"sudo": False}}, str(tmp_path / "c.yaml"), None, st, None
    )

    async def go(c):
        return await (await c.get("/api/state")).json()

    body = _serve(app, go)
    assert (body["adapter_present"], body["adapter_listed"]) == (True, False)
