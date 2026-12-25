# tepna-capture — as11_pull.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# ResMed AirSense 11 — encrypted-session PULL orchestration (read-only).
#
# PURE + FULLY INJECTED. Nothing here does BLE or crypto directly. Every function takes:
#   * write(frame_bytes)            async — send one FIG frame
#   * recv_frame() -> (vcid, bytes) async — the next reassembled FIG frame
#   * seal(payload_bytes)  -> bytes       — encrypt one RPC payload (session key bound)
#   * unseal(wire_bytes)   -> bytes       — decrypt one encrypted payload
# The AES cipher is NOT a dependency of this module (capture-host carries no crypto dep):
# the operator probe binds the session key to a real AES-256-CBC seal/unseal and passes them
# in; tests pass an identity cipher. So the whole state machine is testable with the standard
# library alone, and the wire cipher is validated live by the probe's encrypted-Get check.
#
# READ-ONLY: reconnect auth (plaintext), GetDateTime, StartSpool/PullSpoolFragments. No write.
# Protocol: RESMED-AS11-PROTOCOL-REFERENCE-2026-08-21-BRIEF.
from __future__ import annotations

import asyncio

import base64
import itertools
import json
import re as _re
import string

import as11_link as L


class As11Error(RuntimeError):
    """An AS11 RPC returned an error, or a spool round failed."""


# ── FAULT TAXONOMY — because `As11Error` is ONE class for every protocol failure ───────────────────
#
# 🔴 THE DEFECT THIS EXISTS TO FIX, measured twice. A rejected pairing key, a timeout and a malformed
# frame all raise `As11Error`, so `type(exc).__name__` cannot discriminate them and the watchdog
# treated all three as "the machine is unreachable". On 2026-09-04 that cost ELEVEN HOURS, and on
# 2026-10-05 it restarted BlueZ twice and fired the adapter ladder (hci1) against a KEY problem —
# remedies that cannot work, because nothing about the radio was wrong.
#
# ⚠️ A KEY REJECTION IS A DEVICE THAT ANSWERED. `RequestSession` round-tripped, the device returned a
# challenge, and it then refused our proof — so the link worked, the RPC worked, and the machine is
# present and talking. That makes it the opposite of "unreachable", and it needs the opposite
# response: not a radio remedy on a timer, but a human re-pairing at the machine.
KEY_REJECTED = "key-rejected"

# `code -11005 VerificationFailure` is the device's own wording (journal, 2026-10-05 10:01:17). Matched
# on EITHER token: the numeric code is the protocol's identity and the name is the firmware's label, and
# a firmware that renames the label must still be recognised. The code is bounded on both sides so
# `-110050` or `x-11005` cannot match, which is the unanchored-substring error this repo keeps finding.
_KEY_REJECTED_RE = _re.compile(r"(?<![\w-])-11005(?![\d])|VerificationFailure", _re.IGNORECASE)


def fault_kind(exc) -> str | None:
    """Which KIND of AS11 fault this exception is, or None when we cannot tell. PURE.

    `None` is not "fine" — it is "this is the undiscriminated bucket", and a caller must keep treating
    it as it did before. Naming the unknown rather than defaulting it is the same rule as §∅: a kind we
    did not establish is not a kind we may invent."""
    if exc is None:
        return None
    # `str()` ON A str IS IDENTITY, so the `isinstance` branch it replaced could not be distinguished by
    # any input and CI's gate named it (`(isinstance(exc, str)) and False`). Removed rather than excused:
    # the mutant cannot be written against a call that has no branch. (A str SUBCLASS overriding
    # `__str__` would differ — no such input exists here, and inventing one to defend a redundant
    # branch is how an equivalence entry gets written for a line that need not exist.)
    msg = str(exc)
    return KEY_REJECTED if _KEY_REJECTED_RE.search(msg) else None


# `code -11201 InvalidObject` is the device REFUSING a named DataItem in its current state — the AS11
# answers `Leak` while it treats and refuses the same object while it idles (§4 of
# AS11-AUTO-SESSION-DETECTION-2026-08-24-BRIEF). That refusal is a READING ABOUT THE OBJECT; a timeout
# or a torn frame is no reading at all, and §∅ forbids writing one as the other. Bounded on both sides
# for the same reason as the key-rejection code above, so `-112010` cannot match.
_INVALID_OBJECT_RE = _re.compile(r"(?<![\w-])-11201(?![\d])|InvalidObject", _re.IGNORECASE)


def is_invalid_object(exc) -> bool:
    """True when this failure is the device refusing a named object, not a transport fault. PURE.

    Deliberately NOT a `fault_kind` arm. `bluez_wedge.wedge_verdict` compares that answer against
    `KEY_REJECTED` alone, and `capture.py` publishes the string verbatim on the box-health card, so a
    new kind there would both re-route failures those callers already handle and add a word to a
    reader-facing surface. A caller that wants this distinction asks for it."""
    return exc is not None and bool(_INVALID_OBJECT_RE.search(str(exc)))


# P3 gap-accounting taxonomy — used ONLY to COUNT frames at the stream boundary (see stream()).
from cpap_ingest import FrameKind as _FrameKind
from cpap_ingest import classify_frame


async def _read_frame(recv_frame, unseal=None):
    """Read one FIG frame; decrypt if it is an encrypted-channel frame; decode JSON.
    Returns `(msg, wire_bytes, json_bytes)` — the payload size as received and as decrypted — so the
    stream loop can account for what the link carried (cpap_ingest.GapCounters, the cost axis)."""
    vcid, payload = await recv_frame()
    wire = len(payload)
    if vcid == L.VCID_ENC_RX:
        if unseal is None:
            raise As11Error("encrypted frame received without a cipher")
        payload = unseal(payload)
    return json.loads(payload.decode("utf-8")), wire, len(payload)


async def _read_json(recv_frame, unseal=None):
    """`_read_frame` for the callers that only want the message."""
    return (await _read_frame(recv_frame, unseal))[0]


async def _await_result(recv_frame, rpc_id, unseal=None, *, read=None):
    """Read frames until the response echoing rpc_id arrives; skip HeartBeat/other notifications.

    The two ids are compared as text, as `pull_spool_round` compares `spoolId` (board #22699): a device
    that echoes `"17"` answers the request 17, and a number id never equals a text id in Python. An
    `"error": null` is no error (board #22699): only an error with a value raises. `read` is the frame
    reader, `_read_json` when it is None; `pull_spool_round` gives its own strict reader."""
    read = _read_json if read is None else read
    while True:
        msg = await read(recv_frame, unseal)
        if str(msg.get("id")) != str(rpc_id):
            continue  # a HeartBeat or out-of-band notification — keep reading
        if msg.get("error") is not None:
            raise As11Error(f"RPC {rpc_id} failed: {msg['error']}")
        return msg.get("result", {})


async def _send_enc(write, seal, payload):
    """Encrypt an RPC payload and write it framed on the encrypted TX VCID."""
    await write(L.fig_frame(L.VCID_ENC_TX, seal(payload)))


async def establish(pair_key, client_id, write, recv_frame, *, req_id=10, chk_id=11):
    """Run the passwordless reconnect handshake (plaintext) and return the AES-256 session key.

    RequestSession(clientId) -> {challenge, nonce}; response = HMAC-SHA256(K, challenge);
    CheckSessionIntegrity(response); session_key = SHA256(K || nonce_raw).
    """
    await write(L.fig_frame(L.VCID_PLAIN_TX, L.request_session(client_id, req_id)))
    res = await _await_result(recv_frame, req_id)
    challenge = bytes.fromhex(res["challenge"])
    nonce = bytes.fromhex(res["nonce"])
    proof = L.session_proof(pair_key, challenge)
    await write(L.fig_frame(L.VCID_PLAIN_TX, L.check_session_integrity(proof.hex(), chk_id)))
    await _await_result(recv_frame, chk_id)  # raises on error; {"confirmation":true} unused
    return L.session_key(pair_key, nonce)


async def get_date_time(write, recv_frame, seal, unseal, *, rpc_id=13):
    """GetDateTime over the encrypted channel → the device clock as an ISO-8601 string."""
    await _send_enc(write, seal, L.get_date_time(rpc_id))
    res = await _await_result(recv_frame, rpc_id, unseal)
    return res["dateTime"]


async def get_version(write, recv_frame, seal, unseal, *, rpc_id=18):
    """GetVersion over the encrypted channel → the raw result. `as11_version.software_ids` reads it."""
    await _send_enc(write, seal, L.get_version(rpc_id))
    return await _await_result(recv_frame, rpc_id, unseal)


async def get_items(write, recv_frame, seal, unseal, names, *, rpc_id=12):
    """Get (0x43) over the encrypted channel → the result dict keyed by the requested DataItem
    names. READ-ONLY: reads named items (e.g. FGState, MachineMetrics, MaskPressure) and never
    changes device state. `L.get_items` validates that `names` is a non-empty array of non-empty
    strings and raises ValueError otherwise.

    The default id is 12, the default of `L.get_items`. It was 17, which is also the id of the event
    subscription that `stream` sends beside its default `start_id` 16 (board #22699), so the reply of one
    request could answer the other."""
    await _send_enc(write, seal, L.get_items(names, rpc_id))
    return await _await_result(recv_frame, rpc_id, unseal)


# Terminal spool statuses (rpc_protocol.md §SpoolFragment).
_ROUND_DONE = ("SPOOL_COMPLETE_MORE_DATA_PENDING", "SPOOL_COMPLETE_NO_MORE_DATA")

# ONE ID FOR EACH SPOOL REQUEST (board #19366, U23-2). Each round used the ids 14 and 15. A round that
# stopped on a timeout left its StartSpool reply on the link, and the next round on the same link read
# that reply as its own, because the id was equal. It then pulled the reader of the earlier type and
# committed those bytes under the later type. A reply whose id belongs to no open request is skipped by
# `_await_result`, so a different id for each request is the full repair for the reply. The count starts
# above each fixed id of this module (10 to 18).
SPOOL_RPC_ID_FIRST = 100
_SPOOL_RPC_IDS = itertools.count(SPOOL_RPC_ID_FIRST)


_DROP_ASCII_SPACE = dict.fromkeys(map(ord, string.whitespace))


def _fragment_bytes(spool_type, seq, data) -> bytes:
    """The bytes of one data-carrying fragment, or `As11Error`.

    `base64.b64decode` drops each character outside its alphabet unless it is told to validate, so a
    damaged fragment decoded to a SHORT body that no later step could see: the round hash is made from the
    decoded bytes (board #22699, P1). ASCII white space goes first, because no record shows that the device
    sends no line breaks. Text that decodes to nothing is refused too: a fragment with no data has no `data`.
    """
    try:
        body = base64.b64decode(data.translate(_DROP_ASCII_SPACE), validate=True)
    except (AttributeError, ValueError) as exc:  # no text at all, or no valid Base64
        raise As11Error(f"spool {spool_type}: fragment {seq} is not valid Base64") from exc
    if not body:
        raise As11Error(f"spool {spool_type}: fragment {seq} holds text and no bytes")
    return body


async def _read_spool_json(recv_frame, unseal=None, spool_type="?"):
    """`_read_json` for a spool round: a frame that is not a JSON object raises `As11Error`.

    A frame of the wrong shape raised a plain Python error, and `cpap_spool.sync_spool` read each one as
    `transport` (board #22699). A frame of the wrong shape is a protocol fault, and only `As11Error` tells
    the caller so. Only the decode errors are converted: an error of the transport or of the cipher stays
    as it is."""
    try:
        msg = await _read_json(recv_frame, unseal)
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise As11Error(f"spool {spool_type}: a frame is not JSON") from exc
    if not isinstance(msg, dict):
        raise As11Error(f"spool {spool_type}: a frame is not a JSON object")
    return msg


# Each status with this prefix is an error of the device. The records show `SPOOL_INCOMPLETE` until a
# `_ROUND_DONE` status (CPAP-ACQUISITION-HARDENING-AUDIT §7.2); a status that is not an error and not
# done is read as before, so a new word for "not done" does not refuse a night.
_ERROR_STATUS_PREFIX = "ERROR_"


def _next_from(p, spool_type) -> str:
    """The `fromDateTime` of the next round in a MORE_DATA_PENDING fragment, or `As11Error`."""
    try:
        nxt = p["nextSpoolAddress"][spool_type]["fromDateTime"]
    except (KeyError, TypeError) as exc:
        raise As11Error(f"spool {spool_type}: more data is pending and no next address is given") from exc
    if not isinstance(nxt, str) or not nxt:
        raise As11Error(f"spool {spool_type}: the next address is not a date: {nxt!r}")
    return nxt


async def pull_spool_round(
    write, recv_frame, seal, unseal, spool_type, from_dt, *, start_id=None, pull_id=None, max_spool_size=None
):
    """Pull ONE spool round. Returns (data_bytes, more_pending, next_from_dt).

    `from_dt` is REQUIRED (hardware-confirmed — see as11_link.start_spool). StartSpool opens the
    reader; PullSpoolFragments drives SpoolFragment notifications whose Base64 `data` is reassembled
    until a terminal status. The data-carrying fragments MUST arrive as the run `0 … n-1`; anything
    else raises rather than joining, so a lost notification can never commit a short body.

    `start_id` and `pull_id` default to a new id for each request (see `_SPOOL_RPC_IDS`). A fragment that
    names a `spoolId` other than the reader this round opened belongs to a different round, and it is
    skipped. A fragment that names no `spoolId` (or names `null`) is read while no fragment of the round
    has named one; after that it is skipped. A round that read such a fragment and then sees a named one
    raises. A fragment whose `data` is not valid Base64 raises (`_fragment_bytes`).

    Each status that starts with `ERROR_` ends the round with `As11Error`. A frame of the wrong shape
    raises `As11Error` too (`_read_spool_json`, board #22699).
    """
    if start_id is None:
        start_id = next(_SPOOL_RPC_IDS)
    if pull_id is None:
        pull_id = next(_SPOOL_RPC_IDS)
    # `max_spool_size` reaches the wire from the box config (WU8). `None` keeps `as11_link`'s own
    # shipped number, which is the single place that holds one.
    await _send_enc(write, seal, L.start_spool(spool_type, from_dt, max_spool_size=max_spool_size, rpc_id=start_id))
    started = await _await_result(recv_frame, start_id, unseal, read=_read_spool_reader(spool_type))
    spool_id = started.get("spoolId") if isinstance(started, dict) else None
    if spool_id is None:
        raise As11Error(f"spool {spool_type}: StartSpool returned no spoolId")
    await _send_enc(write, seal, L.pull_spool_fragments(spool_id, rpc_id=pull_id))
    # ── THE FRAGMENT SEQUENCE IS ASSERTED, NOT ASSUMED ────────────────────────────────────────────
    #
    # 🔴 THE DEFECT THIS EXISTS TO FIX (residue 2026-11-07, board #4237 finding 9). This loop kept the
    # fragments in a dict keyed by `seq` and joined them over `sorted(chunks)`. A LOST notification
    # therefore produced a SHORT body with no error and no count, the round committed, and
    # `cpap_spool.sync_once` advanced the committed cursor PAST bytes that never arrived — a hole no
    # later pass re-reads, because the cursor it would resume from already sits beyond it. A REPEATED
    # `seq` read the same way: the dict kept one copy and the join silently dropped a whole fragment.
    #
    # The vendor reference states the rule asserted here (`as11_spool.py`, `SpoolError`: "returned an
    # invalid fragment sequence"): one round's DATA-CARRYING fragments arrive as `0 … n-1`, in order.
    # So the join walks ARRIVAL ORDER and refuses any other sequence — which covers a gap, a repeat,
    # a reorder, and data carried with no `seq` at all (`-1` via `.get`, as upstream reads it). A
    # data-less fragment carries no sequence obligation, exactly as upstream appends nothing for one,
    # so the terminal empty round still reads clean.
    #
    # ⚠️ IT RAISES `As11Error`, AND THAT IS A DECISION rather than the only reading. `sync_once` calls
    # an `As11Error` a PROTOCOL failure and STOPS the driver, while a lost notification is really
    # TRANSPORT, which re-pulls the same cursor next pass. Two reasons for this class: every existing
    # caller catches `As11Error` (`cpap_shadow_runner`, both probes, capture.py's shadow loop), so a
    # new class escapes all of them; and BOTH classifications leave the cursor where it was, so the
    # hole never opens either way. `fault_kind` answers None here, which the taxonomy above requires —
    # a kind we did not establish is not a kind we may invent.
    frags: list[tuple[object, bytes]] = []
    # ONE ROUND, ONE NAMING (board #22699, P4 point 4). A `spoolId: null` was compared as the text
    # "None" and skipped each time, so the round stopped on a timeout. A fragment with no id is now
    # read as before, but only while no fragment of this round has named an id: a device that names
    # the reader names it on each fragment, so after a named one an unnamed one is an old fragment.
    # An unnamed fragment that was read and then a named one: the round cannot tell its own, so it
    # raises. LIMIT: an old unnamed fragment that is the FIRST one and also ends the round is read.
    named = False
    took_unnamed = False
    while True:
        msg = await _read_spool_json(recv_frame, unseal, spool_type)
        if msg.get("method") != "SpoolFragment":
            continue  # the PullSpoolFragments {spoolId} echo, a HeartBeat, etc.
        p = msg.get("params")
        if not isinstance(p, dict):
            raise As11Error(f"spool {spool_type}: a fragment has no params object")
        sid = p.get("spoolId")
        if sid is None:
            if named:
                continue  # an unnamed fragment after a named one is an old fragment
            took_unnamed = True
        else:
            if took_unnamed:
                raise As11Error(f"spool {spool_type}: fragments with and without a spoolId in one round")
            named = True
            # The two ids are compared as text (board #20068). No record in the repo shows the type of
            # `spoolId` in a fragment, and a text id never equals a number id in Python. A device that
            # sent one would have each of its fragments skipped, and the pull would stop on a timeout.
            if str(sid) != str(spool_id):
                continue  # a fragment of a reader that this round did not open
        status = p.get("status")
        if not isinstance(status, str):
            raise As11Error(f"spool {spool_type}: a fragment has no status: {status!r}")
        # Each error status ends the round (board #22699, P4 point 1). Only ERROR_DATA_UNAVAILABLE did,
        # and another one waited for the timeout of the caller, which the ledger then called `transport`.
        if status == "ERROR_DATA_UNAVAILABLE":
            raise As11Error(f"spool {spool_type}: data unavailable")
        if status.startswith(_ERROR_STATUS_PREFIX):
            raise As11Error(f"spool {spool_type}: device status {status}")
        data = p.get("data")
        if data:
            seq = p.get("seq", -1)
            frags.append((seq, _fragment_bytes(spool_type, seq, data)))
        if status in _ROUND_DONE:
            more = status == "SPOOL_COMPLETE_MORE_DATA_PENDING"
            nxt = _next_from(p, spool_type) if more else None
            seqs = [s for s, _d in frags]
            if seqs != list(range(len(seqs))):
                raise As11Error(f"spool {spool_type}: invalid fragment sequence: {seqs}")
            body = b"".join(d for _s, d in frags)
            return body, more, nxt


def _read_spool_reader(spool_type):
    """The strict frame reader of `_read_spool_json`, bound to the spool type for its messages."""

    async def read(recv_frame, unseal=None):
        return await _read_spool_json(recv_frame, unseal, spool_type)

    return read


def _check_stream_ack(ids: list, acks) -> None:
    """Raise `As11Error` unless the StartStream answer confirms each id in `ids` with `valid is True`.

    ∅ An absent list, an empty list and a short list confirm nothing about the ids they leave out (board
    #22699, P2). The device echoes a long name as we request it (`PatientFlow`, `MaskPressure`, hardware-
    confirmed 2026-08-23), so a long name needs its own entry.

    ⚠️ A short `_XXX` tag is weaker, on purpose. No recorded live ack shows how the device spells one, and a
    strict comparison could refuse each stream of a night over an optional channel. So a tag with no entry
    passes only when the ack holds a spare valid entry that can be that tag under another name. An entry
    with no name can be no tag.
    """
    if not isinstance(acks, list):
        raise As11Error("StartStream returned no dataIds list")
    valid: list = []
    rejected: list = []
    for d in acks:
        name = d.get("dataId") if isinstance(d, dict) else d
        (valid if isinstance(d, dict) and d.get("valid") is True else rejected).append(name)
    if rejected:
        raise As11Error(f"StartStream: device rejected dataId(s): {rejected}")
    missing = [i for i in ids if i not in valid]
    spare = [n for n in valid if isinstance(n, str) and n and n not in ids]
    if len(missing) > len(spare) or not all(i.startswith("_") for i in missing):
        raise As11Error(f"StartStream: device did not confirm dataId(s): {missing}")


async def stream(
    write,
    recv_frame,
    seal,
    unseal,
    data_ids,
    *,
    sample_interval_ms=40,
    report_interval_ms=None,
    start_id=16,
    max_batches=None,
    counters=None,
    subscribe=None,
    on_event=None,
    on_subscribed=None,
    subscribe_timeout_s=10.0,
    link_down=None,
):
    """Async generator over a LIVE AS11 waveform stream (StartStream → StreamData). READ-ONLY.

    Sends StartStream, verifies the device marked EVERY requested dataId valid (a partial accept raises
    rather than silently streaming a subset; see `_check_stream_ack`), then yields one decoded batch per
    StreamData notification:

        {"stream_id": int, "start_time": "…Z", "interval_ms": int, "channels": {dataId: [float, …]}}

    `start_time` is the DEVICE clock, verbatim as sent (ISO-8601). This layer never fabricates or
    corrects a timestamp — the box applies its own stratum-1 / host-axis stamp downstream, which is the
    whole point of capturing the device-vs-box offset. `channels` merges the device's list-of-one-key
    dicts (`[{"PatientFlow":[…]},{"MaskPressure":[…]}]`) into one map.

    Stops after `max_batches` batches, or — when that is None — runs until the caller stops iterating.
    There is no StopStream RPC: ending iteration and dropping the BLE link is what stops the device.

    `link_down` is the transport's own drop probe: a zero-argument callable, truthy once the link has
    gone away without us asking. INJECTED like every other transport dependency here, because this
    module does no BLE — the instant lives in the connect layer's disconnect callback and nowhere else.
    With it, every frame this loop reads is folded into `counters.post_drop_tail`, which is how the
    buffered tail audit §7.3 measured (~230 ms, one fragment after the disconnect) becomes a number
    instead of a field with no writer. Absent ⇒ the counter stays None, i.e. nothing looked.

    ⚠️ It is a PREDICATE, not the instant itself, and deliberately: the tail's WIDTH in ms has no
    consumer, and a field nothing reads is the half-wired shape the P3 brief exists to remove. The
    probe's own source may hold the instant; this layer asks only whether the link is already gone."""
    # EVENT SUBSCRIPTION FIRST (cpap_events). Requested before StartStream so that awaiting its ack can
    # never consume a waveform batch — there are none yet. Non-fatal by design: a night must not be lost
    # because an optional witness declined, so a timeout or an error is RECORDED on the recorder and the
    # stream proceeds without events. `subscribe` is the id list; `on_event` receives each notification's
    # params; `on_subscribed` receives the outcome string. All None ⇒ this block is byte-for-byte the old
    # behaviour.
    if subscribe:
        sub_id = start_id + 1
        try:
            await _send_enc(write, seal, L.subscribe_event(subscribe, rpc_id=sub_id))
            await asyncio.wait_for(_await_result(recv_frame, sub_id, unseal), timeout=subscribe_timeout_s)
            status = "ok"
        except Exception as exc:  # noqa: BLE001 — recorded, never fatal to the stream
            status = f"failed:{type(exc).__name__}"
        if on_subscribed is not None:
            on_subscribed(status)
    ids = list(data_ids)
    await _send_enc(write, seal, L.start_stream(ids, sample_interval_ms, report_interval_ms, rpc_id=start_id))
    ack = await _await_result(recv_frame, start_id, unseal)
    stream_id = ack.get("streamId")
    if stream_id is None:
        raise As11Error("StartStream returned no streamId")
    _check_stream_ack(ids, ack.get("dataIds"))
    count = 0
    while max_batches is None or count < max_batches:
        msg, _wire, _json = await _read_frame(recv_frame, unseal)
        # THE POST-DROP TAIL, at the same frame boundary and before any classification: a frame that
        # arrived after the transport lost the link counts whatever kind it turns out to be. Every
        # frame is folded, not only the ones after a drop — see `note_link_down_frame` for why the
        # zero matters.
        if counters is not None and link_down is not None:
            counters.note_link_down_frame(link_down())
        # P3 gap accounting at the frame boundary — count where the frame is SEEN, before the filter eats
        # it (INV7). ONE CLASSIFIER: `classify_frame` is the tested spec of this decision, and until
        # CPAP-ACQ-P3 W1 it was a DEAD TWIN — the decision was ALSO made inline here, so the copy under
        # test and the copy that ran could not be made to disagree by any test. They did disagree:
        #
        #   • a non-dict frame, a missing/non-dict `params`, or a non-list `data` RAISED here (AttributeError
        #     / KeyError / TypeError) and killed the stream generator. classify_frame returns MALFORMED.
        #   • a StreamData carrying `data: []` yielded a batch of ZERO samples. classify_frame calls it
        #     MALFORMED, which is the behaviour change this wiring makes, deliberately: a zero-sample batch
        #     is presence-shaped absence (§∅) — it reaches the bus and the EDF sink looking like data and
        #     carries none, where a counted MALFORMED is visible. No test exercised that path either way,
        #     and whether AS11 emits such frames is NOT established here; if it turns out to emit them
        #     routinely they will show up as `malformed`, which is the loud failure rather than the quiet one.
        kind = classify_frame(msg, stream_id)
        if kind is not _FrameKind.OK:
            if counters is not None:
                counters.note_frame(kind, wire_bytes=_wire, json_bytes=_json)
            if kind is _FrameKind.EVENT and on_event is not None:
                # The device's own witness. Handed to the recorder, which validates and persists it;
                # a recorder failure is its own to count, never this loop's to propagate.
                try:
                    on_event(msg.get("params"))
                except Exception:  # noqa: BLE001
                    pass
            continue  # a HeartBeat (NOTIFICATION), a foreign stream, an event, or a frame with nothing in it
        p = msg["params"]
        channels: dict[str, list] = {}
        for entry in p["data"]:
            channels.update(entry)
        if counters is not None:
            counters.note_frame(
                _FrameKind.OK,
                n_samples=sum(len(v) for v in channels.values() if isinstance(v, list)),
                wire_bytes=_wire,
                json_bytes=_json,
            )
        yield {
            "stream_id": stream_id,
            "start_time": p.get("startTime"),
            "interval_ms": p.get("intervalMs"),
            "channels": channels,
        }
        count += 1


async def pull_spool(write, recv_frame, seal, unseal, spool_type, from_dt, *, max_rounds=64):
    """Pull a spool to completion across rounds; concatenate every round's reassembled bytes.

    `from_dt` is REQUIRED (the device rejects an empty spool address — see as11_link.start_spool);
    to pull everything retained, pass a far-past ISO-8601 date. `max_rounds` bounds a pathological
    device that never reports NO_MORE_DATA.
    """
    out = bytearray()
    rounds = 0
    while rounds < max_rounds:
        rounds += 1
        body, more, nxt = await pull_spool_round(write, recv_frame, seal, unseal, spool_type, from_dt)
        out += body
        if not more:
            return bytes(out)
        from_dt = nxt
    raise As11Error(f"spool {spool_type}: exceeded {max_rounds} rounds without completion")
