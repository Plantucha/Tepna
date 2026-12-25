# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""as11_pull — the encrypted-session PULL orchestration, driven against a fake AS11.

The cipher is dependency-injected (the real AES lives in the operator probe, not in this
gated module), so the tests pass an IDENTITY cipher: `seal`/`unseal` are the identity, and
an "encrypted" frame is just plaintext JSON carried on the encrypted VCID. That exercises
the full state machine — the plaintext handshake, encrypted-channel routing, fragment
reassembly by `seq`, round continuation, and the error/refusal paths that must never
silently produce empty output — while the wire cipher itself is validated live by the probe.
"""

import asyncio
import base64
import collections
import itertools
import json

import as11_link as L
import as11_pull as P
import pytest

PAIR_KEY = b"K" * 32
NONCE = bytes.fromhex("00112233445566778899aabbccddeeff")
SESSION_KEY = L.session_key(PAIR_KEY, NONCE)
FROM_DT = "2026-08-20T00:00:00.000Z"  # required — the device rejects an empty spool address


def _seal(payload):
    return payload  # identity cipher — the real AES seal is injected by the probe


def _unseal(wire):
    return wire


def _run(coro):
    return asyncio.run(coro)


@pytest.fixture(autouse=True)
def _spool_ids_from_14():
    """Each test starts the spool id count at 14, so the first round of a test sends 14 and 15."""
    P._SPOOL_RPC_IDS = itertools.count(14)


class FakeAS11:
    """Injected transport: preload response frames, capture what the core writes."""

    def __init__(self, frames):
        self._frames = collections.deque(frames)  # list of (vcid, payload_bytes)
        self.written = []

    async def write(self, frame):
        self.written.append(frame)

    async def recv_frame(self):
        return self._frames.popleft()


def _plain(obj):
    return (L.VCID_PLAIN_RX, json.dumps(obj).encode())


def _enc(obj):
    # identity cipher: the "sealed" wire bytes ARE the plaintext JSON
    return (L.VCID_ENC_RX, json.dumps(obj).encode())


def _frag(seq, data, status, next_dt=None):
    p = {"spoolId": 5, "seq": seq, "status": status}
    if data is not None:
        p["data"] = base64.b64encode(data).decode()
    if next_dt is not None:
        p["nextSpoolAddress"] = {"Summary": {"fromDateTime": next_dt}}
    return _enc({"jsonrpc": "2.0", "method": "SpoolFragment", "params": p})


# ── _read_json ───────────────────────────────────────────────────────────────
def test_read_json_plaintext():
    dev = FakeAS11([_plain({"id": 1, "result": {}})])
    assert _run(P._read_json(dev.recv_frame))["id"] == 1


def test_read_json_encrypted_with_cipher():
    dev = FakeAS11([_enc({"id": 2, "result": {"ok": True}})])
    assert _run(P._read_json(dev.recv_frame, _unseal))["result"]["ok"] is True


def test_read_json_encrypted_without_cipher_is_an_error():
    dev = FakeAS11([_enc({"id": 3})])
    with pytest.raises(P.As11Error):
        _run(P._read_json(dev.recv_frame, None))


def test_read_json_PROPAGATES_a_cipher_that_cannot_decrypt_the_frame():
    """The test above covers an ABSENT cipher. This one covers a PRESENT cipher that cannot read the
    frame — the torn-frame case — and the duty of this layer is to propagate, never to swallow.

    The real AES-CBC refusals ride tampered wire bytes in `test_as11_cipher.py`; every one of them is a
    `ValueError` subclass, so a stand-in that raises the same type exercises this leg with no crypto
    dependency. An `unseal` that returned `b""` instead would make the frame read as empty, which is
    exactly the outcome the pull brief forbids."""

    def torn_unseal(wire):
        raise ValueError("AS11 frame claims 2185 payload bytes, 174 present")

    dev = FakeAS11([_enc({"id": 3})])
    with pytest.raises(ValueError, match="2185 payload bytes"):
        _run(P._read_json(dev.recv_frame, torn_unseal))


# ── _await_result ────────────────────────────────────────────────────────────
def test_await_result_skips_heartbeat_then_returns():
    dev = FakeAS11([_plain({"jsonrpc": "2.0", "method": "HeartBeat"}), _plain({"id": 9, "result": {"v": 1}})])
    assert _run(P._await_result(dev.recv_frame, 9)) == {"v": 1}


def test_await_result_raises_on_error_response():
    dev = FakeAS11([_plain({"id": 9, "error": {"code": -32601, "message": "Method Not Found"}})])
    with pytest.raises(P.As11Error):
        _run(P._await_result(dev.recv_frame, 9))


# ── establish ────────────────────────────────────────────────────────────────
def _handshake_frames():
    challenge = b"chal-16-bytes!!!"
    return [
        _plain({"id": 10, "result": {"challenge": challenge.hex(), "nonce": NONCE.hex()}}),
        _plain({"id": 11, "result": {"confirmation": True}}),
    ]


def test_establish_returns_the_session_key():
    dev = FakeAS11(_handshake_frames())
    key = _run(P.establish(PAIR_KEY, "cid", dev.write, dev.recv_frame))
    assert key == SESSION_KEY
    # it wrote RequestSession then CheckSessionIntegrity on the plaintext VCID
    sent = [json.loads(L.fig_unframe(f)[1]) for f in dev.written]
    assert [m["method"] for m in sent] == ["RequestSession", "CheckSessionIntegrity"]


def test_establish_raises_on_request_session_error():
    dev = FakeAS11([_plain({"id": 10, "error": {"message": "unknown client"}})])
    with pytest.raises(P.As11Error):
        _run(P.establish(PAIR_KEY, "cid", dev.write, dev.recv_frame))


def test_establish_raises_on_check_integrity_error():
    dev = FakeAS11(
        [
            _plain({"id": 10, "result": {"challenge": b"chal-16-bytes!!!".hex(), "nonce": NONCE.hex()}}),
            _plain({"id": 11, "error": {"message": "bad proof"}}),
        ]
    )
    with pytest.raises(P.As11Error):
        _run(P.establish(PAIR_KEY, "cid", dev.write, dev.recv_frame))


# ── get_date_time ────────────────────────────────────────────────────────────
def test_get_date_time_returns_iso_string():
    dev = FakeAS11([_enc({"id": 13, "result": {"dateTime": "2026-08-12T14:25:31.000Z"}})])
    got = _run(P.get_date_time(dev.write, dev.recv_frame, _seal, _unseal))
    assert got == "2026-08-12T14:25:31.000Z"


# ── get_items ────────────────────────────────────────────────────────────────
def test_get_items_returns_result_dict():
    dev = FakeAS11([_enc({"id": 12, "result": {"FGState": "Therapy", "MaskPressure": 7.4}})])
    got = _run(P.get_items(dev.write, dev.recv_frame, _seal, _unseal, ["FGState", "MaskPressure"]))
    assert got["FGState"] == "Therapy"
    assert got["MaskPressure"] == 7.4


# ── pull_spool_round ─────────────────────────────────────────────────────────
def test_round_single_fragment_no_more():
    dev = FakeAS11(
        [
            _enc({"id": 14, "result": {"spoolId": 5}}),
            _enc({"id": 15, "result": {"spoolId": 5}}),  # PullSpoolFragments echo (skipped)
            _frag(0, b"hello", "SPOOL_COMPLETE_NO_MORE_DATA"),
        ]
    )
    body, more, nxt = _run(P.pull_spool_round(dev.write, dev.recv_frame, _seal, _unseal, "Summary", FROM_DT))
    assert body == b"hello" and more is False and nxt is None


def test_round_sends_the_start_spool_then_pull_fragments_requests():
    # regression: the device rejects an empty spool address — the round MUST carry fromDateTime — and
    # the follow-up PullSpoolFragments MUST carry the spoolId the StartSpool result handed back.
    # NON-DEFAULT rpc ids on purpose: `start_id`/`pull_id` must be threaded into the builders, not left
    # to the builders' own (coinciding) defaults, or dropping the wiring would be invisible.
    dev = FakeAS11(
        [
            _enc({"id": 99, "result": {"spoolId": 5}}),
            _frag(0, b"x", "SPOOL_COMPLETE_NO_MORE_DATA"),
        ]
    )
    _run(P.pull_spool_round(dev.write, dev.recv_frame, _seal, _unseal, "Summary", FROM_DT, start_id=99, pull_id=88))
    start = json.loads(L.fig_unframe(dev.written[0])[1])  # first write is StartSpool
    assert start["method"] == "StartSpool" and start["id"] == 99
    assert start["params"]["spoolAddress"]["Summary"] == {"fromDateTime": FROM_DT}
    assert start["params"]["maxSpoolSize"] == 4096
    frags = json.loads(L.fig_unframe(dev.written[1])[1])  # second write is PullSpoolFragments
    assert frags["method"] == "PullSpoolFragments" and frags["id"] == 88
    assert frags["params"]["spoolId"] == 5  # the id the StartSpool result returned, not a constant


def test_pull_spool_round_puts_a_stated_max_spool_size_on_the_wire():
    # WU8 · a waveform round needs a larger StartSpool than the Summary default, and the number comes
    # from the box config. Pin that it reaches the WIRE rather than stopping at the closure above it.
    dev = FakeAS11([_enc({"id": 14, "result": {"spoolId": 5}}), _frag(0, b"x", "SPOOL_COMPLETE_NO_MORE_DATA")])
    _run(P.pull_spool_round(dev.write, dev.recv_frame, _seal, _unseal, "Summary", FROM_DT, max_spool_size=262144))
    start = json.loads(L.fig_unframe(dev.written[0])[1])
    assert start["params"]["maxSpoolSize"] == 262144


def test_round_uses_the_default_rpc_ids_when_not_overridden():
    # the default start_id=14 / pull_id=15 must actually reach the wire — a changed default is caught here
    # (the non-default test above catches a DROPPED id kwarg; this catches a WRONG default).
    dev = FakeAS11(
        [
            _enc({"id": 14, "result": {"spoolId": 5}}),
            _frag(0, b"x", "SPOOL_COMPLETE_NO_MORE_DATA"),
        ]
    )
    _run(P.pull_spool_round(dev.write, dev.recv_frame, _seal, _unseal, "Summary", FROM_DT))
    start = json.loads(L.fig_unframe(dev.written[0])[1])
    frags = json.loads(L.fig_unframe(dev.written[1])[1])
    assert start["id"] == 14 and frags["id"] == 15


def test_round_reassembles_multiple_fragments_by_seq():
    dev = FakeAS11(
        [
            _enc({"id": 14, "result": {"spoolId": 5}}),
            _frag(0, b"AAA", "SPOOL_INCOMPLETE"),
            _frag(1, b"BBB", "SPOOL_INCOMPLETE"),
            _frag(2, b"CCC", "SPOOL_COMPLETE_NO_MORE_DATA"),
        ]
    )
    body, more, nxt = _run(P.pull_spool_round(dev.write, dev.recv_frame, _seal, _unseal, "Summary", FROM_DT))
    assert body == b"AAABBBCCC" and more is False


def test_round_more_pending_reports_next_address():
    dev = FakeAS11(
        [
            _enc({"id": 14, "result": {"spoolId": 5}}),
            _frag(0, b"part1", "SPOOL_COMPLETE_MORE_DATA_PENDING", next_dt="2026-04-29T11:00:00.000Z"),
        ]
    )
    body, more, nxt = _run(P.pull_spool_round(dev.write, dev.recv_frame, _seal, _unseal, "Summary", FROM_DT))
    assert body == b"part1" and more is True and nxt == "2026-04-29T11:00:00.000Z"


def test_round_skips_a_non_spoolfragment_notification():
    dev = FakeAS11(
        [
            _enc({"id": 14, "result": {"spoolId": 5}}),
            _enc({"jsonrpc": "2.0", "method": "HeartBeat"}),  # not a SpoolFragment — skipped
            _frag(0, b"z", "SPOOL_COMPLETE_NO_MORE_DATA"),
        ]
    )
    body, _more, _nxt = _run(P.pull_spool_round(dev.write, dev.recv_frame, _seal, _unseal, "Summary", FROM_DT))
    assert body == b"z"


def test_round_terminal_fragment_with_no_data():
    dev = FakeAS11(
        [
            _enc({"id": 14, "result": {"spoolId": 5}}),
            _frag(0, None, "SPOOL_COMPLETE_NO_MORE_DATA"),  # empty terminal round
        ]
    )
    body, more, _nxt = _run(P.pull_spool_round(dev.write, dev.recv_frame, _seal, _unseal, "Summary", FROM_DT))
    assert body == b"" and more is False


def test_round_raises_on_data_unavailable():
    dev = FakeAS11(
        [
            _enc({"id": 14, "result": {"spoolId": 5}}),
            _frag(0, None, "ERROR_DATA_UNAVAILABLE"),
        ]
    )
    with pytest.raises(P.As11Error, match="data unavailable"):
        _run(P.pull_spool_round(dev.write, dev.recv_frame, _seal, _unseal, "Summary", FROM_DT))


def test_round_raises_on_start_spool_error():
    dev = FakeAS11([_enc({"id": 14, "error": {"message": "no such spool"}})])
    with pytest.raises(P.As11Error):
        _run(P.pull_spool_round(dev.write, dev.recv_frame, _seal, _unseal, "Summary", FROM_DT))


# ══ THE FRAGMENT SEQUENCE — a short body must never commit ══════════════════════════════════════════
#
# The round used to join over `sorted(chunks)`, so a LOST notification produced a short body with no
# error and `cpap_spool.sync_once` committed a cursor past bytes it never received. Each test below
# feeds one malformed sequence and asserts the round REFUSES. The refusal is what keeps the cursor
# where it was.


def test_round_refuses_a_GAPPED_fragment_sequence():
    # seq 1 never arrived. The old join read `[0, 2]`, concatenated 6 of 9 bytes and returned clean.
    dev = FakeAS11(
        [
            _enc({"id": 14, "result": {"spoolId": 5}}),
            _frag(0, b"AAA", "SPOOL_INCOMPLETE"),
            _frag(2, b"CCC", "SPOOL_COMPLETE_NO_MORE_DATA"),
        ]
    )
    with pytest.raises(P.As11Error, match=r"invalid fragment sequence: \[0, 2\]"):
        _run(P.pull_spool_round(dev.write, dev.recv_frame, _seal, _unseal, "Summary", FROM_DT))


def test_round_refuses_a_REPEATED_fragment_sequence():
    # a dict keyed by seq kept ONE of the two and lost the other fragment with no count anywhere.
    dev = FakeAS11(
        [
            _enc({"id": 14, "result": {"spoolId": 5}}),
            _frag(0, b"AAA", "SPOOL_INCOMPLETE"),
            _frag(1, b"BBB", "SPOOL_INCOMPLETE"),
            _frag(1, b"CCC", "SPOOL_COMPLETE_NO_MORE_DATA"),
        ]
    )
    with pytest.raises(P.As11Error, match=r"invalid fragment sequence: \[0, 1, 1\]"):
        _run(P.pull_spool_round(dev.write, dev.recv_frame, _seal, _unseal, "Summary", FROM_DT))


def test_round_refuses_a_sequence_that_does_not_START_AT_ZERO():
    # the first fragment went absent. A check over the RANGE alone reads `[1, 2]` as contiguous, and
    # the body is still short. The vendor reference pins the base at 0, so this round refuses.
    dev = FakeAS11(
        [
            _enc({"id": 14, "result": {"spoolId": 5}}),
            _frag(1, b"BBB", "SPOOL_INCOMPLETE"),
            _frag(2, b"CCC", "SPOOL_COMPLETE_NO_MORE_DATA"),
        ]
    )
    with pytest.raises(P.As11Error, match=r"invalid fragment sequence: \[1, 2\]"):
        _run(P.pull_spool_round(dev.write, dev.recv_frame, _seal, _unseal, "Summary", FROM_DT))


def test_round_refuses_a_REORDERED_fragment_sequence():
    # DECISION, and a reviewable one: the old `sorted()` join accepted this and returned the right
    # bytes. The join now walks arrival order, so an out-of-order pair refuses instead. One ATT bearer
    # delivers notifications in order, so a reorder here means the link is not what we think it is.
    dev = FakeAS11(
        [
            _enc({"id": 14, "result": {"spoolId": 5}}),
            _frag(1, b"BBB", "SPOOL_INCOMPLETE"),
            _frag(0, b"AAA", "SPOOL_COMPLETE_NO_MORE_DATA"),
        ]
    )
    with pytest.raises(P.As11Error, match=r"invalid fragment sequence: \[1, 0\]"):
        _run(P.pull_spool_round(dev.write, dev.recv_frame, _seal, _unseal, "Summary", FROM_DT))


def test_round_refuses_DATA_that_carries_no_seq():
    # `p["seq"]` raised KeyError here, and a KeyError escapes every `As11Error` handler on the path.
    # `.get("seq", -1)` reads an absent number as upstream reads it, so the sequence check names it.
    dev = FakeAS11(
        [
            _enc({"id": 14, "result": {"spoolId": 5}}),
            _enc(
                {
                    "jsonrpc": "2.0",
                    "method": "SpoolFragment",
                    "params": {
                        "spoolId": 5,
                        "data": base64.b64encode(b"q").decode(),
                        "status": "SPOOL_COMPLETE_NO_MORE_DATA",
                    },
                }
            ),
        ]
    )
    with pytest.raises(P.As11Error, match=r"invalid fragment sequence: \[-1\]"):
        _run(P.pull_spool_round(dev.write, dev.recv_frame, _seal, _unseal, "Summary", FROM_DT))


def test_round_accepts_a_DATA_LESS_fragment_between_two_data_fragments():
    # The control for the four refusals above. A data-less fragment carries no sequence obligation —
    # upstream appends nothing for one — so seq 7 here is ignored and the two data fragments join.
    # Without this test the sequence check could refuse every legitimate empty fragment unnoticed.
    dev = FakeAS11(
        [
            _enc({"id": 14, "result": {"spoolId": 5}}),
            _frag(0, b"AA", "SPOOL_INCOMPLETE"),
            _frag(7, None, "SPOOL_INCOMPLETE"),
            _frag(1, b"BB", "SPOOL_COMPLETE_NO_MORE_DATA"),
        ]
    )
    body, more, _nxt = _run(P.pull_spool_round(dev.write, dev.recv_frame, _seal, _unseal, "Summary", FROM_DT))
    assert body == b"AABB" and more is False


def _raw_frag(seq, text, status="SPOOL_COMPLETE_NO_MORE_DATA"):
    """A fragment whose `data` goes on the wire as given, and not through the encoder."""
    p = {"spoolId": 5, "seq": seq, "status": status, "data": text}
    return _enc({"jsonrpc": "2.0", "method": "SpoolFragment", "params": p})


def _pull_one(*frags):
    dev = FakeAS11([_enc({"id": 14, "result": {"spoolId": 5}}), *frags])
    return _run(P.pull_spool_round(dev.write, dev.recv_frame, _seal, _unseal, "Summary", FROM_DT))


@pytest.mark.parametrize("text", ["QUJD!!!!REVG", "????", "QUJ", "QUJD\u00e9", 7, ["QUJD"]])
def test_round_refuses_a_fragment_that_is_NOT_VALID_BASE64(text):
    """Board #22699, P1. `b64decode` without `validate` drops each character outside its alphabet, so the
    first text decoded to the short body `ABCDEF` and the second to nothing, and the round committed."""
    with pytest.raises(P.As11Error, match="^spool Summary: fragment 1 is not valid Base64$"):
        _pull_one(_frag(0, b"AA", "SPOOL_INCOMPLETE"), _raw_frag(1, text))


def test_round_refuses_a_fragment_with_text_and_NO_BYTES():
    with pytest.raises(P.As11Error, match="^spool Summary: fragment 0 holds text and no bytes$"):
        _pull_one(_raw_frag(0, " \r\n", "SPOOL_INCOMPLETE"), _raw_frag(1, "REVG"))


def test_round_reads_a_fragment_that_holds_LINE_BREAKS():
    """The control. No record shows that the device sends no line breaks, so they are no damage."""
    assert _pull_one(_raw_frag(0, "QU JD\r\n\tREVG\n")) == (b"ABCDEF", False, None)


# ── pull_spool (multi-round) ─────────────────────────────────────────────────
def test_pull_spool_single_round():
    dev = FakeAS11(
        [
            _enc({"id": 14, "result": {"spoolId": 5}}),
            _frag(0, b"one", "SPOOL_COMPLETE_NO_MORE_DATA"),
        ]
    )
    assert _run(P.pull_spool(dev.write, dev.recv_frame, _seal, _unseal, "Summary", FROM_DT)) == b"one"


def test_pull_spool_continues_across_rounds():
    dev = FakeAS11(
        [
            _enc({"id": 14, "result": {"spoolId": 5}}),
            _frag(0, b"R1", "SPOOL_COMPLETE_MORE_DATA_PENDING", next_dt="2026-05-01T00:00:00.000Z"),
            _enc({"id": 16, "result": {"spoolId": 5}}),  # round 2 has its own id
            _frag(0, b"R2", "SPOOL_COMPLETE_NO_MORE_DATA"),
        ]
    )
    assert _run(P.pull_spool(dev.write, dev.recv_frame, _seal, _unseal, "Summary", FROM_DT)) == b"R1R2"


def _pending(seq_body):
    return _frag(0, seq_body, "SPOOL_COMPLETE_MORE_DATA_PENDING", next_dt="2026-05-01T00:00:00.000Z")


def test_pull_spool_runs_exactly_the_rounds_the_device_reports():
    # completes in EXACTLY 3 rounds (two continuations then a terminal). Pins the round counter: a
    # start-at-1, a +=2, or an off-by-one on the loop bound all mis-count and would raise or truncate.
    dev = FakeAS11(
        [
            _enc({"id": 14, "result": {"spoolId": 5}}),
            _pending(b"R1"),
            _enc({"id": 16, "result": {"spoolId": 5}}),
            _pending(b"R2"),
            _enc({"id": 18, "result": {"spoolId": 5}}),
            _frag(0, b"R3", "SPOOL_COMPLETE_NO_MORE_DATA"),
        ]
    )
    assert _run(P.pull_spool(dev.write, dev.recv_frame, _seal, _unseal, "Summary", FROM_DT, max_rounds=3)) == b"R1R2R3"


def test_pull_spool_bounds_runaway_rounds_at_exactly_max_rounds():
    # a device that always says MORE_DATA_PENDING must stop at the cap. EXACTLY max_rounds rounds of
    # frames: the correct loop consumes all 3 then raises; an off-by-one that would run a 4th finds an
    # empty transport and errors instead — so the boundary is pinned, not just "raised eventually".
    frames = []
    for rnd in range(3):
        frames.append(_enc({"id": 14 + 2 * rnd, "result": {"spoolId": 5}}))
        frames.append(_pending(b"x"))
    dev = FakeAS11(frames)
    with pytest.raises(P.As11Error, match="exceeded"):
        _run(P.pull_spool(dev.write, dev.recv_frame, _seal, _unseal, "Summary", FROM_DT, max_rounds=3))


def test_pull_spool_default_cap_stops_at_exactly_64_rounds():
    # the documented default ceiling. EXACTLY 64 all-pending rounds of frames: the default loop consumes
    # all 64 then raises; a default of 65 would reach for a 65th round, find the transport empty, and
    # error instead — so this pins the default bound behaviourally (no max_rounds passed).
    frames = []
    for rnd in range(64):
        frames.append(_enc({"id": 14 + 2 * rnd, "result": {"spoolId": 5}}))
        frames.append(_pending(b"x"))
    dev = FakeAS11(frames)
    with pytest.raises(P.As11Error, match="exceeded"):
        _run(P.pull_spool(dev.write, dev.recv_frame, _seal, _unseal, "Summary", FROM_DT))


# ── stream (live waveform) ─────────────────────────────────────────────────────
# StartStream ACK + StreamData shapes are HARDWARE-CONFIRMED against a real AirSense 11 (2026-08-23):
#   ACK:        {"dataIds":[{"dataId":"PatientFlow","valid":true},…], "streamId":1}
#   StreamData: {"method":"StreamData","params":{"data":[{"PatientFlow":[…]},{"MaskPressure":[…]}],
#                                                "intervalMs":40,"startTime":"…Z","streamId":1}}
_START_ID = 16


def _ack(ids_valid, stream_id=1, rpc_id=_START_ID):
    return _enc(
        {"id": rpc_id, "result": {"dataIds": [{"dataId": d, "valid": v} for d, v in ids_valid], "streamId": stream_id}}
    )


def _stream_data(channels, start_time="2026-08-23T01:30:28.730Z", interval_ms=40, stream_id=1):
    return _enc(
        {
            "jsonrpc": "2.0",
            "method": "StreamData",
            "params": {
                "data": [{k: v} for k, v in channels.items()],
                "intervalMs": interval_ms,
                "startTime": start_time,
                "streamId": stream_id,
            },
        }
    )


async def _collect(agen):
    out = []
    async for batch in agen:
        out.append(batch)
    return out


def test_stream_yields_decoded_batches_and_merges_channels():
    dev = FakeAS11(
        [
            _ack([("PatientFlow", True), ("MaskPressure", True)]),
            _stream_data({"PatientFlow": [0.01, 0.02], "MaskPressure": [0.1, 0.2]}),
            _stream_data({"PatientFlow": [0.03, 0.04], "MaskPressure": [0.3, 0.4]}),
        ]
    )
    batches = _run(
        _collect(
            P.stream(
                dev.write,
                dev.recv_frame,
                _seal,
                _unseal,
                ["PatientFlow", "MaskPressure"],
                start_id=_START_ID,
                max_batches=2,
            )
        )
    )
    assert len(batches) == 2
    assert batches[0]["channels"] == {"PatientFlow": [0.01, 0.02], "MaskPressure": [0.1, 0.2]}
    assert batches[0]["interval_ms"] == 40 and batches[0]["stream_id"] == 1
    assert batches[0]["start_time"] == "2026-08-23T01:30:28.730Z"
    assert batches[1]["channels"]["MaskPressure"] == [0.3, 0.4]


def test_stream_sends_startstream_with_the_requested_params():
    # a DISTINCTIVE start_id (42, not the default 16) so that dropping the `rpc_id=start_id` forward —
    # which would silently fall back to start_stream's default of 16 — changes this frame and is caught.
    dev = FakeAS11([_ack([("SpO2", True)], rpc_id=42), _stream_data({"SpO2": [98.0]}, interval_ms=1000)])
    _run(
        _collect(
            P.stream(
                dev.write,
                dev.recv_frame,
                _seal,
                _unseal,
                ["SpO2"],
                sample_interval_ms=1000,
                report_interval_ms=2000,
                start_id=42,
                max_batches=1,
            )
        )
    )
    sent = json.loads(L.fig_unframe(dev.written[0])[1])
    # assert the WHOLE request — every argument stream() forwards to L.start_stream, and the id it
    # opens the stream under. A weakened forward (wrong dataIds/interval/report/id) changes this frame.
    assert sent["method"] == "StartStream" and sent["id"] == 42
    assert sent["params"]["dataIds"] == ["SpO2"]
    assert sent["params"]["sampleIntervalMs"] == 1000
    assert sent["params"]["reportIntervalMs"] == 2000


def test_stream_defaults_the_sample_interval_and_the_start_id():
    """Called with only the dataIds, stream() opens with the documented defaults — 40 ms sampling and
    rpc id 16. The ACK here carries id 16, so a mutated default start_id would send a different id and
    this frame assertion catches it (and the ACK would no longer match)."""
    dev = FakeAS11([_ack([("PatientFlow", True)]), _stream_data({"PatientFlow": [0.0]})])
    _run(_collect(P.stream(dev.write, dev.recv_frame, _seal, _unseal, ["PatientFlow"], max_batches=1)))
    sent = json.loads(L.fig_unframe(dev.written[0])[1])
    assert sent["id"] == 16, "default start_id is 16"
    assert sent["params"]["sampleIntervalMs"] == 40, "default sample interval is 40 ms"


def test_stream_carries_the_device_start_time_verbatim_never_fabricated():
    """The device clock runs minutes off the box; this layer must pass startTime through untouched so the
    box's own stamp — not a guess here — is the correction."""
    dev = FakeAS11(
        [_ack([("PatientFlow", True)]), _stream_data({"PatientFlow": [0.0]}, start_time="2026-08-23T01:30:28.730Z")]
    )
    b = _run(
        _collect(
            P.stream(dev.write, dev.recv_frame, _seal, _unseal, ["PatientFlow"], start_id=_START_ID, max_batches=1)
        )
    )[0]
    assert b["start_time"] == "2026-08-23T01:30:28.730Z"


def test_stream_raises_when_the_device_reports_no_stream_id():
    dev = FakeAS11([_enc({"id": _START_ID, "result": {"dataIds": [{"dataId": "PatientFlow", "valid": True}]}})])
    with pytest.raises(P.As11Error, match="streamId"):
        _run(_collect(P.stream(dev.write, dev.recv_frame, _seal, _unseal, ["PatientFlow"], start_id=_START_ID)))


def test_stream_raises_on_a_partially_rejected_id_rather_than_streaming_a_subset():
    """A device that accepts PatientFlow but not BadId must not silently stream just the good one — the
    caller asked for both, and a half-answer read as complete is the failure to avoid."""
    dev = FakeAS11([_ack([("PatientFlow", True), ("BadId", False)])])
    # The error NAMES the id it refused. `match="rejected"` alone let a mutant read `d.get(None)` —
    # every rejected id becomes None, the raise still fires, and the message a human reads is
    # `rejected dataId(s): [None]`. The whole point of raising here is saying WHICH id the device would
    # not give us.
    with pytest.raises(P.As11Error, match=r"rejected dataId\(s\): \['BadId'\]"):
        _run(
            _collect(P.stream(dev.write, dev.recv_frame, _seal, _unseal, ["PatientFlow", "BadId"], start_id=_START_ID))
        )


@pytest.mark.parametrize("result", [{"streamId": 1}, {"streamId": 1, "dataIds": None}, {"streamId": 1, "dataIds": {}}])
def test_an_ACK_THAT_REPORTS_NO_dataIds_LIST_is_a_refusal(result):
    """API sweep, 2026-12-13 — as11_pull.py, `stream`'s StartStream check. The real AirSense 11 always
    echoes `dataIds` (hardware-confirmed 2026-08-23, the shape above). An ack with no list confirms
    nothing, so it cannot read as "every requested id valid": it used to default to `[]`, find nothing
    rejected and stream on. It raises, and no batch is yielded."""
    dev = FakeAS11([_enc({"id": _START_ID, "result": result}), _stream_data({"PatientFlow": [0.25]})])
    with pytest.raises(P.As11Error, match="no dataIds list"):
        _run(
            _collect(
                P.stream(dev.write, dev.recv_frame, _seal, _unseal, ["PatientFlow"], start_id=_START_ID, max_batches=1)
            )
        )


def _open_stream(asked, acks):
    """Ask for `asked`, answer with the list `acks`, and read one batch."""
    dev = FakeAS11(
        [_enc({"id": _START_ID, "result": {"dataIds": acks, "streamId": 1}}), _stream_data({"PatientFlow": [0.25]})]
    )
    return _run(_collect(P.stream(dev.write, dev.recv_frame, _seal, _unseal, asked, start_id=_START_ID, max_batches=1)))


def _ok(*names):
    return [{"dataId": n, "valid": True} for n in names]


@pytest.mark.parametrize(
    ("asked", "acks", "missing"),
    [
        (["PatientFlow", "MaskPressure"], [], "'PatientFlow', 'MaskPressure'"),
        (["PatientFlow", "MaskPressure"], _ok("PatientFlow"), "'MaskPressure'"),
        # A long name is echoed as we request it, so another name in its place is no confirmation.
        (["PatientFlow", "MaskPressure"], _ok("PatientFlow", "SpO2"), "'MaskPressure'"),
        # A short tag may come back under another name, but not with no entry at all.
        (["PatientFlow", "_LKF"], _ok("PatientFlow"), "'_LKF'"),
        (["PatientFlow", "_LKF", "_TGT"], _ok("PatientFlow", "Leak"), "'_LKF', '_TGT'"),
        (["MaskPressure", "_LKF"], _ok("Leak", "Other"), "'MaskPressure', '_LKF'"),
        # A spare entry with no name says nothing about any tag (board #22763).
        (["PatientFlow", "_LKF"], [*_ok("PatientFlow"), {"valid": True}], "'_LKF'"),
        (["PatientFlow", "_LKF"], _ok("PatientFlow", ""), "'_LKF'"),
        (["PatientFlow", "_LKF"], _ok("PatientFlow", 7), "'_LKF'"),
    ],
)
def test_an_ACK_THAT_LEAVES_OUT_AN_ID_is_a_refusal(asked, acks, missing):
    """Board #22699, P2: only the entries that were present were read, so an empty or a short list passed."""
    with pytest.raises(P.As11Error) as e:
        _open_stream(asked, acks)
    assert str(e.value) == f"StartStream: device did not confirm dataId(s): [{missing}]"


@pytest.mark.parametrize("valid", ["false", "true", 1, None])
def test_only_the_bool_TRUE_confirms_an_id(valid):
    with pytest.raises(P.As11Error, match=r"rejected dataId\(s\): \['PatientFlow'\]"):
        _open_stream(["PatientFlow"], [{"dataId": "PatientFlow", "valid": valid}])


def test_an_ack_entry_that_is_NO_OBJECT_is_a_refusal():
    with pytest.raises(P.As11Error, match=r"rejected dataId\(s\): \['PatientFlow'\]"):
        _open_stream(["PatientFlow"], ["PatientFlow"])


@pytest.mark.parametrize(
    ("asked", "acked"),
    [
        (["PatientFlow", "_LKF"], ["PatientFlow", "_LKF"]),
        (["PatientFlow", "_LKF"], ["Leak", "PatientFlow"]),  # the tag under another name: no refusal
        (("PatientFlow",), ["PatientFlow", "SpO2"]),  # one entry more than we asked for
    ],
)
def test_an_ack_that_can_CONFIRM_EACH_ID_streams(asked, acked):
    """The control. No recorded ack shows how the device spells a short tag, so a strict comparison could
    refuse each stream of a night over an optional channel."""
    assert [b["channels"] for b in _open_stream(asked, _ok(*acked))] == [{"PatientFlow": [0.25]}]


@pytest.mark.parametrize(
    "data",
    [
        [{"PatientFlow": [1.0, 2.0]}, {"PatientFlow": [3.0]}],
        [{"PatientFlow": [1.0, 2.0]}, 7],
        [{"PatientFlow": [1.0, 2.0]}, "PatientFlow"],
    ],
)
def test_a_frame_with_a_REPEATED_CHANNEL_or_no_object_is_counted_and_the_stream_goes_on(data):
    """Board #22699, P3: the merge kept `[3.0]` and lost two samples with no count."""
    from cpap_ingest import GapCounters

    c = GapCounters()
    params = {"data": data, "intervalMs": 40, "startTime": "2026-08-23T01:30:28.730Z", "streamId": 1}
    dev = FakeAS11(
        [
            _ack([("PatientFlow", True)]),
            _enc({"jsonrpc": "2.0", "method": "StreamData", "params": params}),
            _stream_data({"PatientFlow": [9.0]}),
        ]
    )
    agen = P.stream(
        dev.write, dev.recv_frame, _seal, _unseal, ["PatientFlow"], start_id=_START_ID, max_batches=1, counters=c
    )
    assert [b["channels"] for b in _run(_collect(agen))] == [{"PatientFlow": [9.0]}]
    assert (c.malformed, c.frames_ok, c.samples_ok) == (1, 1, 1)


def test_stream_skips_a_non_streamdata_notification():
    dev = FakeAS11(
        [
            _ack([("PatientFlow", True)]),
            _enc({"jsonrpc": "2.0", "method": "HeartBeat"}),  # not StreamData — skipped
            _stream_data({"PatientFlow": [0.5]}),
        ]
    )
    b = _run(
        _collect(
            P.stream(dev.write, dev.recv_frame, _seal, _unseal, ["PatientFlow"], start_id=_START_ID, max_batches=1)
        )
    )
    assert b[0]["channels"] == {"PatientFlow": [0.5]}


def test_stream_ignores_a_different_streams_data():
    dev = FakeAS11(
        [
            _ack([("PatientFlow", True)], stream_id=1),
            _stream_data({"PatientFlow": [9.9]}, stream_id=2),  # some other stream — not ours
            _stream_data({"PatientFlow": [0.5]}, stream_id=1),
        ]
    )
    b = _run(
        _collect(
            P.stream(dev.write, dev.recv_frame, _seal, _unseal, ["PatientFlow"], start_id=_START_ID, max_batches=1)
        )
    )
    assert b[0]["channels"] == {"PatientFlow": [0.5]}, "only the matching streamId is yielded"


def test_stream_runs_until_the_caller_stops_when_max_batches_is_none():
    """max_batches=None means 'until the caller stops iterating' — pin it by breaking after one batch
    from a transport that would otherwise keep feeding StreamData."""
    dev = FakeAS11([_ack([("PatientFlow", True)])] + [_stream_data({"PatientFlow": [i]}) for i in range(5)])

    async def take_one():
        got = []
        async for batch in P.stream(dev.write, dev.recv_frame, _seal, _unseal, ["PatientFlow"], start_id=_START_ID):
            got.append(batch)
            break
        return got

    got = _run(take_one())
    assert len(got) == 1 and got[0]["channels"] == {"PatientFlow": [0]}


# ── P3 gap-accounting at the frame boundary (counters=) ─────────────────────────────────────────────
def test_stream_counts_ok_foreign_notification_and_malformed_where_frames_are_seen():
    """INV7 at the frame boundary: a HeartBeat, a foreign-streamId frame and a methodless frame are
    COUNTED, each as what it is, not silently eaten. Filtering is unchanged — only the OK frame yields.
    And the BYTES of every frame are summed — wire (as received) and json (as decrypted) — so a night's
    gap line carries what the link carried, whatever the frame kind."""
    from cpap_ingest import GapCounters

    c = GapCounters()
    hb = {"jsonrpc": "2.0", "method": "HeartBeat", "params": {}}
    bad = {"jsonrpc": "2.0", "params": {}}
    frames = [
        _enc(hb),  # NOTIFICATION (HeartBeat)
        _stream_data({"PatientFlow": [0.01, 0.02]}, stream_id=99),  # FOREIGN (wrong streamId)
        _enc(bad),  # MALFORMED (no method)
        _stream_data({"PatientFlow": [0.03, 0.04], "MaskPressure": [0.3, 0.4]}),  # OK — 4 samples
    ]
    dev = FakeAS11([_ack([("PatientFlow", True), ("MaskPressure", True)])] + frames)
    batches = _run(
        _collect(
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
    )
    assert len(batches) == 1  # filtering unchanged — only OK yielded
    assert c.frames_ok == 1 and c.samples_ok == 4
    assert (c.notifications, c.foreign_stream, c.malformed) == (1, 1, 1)
    assert c.total_lost == 1, "the HeartBeat is not a loss; the methodless frame still is"
    # identity cipher: wire == json; the sum is over ALL four frames, not just the OK one
    expect = sum(len(f[1]) for f in frames)
    assert c.bytes_wire == expect == c.bytes_json and expect > 0


# ── the post-drop tail (link_down=) ─────────────────────────────────────────────────────────────────
def _tail_frames():
    """A HeartBeat, a foreign frame and two OK frames: four READS, two of them yielded batches."""
    return [
        _enc({"jsonrpc": "2.0", "method": "HeartBeat", "params": {}}),
        _stream_data({"PatientFlow": [0.01]}, stream_id=99),
        _stream_data({"PatientFlow": [0.03]}),
        _stream_data({"PatientFlow": [0.05]}),
    ]


def _stream_with_probe(probe, *, max_batches=2, counters=None):
    dev = FakeAS11([_ack([("PatientFlow", True)])] + _tail_frames())
    kw = {} if probe is None else {"link_down": probe}
    return _run(
        _collect(
            P.stream(
                dev.write,
                dev.recv_frame,
                _seal,
                _unseal,
                ["PatientFlow"],
                start_id=_START_ID,
                max_batches=max_batches,
                counters=counters,
                **kw,
            )
        )
    )


def test_stream_counts_every_frame_read_after_the_link_dropped_as_the_post_drop_tail():
    """🔴 THE FIELD THIS CLOSES. `post_drop_tail` carried an audit citation and no writer, so CPAP
    completeness could never leave UNKNOWN. The instant lives in the transport's disconnect callback
    and this loop never saw it; `link_down` is that probe, asked once per frame READ.

    Audit §7.3 measured the boundary ~230 ms wide on real hardware — one queued fragment arrived after
    the disconnect — so a frame read afterwards is the buffered tail. Counted whatever KIND it is: the
    probe is asked before classification, because a HeartBeat after the drop is as much evidence of
    the fuzzy boundary as a StreamData is."""
    from cpap_ingest import GapCounters

    c = GapCounters()
    calls = {"n": 0}

    def probe():
        calls["n"] += 1
        return calls["n"] > 2  # the link goes away between the second and the third READ

    batches = _stream_with_probe(probe, counters=c)
    assert len(batches) == 2, "filtering is unchanged — the probe decides nothing about delivery"
    assert calls["n"] == 4, "asked once per frame read, including the HeartBeat and the foreign frame"
    assert c.post_drop_tail == 2, "the third and fourth reads are the tail; the first two are not"
    # the kind counters are untouched by the probe
    assert (c.frames_ok, c.notifications, c.foreign_stream, c.malformed) == (2, 1, 1, 0)
    assert c.total_lost == 0, "a tail frame ARRIVED — it is not loss, and this total must not move"


def test_a_probe_that_never_fires_reports_a_measured_zero_not_an_absence():
    """The reading that makes COMPLETE reachable (§∅). `0` says a probe looked at every frame and the
    link never dropped; None says nothing looked. An increment-only writer could never say the first,
    which is why `note_link_down_frame` folds EVERY frame."""
    from cpap_ingest import GapCounters

    c = GapCounters()
    assert len(_stream_with_probe(lambda: False, counters=c)) == 2
    assert c.post_drop_tail == 0
    assert "post_drop_tail" not in c.lost_coverage, "measured, so it leaves the unmeasured list"


def test_stream_without_a_drop_probe_leaves_the_post_drop_tail_unmeasured():
    """A pump whose transport offers no probe looked for nothing, and says so. This is every caller
    that is not the live BLE stream — the operator probes, the spool pull, an injected test
    transport — and their behaviour is byte-for-byte what it was."""
    from cpap_ingest import GapCounters

    c = GapCounters()
    assert len(_stream_with_probe(None, counters=c)) == 2
    assert c.post_drop_tail is None
    assert "post_drop_tail" in c.lost_coverage


def test_stream_without_counters_is_unchanged():
    """counters defaults to None — the counting branches are skipped and behaviour is exactly as before."""
    dev = FakeAS11([_ack([("SpO2", True)]), _stream_data({"SpO2": [98.0]})])
    batches = _run(
        _collect(P.stream(dev.write, dev.recv_frame, _seal, _unseal, ["SpO2"], start_id=_START_ID, max_batches=1))
    )
    assert len(batches) == 1 and batches[0]["channels"] == {"SpO2": [98.0]}


# ══════════════════════════════════════════════════════════════════════════════════════════════════
# CPAP-ACQ-P3 W1 — ONE classifier. These pin the two ways the dead twin DISAGREED with the live code.
# ══════════════════════════════════════════════════════════════════════════════════════════════════
def test_a_frame_the_inline_classifier_would_have_CRASHED_on_is_merely_counted():
    """Before W1 this loop did `msg.get(...)` then `msg["params"]` then iterated `p.get("data", [])`
    directly, so a non-dict frame, a missing/non-dict `params`, or a non-list `data` raised
    AttributeError / KeyError / TypeError out of the generator and ENDED THE STREAM. `classify_frame`
    calls each of them MALFORMED. This is the half of W1 that is a pure robustness gain."""
    from cpap_ingest import GapCounters

    c = GapCounters()
    dev = FakeAS11(
        [
            _ack([("PatientFlow", True)]),
            _enc(["not", "a", "dict"]),  # non-dict frame
            _enc({"jsonrpc": "2.0", "method": "StreamData", "params": "not-a-dict"}),  # params not a dict
            _enc(
                {"jsonrpc": "2.0", "method": "StreamData", "params": {"data": "not-a-list", "streamId": 1}}
            ),  # data not a list
            _stream_data({"PatientFlow": [1.0, 2.0]}),  # OK — 2 samples
        ]
    )
    batches = _run(
        _collect(
            P.stream(
                dev.write,
                dev.recv_frame,
                _seal,
                _unseal,
                ["PatientFlow"],
                start_id=_START_ID,
                max_batches=1,
                counters=c,
            )
        )
    )
    assert len(batches) == 1 and batches[0]["channels"] == {"PatientFlow": [1.0, 2.0]}
    assert c.malformed == 3, "all three crash shapes must be COUNTED, not raised"
    assert c.frames_ok == 1 and c.samples_ok == 2


def test_a_StreamData_carrying_NO_data_is_MALFORMED_not_an_empty_batch():
    """THE ONE BEHAVIOUR CHANGE W1 MAKES, pinned so it is a decision and not a drift. Before W1 an empty
    `data: []` yielded a batch of ZERO samples — presence-shaped absence (§∅): it reaches the bus and the
    EDF sink looking like data while carrying none. `classify_frame`'s spec is "OK only when ... carrying
    a non-empty `data` list", so it is now counted and dropped. Whether AS11 emits such frames is not
    established; if it does, they surface as `malformed` rather than as silent empty batches."""
    from cpap_ingest import GapCounters

    c = GapCounters()
    dev = FakeAS11(
        [
            _ack([("PatientFlow", True)]),
            _stream_data({}),  # data: [] — the divergent case
            _stream_data({"PatientFlow": [9.0]}),  # OK — 1 sample
        ]
    )
    batches = _run(
        _collect(
            P.stream(
                dev.write,
                dev.recv_frame,
                _seal,
                _unseal,
                ["PatientFlow"],
                start_id=_START_ID,
                max_batches=1,
                counters=c,
            )
        )
    )
    assert len(batches) == 1, "the empty frame must NOT have been yielded as a batch"
    assert batches[0]["channels"] == {"PatientFlow": [9.0]}
    assert c.malformed == 1 and c.frames_ok == 1


# ══ THE FAULT TAXONOMY — `As11Error` is one class for every protocol failure ════════════════════════


def test_the_device_code_and_the_firmware_LABEL_both_name_a_key_rejection():
    """Either token is enough: the numeric code is the protocol's identity, the name is the firmware's
    label, and a firmware that renames the label must still be recognised. The live wording is the
    journal's own (2026-10-05 10:01:17)."""
    assert P.fault_kind("RPC 10 failed: code -11005 VerificationFailure") == P.KEY_REJECTED
    assert P.fault_kind("RPC 10 failed: VerificationFailure") == P.KEY_REJECTED
    assert P.fault_kind("RPC 10 failed: code -11005 SomeFutureName") == P.KEY_REJECTED
    assert P.fault_kind(P.As11Error("code -11005")) == P.KEY_REJECTED
    # case-insensitive on the label, because firmware casing is not our contract
    assert P.fault_kind("verificationfailure") == P.KEY_REJECTED


def test_the_CODE_IS_BOUNDED_so_a_longer_number_or_a_glued_token_is_NOT_a_key_rejection():
    """⚠️ MY OWN FIRST PATTERN FAILED THIS, and the comment beside it already claimed otherwise: with
    `(?<![\\d-])` a lookbehind, `x-11005` matched, because a LETTER before the minus is neither a digit
    nor a dash. The repo's recurring defect in one line — an unanchored match plus prose asserting it is
    anchored. `(?<![\\w-])` is what the comment always claimed."""
    for msg in ("code -110050 Other", "x-11005", "addr04-11005", "0x11005", "11005"):
        assert P.fault_kind(msg) is None, msg


def test_an_undiscriminated_fault_is_None_never_a_guess():
    """`None` means "this is the bucket we could not discriminate", not "healthy" — the §∅ rule applied
    to a taxonomy: a kind we did not establish is not a kind we may invent."""
    assert P.fault_kind(TimeoutError("timed out")) is None
    assert P.fault_kind(OSError(110, "Connection timed out")) is None
    assert P.fault_kind("") is None
    assert P.fault_kind(None) is None


# ── is_invalid_object · the device REFUSING a named object is a reading, not a fault ────────────


def test_an_invalid_object_refusal_is_recognised_by_code_or_by_name():
    """The AS11 refuses `Leak` with `-11201 InvalidObject` while it idles. The code is the protocol's
    identity and the name is the firmware's label — either one identifies the refusal."""
    assert P.is_invalid_object(P.As11Error("RPC 17 failed: {'code': -11201, 'message': 'InvalidObject'}"))
    assert P.is_invalid_object("RPC 17 failed: code -11201")
    assert P.is_invalid_object("RPC 17 failed: InvalidObject")
    assert P.is_invalid_object("invalidobject")


def test_the_code_is_bounded_on_both_sides():
    """The unanchored-substring error this repo keeps finding: a longer code must not match."""
    assert not P.is_invalid_object("RPC 17 failed: code -112010")
    assert not P.is_invalid_object("RPC 17 failed: code x-11201")
    assert not P.is_invalid_object("RPC 17 failed: code -112012")


def test_a_transport_failure_is_NOT_a_refusal():
    """🔴 THE DISTINCTION IS THE MEASUREMENT. A refusal says the object is unavailable in this device
    state; a timeout says nothing about the object at all, and recording it as a refusal would
    fabricate a validity reading."""
    assert not P.is_invalid_object(TimeoutError("timed out"))
    assert not P.is_invalid_object(P.As11Error("no reply"))
    assert not P.is_invalid_object("")
    assert not P.is_invalid_object(None)


def test_a_key_rejection_is_not_a_refusal_either():
    """The two codes are different faults with different remedies (re-pair vs. nothing)."""
    assert not P.is_invalid_object(P.As11Error("RPC 10 failed: code -11005 VerificationFailure"))
    assert P.fault_kind(P.As11Error("RPC 17 failed: code -11201 InvalidObject")) is None


# ── one id for each spool request, and the reader of each fragment (board #19366, U23-2) ─────────────
def _sent_ids(dev):
    return [json.loads(L.fig_unframe(w)[1])["id"] for w in dev.written]


def test_each_spool_request_gets_its_own_id():
    frames = []
    for start, pull in ((14, 15), (16, 17)):
        frames += [
            _enc({"id": start, "result": {"spoolId": 5}}),
            _enc({"id": pull, "result": {"spoolId": 5}}),
            _frag(0, b"x", "SPOOL_COMPLETE_NO_MORE_DATA"),
        ]
    dev = FakeAS11(frames)
    for _ in range(2):
        _run(P.pull_spool_round(dev.write, dev.recv_frame, _seal, _unseal, "Summary", FROM_DT))
    assert _sent_ids(dev) == [14, 15, 16, 17], "four requests, four ids"


def test_the_shipped_count_starts_above_each_fixed_id_of_the_module():
    # No reload of the module here: a reload makes a second `As11Error` class, and each later test that
    # compares the class of an error then reads the wrong one.
    assert P.SPOOL_RPC_ID_FIRST == 100


def test_a_late_reply_of_an_earlier_round_is_not_the_reply_of_this_round():
    """Round 1 stopped on a timeout and its StartSpool reply (id 14, reader 7) arrives in round 2.
    With one id for each round, round 2 took reader 7 and committed its bytes under the new type."""
    P._SPOOL_RPC_IDS = itertools.count(16)  # round 1 used 14 and 15
    dev = FakeAS11(
        [
            _enc({"id": 14, "result": {"spoolId": 7}}),  # the late reply of round 1
            _enc({"id": 16, "result": {"spoolId": 5}}),
            _frag(0, b"mine", "SPOOL_COMPLETE_NO_MORE_DATA"),
        ]
    )
    body, _more, _nxt = _run(P.pull_spool_round(dev.write, dev.recv_frame, _seal, _unseal, "Summary", FROM_DT))
    assert body == b"mine"
    pull = json.loads(L.fig_unframe(dev.written[1])[1])
    assert pull["params"]["spoolId"] == 5, "the round pulls the reader that its own request opened"


def test_an_explicit_id_pair_is_sent_as_given():
    dev = FakeAS11([_enc({"id": 31, "result": {"spoolId": 5}}), _frag(0, b"x", "SPOOL_COMPLETE_NO_MORE_DATA")])
    _run(P.pull_spool_round(dev.write, dev.recv_frame, _seal, _unseal, "Summary", FROM_DT, start_id=31, pull_id=32))
    assert _sent_ids(dev) == [31, 32]
    assert next(P._SPOOL_RPC_IDS) == 14, "an explicit pair takes no id from the count"


def _frag_of(spool_id, seq, data, status):
    p = {"seq": seq, "status": status, "data": base64.b64encode(data).decode()}
    if spool_id is not None:
        p["spoolId"] = spool_id
    return _enc({"jsonrpc": "2.0", "method": "SpoolFragment", "params": p})


def test_a_fragment_of_a_different_reader_is_skipped():
    dev = FakeAS11(
        [
            _enc({"id": 14, "result": {"spoolId": 5}}),
            _frag_of(7, 0, b"FOREIGN", "SPOOL_COMPLETE_NO_MORE_DATA"),  # the end of an earlier reader
            _frag_of(5, 0, b"mine", "SPOOL_COMPLETE_NO_MORE_DATA"),
        ]
    )
    body, _more, _nxt = _run(P.pull_spool_round(dev.write, dev.recv_frame, _seal, _unseal, "Summary", FROM_DT))
    assert body == b"mine"


def test_a_fragment_that_names_no_reader_is_read_as_before():
    dev = FakeAS11(
        [_enc({"id": 14, "result": {"spoolId": 5}}), _frag_of(None, 0, b"plain", "SPOOL_COMPLETE_NO_MORE_DATA")]
    )
    body, _more, _nxt = _run(P.pull_spool_round(dev.write, dev.recv_frame, _seal, _unseal, "Summary", FROM_DT))
    assert body == b"plain"


# ── the id of a fragment is compared as text (board #20068) ──────────────────────────────────────────
def _text_id_frag(spool_id):
    p = {
        "spoolId": spool_id,
        "seq": 0,
        "status": "SPOOL_COMPLETE_NO_MORE_DATA",
        "data": base64.b64encode(b"x").decode(),
    }
    return _enc({"jsonrpc": "2.0", "method": "SpoolFragment", "params": p})


@pytest.mark.parametrize("opened, named", [(5, "5"), ("5", 5)])
def test_a_fragment_of_this_reader_is_read_when_one_id_is_text_and_one_is_a_number(opened, named):
    dev = FakeAS11([_enc({"id": 14, "result": {"spoolId": opened}}), _text_id_frag(named)])
    got = _run(
        P.pull_spool_round(dev.write, dev.recv_frame, _seal, _unseal, "Summary", FROM_DT, start_id=14, pull_id=15)
    )
    assert got[0] == b"x" and got[1] is False


# ── the five small limits of the pull reader (residue 2026-12-24-small-limits-of-the-as11-pull-reader) ──
# Made-up frames, no device (Dipper, board #22699; Tern #22702). An empty FakeAS11 raises IndexError,
# which stands in for the timeout of the caller: each test below fails with IndexError (or a plain
# Python error) on the reader before the repair.
def _round(frames, spool_type="Summary"):
    dev = FakeAS11(frames)
    return _run(P.pull_spool_round(dev.write, dev.recv_frame, _seal, _unseal, spool_type, FROM_DT))


_STARTED = _enc({"id": 14, "result": {"spoolId": 5}})


@pytest.mark.parametrize("status", ["ERROR_INVALID_STATE", "ERROR_SPOOL_BUSY"])
def test_each_error_status_ends_the_round_at_once(status):
    with pytest.raises(P.As11Error, match=f"device status {status}"):
        _round([_STARTED, _frag(0, None, status)])


def test_data_unavailable_keeps_its_own_words():
    with pytest.raises(P.As11Error, match="data unavailable"):
        _round([_STARTED, _frag(0, None, "ERROR_DATA_UNAVAILABLE")])


def test_a_status_that_is_not_an_error_and_not_done_is_read_as_before():
    body, more, _nxt = _round(
        [_STARTED, _frag(0, b"AA", "SPOOL_SOMETHING_NEW"), _frag(1, b"BB", "SPOOL_COMPLETE_NO_MORE_DATA")]
    )
    assert body == b"AABB" and more is False


def _raw(payload: bytes):
    return (L.VCID_ENC_RX, payload)


@pytest.mark.parametrize(
    "frame, words",
    [
        (_raw(b"{not json"), "is not JSON"),
        (_raw(b"\xff\xfe"), "is not JSON"),
        (_enc([1, 2]), "not a JSON object"),
        (_enc({"method": "SpoolFragment"}), "no params object"),
        (_enc({"method": "SpoolFragment", "params": [1]}), "no params object"),
        (_enc({"method": "SpoolFragment", "params": {"spoolId": 5, "seq": 0}}), "has no status"),
        (_enc({"method": "SpoolFragment", "params": {"spoolId": 5, "status": 3}}), "has no status"),
    ],
)
def test_a_fragment_frame_of_the_wrong_shape_raises_As11Error(frame, words):
    # The text names the spool type of THIS round, and not the default "?" of the reader.
    with pytest.raises(P.As11Error, match=f"^spool Summary: .*{words}"):
        _round([_STARTED, frame])


@pytest.mark.parametrize(
    "reply, words",
    [
        (_raw(b"<html>"), "a frame is not JSON"),
        (_enc("text"), "a frame is not a JSON object"),
        (_enc({"id": 14, "result": None}), "StartSpool returned no spoolId"),
        (_enc({"id": 14, "result": {}}), "StartSpool returned no spoolId"),
        (_enc({"id": 14, "result": {"spoolId": None}}), "StartSpool returned no spoolId"),
        (_enc({"id": 14, "result": [5]}), "StartSpool returned no spoolId"),
    ],
)
def test_a_StartSpool_reply_of_the_wrong_shape_raises_As11Error(reply, words):
    # The text names the spool type of THIS round: the reader of the StartSpool reply is bound to it.
    with pytest.raises(P.As11Error, match=f"^spool Summary: {words}"):
        _round([reply])


@pytest.mark.parametrize(
    "address",
    [
        None,
        {},
        {"Detail": {"fromDateTime": "x"}},
        {"Summary": "x"},
        {"Summary": {"fromDateTime": None}},
        {"Summary": {"fromDateTime": ""}},
        {"Summary": {"fromDateTime": 7}},
    ],
)
def test_more_data_pending_with_no_usable_next_address_raises_As11Error(address):
    p = {"spoolId": 5, "seq": 0, "status": "SPOOL_COMPLETE_MORE_DATA_PENDING", "data": base64.b64encode(b"x").decode()}
    if address is not None:
        p["nextSpoolAddress"] = address
    with pytest.raises(P.As11Error, match="next address"):
        _round([_STARTED, _enc({"method": "SpoolFragment", "params": p})])


def test_the_wrong_shape_reaches_the_ledger_as_a_protocol_stop_not_transport(tmp_path):
    import cpap_spool as S

    frames = collections.deque([_STARTED, _enc({"method": "SpoolFragment", "params": {"spoolId": 5}})])
    dev = FakeAS11(frames)

    async def pull_round(spool_type, from_dt):
        return await P.pull_spool_round(dev.write, dev.recv_frame, _seal, _unseal, spool_type, from_dt)

    summary = _run(S.sync_spool(pull_round, str(tmp_path), device="d", session="s", epoch_start=FROM_DT, max_rounds=1))
    assert summary["stopped"] == "data-unavailable", summary
    assert summary["failure"] != "transport"


# (3) `_await_result`
def test_an_error_null_beside_a_good_result_is_the_result():
    dev = FakeAS11([_enc({"id": 13, "error": None, "result": {"dateTime": "2026-08-12T14:25:31.000Z"}})])
    assert _run(P.get_date_time(dev.write, dev.recv_frame, _seal, _unseal)) == "2026-08-12T14:25:31.000Z"


def test_a_reply_with_no_result_is_an_empty_result():
    dev = FakeAS11([_enc({"id": 12})])
    assert _run(P.get_items(dev.write, dev.recv_frame, _seal, _unseal, ["FGState"])) == {}


def test_get_items_sends_the_id_it_was_given():
    dev = FakeAS11([_enc({"id": 99, "result": {"FGState": 1}})])
    assert _run(P.get_items(dev.write, dev.recv_frame, _seal, _unseal, ["FGState"], rpc_id=99)) == {"FGState": 1}
    assert json.loads(L.fig_unframe(dev.written[0])[1])["id"] == 99


def test_an_error_with_a_value_still_raises():
    dev = FakeAS11([_enc({"id": 13, "error": {"code": -1}, "result": {"dateTime": "x"}})])
    with pytest.raises(P.As11Error, match="RPC 13 failed"):
        _run(P.get_date_time(dev.write, dev.recv_frame, _seal, _unseal))


def test_an_answer_whose_id_is_text_answers_its_request():
    dev = FakeAS11([_enc({"id": "13", "result": {"dateTime": "T"}})])
    assert _run(P.get_date_time(dev.write, dev.recv_frame, _seal, _unseal)) == "T"


def test_an_answer_with_no_id_is_still_skipped():
    dev = FakeAS11([_enc({"result": {"dateTime": "no"}}), _enc({"id": 13, "result": {"dateTime": "T"}})])
    assert _run(P.get_date_time(dev.write, dev.recv_frame, _seal, _unseal)) == "T"


# (4) `spoolId`
def _frag_sid(sid, seq, data, status):
    p = {"spoolId": sid, "seq": seq, "status": status}
    if data is not None:
        p["data"] = base64.b64encode(data).decode()
    return _enc({"method": "SpoolFragment", "params": p})


def test_a_fragment_with_spoolId_null_is_read_like_one_with_no_spoolId():
    body, more, _nxt = _round([_STARTED, _frag_sid(None, 0, b"nul", "SPOOL_COMPLETE_NO_MORE_DATA")])
    assert body == b"nul" and more is False


def test_an_unnamed_fragment_after_a_named_one_is_an_old_fragment_and_cannot_end_the_round():
    body, _more, _nxt = _round(
        [
            _STARTED,
            _frag_sid(5, 0, b"AA", "SPOOL_INCOMPLETE"),
            _frag_of(None, 9, b"old", "SPOOL_COMPLETE_NO_MORE_DATA"),  # an old round's last fragment
            _frag_sid(None, 3, b"old", "SPOOL_COMPLETE_NO_MORE_DATA"),
            _frag_sid(5, 1, b"BB", "SPOOL_COMPLETE_NO_MORE_DATA"),
        ]
    )
    assert body == b"AABB"


def test_a_foreign_named_fragment_also_marks_the_device_as_one_that_names():
    body, _more, _nxt = _round(
        [
            _STARTED,
            _frag_sid(4, 0, b"old", "SPOOL_INCOMPLETE"),
            _frag_of(None, 1, b"old", "SPOOL_COMPLETE_NO_MORE_DATA"),
            _frag_sid(5, 0, b"mine", "SPOOL_COMPLETE_NO_MORE_DATA"),
        ]
    )
    assert body == b"mine"


@pytest.mark.parametrize("later", [5, 4])
def test_an_unnamed_fragment_read_before_a_named_one_refuses_the_round(later):
    with pytest.raises(P.As11Error, match="with and without a spoolId"):
        _round(
            [
                _STARTED,
                _frag_of(None, 0, b"who", "SPOOL_INCOMPLETE"),
                _frag_sid(later, 1, b"BB", "SPOOL_COMPLETE_NO_MORE_DATA"),
            ]
        )


# (5) the ids of `stream` and `get_items`
def test_get_items_and_the_stream_subscription_send_different_ids_by_default():
    dev = FakeAS11([_enc({"id": 12, "result": {}})])
    _run(P.get_items(dev.write, dev.recv_frame, _seal, _unseal, ["FGState"]))
    items_id = json.loads(L.fig_unframe(dev.written[0])[1])["id"]
    assert items_id == 12

    dev = FakeAS11(
        [
            _enc({"id": 17, "result": {}}),
            _enc({"id": 16, "result": {"streamId": 1, "dataIds": [{"dataId": "PatientFlow", "valid": True}]}}),
        ]
    )

    async def first():
        agen = P.stream(dev.write, dev.recv_frame, _seal, _unseal, ["PatientFlow"], max_batches=0, subscribe=["_ZLE"])
        async for _b in agen:
            pass

    _run(first())
    sub_id = json.loads(L.fig_unframe(dev.written[0])[1])["id"]
    assert sub_id == 17 and sub_id != items_id
