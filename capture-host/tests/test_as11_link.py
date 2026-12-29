# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""as11_link — the AS11 BLE link layer, exercised against the published spec.

Covers FIG framing (incl. resume-mid-stream and incomplete-packet branches), the key
derivations, a full simulated SRP-6a exchange (client M1/M2/K vs a device side built from
the same table), and every RPC builder including its refusals. The AES payload cipher is
NOT here — it is dependency-injected into as11_pull (see that module's header) so this gated
module carries no non-stdlib crypto dependency.
"""

import hashlib
import hmac
import json
import struct

import as11_link as L
import pytest


# ── FIG framing ──────────────────────────────────────────────────────────────
def test_frame_roundtrips_and_resumes_after_leading_garbage():
    frame = L.fig_frame(L.VCID_ENC_TX, b'{"id":1}')
    vcid, payload, rest = L.fig_unframe(b"\x00\x11" + frame + b"tail")
    assert vcid == L.VCID_ENC_TX and payload == b'{"id":1}' and rest == b"tail"


def test_frame_roundtrips_empty_payload():
    vcid, payload, rest = L.fig_unframe(L.fig_frame(L.VCID_PLAIN_TX, b""))
    assert vcid == L.VCID_PLAIN_TX and payload == b"" and rest == b""


def test_unframe_none_without_sync():
    assert L.fig_unframe(b"no sync word here") is None


def test_unframe_none_when_header_incomplete():
    assert L.fig_unframe(L.fig_frame(1, b"abcd")[:10]) is None


def test_unframe_none_when_payload_incomplete():
    assert L.fig_unframe(L.fig_frame(1, b"abcdef")[:-1]) is None


# ── key material ─────────────────────────────────────────────────────────────
def test_session_key_matches_spec():
    K, n = b"K" * 32, bytes.fromhex("00112233445566778899aabbccddeeff")
    assert L.session_key(K, n) == hashlib.sha256(K + n).digest()


def test_session_key_rejects_short_key():
    with pytest.raises(ValueError):
        L.session_key(b"short", b"n")


def test_session_proof_matches_spec():
    K, ch = b"K" * 32, b"challenge-bytes"
    assert L.session_proof(K, ch) == hmac.new(K, ch, hashlib.sha256).digest()


def test_session_proof_rejects_short_key():
    with pytest.raises(ValueError):
        L.session_proof(b"short", b"c")


# ── SRP-6a: a full exchange against a device side built from the same table ──
def test_srp_client_and_device_agree_on_key_and_proofs():
    passkey, salt = "4867", bytes(range(16))
    x = int.from_bytes(L._h(salt, L._h(passkey.encode())), "big")
    v = pow(L.SRP_G, x, L.SRP_N)  # device verifier
    b_priv = 0x2BADC0DE
    k = int.from_bytes(L._h(L._pad(L.SRP_N), L._pad(L.SRP_G)), "big")
    B = (k * v + pow(L.SRP_G, b_priv, L.SRP_N)) % L.SRP_N
    cli = L.SrpClient(private_value=0x1234)
    assert cli.public_hex() == L._pad(cli.A).hex()
    m1, m2_expected, K = cli.prove(L._pad(B).hex(), salt.hex(), passkey)
    u = int.from_bytes(L._h(L._pad(cli.A), L._pad(B)), "big")
    S_dev = pow(cli.A * pow(v, u, L.SRP_N), b_priv, L.SRP_N)
    K_dev = L._h(L._pad(S_dev))
    assert K == K_dev
    hn, hg = L._h(L._pad(L.SRP_N)), L._h(L._pad(L.SRP_G))
    m1_dev = L._h(bytes(p ^ q for p, q in zip(hn, hg)), salt, L._pad(cli.A), L._pad(B), K_dev)
    assert m1 == m1_dev.hex()
    assert m2_expected == L._h(L._pad(cli.A), m1_dev, K_dev).hex()


def test_srp_client_generates_a_random_private_value_by_default():
    assert L.SrpClient().A != L.SrpClient().A


# ── RPC builders ─────────────────────────────────────────────────────────────
def test_rpc_omits_params_when_none():
    obj = json.loads(L.rpc("GetDateTime", None, rpc_id=7, version="1.0"))
    assert obj == {"jsonrpc": "1.0", "method": "GetDateTime", "id": 7} and "params" not in obj


def test_rpc_includes_params_when_given():
    assert json.loads(L.rpc("X", {"a": 1}, rpc_id=3, version="2.0"))["params"] == {"a": 1}


def test_session_and_pairing_builders():
    assert json.loads(L.request_session("cid"))["method"] == "RequestSession"
    assert json.loads(L.check_session_integrity("ab"))["params"]["response"] == "ab"
    assert json.loads(L.start_key_exchange("00"))["params"]["clientPk"] == "00"
    assert json.loads(L.confirm_key_exchange("m1"))["params"]["clientConfirmation"] == "m1"


def test_get_date_time_builder_shape():
    obj = json.loads(L.get_date_time(13))
    assert obj["method"] == "GetDateTime" and obj["jsonrpc"] == "1.0" and "params" not in obj


def test_get_items_builds_array_and_rejects_bad_names():
    assert json.loads(L.get_items(["A", "B"]))["params"] == ["A", "B"]
    for bad in ([], [""], [1]):
        with pytest.raises(ValueError):
            L.get_items(bad)


def test_start_spool_requires_from_dt_and_max_spool_size():
    # HARDWARE-CONFIRMED shape: fromDateTime AND maxSpoolSize both present, or the AS11 answers -32602.
    obj = json.loads(L.start_spool("Summary", "2026-04-29T00:00:00.000Z"))
    assert obj["params"]["spoolAddress"]["Summary"] == {"fromDateTime": "2026-04-29T00:00:00.000Z"}
    assert obj["params"]["maxSpoolSize"] == 4096
    assert obj["method"] == "StartSpool" and obj["id"] == 14 and obj["jsonrpc"] == "1.0"


def test_start_spool_rejects_a_missing_from_dt():
    # an empty spool address is what the device rejects — so it must never be built; the message names it
    for bad in (None, ""):
        with pytest.raises(ValueError, match="fromDateTime"):
            L.start_spool("Summary", bad)


def test_start_spool_defaults_to_the_one_shipped_size():
    # ONE place holds the shipped number (WU8). A test that repeated 4096 as a literal would still
    # pass after somebody moved the constant, so read the constant and assert the WIRE carries it.
    obj = json.loads(L.start_spool("Summary", "2026-04-29T00:00:00.000Z"))
    assert obj["params"]["maxSpoolSize"] == L.DEFAULT_MAX_SPOOL_SIZE


def test_start_spool_carries_a_stated_size_and_reads_none_as_the_default():
    stated = json.loads(L.start_spool("Summary", "2026-04-29T00:00:00.000Z", 262144))
    assert stated["params"]["maxSpoolSize"] == 262144
    # `None` is ABSENCE, never "no limit" and never a zero — it resolves to the shipped number.
    absent = json.loads(L.start_spool("Summary", "2026-04-29T00:00:00.000Z", None))
    assert absent["params"]["maxSpoolSize"] == L.DEFAULT_MAX_SPOOL_SIZE


def test_start_spool_refuses_a_non_positive_size():
    # The device answers -32602 to a request it cannot serve, so refuse before the radio sees it.
    for bad in (0, -1):
        with pytest.raises(ValueError, match="positive byte count"):
            L.start_spool("Summary", "2026-04-29T00:00:00.000Z", bad)
    # ONE is the smallest legal size, and it must pass. Without this the boundary reads `<= 1` just as
    # well as `<= 0`, and a config of 1 would refuse a request the device would have answered.
    one = json.loads(L.start_spool("Summary", "2026-04-29T00:00:00.000Z", 1))
    assert one["params"]["maxSpoolSize"] == 1


def test_pull_spool_fragments_builder():
    obj = json.loads(L.pull_spool_fragments(12))
    assert obj["params"]["spoolId"] == 12 and obj["method"] == "PullSpoolFragments"


# ── StartStream (live waveform) ────────────────────────────────────────────────
def test_start_stream_builds_the_request_with_a_defaulted_report_interval():
    obj = json.loads(L.start_stream(["PatientFlow", "MaskPressure"], 40))
    assert obj["method"] == "StartStream" and obj["jsonrpc"] == "1.0"
    p = obj["params"]
    assert p["dataIds"] == ["PatientFlow", "MaskPressure"]
    assert p["sampleIntervalMs"] == 40
    assert p["reportIntervalMs"] == 200, "reportIntervalMs defaults to exactly 5× the sample interval"


def test_start_stream_all_defaults_are_the_documented_values():
    """Calling with ONLY the dataIds must produce the hardware-confirmed defaults: 40 ms sample, 200 ms
    report (5×), and rpc id 16. Pins each default value, not just the shape."""
    obj = json.loads(L.start_stream(["PatientFlow"]))
    assert obj["id"] == 16, "the default rpc_id is 16"
    p = obj["params"]
    assert p["sampleIntervalMs"] == 40 and p["reportIntervalMs"] == 200


def test_start_stream_uses_the_rpc_id_it_is_given():
    assert json.loads(L.start_stream(["PatientFlow"], 40, rpc_id=99))["id"] == 99


def test_start_stream_honours_an_explicit_report_interval():
    p = json.loads(L.start_stream(["SpO2"], 1000, 1000))["params"]
    assert p["reportIntervalMs"] == 1000


def test_start_stream_rejects_an_empty_or_malformed_id_list():
    for bad in ([], [""], [1], ["ok", ""]):
        with pytest.raises(ValueError, match="dataId"):
            L.start_stream(bad, 40)


def test_start_stream_accepts_exactly_thirty_ids_but_rejects_thirty_one():
    """The cap is INCLUSIVE at 30 (`> 30`, not `>= 30`): 30 is the documented maximum and must build."""
    assert len(json.loads(L.start_stream([f"d{i}" for i in range(30)], 40))["params"]["dataIds"]) == 30
    with pytest.raises(ValueError, match="at most 30"):
        L.start_stream([f"d{i}" for i in range(31)], 40)


def test_start_stream_bounds_the_sample_interval():
    for bad in (9, 65001):
        with pytest.raises(ValueError, match="10.*65000"):
            L.start_stream(["PatientFlow"], bad)
    # the inclusive edges are accepted
    assert json.loads(L.start_stream(["PatientFlow"], 10))["params"]["sampleIntervalMs"] == 10
    assert json.loads(L.start_stream(["PatientFlow"], 65000))["params"]["sampleIntervalMs"] == 65000


def test_start_stream_report_interval_lower_bound_is_inclusive_at_one():
    """The report window may be as small as 1 ms (`1 <= report`, not `2 <=` or `1 <`): report=1 must
    build. Pins the lower boundary against both an off-by-one and a strict-inequality mutant."""
    assert json.loads(L.start_stream(["PatientFlow"], 40, 1))["params"]["reportIntervalMs"] == 1


def test_start_stream_report_interval_may_not_exceed_five_times_the_sample():
    with pytest.raises(ValueError, match="reportIntervalMs"):
        L.start_stream(["PatientFlow"], 40, 201)  # 5× is 200
    assert json.loads(L.start_stream(["PatientFlow"], 40, 200))["params"]["reportIntervalMs"] == 200
    with pytest.raises(ValueError, match="reportIntervalMs"):
        L.start_stream(["PatientFlow"], 40, 0)  # must be ≥ 1


# ── FIG CRC verification (2026-09-19) ─────────────────────────────────────────
# `fig_frame` has ALWAYS written both CRCs — the payload CRC32 inside the header struct and a CRC32
# over that header — and `fig_unframe` verified NEITHER: the payload CRC went into a discard name and
# the header CRC at bytes 12-16 was never read. The payload cipher is AES-256-CBC with no MAC, so a
# flipped bit surfaced only if it happened to break the pad or the JSON.


def _corrupt(frame: bytes, index: int) -> bytes:
    b = bytearray(frame)
    b[index] ^= 0xFF
    return bytes(b)


def test_a_clean_frame_still_roundtrips_and_reports_NOTHING():
    """The positive control. A verifier that rejects everything would pass the tests below."""
    seen = []
    frame = L.fig_frame(L.VCID_PLAIN_TX, b"hello")
    vcid, payload, rest = L.fig_unframe(frame, on_bad_crc=seen.append)
    assert (vcid, payload, rest) == (L.VCID_PLAIN_TX, b"hello", b"")
    assert seen == [], "a good frame must not report a CRC failure"


def test_a_corrupt_PAYLOAD_is_detected_and_named():
    """The half nothing else covers: the header verifies, so the frame LOOKS well-formed, and only the
    payload CRC separates it from a real one."""
    seen = []
    frame = L.fig_frame(L.VCID_PLAIN_TX, b"hello")
    assert L.fig_unframe(_corrupt(frame, len(frame) - 1), on_bad_crc=seen.append) is None
    assert seen == ["payload"]


def test_a_corrupt_HEADER_is_detected_and_named():
    seen = []
    frame = L.fig_frame(L.VCID_PLAIN_TX, b"hello")
    assert L.fig_unframe(_corrupt(frame, 5), on_bad_crc=seen.append) is None
    assert seen == ["header"]


def test_a_CORRUPT_FRAME_DOES_NOT_WEDGE_THE_STREAM():
    """🔴 THE REASON A BAD CRC RESYNCS INSTEAD OF RETURNING None, and it is a property of OUR caller.

    The notify handler of `capture.py` waits for more octets when no frame comes out. A corrupt frame that merely returned None would sit at the head of the
    buffer forever — every later notification re-parsing the same bad bytes and breaking again, with
    the link permanently deaf and no error anywhere. So the corrupt frame must be skipped WITHIN the
    call and the next good one delivered, which is what lets the caller advance."""
    good = L.fig_frame(L.VCID_PLAIN_TX, b"hello")
    for label, bad in (("header", _corrupt(good, 5)), ("payload", _corrupt(good, len(good) - 1))):
        seen = []
        r = L.fig_unframe(bad + good, on_bad_crc=seen.append)
        assert r is not None, f"{label}: a corrupt frame must not hide the good frame behind it"
        assert r[1] == b"hello" and seen == [label]
        assert r[2] == b"", "the remainder must exclude everything skipped, so the caller can trim"


def test_a_payload_failure_is_ONE_report_when_its_payload_holds_sync_words():
    """The search goes on inside the bad frame, and each sync word there is no frame: its header does not
    verify. The frame is one fault on the link, so it is one report, not several."""
    good = L.fig_frame(L.VCID_PLAIN_TX, struct.pack("<I", L.FIG_SYNC) * 3)
    seen = []
    r = L.fig_unframe(_corrupt(good, len(good) - 1) + good, on_bad_crc=seen.append)
    assert seen == ["payload"], f"expected one report, got {seen}"
    assert r is not None and r[1] == struct.pack("<I", L.FIG_SYNC) * 3


@pytest.mark.parametrize("lost", [1, 4, 20, 60])
def test_a_frame_that_lost_bytes_does_not_take_the_next_good_frame_with_it(lost):
    """The length in the header is what the machine sent. When `lost` bytes did not arrive, the next frame
    starts inside that length, and a skip of the stated length removed it too."""
    one, two, three = (L.fig_frame(L.VCID_PLAIN_TX, bytes([i]) * 64) for i in (1, 2, 3))
    cut = one[: L.FIG_HEADER_LEN + 2] + one[L.FIG_HEADER_LEN + 2 + lost :]
    seen = []
    got, rest = [], cut + two + three
    for _ in range(2):
        _vcid, payload, rest = L.fig_unframe(rest, on_bad_crc=seen.append)
        got.append(payload[:1])
    assert (got, rest, seen) == ([b"\x02", b"\x03"], b"", ["payload"])


def test_a_bad_frame_after_a_reported_one_is_reported_too():
    """The quiet range ends with the stated length of the first bad frame."""
    good = L.fig_frame(L.VCID_PLAIN_TX, b"hello")
    seen = []
    r = L.fig_unframe(
        _corrupt(good, len(good) - 1) + _corrupt(good, 5) + _corrupt(good, len(good) - 1) + good, on_bad_crc=seen.append
    )
    assert (r[1], seen) == (b"hello", ["payload", "header", "payload"])


def test_a_bad_frame_inside_the_length_of_a_cut_one_does_not_shorten_the_quiet_range():
    """The first frame lost 40 bytes, so its length reaches past the second one, which is bad and short. The
    sync word behind the second one still lies in the first length, so it is no new report."""
    first = L.fig_frame(L.VCID_PLAIN_TX, b"a" * 200)[: L.FIG_HEADER_LEN + 100]
    second = _corrupt(L.fig_frame(L.VCID_PLAIN_TX, b"bb"), L.FIG_HEADER_LEN)
    junk = struct.pack("<I", L.FIG_SYNC) + b"\0" * 78
    good = L.fig_frame(L.VCID_PLAIN_TX, b"hello")
    seen = []
    r = L.fig_unframe(first + second + junk + good, on_bad_crc=seen.append)
    assert (r[1], seen) == (b"hello", ["payload"])


def test_the_callback_is_OPTIONAL_and_verification_still_happens_without_it():
    """Back-compat: every existing caller passes no callback. Verification is not conditional on
    someone asking to be told — an unverified frame must not be deliverable either way."""
    frame = L.fig_frame(L.VCID_PLAIN_TX, b"hello")
    # BOTH kinds, because the claim is about verification and not about one CRC: the no-callback path
    # is a separate branch per CRC, and testing only the payload left the header one untaken — caught
    # by the 100 % branch floor, which is exactly what it is for.
    assert L.fig_unframe(_corrupt(frame, len(frame) - 1)) is None, "payload, no callback"
    assert L.fig_unframe(_corrupt(frame, 5)) is None, "header, no callback"


def test_the_PRODUCTION_caller_wires_the_counter_to_a_consumer():
    """A count that reaches nobody is the #2670 defect one layer up — `link`/`offline_op` incremented
    into a dict `snapshot()` could not enumerate, so real failures never reached published status. The
    callback exists to be wired; this asserts the one production call site wires it."""
    from tests._srcscan import module_source

    src = module_source("capture.py")
    assert "_L.FigReader(on_bad_crc=" in src, "the notify handler dropped the counter"
    assert 'blestats.fail("fig_crc"' in src, "CRC failures must reach blestats, not just a log"


# ── a stream of notifications: each corrupt frame is ONE count ───────────────
def _feed(stream: bytes, size: int) -> tuple[list, list]:
    seen: list[str] = []
    reader = L.FigReader(on_bad_crc=seen.append)
    frames = [f for i in range(0, len(stream), size) for f in reader.feed(bytearray(stream[i : i + size]))]
    return frames, seen


@pytest.mark.parametrize(("index", "kind"), [(5, "header"), (-1, "payload")])
def test_a_bad_frame_before_a_good_one_in_five_parts_is_ONE_count(index, kind):
    """It was counted again at each notification, until the good frame was complete."""
    good = L.fig_frame(L.VCID_ENC_RX, b"h" * 84)  # 100 octets, so 20 in each part
    bad = _corrupt(good, index % len(good))
    seen = []
    reader = L.FigReader(on_bad_crc=seen.append)
    parts = [bad] + [good[i : i + 20] for i in range(0, 100, 20)]
    assert [reader.feed(p) for p in parts] == [[], [], [], [], [], [(L.VCID_ENC_RX, b"h" * 84)]]
    assert seen == [kind]


def test_the_size_of_the_parts_changes_no_frame_and_no_count():
    """Notifications cut the stream anywhere. The stream holds each fault that the search knows: a bad
    header, a bad payload with sync words in it, and a frame that lost octets in front of a good one."""
    sync = struct.pack("<I", L.FIG_SYNC)
    good = L.fig_frame(L.VCID_PLAIN_TX, b"hello")
    held = L.fig_frame(L.VCID_ENC_RX, sync * 9)
    cut = L.fig_frame(L.VCID_PLAIN_TX, b"a" * 60)[: L.FIG_HEADER_LEN + 20]
    stream = (
        b"xy" + good + _corrupt(good, 5) + _corrupt(held, len(held) - 1) + held + cut + good + good + b"tail" + good
    )
    whole = _feed(stream, len(stream))
    assert whole == (
        [(L.VCID_PLAIN_TX, b"hello"), (L.VCID_ENC_RX, sync * 9)] + [(L.VCID_PLAIN_TX, b"hello")] * 3,
        ["header", "payload", "payload"],
    )
    for size in range(1, len(stream)):
        assert _feed(stream, size) == whole, f"parts of {size} octets"


def test_the_quiet_range_ends_where_the_length_of_the_bad_frame_ends():
    """The range stays in force while the reader waits, and it does not reach the next frame."""
    bad = _corrupt(L.fig_frame(L.VCID_PLAIN_TX, b"hello"), 16)
    seen = []
    reader = L.FigReader(on_bad_crc=seen.append)
    for part in (bad, _corrupt(bad, 5), bad):
        assert reader.feed(part) == []
    assert seen == ["payload", "header", "payload"]


def test_noise_does_not_add_up_in_the_reader():
    """No octet that cannot be a part of a later frame stays, so the reader holds one frame at most."""
    good = L.fig_frame(L.VCID_PLAIN_TX, b"hello")
    sync = L.struct.pack("<I", L.FIG_SYNC)
    reader = L.FigReader()
    for noise in (bytes(244), sync[:3] * 80, _corrupt(good, 5) + bytes(20), _corrupt(good, 16) + bytes(20)):
        for _ in range(50):
            assert reader.feed(noise) == []
            assert len(reader._buffer) == 3
    # A frame that is not complete stays from its sync word on, and the noise before it goes.
    for held in (good[:10], good[:-1]):
        assert reader.feed(bytes(99) + held) == []
        assert reader._buffer == held
        reader = L.FigReader()
    # A sync word cut in two by the parts is still found, after noise of any length.
    for n in range(6):
        for cut in range(1, 4):
            reader = L.FigReader()
            assert reader.feed(bytes(n) + good[:cut]) == []
            assert reader.feed(good[cut:]) == [(L.VCID_PLAIN_TX, b"hello")]


def test_a_reader_with_no_callback_still_skips_the_bad_frame():
    good = L.fig_frame(L.VCID_PLAIN_TX, b"hello")
    reader = L.FigReader()
    assert reader._buffer == b"", "a new reader holds no byte"
    assert reader.feed(_corrupt(good, 5)) == [] and reader.feed(good) == [(L.VCID_PLAIN_TX, b"hello")]


# ── every builder's DEFAULT id and version reach the wire ─────────────────────
# A default literal cannot be pinned with `inspect.signature`: under the mutation gate mutmut turns
# the function into a dispatcher and the signature read describes the dispatcher, never the mutant
# (measured on as11_pull.stream, #3704). So each default is observed where the builder HANDS IT
# OVER — the encoded request — which is also the only place the device ever sees it.
_BUILDER_DEFAULTS = [
    ("request_session", lambda: L.request_session("cid"), "RequestSession", 10, "2.0", {"clientId": "cid"}),
    (
        "check_session_integrity",
        lambda: L.check_session_integrity("ab"),
        "CheckSessionIntegrity",
        11,
        "2.0",
        {"response": "ab"},
    ),
    ("start_key_exchange", lambda: L.start_key_exchange("00"), "StartKeyExchange", 1, "2.0", {"clientPk": "00"}),
    (
        "confirm_key_exchange",
        lambda: L.confirm_key_exchange("m1"),
        "ConfirmKeyExchange",
        2,
        "2.0",
        {"clientConfirmation": "m1"},
    ),
    ("get_date_time", L.get_date_time, "GetDateTime", 13, "1.0", None),
    ("get_items", lambda: L.get_items(["A"]), "Get", 12, "1.0", ["A"]),
    (
        "pull_spool_fragments",
        lambda: L.pull_spool_fragments(12),
        "PullSpoolFragments",
        15,
        "1.0",
        {"spoolId": 12, "maxFragmentSize": 3000, "maxNotifications": 0},
    ),
    ("subscribe_event", lambda: L.subscribe_event(["D"]), "SubscribeEvent", 17, "1.0", {"dataIds": ["D"]}),
]


@pytest.mark.parametrize(
    "name,build,method,rpc_id,version,params", _BUILDER_DEFAULTS, ids=[c[0] for c in _BUILDER_DEFAULTS]
)
def test_each_builder_puts_its_documented_defaults_on_the_wire(name, build, method, rpc_id, version, params):
    msg = json.loads(build())
    assert msg["method"] == method, name
    assert msg["id"] == rpc_id, name
    assert msg["jsonrpc"] == version, name
    if params is None:
        assert "params" not in msg, name
    else:
        assert msg["params"] == params, name


def test_pull_spool_fragments_fragment_and_notification_defaults_are_the_documented_values():
    # 3000 bytes and 0 notifications are the values the AS11 was driven with; a changed literal here
    # changes what the device is asked for, and the request is the only place it shows.
    assert json.loads(L.pull_spool_fragments(1))["params"] == {
        "spoolId": 1,
        "maxFragmentSize": 3000,
        "maxNotifications": 0,
    }


# ── a refusal NAMES what it wants ─────────────────────────────────────────────
# `raise ValueError(None)` raises the same class, so `pytest.raises(ValueError)` alone cannot tell it
# from the real refusal. The message is the contract a caller reads, so the message is asserted.
@pytest.mark.parametrize(
    "build,wanted",
    [
        (lambda: L.get_items([]), "non-empty array of non-empty names"),
        (lambda: L.get_items([""]), "non-empty array of non-empty names"),
        (lambda: L.get_items([1]), "non-empty array of non-empty names"),
        (lambda: L.subscribe_event([]), "non-empty dataId strings"),
        (lambda: L.subscribe_event([""]), "non-empty dataId strings"),
        (lambda: L.subscribe_event(["A"] * 31), "at most 30 dataIds"),
    ],
)
def test_each_builder_refusal_names_what_it_wants(build, wanted):
    with pytest.raises(ValueError, match=wanted):
        build()


def test_subscribe_event_accepts_exactly_thirty_ids_but_rejects_thirty_one():
    # the bound is INCLUSIVE at 30, like StartStream's; a `>=` here would refuse a legal subscription
    assert json.loads(L.subscribe_event(["D"] * 30))["params"]["dataIds"] == ["D"] * 30
    with pytest.raises(ValueError, match="at most 30 dataIds"):
        L.subscribe_event(["D"] * 31)


@pytest.mark.parametrize("server_pk", [0, L.SRP_N, 2 * L.SRP_N])
def test_a_server_key_that_is_zero_modulo_N_refuses_the_exchange(server_pk):
    """API sweep, 2026-12-13, capture-host/as11_link.py:181. RFC 5054 §2.6: B % N == 0 aborts."""
    with pytest.raises(ValueError, match="zero modulo N"):
        L.SrpClient(private_value=0x1234).prove(format(server_pk, "x"), "00", "4867")


def test_a_server_key_of_one_is_not_the_degenerate_case():
    """The control: 1 % N is 1, so the exchange goes on and returns its three values."""
    m1, m2, K = L.SrpClient(private_value=0x1234).prove("01", "00", "4867")
    assert len(m1) == 64 and len(m2) == 64 and len(K) == 32


def test_a_zero_scrambling_parameter_refuses_the_exchange(monkeypatch):
    """RFC 5054 §2.6: u == 0 aborts. A hash that is all zero bytes makes u zero; one that ends in 1 does not."""
    monkeypatch.setattr(L, "_h", lambda *parts: bytes(32))
    with pytest.raises(ValueError, match="u is zero"):
        L.SrpClient(private_value=0x1234).prove("02", "00", "4867")
    monkeypatch.setattr(L, "_h", lambda *parts: bytes(31) + b"\x01")
    assert len(L.SrpClient(private_value=0x1234).prove("02", "00", "4867")) == 3


def test_every_exponentiation_in_the_handshake_is_MODULAR():
    """The conftest guard is live here: a `pow` with no modulus fails at once, and one with a modulus
    reaches the builtin. So every `prove` in the suite runs under the guard."""
    with pytest.raises(AssertionError, match="without a modulus"):
        L.pow(L.SRP_G, 3)
    assert L.pow(L.SRP_G, 3, 5) == 3
    m1, m2, K = L.SrpClient(private_value=0x1234).prove("02", "00", "4867")
    assert len(m1) == 64 and len(m2) == 64 and len(K) == 32


def test_the_SRP_refusals_say_EXACTLY_why(monkeypatch):
    with pytest.raises(ValueError) as degenerate:
        L.SrpClient(private_value=0x1234).prove("00", "00", "4867")
    assert str(degenerate.value) == "SRP server key is zero modulo N — the exchange is refused"
    monkeypatch.setattr(L, "_h", lambda *parts: bytes(32))
    with pytest.raises(ValueError) as scrambled:
        L.SrpClient(private_value=0x1234).prove("02", "00", "4867")
    assert str(scrambled.value) == "SRP scrambling parameter u is zero — the exchange is refused"


@pytest.mark.parametrize(
    "args, why",
    [
        (([], 40), "StartStream takes 1–30 non-empty dataId strings"),
        ((["SpO2"] * 31, 40), "StartStream takes at most 30 dataIds"),
        ((["SpO2"], 9), "sampleIntervalMs must be 10–65000"),
        ((["SpO2"], 40, 0), "reportIntervalMs must be between 1 and 5× sampleIntervalMs"),
    ],
)
def test_each_refused_stream_request_names_its_rule(args, why):
    with pytest.raises(ValueError) as e:
        L.start_stream(*args)
    assert str(e.value) == why


def test_a_sync_word_with_a_cut_header_after_other_bytes_waits():
    """The bytes before the sync word do not count for the header."""
    assert L.fig_unframe(b"x" * 20 + struct.pack("<I", L.FIG_SYNC) + b"abc") is None


def test_a_frame_that_starts_right_after_a_lone_sync_word_is_taken():
    seen = []
    good = L.fig_frame(L.VCID_PLAIN_TX, b"hello")
    vcid, payload, rest = L.fig_unframe(struct.pack("<I", L.FIG_SYNC) + good, on_bad_crc=seen.append)
    assert (vcid, payload, rest, seen) == (L.VCID_PLAIN_TX, b"hello", b"", ["header"])
