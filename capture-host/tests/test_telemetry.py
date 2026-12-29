# tepna-capture — tests/test_telemetry.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# Tests for the in-memory live-sample bus (telemetry.TelemetryBus) — the monitor page's stream fan-out.
# Exercises the SYNCHRONOUS surface (register / meta / push / snapshot / unregister + the ring cap and
# the fabricated-absence guards); the async subscribe/SSE path needs a loop and is left to the runtime.
# telemetry.py is PURE (asyncio stdlib only, no bleak) — was 0% covered.

import re
import telemetry
from tests._srcscan import module_source


def test_default_meta_present_and_inactive_before_data():
    bus = telemetry.TelemetryBus()
    keys = {m["key"] for m in bus.meta()}
    # `ppg` deliberately absent since issue #410 — it is not device-unique (the O2Ring streams a
    # finger pleth too), so it is registered per-device as `ppg_vs` and a placeholder here would paint
    # an idle card no device ever fills.
    assert {"ecg", "spo2", "pr"} <= keys
    assert "ppg" not in keys
    assert all(m["active"] is False for m in bus.meta())  # nothing has produced data yet


def test_register_adds_a_device_qualified_stream():
    bus = telemetry.TelemetryBus()
    bus.register("acc_h10", "ACC (Polar H10)", "g", 200, chans=3, labels=("X", "Y", "Z"))
    m = next(x for x in bus.meta() if x["key"] == "acc_h10")
    assert m["chans"] == 3 and m["labels"] == ["X", "Y", "Z"] and m["fs"] == 200


def test_push_scalar_marks_active_and_snapshots():
    bus = telemetry.TelemetryBus()
    bus.push("spo2", [97, 98, 97])
    snap = bus.snapshot("spo2")
    assert snap["v"] == [97.0, 98.0, 97.0] and snap["chans"] == 1
    assert next(m for m in bus.meta() if m["key"] == "spo2")["active"] is True


def test_push_multichannel_syncs_channel_count():
    # Registers explicitly rather than leaning on a DEFAULT_META entry: `ppg` left that table with
    # issue #410, and the Verity's pleth is now the device-qualified `ppg_vs`. The property under test
    # (a multi-channel frame is ringed as rows of the declared width) is unchanged.
    bus = telemetry.TelemetryBus()
    bus.register("ppg_vs", "PPG (Verity)", "raw", 55, chans=4)
    bus.push("ppg_vs", [[1, 2, 3, 4], [5, 6, 7, 8]])
    snap = bus.snapshot("ppg_vs")
    assert snap["chans"] == 4
    assert snap["v"] == [(1.0, 2.0, 3.0, 4.0), (5.0, 6.0, 7.0, 8.0)]


def test_ring_caps_at_max_of_64_or_window():
    # ring_seconds=1, fs=130 → cap = max(64, 130) = 130; push 200 → oldest dropped to 130.
    bus = telemetry.TelemetryBus(ring_seconds=1.0)
    bus.push("ecg", list(range(200)), fs=130)
    v = bus.snapshot("ecg")["v"]
    assert len(v) == 130 and v[-1] == 199.0 and v[0] == 70.0  # kept the newest 130


def test_slow_stream_keeps_min_64_window():
    bus = telemetry.TelemetryBus(ring_seconds=1.0)
    bus.push("spo2", list(range(100)), fs=1)  # cap = max(64, 1) = 64
    assert len(bus.snapshot("spo2")["v"]) == 64


def test_empty_push_is_a_noop():
    bus = telemetry.TelemetryBus()
    bus.push("ecg", [])
    assert bus.snapshot("ecg")["v"] == []
    assert next(m for m in bus.meta() if m["key"] == "ecg")["active"] is False


def test_unregister_drops_stream_everywhere():
    bus = telemetry.TelemetryBus()
    bus.register("gyro_verity", "GYRO", "dps", 52, chans=3)
    bus.push("gyro_verity", [[1, 2, 3]])
    bus.unregister("gyro_verity")
    assert "gyro_verity" not in {m["key"] for m in bus.meta()}
    assert bus.snapshot("gyro_verity")["v"] == []  # ring gone


def test_snapshot_of_unknown_stream_is_empty_not_error():
    bus = telemetry.TelemetryBus()
    snap = bus.snapshot("nope")
    # `fs` None, not 0: 0 is StreamMeta's encoding for a DECLARED irregular stream, and this one was never
    # declared at all (ABSENCE-SURVEY drain, group 2).
    assert snap["v"] == [] and snap["fs"] is None and snap["chans"] == 1


# ── Link health (weak-signal warning, stream-rate side) ──────────────────────────────────────────────
def test_stream_health_idle_when_no_sample_yet():
    assert telemetry.stream_health(130, 0.0, None) == "idle"


def test_waveform_health_stall_weak_good():
    # nominal 130 Hz waveform
    assert telemetry.stream_health(130, 0.0, 10.0) == "stall"  # silent > stall_s
    assert telemetry.stream_health(130, 50.0, 0.5) == "weak"  # 50 < 0.7·130
    assert telemetry.stream_health(130, 125.0, 0.1) == "good"  # near nominal
    assert telemetry.stream_health(130, 5.0, 0.1, warmup=True) == "good"  # too early to judge weak


def test_event_stream_only_stalls_never_weak():
    # slow ~1 Hz stream (spo2/pr): a low "rate" is meaningless, only silence matters
    assert telemetry.stream_health(1, 0.2, 2.0) == "good"
    assert telemetry.stream_health(1, 0.0, 8.0) == "stall"
    # irregular event stream (ppi/rr, nominal 0) uses the stall floor
    assert telemetry.stream_health(0, 0.0, 3.0) == "good"
    assert telemetry.stream_health(0, 0.0, 10.0) == "stall"


def test_a_stream_is_never_judged_WEAK_against_a_rate_it_never_agreed_to():
    """WEAK is `eff_fs < 0.7 * nominal_fs`, so nominal must be the NEGOTIATED rate, not a vendor default.

    capture.py used to register each PMD stream at `pmd.SAMPLE_HZ[meas]` — the rate the hardware ships
    at — and only re-register with `used_fs` after negotiation. In that window the denominator was a
    number nobody had chosen, and the arithmetic below is what the monitor painted. Both cases are
    measured, not invented: vigil's config asks for ACC 25 and MAG 10, and the 2026-08-04 Verity MAG
    file delivered 10.28 Hz over 7.75 h (287,004 samples, max inter-arrival 0.924 s — never once
    silent long enough to be a real stall).
    """
    # The defect, stated as arithmetic: a healthy stream at its negotiated rate, judged against the
    # vendor default, is amber.
    assert telemetry.stream_health(200, 25.0, 0.1) == "weak", "ACC 25 Hz vs SAMPLE_HZ 200 → 0.125"
    assert telemetry.stream_health(50, 10.28, 0.1) == "weak", "MAG 10.28 Hz vs SAMPLE_HZ 50 → 0.21"

    # The fix: register 0 ("irregular / rate unknown") until negotiation lands. 0 routes to the
    # silence-only branch, so an unknown rate can never manufacture WEAK — whatever the stream delivers.
    for eff in (0.0, 10.28, 25.0, 200.0):
        assert telemetry.stream_health(0, eff, 0.1) == "good", f"unknown nominal judged rate at {eff}"

    # Silence is still caught while the rate is unknown — this must not become a blind spot.
    assert telemetry.stream_health(0, 0.0, 10.0) == "stall"


def test_capture_registers_pmd_streams_with_an_UNKNOWN_rate_until_negotiated():
    """Non-vacuity for the test above: it only protects anything while capture.py actually defers.

    Asserted against the source because the registration sits deep inside `run_polar`'s per-connection
    setup, behind a live BLE session that no unit test reaches. A behavioural test here would need the
    device; this reads the one line that has to stay honest.

    Via `module_source`, not a raw read: this is an `X not in src` scan, which is one of the shapes
    that BREAKS against a mutmut-generated capture.py (it emits the forbidden string as a mutation).
    The helper skips there instead of reporting the whole module unmeasurable — see tests/_srcscan.py.
    """
    src = module_source("capture.py")
    initial = [ln for ln in src.splitlines() if "_register(meas_of[s]" in ln]
    assert initial, "the initial PMD stream registration moved — this gate is now blind, not green"
    for ln in initial:
        assert "SAMPLE_HZ" not in ln, (
            "capture.py registers a PMD stream at the vendor default again. Between START and the "
            "`used_fs` re-register, telemetry.stream_health will judge WEAK against a rate the device "
            f"never agreed to. Register 0 (rate unknown) instead: {ln.strip()}"
        )


def test_meta_carries_efffs_and_health():
    bus = telemetry.TelemetryBus()
    m0 = next(x for x in bus.meta() if x["key"] == "ecg")
    # `None`, not 0.0 (DEVICE-RATE-TRUTH §6.3). This assertion used to read `== 0.0`, and that is the
    # defect in miniature: a stream that has never been pushed has not been measured at 0 Hz — it has
    # not been measured. The two read alike until something downstream paints a colour from the number.
    assert m0["health"] == "idle" and m0["effFs"] is None  # declared, never pushed
    bus.push("ecg", list(range(130)), fs=130)
    m1 = next(x for x in bus.meta() if x["key"] == "ecg")
    assert "effFs" in m1 and m1["health"] == "good"  # a just-pushed stream is warmup→good, never idle


# ── push() broadcast + subscriber-queue coverage (FOLLOWUPS §2) ─────────────────────────────────────
# The ring/snapshot are covered, but the SSE broadcast msg shape, the drop-oldest-when-full queue
# logic, and the rate fallback were unpinned. asyncio.Queue put/get_nowait are synchronous, so no loop.
def test_push_broadcasts_msg_with_correct_shape_to_subscriber():
    bus = telemetry.TelemetryBus()
    q = bus.subscribe()
    bus.push("spo2", [97, 98], fs=1)
    msg = q.get_nowait()
    assert msg["stream"] == "spo2" and msg["fs"] == 1
    assert msg["v"] == [97.0, 98.0] and msg["chans"] == 1
    assert len(msg["t"].split(":")) == 3  # HH:MM:SS wall-clock stamp present
    assert re.fullmatch(r"[0-2]\d:[0-5]\d:[0-6]\d", msg["t"]), msg["t"]


def test_full_subscriber_queue_drops_oldest_keeps_newest():
    bus = telemetry.TelemetryBus()
    q = bus.subscribe(maxsize=2)
    for i in range(4):
        bus.push("spo2", [i], fs=1)  # 4 pushes into a size-2 queue
    got = []
    while not q.empty():
        got.append(q.get_nowait()["v"][0])
    assert got == [2.0, 3.0]  # oldest (0,1) evicted, newest kept — never blocks


def test_push_publishes_NO_rate_for_an_unmetered_stream_and_still_sizes_its_ring():
    """`rate = fs or … or 1` broadcast an undeclared stream as 1 Hz and the monitor adopted it. The rate is
    now None on the wire; the 1 survives only inside the ring sizing, which is unchanged: cap = max(64, 1 x
    ring_seconds), so 100 seconds of ring keep 100 events."""
    bus = telemetry.TelemetryBus(ring_seconds=100.0)
    q = bus.subscribe()
    bus.push("nosuchstream", list(range(150)), fs=None)
    assert q.get_nowait()["fs"] is None
    assert len(bus.snapshot("nosuchstream")["v"]) == 100


def test_push_publishes_a_DECLARED_irregular_stream_as_rate_0_never_1():
    """A stream registered with fs=0 ("irregular / per-event") was broadcast as fs=1, and the monitor's
    SSE handler (`st.fs = d.fs || st.fs`) then windowed it as a 1 Hz stream — the bug its STREAMS loop
    had already been fixed for. The declared 0 travels as 0; the ring is still sized at 1 per second."""
    bus = telemetry.TelemetryBus(ring_seconds=100.0)
    bus.register("motion_o2", "Motion (O2Ring)", "", 0)
    q = bus.subscribe()
    bus.push("motion_o2", list(range(150)))
    assert q.get_nowait()["fs"] == 0
    assert len(bus.snapshot("motion_o2")["v"]) == 100
    bus.push("motion_o2", [1], fs=4)  # a frame that states its own rate still wins
    assert q.get_nowait()["fs"] == 4


# ── STREAM SHAPE IS AN INVARIANT (VIGIL-PPG-GRID-AUDIT-2026-07-25-BRIEF §2) ────────────────────
# `push()` used to do `m.chans = nch`, silently conforming the DECLARED shape to whatever arrived.
# Channel count is fixed by the hardware (capture.py `_LIVE_META`), so a frame of a different width
# is decoder corruption — and rewriting the metadata to match is the "quietly normalise bad input"
# move this suite forbids. It must be surfaced, and the corrupt frame must not reach the live view.


def test_channel_count_breach_does_not_rewrite_the_declared_shape():
    bus = telemetry.TelemetryBus()
    bus.register("ppg_vs", "PPG (Verity)", "raw", 55, chans=4, labels=("LED1", "LED2", "LED3", "ambient"))
    bus.push("ppg_vs", [[1.0, 2.0, 3.0, 4.0]] * 8, 55)
    assert bus.snapshot("ppg_vs")["chans"] == 4
    bus.push("ppg_vs", [[1.0, 2.0, 3.0]] * 8, 55)  # decoder corruption: 3 channels
    assert bus.snapshot("ppg_vs")["chans"] == 4, "the declared shape must survive a bad frame"


def test_channel_count_breach_is_recorded_and_surfaced():
    bus = telemetry.TelemetryBus()
    bus.register("acc_h10", "ACC (H10)", "mg", 50, chans=3, labels=("X", "Y", "Z"))
    assert bus.shape_errors() == {}
    bus.push("acc_h10", [[1.0, 2.0]] * 4, 50)
    errs = bus.shape_errors()
    assert "acc_h10" in errs and "3" in errs["acc_h10"] and "2" in errs["acc_h10"]
    row = [m for m in bus.meta() if m["key"] == "acc_h10"][0]
    assert "shapeError" in row, "the monitor must be able to see the breach"


def test_healthy_stream_carries_no_shape_error_key():
    """The key's ABSENCE is the all-clear, so it must not appear on a well-formed stream."""
    bus = telemetry.TelemetryBus()
    bus.register("ecg_h10", "ECG", "uV", 130, chans=1)
    bus.push("ecg_h10", [1.0] * 73, 130)
    assert bus.shape_errors() == {}
    assert all("shapeError" not in m for m in bus.meta())


def test_malformed_frame_is_dropped_from_the_live_ring():
    """Ragged rows under one declared `chans` would be mis-plotted as real data."""
    bus = telemetry.TelemetryBus()
    bus.register("ppg_vs", "PPG", "raw", 55, chans=4)
    bus.push("ppg_vs", [[1.0, 2.0, 3.0, 4.0]] * 5, 55)
    bus.push("ppg_vs", [[9.0, 9.0]] * 5, 55)
    rows = bus.snapshot("ppg_vs")["v"]
    assert len(rows) == 5, "the corrupt frame must not be ringed"
    assert all(len(r) == 4 for r in rows), "every ringed row must match the declared width"


def test_shape_error_survives_an_unregister_reregister_cycle():
    """Every reconnect unregisters and re-registers; that must not launder away the evidence."""
    bus = telemetry.TelemetryBus()
    bus.register("ppg_vs", "PPG", "raw", 55, chans=4)
    bus.push("ppg_vs", [[1.0, 2.0]] * 3, 55)
    assert bus.shape_errors()
    bus.unregister("ppg_vs")
    bus.register("ppg_vs", "PPG", "raw", 55, chans=4)
    assert bus.shape_errors(), "a breach recorded against this night must not be clearable"


# ── `ppg` IS NOT A DEVICE-UNIQUE KEY (issue #410) ──────────────────────────────────────────────
# The O2Ring streams a finger pleth, so two devices declare `ppg`. While the Verity kept the bare key,
# monitor.html's deviceForStream() — "first device whose stream list contains this name" — resolved it
# to whichever sensor sorted first, and the Verity's PPG card showed the RING's battery and RSSI.


def test_default_meta_no_longer_claims_a_bare_ppg():
    """A placeholder here would paint a permanently idle PPG card that no device ever fills."""
    assert "ppg" not in telemetry.DEFAULT_META
    assert "ecg" in telemetry.DEFAULT_META, "ECG really is device-unique (only the H10)"


def test_capture_qualifies_ppg_but_not_ecg():
    import importlib

    cap = importlib.import_module("capture")
    assert cap._live_key("ppg", "vs") == "ppg_vs", "two devices stream ppg — it must be qualified"
    assert cap._live_key("ecg", "h10") == "ecg", "only the H10 streams ecg"
    assert cap._live_key("acc", "vs") == "acc_vs"
    assert cap._live_key("acc", "h10") == "acc_h10"


def test_the_two_ppg_streams_get_distinct_keys():
    """The Verity's and the O2Ring's pleth must never collide on one bus key."""
    import importlib

    cap = importlib.import_module("capture")
    assert cap._live_key("ppg", "vs") != "o2ppg"


# ── effFs IS MEASURED ON THE DEVICE CLOCK (DEVICE-RATE-TRUTH §6.3) ─────────────────────────────
# Two defects in one statistic, and they compound:
#
#   1. OFF-BY-ONE. `span` ran from the OLDEST frame's arrival while `total` counted that frame's
#      samples too — so k frames of n samples at spacing T gave `k·n / ((k−1)·T)`, a k/(k−1) bias
#      that is ALWAYS positive and never averages out. With the 5 s window holding ~9 ECG frames
#      that is 130 × 9/8 = 146.25 Hz predicted, against 146.6 observed on the box.
#   2. HOST CLOCK. BLE delivers frames in bursts; several frames arriving in one connection event
#      share an arrival time, so an arrival-time denominator measures the RADIO's batching, not the
#      sensor's rate. The device's own `sensor_ns` is immune by construction.
#
# The fix measures between the first and last frame's device stamps and counts exactly the samples
# produced in that interval (frames[1:]) — an identity, not an estimate. The known-answer test is
# the brief's: frames at exact device spacing, delivered in ARBITRARY bursts, must give
# eff == nominal to ~1 ppm regardless of burst pattern.

_NOMINAL, _PER_FRAME = 130.0, 73  # H10 ECG: 73 samples per PMD frame
_FRAME_NS = int(round(_PER_FRAME / _NOMINAL * 1e9))


def _feed(bus, key, bursts, *, t0_ns=1_000_000_000_000):
    """Push frames at EXACT device spacing, grouped into `bursts` (frames per host wake-up).

    Every frame carries a truthful `dev_ns`; the host clock is left to whatever the wall gives us,
    which is the point — a burst collapses arrival times while device stamps stay evenly spaced.
    """
    ns, i = t0_ns, 0
    for burst in bursts:
        for _ in range(burst):
            i += 1
            bus.push(key, [float(i)] * _PER_FRAME, _NOMINAL, dev_ns=ns)
            ns += _FRAME_NS
    return i


def test_efffs_is_the_device_rate_regardless_of_how_the_radio_batches_it():
    """THE KNOWN ANSWER. Same frames, same device spacing, four different burst patterns."""
    for bursts in ([1] * 12, [4, 4, 4], [1, 1, 10], [12]):
        bus = telemetry.TelemetryBus()
        bus.register("ecg_h10", "ECG", "uV", _NOMINAL, chans=1)
        n = _feed(bus, "ecg_h10", bursts)
        assert n == 12, "the fixture must deliver the same 12 frames every time"
        eff = next(m for m in bus.meta() if m["key"] == "ecg_h10")["effFs"]
        assert abs(eff - _NOMINAL) < 1e-3, (
            f"burst pattern {bursts} gave {eff} Hz, not the device's {_NOMINAL} — effFs is measuring "
            "the radio's batching or carrying the k/(k-1) bias, not the sensor's rate"
        )


def test_the_off_by_one_bias_is_gone_at_its_measured_magnitude():
    """The specific arithmetic the box exhibited: 130 Hz reading 146.25.

    Pinned as a VALUE, not a direction — a fix that merely reduced the bias would still pass a
    `< previous` assertion, and this is the number the brief predicted from first principles and
    then observed at 146.6.
    """
    bus = telemetry.TelemetryBus()
    bus.register("ecg_h10", "ECG", "uV", _NOMINAL, chans=1)
    _feed(bus, "ecg_h10", [1] * 9)  # 9 frames = the box's 5 s ECG window
    eff = next(m for m in bus.meta() if m["key"] == "ecg_h10")["effFs"]
    assert abs(eff - 146.25) > 10.0, "still reporting the k/(k-1) inflated rate (~146.25 Hz)"
    assert abs(eff - _NOMINAL) < 1e-3, f"expected the device rate {_NOMINAL}, got {eff}"


def test_a_single_frame_cannot_state_a_rate_and_says_None_not_zero():
    """One frame spans no interval. `0.0` is a MEASUREMENT of silence and would read as a stall;
    the honest answer is that there is nothing to measure yet (Clock Contract §2.6, one layer up)."""
    bus = telemetry.TelemetryBus()
    bus.register("ecg_h10", "ECG", "uV", _NOMINAL, chans=1)
    bus.push("ecg_h10", [1.0] * _PER_FRAME, _NOMINAL, dev_ns=1_000_000_000_000)
    row = next(m for m in bus.meta() if m["key"] == "ecg_h10")
    assert row["effFs"] is None, "a single frame must not manufacture a rate"
    assert row["health"] == "good", "…and an unmeasurable rate must never be painted WEAK"


def test_a_stream_with_no_device_stamps_still_gets_a_host_rate_without_the_bias():
    """The O2Ring/SpO2 path pushes no `dev_ns`. It must keep working — and must not keep the bias."""
    bus = telemetry.TelemetryBus()
    bus.register("o2ppg", "O2Ring pleth", "raw", 125.0, chans=1)
    for _ in range(6):
        bus.push("o2ppg", [1.0] * 10, 125.0)  # no dev_ns
    row = next(m for m in bus.meta() if m["key"] == "o2ppg")
    assert row["effFs"] is not None, "a stampless stream must still report something"
    assert row["effFs"] > 0.0


def test_device_clock_wins_over_the_host_clock_when_both_are_available():
    """Non-vacuity for the whole group: if the host clock were still in charge, a burst would show it.

    All 12 frames are pushed back-to-back, so the host span is ~microseconds and an arrival-time
    denominator would report an absurd rate. The device stamps say 130 Hz.
    """
    bus = telemetry.TelemetryBus()
    bus.register("ecg_h10", "ECG", "uV", _NOMINAL, chans=1)
    _feed(bus, "ecg_h10", [12])
    eff = next(m for m in bus.meta() if m["key"] == "ecg_h10")["effFs"]
    assert eff < 1000.0, "a host-clock denominator on a single burst reports thousands of Hz"
    assert abs(eff - _NOMINAL) < 1e-3


def test_a_device_clock_that_went_BACKWARD_falls_back_instead_of_reporting_a_negative_rate():
    """Not theoretical: the H10 resets to a 2019 epoch whenever it leaves the strap.

    DEVICE-RATE-TRUTH §3 measured 24 of our own H10 captures carrying `599616000000000000` ns. A reset
    mid-window makes `devN < dev0`, and dividing by that span would report a NEGATIVE rate — which
    `stream_health` would then read as WEAK, i.e. a strap-removal painted as a failing radio.
    """
    bus = telemetry.TelemetryBus()
    bus.register("ecg_h10", "ECG", "uV", _NOMINAL, chans=1)
    bus.push("ecg_h10", [1.0] * _PER_FRAME, _NOMINAL, dev_ns=900_000_000_000_000)
    bus.push("ecg_h10", [1.0] * _PER_FRAME, _NOMINAL, dev_ns=599_616_000_000_000_000 % 1_000_000)  # reset
    row = next(m for m in bus.meta() if m["key"] == "ecg_h10")
    eff = row["effFs"]
    assert eff is None or eff > 0, f"a backward device clock produced {eff} Hz"
    assert row["health"] in ("good", "weak"), "…and must not crash the health rollup"


def _window(frames):
    """`_stream_rate` over a window given as `(arrival_s, dev_s | None)` frames, read at the last arrival."""
    bus = telemetry.TelemetryBus()
    bus.register("ecg_h10", "ECG", "uV", _NOMINAL, chans=1)
    bus._win["ecg_h10"] = telemetry.collections.deque(
        (t, _PER_FRAME, None if d is None else round(d * 1e9)) for t, d in frames
    )
    return bus._stream_rate("ecg_h10", frames[-1][0])[0]


def test_a_device_clock_set_FORWARD_inside_the_window_falls_back_to_the_arrivals():
    """One hour of step read as 0.07 Hz and `weak` until the step left the window. The arrivals say
    73 samples in 0.5 s for each frame, and that is the rate the card shows."""
    hour = 3600.0
    rate = _window([(100.0, 10.0), (100.5, 10.5), (101.0, 11.0 + hour), (101.5, 11.5 + hour)])
    assert rate == _PER_FRAME * 3 / 1.5
    # The step is found at the first pair and at the last pair of the window too.
    assert _window([(100.0, 10.0), (100.5, 10.5 + hour), (101.0, 11.0 + hour)]) == _PER_FRAME * 2 / 1.0
    assert _window([(100.0, 10.0), (100.5, 10.5), (101.0, 11.0 + hour)]) == _PER_FRAME * 2 / 1.0


def test_the_step_limit_is_one_window_more_than_the_host_saw():
    """At the limit the device clock still governs; past it the arrivals do."""
    at = _window([(100.0, 10.0), (100.5, 15.5)])  # 5.5 s of device time on 0.5 s of host time
    assert at == _PER_FRAME / 5.5
    past = _window([(100.0, 10.0), (100.5, 15.75)])
    assert past == _PER_FRAME / 0.5


def test_a_backlog_in_one_burst_is_no_step():
    """Twenty frames of 0.56 s arrive within 0.2 s: 10.7 s of device time in all, 0.56 s for each pair.
    The device clock is right here, and the arrivals would report thousands of Hz."""
    per = _PER_FRAME / _NOMINAL
    rate = _window([(100.0 + i * 0.01, 10.0 + i * per) for i in range(20)])
    assert abs(rate - _NOMINAL) < 1e-3


def test_a_frame_with_no_device_stamp_does_not_hide_or_make_a_step():
    per = _PER_FRAME / _NOMINAL
    ok = _window([(100.0, 10.0), (100.0 + per, None), (100.0 + 2 * per, 10.0 + 2 * per)])
    assert abs(ok - _NOMINAL) < 1e-3
    # One hour of step on the far side of the frame with no stamp: the arrivals give the rate.
    hour = 3600.0
    assert _window([(100.0, 10.0), (100.5, None), (101.0, 11.0 + hour)]) == _PER_FRAME * 2 / 1.0


def test_the_window_ages_out_to_None_rather_than_to_a_measured_zero():
    """Everything older than the window is pruned. The old code returned 0.0 here — a stream that has
    gone quiet is caught by `age_s` (→ stall), so 0.0 added nothing and claimed a measurement."""
    bus = telemetry.TelemetryBus()
    bus.register("ecg_h10", "ECG", "uV", _NOMINAL, chans=1)
    bus.push("ecg_h10", [1.0] * _PER_FRAME, _NOMINAL, dev_ns=1_000_000_000_000)
    # Reach in and age the single frame past the window, which is what wall-clock time would do.
    bus._win["ecg_h10"][0] = (bus._win["ecg_h10"][0][0] - 600.0, _PER_FRAME, 1_000_000_000_000)
    eff, age, warmup = bus._stream_rate("ecg_h10", __import__("time").monotonic())
    assert eff is None, "an aged-out window has not measured 0 Hz; it has measured nothing"


def test_two_frames_in_the_same_instant_with_no_device_stamp_refuse_rather_than_divide_by_zero():
    """The last branch: a stampless stream whose two frames share an arrival time.

    Real on a burst-delivered O2Ring push (the paths that pass no `dev_ns`) when the monotonic clock
    does not tick between two callbacks. Driven through `_win` directly so it is deterministic rather
    than a race — the property under test is the guard, not the scheduler.
    """
    bus = telemetry.TelemetryBus()
    bus.register("o2ppg", "O2Ring pleth", "raw", 125.0, chans=1)
    bus.push("o2ppg", [1.0] * 10, 125.0)
    t = bus._win["o2ppg"][0][0]
    bus._win["o2ppg"].append((t, 10, None))  # same instant, no device stamp
    eff, _age, _warm = bus._stream_rate("o2ppg", t)
    assert eff is None, "a zero-length interval must refuse, never divide"


# ─── AN INTERMITTENT STREAM'S NATURE IS ITS STATE (owner report 2026-09-27, 05:52) ─────────────────
# The owner saw "Raw pleth A (O2Ring)" alternating NO DATA / LIVE while its siblings stayed LIVE at the
# same instant, same device, same link. Measured read-only over a CLOSED window (2026-09-26 23:00→05:00):
#   pleth A      6,762 frame gaps  median 1.98 s  p90 8.08 s  max 33.27 s  1,204 over 6 s (17.8 %)
#   2-wavelength    39             0.25 s         0.44 s      2.68 s       0
#   o2ppg        9,368             0.13 s         0.24 s      2.58 s       0
#   accraw      43,129             0.50 s         0.55 s      3.10 s       0
#   crossings per hour 23→05: 188 · 208 · 189 · 195 · 202 · 222  — flat, all night
# And the link was never the cause: during ALL 1,681 of those gaps every sibling was still arriving.
# Both fs=0 streams share ONE 6 s event window, so only the sparse one flapped.

_QUIET = 45.0  # capture.O2_PLETHA_QUIET_S — 33.27 s measured max + ~35 % headroom


def test_an_intermittent_stream_says_so_instead_of_flapping():
    """THE PLANT, at the measured cadence. Every gap the ring really produces — the 1.98 s median, the
    8.08 s p90, the 33.27 s worst — reads as one steady state, where the 6 s window called the last two
    NO DATA. Fails on origin/main, where there is no `quiet_s` to pass."""
    for age in (0.5, 1.98, 8.08, 33.27, 44.9):
        assert telemetry.stream_health(0, None, age, quiet_s=_QUIET) == "intermittent", age


def test_the_same_gap_on_a_continuous_sibling_is_still_absent():
    """The discriminating case: 33 s is NORMAL for pleth A and ABSENT for o2ppg, which is fs=125 and
    keeps the waveform branch untouched. One number, two answers, because the streams differ."""
    assert telemetry.stream_health(0, None, 33.27, quiet_s=_QUIET) == "intermittent"
    assert telemetry.stream_health(125, 120.0, 33.27) == "stall"


def test_a_fresh_session_reads_intermittent_from_the_first_frame():
    """WHY `quiet_s` IS PRE-STATED AND NOT A RUNNING QUANTILE (§🧾). At connect there is no history, so a
    bound adapted from the data it judges would fall back to the 6 s window and bring the flap back at
    every session start — the flap would simply move to the first minutes of every night. A cited
    constant is known before the first frame arrives."""
    assert telemetry.stream_health(0, None, 0.1, quiet_s=_QUIET) == "intermittent"
    # and with no rate measurable yet either — warmup must not change the answer for such a stream
    assert telemetry.stream_health(0, None, 8.08, True, quiet_s=_QUIET) == "intermittent"


def test_the_true_stall_is_still_reachable_from_intermittent():
    """CONTROL. Naming the intermittency must not cost the real alarm: 90 s of silence is the same figure
    `capture._STREAM_STALL_S` tears the session down at, so the card cannot stay LIVE past the point the
    daemon gives up."""
    assert telemetry.stream_health(0, None, 89.9, quiet_s=_QUIET) == "intermittent"
    assert telemetry.stream_health(0, None, 90.1, quiet_s=_QUIET) == "stall"


def test_every_stream_without_quiet_s_is_judged_exactly_as_before():
    """CONTROL, and the one that protects the Polar cards: `quiet_s=None` is the default and both Polar
    call sites pass nothing, so waveform and event streams keep their old verdicts to the letter."""
    assert telemetry.stream_health(130, 125.0, 1.0) == "good"  # H10 ECG, fresh
    assert telemetry.stream_health(130, 125.0, 10.0) == "stall"  # H10 ECG, silent past 6 s
    assert telemetry.stream_health(130, 50.0, 1.0) == "weak"  # below 70 % of nominal
    assert telemetry.stream_health(0, None, 3.0) == "good"  # event stream inside its window
    assert telemetry.stream_health(0, None, 7.0) == "stall"  # event stream past it
    assert telemetry.stream_health(130, 125.0, None) == "idle"  # declared, never pushed


def test_the_bus_publishes_the_why_and_the_OBSERVED_gaps_only_for_such_a_stream():
    """The card shows a reason rather than a bare word, and the observed distribution rides beside the
    pre-stated one so a ring that changes behaviour is visible instead of absorbed. Absent entirely on a
    normal stream, so no existing consumer sees a new field."""
    bus = telemetry.TelemetryBus()
    bus.register("o2pletha", "Raw pleth A (O2Ring)", "raw", 0, chans=1, device="Ring", quiet_s=_QUIET)
    bus.register("ecg", "ECG", "uV", 130, device="H10")
    rows = {r["key"]: r for r in bus.meta()}
    assert rows["o2pletha"]["quietS"] == _QUIET
    assert "45s" in rows["o2pletha"]["healthWhy"] and "90s" in rows["o2pletha"]["healthWhy"]
    # and a registered stream states its NATURE, not only its cadence — an operator glancing at the card
    # must be able to tell a designed trickle from a fault without leaving the page.
    bus.register("o2p2", "Raw pleth A (O2Ring)", "raw", 0, quiet_s=_QUIET, quiet_why="residual drain —")
    assert {r["key"]: r for r in bus.meta()}["o2p2"]["healthWhy"].startswith("residual drain —")
    assert "observedGap" in rows["o2pletha"]
    assert rows["o2pletha"]["observedGap"] is None, "no pushes yet ⇒ no gap measured, not a zero (§∅)"
    for absent in ("quietS", "healthWhy", "observedGap"):
        assert absent not in rows["ecg"], absent


def test_the_observed_gaps_are_MEASURED_from_the_pushes_not_asserted():
    """The diagnostic's own arithmetic, on real pushes. This is what makes the pre-stated constant
    checkable against the device in front of you: if a ring's observed gaps stop matching the 33.27 s the
    citation rests on, that is a finding to write down, not something an adaptive bound should absorb."""
    bus = telemetry.TelemetryBus()
    bus.register("o2pletha", "Raw pleth A (O2Ring)", "raw", 0, chans=1, device="Ring", quiet_s=_QUIET)
    for _ in range(4):
        bus.push("o2pletha", [[1], [2]])
    row = {r["key"]: r for r in bus.meta()}["o2pletha"]
    g = row["observedGap"]
    assert g is not None and g["n"] == 3, g  # 4 pushes ⇒ 3 intervals
    for k in ("medianS", "p99S", "maxS"):
        assert isinstance(g[k], float) and g[k] >= 0.0, (k, g)
    assert g["maxS"] >= g["p99S"] >= 0.0 and g["maxS"] >= g["medianS"], g
    # and the state is still the stream's nature, not a verdict about these four pushes
    assert row["health"] == "intermittent", row


# ── absence drain group 2a: the diff-scoped survivors in push() / snapshot() ─────────────────────────


def test_the_ring_KEEPS_its_history_across_pushes_and_across_a_resize():
    """mutants 50 / 51 (`ring = None` / `.get(None)`) rebuild an empty ring on every push; 54 (`== cap`)
    never resizes; 58 (`deque(maxlen=cap)`) resizes but drops what it held."""
    bus = telemetry.TelemetryBus(ring_seconds=1.0)
    bus.push("ecg", list(range(100)), fs=100)  # cap 100
    bus.push("ecg", [100, 101], fs=100)
    v = bus.snapshot("ecg")["v"]
    assert len(v) == 100 and v[-1] == 101.0 and v[0] == 2.0  # history kept, oldest two evicted
    bus.push("ecg", [102], fs=200)  # cap 200: the ring grows and carries its contents over
    v = bus.snapshot("ecg")["v"]
    assert len(v) == 101 and v[0] == 2.0 and v[-1] == 102.0
    bus.push("ecg", list(range(1000, 1150)), fs=200)
    assert len(bus.snapshot("ecg")["v"]) == 200  # the grown cap is the one enforced


def test_a_declared_streams_snapshot_carries_its_rate_and_labels():
    """mutants 9 / 18: `if (m) and False` publishes a DECLARED stream as undeclared (no rate, no labels)."""
    bus = telemetry.TelemetryBus()
    bus.register("acc_h10", "ACC (Polar H10)", "g", 200, chans=3, labels=("X", "Y", "Z"))
    snap = bus.snapshot("acc_h10")
    assert snap["fs"] == 200 and snap["labels"] == ["X", "Y", "Z"] and snap["chans"] == 3


def test_the_rate_window_keeps_an_entry_exactly_at_its_cutoff(monkeypatch):
    """mutant 76: `w[0][0] <= cutoff` drops a frame that is exactly _RATE_WIN_S old; the window is
    half-open at its far end, so it stays."""
    clock = {"t": 1000.0}
    monkeypatch.setattr(telemetry.time, "monotonic", lambda: clock["t"])
    bus = telemetry.TelemetryBus()
    bus.push("ecg", [1], fs=130)
    clock["t"] += telemetry._RATE_WIN_S
    bus.push("ecg", [2], fs=130)
    assert len(bus._win["ecg"]) == 2
    clock["t"] += 0.001
    bus.push("ecg", [3], fs=130)
    assert len(bus._win["ecg"]) == 2  # the first is now past the cutoff


def test_a_shape_breach_is_logged_naming_the_stream_and_the_mismatch(caplog):
    """mutants 32 / 33: the log line's arguments replaced by None would still log, naming nothing."""
    import logging

    bus = telemetry.TelemetryBus()
    bus.register("acc_h10", "ACC", "g", 200, chans=3)
    with caplog.at_level(logging.ERROR, logger="tepna.telemetry"):
        bus.push("acc_h10", [[1, 2]])
    msgs = [r.getMessage() for r in caplog.records if "SHAPE BREACH" in r.getMessage()]
    assert len(msgs) == 1 and "'acc_h10'" in msgs[0] and "declared 3 channel(s), frame carried 2" in msgs[0], msgs


# ── RingRecordGate: on the charger, off the body or idle, the ring records nothing (owner, 2026-10-11) ────
# Exact values throughout: each assertion is the contract, so a mutant that moves a boundary, flips a
# comparison or rewords a log line has something here that disagrees with it.


def test_ring_gate_claims_nothing_before_the_first_frame():
    g = telemetry.RingRecordGate()
    assert g.recording is None and g.grace_s == 180.0


def test_ring_gate_a_docked_ring_stops_at_once_and_says_so_once():
    g = telemetry.RingRecordGate(180.0)
    assert g.observe(False, True, 0.0) == (False, "on its charger — not recording")
    assert g.observe(False, True, 1.0) == (False, None), "a ring on its dock all day logs ONE line"
    assert g.observe(True, True, 2.0) == (False, None), "the dock wins over a contact byte"
    assert g.recording is False


def test_ring_gate_a_worn_ring_records_at_once():
    g = telemetry.RingRecordGate(180.0)
    assert g.observe(True, False, 0.0) == (True, "worn — recording")
    assert g.observe(True, False, 1.0) == (True, None)


def test_ring_gate_an_unknown_wear_records_because_an_unknown_never_stops_anything():
    g = telemetry.RingRecordGate(180.0)
    assert g.observe(None, False, 0.0) == (True, "wear unknown (probe fault) — recording")


def test_ring_gate_off_the_finger_records_through_the_grace_and_stops_exactly_at_it():
    g = telemetry.RingRecordGate(180.0)
    assert g.observe(False, False, 1000.0) == (True, "no finger contact")
    assert g.observe(False, False, 1179.0) == (True, None), "179 s off is a slipped finger, still recorded"
    assert g.observe(False, False, 1180.0) == (False, "no finger contact for 180 s — not recording")
    assert g.observe(False, False, 1500.0) == (False, None)
    assert g.observe(True, False, 1501.0) == (True, "worn — recording"), "contact resumes at once"


def test_ring_gate_a_contact_or_a_dock_restarts_the_off_finger_clock():
    g = telemetry.RingRecordGate(180.0)
    g.observe(False, False, 0.0)
    g.observe(True, False, 170.0)
    assert g.observe(False, False, 200.0) == (True, None)
    assert g.observe(False, False, 379.0) == (True, None), "the clock started again at 200, not at 0"
    assert g.observe(False, False, 380.0)[0] is False
    h = telemetry.RingRecordGate(180.0)
    h.observe(False, False, 0.0)
    h.observe(False, True, 100.0)
    assert h.observe(False, False, 150.0) == (True, "no finger contact")
    assert h.observe(False, False, 329.0) == (True, None), "off the dock at 150: the clock starts there"
    u = telemetry.RingRecordGate(180.0)
    u.observe(False, False, 0.0)
    u.observe(None, False, 170.0)
    assert u.observe(False, False, 349.0) == (True, None), "an unknown frame restarts it too"


def test_ring_gate_a_zero_grace_turns_the_off_finger_stop_off_but_never_the_dock():
    g = telemetry.RingRecordGate(0.0)
    assert g.observe(False, False, 0.0) == (True, "no finger contact")
    assert g.observe(False, False, 10_000.0) == (True, None)
    assert g.observe(False, True, 10_001.0) == (False, "on its charger — not recording")
    n = telemetry.RingRecordGate(-1.0)
    n.observe(False, False, 0.0)
    assert n.observe(False, False, 10_000.0) == (True, None)


def test_ring_docked_states_are_charging_and_full_never_low():
    """`batt_state` 3 is LOW (<10 %). A low ring on a finger must keep recording."""
    assert telemetry.RING_DOCKED_BATT_STATES == frozenset({1, 2})
    assert 3 not in telemetry.RING_DOCKED_BATT_STATES and 0 not in telemetry.RING_DOCKED_BATT_STATES


def test_ring_charging_hands_back_the_flag_AND_WHAT_OBSERVED_IT():
    """§∅. The ring's own byte is the strongest dock evidence any device here gives, and a reader still
    cannot use a published `charging: false` unless the record names what looked. The four Polar
    writers pair a reason with every flag; this is the ring's one spelling of the same pair."""
    assert telemetry.ring_charging(1) == (True, "ring-batt-state"), "1 is charging"
    assert telemetry.ring_charging(2) == (True, "ring-batt-state"), "2 is full, still on the dock"
    assert telemetry.ring_charging(0) == (False, "ring-batt-state"), "a measured NOT-docked, named"
    assert telemetry.ring_charging(3) == (False, "ring-batt-state"), "3 is LOW, on a finger"
    assert telemetry.ring_charging(None) == (None, None), "no frame was read: never a False nobody measured"
    assert telemetry.RING_CHARGING_WHY == "ring-batt-state", "one spelling, read by every consumer"


# ── the observed gaps hold a gap longer than the rate window (board #19525, U32-1) ──────────────────
def _gap_bus(monkeypatch):
    clock = {"t": 1000.0}
    monkeypatch.setattr(telemetry.time, "monotonic", lambda: clock["t"])
    bus = telemetry.TelemetryBus()
    bus.register("o2pletha", "Raw pleth A (O2Ring)", "raw", 0, chans=1, device="Ring", quiet_s=_QUIET)

    def push_after(gap_s):
        clock["t"] += gap_s
        bus.push("o2pletha", [[1]])

    return bus, push_after


def _observed(bus):
    return {r["key"]: r for r in bus.meta()}["o2pletha"]["observedGap"]


def test_the_observed_gaps_hold_a_gap_longer_than_the_rate_window(monkeypatch):
    """The rate window drops each push older than 5 s, so a diagnostic that read it never saw a long
    gap: the largest gap here was published as 2.0 s, and each long gap gave no read at all."""
    bus, push_after = _gap_bus(monkeypatch)
    push_after(0.0)
    assert _observed(bus) is None, "one push has no gap, and that is not a gap of zero"
    for gap in (2.0, 2.0, 8.0, 2.0, 33.0, 2.0, 60.0, 2.0, 80.0):
        push_after(gap)
    assert telemetry._RATE_WIN_S < 8.0
    assert _observed(bus) == {"n": 9, "medianS": 2.0, "p99S": 80.0, "maxS": 80.0}


def test_the_observed_gaps_keep_the_last_gaps_by_count(monkeypatch):
    bus, push_after = _gap_bus(monkeypatch)
    push_after(0.0)
    push_after(70.0)
    for _ in range(telemetry._GAP_KEEP - 1):
        push_after(1.0)
    assert _observed(bus) == {"n": telemetry._GAP_KEEP, "medianS": 1.0, "p99S": 1.0, "maxS": 70.0}
    push_after(1.0)
    assert _observed(bus) == {"n": telemetry._GAP_KEEP, "medianS": 1.0, "p99S": 1.0, "maxS": 1.0}
    assert telemetry._GAP_KEEP == 512


def test_an_unregistered_stream_starts_its_gaps_again(monkeypatch):
    """The time between the last push before an unregister and the first push after it is no gap of
    the stream: the stream did not exist then."""
    bus, push_after = _gap_bus(monkeypatch)
    push_after(0.0)
    push_after(3.0)
    bus.unregister("o2pletha")
    bus.register("o2pletha", "Raw pleth A (O2Ring)", "raw", 0, chans=1, device="Ring", quiet_s=_QUIET)
    assert _observed(bus) is None
    push_after(500.0)
    assert _observed(bus) is None
    push_after(4.0)
    assert _observed(bus) == {"n": 1, "medianS": 4.0, "p99S": 4.0, "maxS": 4.0}


# ── the edges of the bus (the mutation run of this change) ───────────────────────────────────────
def test_the_default_ring_holds_12_seconds():
    bus = telemetry.TelemetryBus()
    bus.push("ecg", list(range(2000)), fs=130)
    assert len(bus.snapshot("ecg")["v"]) == 12 * 130


def test_the_observed_median_is_the_middle_gap(monkeypatch):
    bus, push_after = _gap_bus(monkeypatch)
    push_after(0.0)
    for gap in (1.0, 2.0, 3.0, 4.0, 5.0, 6.0):
        push_after(gap)
    assert _observed(bus) == {"n": 6, "medianS": 4.0, "p99S": 6.0, "maxS": 6.0}


def test_the_observed_gaps_are_published_to_the_millisecond(monkeypatch):
    bus, push_after = _gap_bus(monkeypatch)
    push_after(0.0)
    for gap in (0.12345, 0.61234, 0.91234):
        push_after(gap)
    assert _observed(bus) == {"n": 3, "medianS": 0.612, "p99S": 0.912, "maxS": 0.912}


def test_an_unregister_of_a_stream_that_was_never_declared_is_no_error():
    bus = telemetry.TelemetryBus()
    bus.unregister("never_declared")
    assert "never_declared" not in {m["key"] for m in bus.meta()}


def test_an_unregistered_stream_starts_its_rate_and_its_active_mark_again(monkeypatch):
    bus, push_after = _gap_bus(monkeypatch)
    push_after(0.0)
    push_after(1.0)
    row = {r["key"]: r for r in bus.meta()}["o2pletha"]
    assert row["active"] is True and row["effFs"] == 1.0
    bus.unregister("o2pletha")
    bus.register("o2pletha", "Raw pleth A (O2Ring)", "raw", 0, chans=1, device="Ring", quiet_s=_QUIET)
    assert {r["key"]: r for r in bus.meta()}["o2pletha"]["active"] is False
    push_after(1.0)
    row = {r["key"]: r for r in bus.meta()}["o2pletha"]
    assert row["active"] is True and row["effFs"] is None, "one push after the register spans no interval"


# ── a stream declared again with no unregister (board #20074) ───────────────────────────────────────
def _declare_again(bus):
    bus.register("o2pletha", "Raw pleth A (O2Ring)", "raw", 0, chans=1, device="Ring", quiet_s=_QUIET)


def test_an_absence_before_a_new_declaration_is_no_gap_of_the_stream(monkeypatch):
    """The ring stream has no unregister. Its capture declares it again when the ring returns, and the
    hours of the absence are not a gap between two pushes of one capture."""
    bus, push_after = _gap_bus(monkeypatch)
    push_after(0.0)
    push_after(2.0)
    _declare_again(bus)
    push_after(32400.0)
    assert _observed(bus) == {"n": 1, "medianS": 2.0, "p99S": 2.0, "maxS": 2.0}


def test_a_new_declaration_takes_the_gap_of_one_push_only(monkeypatch):
    bus, push_after = _gap_bus(monkeypatch)
    push_after(0.0)
    _declare_again(bus)
    push_after(100.0)
    assert _observed(bus) is None
    push_after(5.0)
    push_after(7.0)
    assert _observed(bus) == {"n": 2, "medianS": 7.0, "p99S": 7.0, "maxS": 7.0}


def test_a_declaration_of_one_stream_keeps_the_gap_of_another(monkeypatch):
    bus, push_after = _gap_bus(monkeypatch)
    push_after(0.0)
    push_after(0.0)
    bus.register("acc_o2", "ACC (O2Ring)", "raw", 0, chans=3, device="Ring")
    push_after(9.0)
    assert _observed(bus) == {"n": 2, "medianS": 9.0, "p99S": 9.0, "maxS": 9.0}


# ── the survivors of the mutation run on head b509df05d ─────────────────────────────────────────────
def test_a_declared_stream_publishes_its_label_and_its_unit():
    bus = telemetry.TelemetryBus()
    bus.register("gyro_verity", "GYRO", "dps", 52, chans=3)
    row = {r["key"]: r for r in bus.meta()}["gyro_verity"]
    assert row["label"] == "GYRO"
    assert row["unit"] == "dps"


def test_an_unregistered_stream_has_no_last_push_when_it_is_declared_again(monkeypatch):
    """The stall check reads the time of the last push. A stream that was dropped and declared again
    has no push yet, so its health is the health of a stream that never pushed."""
    bus, push_after = _gap_bus(monkeypatch)
    push_after(0.0)
    push_after(1.0)
    bus.unregister("o2pletha")
    _declare_again(bus)
    monkeypatch.setattr(telemetry.time, "monotonic", lambda: 9000.0)
    health = {r["key"]: r for r in bus.meta()}["o2pletha"]["health"]
    assert health == "idle", "a last push from before the drop reads as a stall"


# ── `_stream_rate`: the whole answer at each of its limits ──────────────────────────────────────────


def _answer(*frames, at):
    """`(rate, age, warm-up)` for frames given as `(arrival_s, dev_ns | None)`, 10 samples each."""
    bus = telemetry.TelemetryBus()
    bus._win["s"] = telemetry.collections.deque((t, 10, d) for t, d in frames)
    return bus._stream_rate("s", at)


def test_a_stream_with_no_interval_to_measure_is_in_its_warm_up():
    assert _answer(at=9.0) == (None, None, True), "no frame at all"
    assert _answer((1.0, None), at=9.0) == (None, None, True), "the only frame is too old"
    assert _answer((9.0, None), (9.0, None), at=9.0) == (None, None, True), "two frames of one instant"


def test_a_frame_exactly_as_old_as_the_window_still_counts():
    end = 4.0 + telemetry._RATE_WIN_S
    assert _answer((4.0, None), (end, None), at=end) == (2.0, None, False)


def test_the_warm_up_ends_at_its_limit():
    assert telemetry._WARMUP_S == 1.5
    assert _answer((8.0, None), (9.5, None), at=9.5) == (10 / 1.5, None, False)
    assert _answer((8.0, None), (9.25, None), at=9.5) == (8.0, None, True)


def test_a_device_clock_that_stands_still_gives_the_rate_to_the_arrival_times():
    assert _answer((7.0, 5), (9.0, 5), at=9.0) == (5.0, None, False)


def test_the_limit_of_a_device_clock_step_is_one_window_to_the_nanosecond():
    limit = round((1 + telemetry._RATE_WIN_S) * 1e9)
    assert telemetry._dev_stepped([(0.0, 10, 0), (1.0, 10, limit)]) is False
    assert telemetry._dev_stepped([(0.0, 10, 0), (1.0, 10, limit + 1)]) is True
