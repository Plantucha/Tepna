# tepna-capture — as11_link.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# ResMed AirSense 11 BLE link layer — FIG framing, SRP-6a pairing, and the encrypted
# session — implemented FROM THE PUBLISHED PROTOCOL SPECIFICATION.
#
# PROVENANCE / LICENSING. Written against the protocol DOCUMENTATION in
# m-kozlowski/airbreak-plus docs/as11 (bluetooth_protocol.md, rpc_protocol.md), which
# descends from osresearch/airbreak. Those are prose/table specifications, not code. This
# module is NOT derived from any GPL implementation — Tepna is Apache-2.0, and a
# GPL-derived module could not be incorporated here. Everything below is either a standard
# primitive (SHA-256, HMAC-SHA256, AES-256-CBC, SRP-6a per RFC 5054) or a wire format
# transcribed from the published spec. See RESMED-AS11-PROTOCOL-REFERENCE-2026-08-21-BRIEF.
#
# READ-ONLY BY CONSTRUCTION. No therapy- or state-changing RPC is built here. Every request
# builder below is a read (RequestSession/CheckSessionIntegrity are session auth; Get,
# GetDateTime, StartSpool, PullSpoolFragments read data). Adding a write must be deliberate.
from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import struct
import zlib

# NO third-party crypto dependency here. The encrypted-payload cipher (AES-256-CBC) is the ONLY
# part of the link needing a non-stdlib primitive, so it is NOT in this gated module — it is
# dependency-INJECTED into the pull orchestration (as11_pull) and implemented in the operator
# probe on the box (where `cryptography` is already present, alongside the bleak I/O). Everything
# here uses only the standard library (hashlib/hmac/struct/zlib), so capture-host gains no dep.

# ── Transport constants (bluetooth_protocol.md) ──────────────────────────────────────
GATT_SERVICE = "0000fd56-0000-1000-8000-00805f9b34fb"
GATT_TX = "a6220002-35f1-4b20-afae-cb089d2044aa"  # write  — host -> device
GATT_RX = "a6220003-35f1-4b20-afae-cb089d2044aa"  # notify — device -> host

FIG_SYNC = 0xCAFEBABE
_SYNC_WORD = re.compile(re.escape(struct.pack("<I", FIG_SYNC)))
VCID_PLAIN_TX = 0x0393  # BLE plaintext JSON  (pairing / session establishment)
VCID_PLAIN_RX = 0x0392
VCID_ENC_TX = 0x0397  # BLE encrypted JSON  (application RPC)
VCID_ENC_RX = 0x0396
FIG_HEADER_LEN = 16

# ── SRP-6a group: RFC 5054 2048-bit, g = 2, SHA-256 (bluetooth_protocol.md §Pairing) ──
SRP_N = int(
    "AC6BDB41324A9A9BF166DE5E1389582FAF72B6651987EE07FC3192943DB56050"
    "A37329CBB4A099ED8193E0757767A13DD52312AB4B03310DCD7F48A9DA04FD50"
    "E8083969EDB767B0CF6095179A163AB3661A05FBD5FAAAE82918A9962F0B93B8"
    "55F97993EC975EEAA80D740ADBF4FF747359D041D5C33EA71D281E446B14773B"
    "CA97B43A23FB801676BD207A436C6481F1D2B9078717461A5B9D32E688F87748"
    "544523B524B0D57D5EA77A2775D2ECFA032CFBDBF52FB3786160279004E57AE6"
    "AF874E7303CE53299CCC041C7BC308D82A5698F3A8D0C38271AE35F8E9DBFBB6"
    "94B5C803D89F7AE435DE236D525F54759B65E372FCD68EF20FA7111F9E4AFF73",
    16,
)
SRP_G = 2
SRP_WIDTH = 256  # byte width of pad() — the modulus size


def _h(*chunks: bytes) -> bytes:
    """SHA-256 over concatenated byte strings (the spec's H())."""
    d = hashlib.sha256()
    for c in chunks:
        d.update(c)
    return d.digest()


def _pad(value: int) -> bytes:
    """Big-endian serialisation to the modulus width (the spec's pad())."""
    return value.to_bytes(SRP_WIDTH, "big")


# ── FIG framing (bluetooth_protocol.md §Framing) ──────────────────────────────────────
#   [sync:4 LE][vcid:2 LE][len:2 LE][payload_crc32:4 LE][header_crc32:4 LE][payload]
def fig_frame(vcid: int, payload: bytes) -> bytes:
    """Wrap payload in one FIG packet."""
    header = struct.pack("<HHI", vcid, len(payload), zlib.crc32(payload) & 0xFFFFFFFF)
    return struct.pack("<I", FIG_SYNC) + header + struct.pack("<I", zlib.crc32(header) & 0xFFFFFFFF) + payload


def fig_unframe(buffer: bytes, *, on_bad_crc=None, told: int = 0, on_wait=None):
    """Pull the first complete, CRC-VERIFIED FIG packet out of buffer.

    Returns (vcid, payload, remainder) or None when no complete packet is present yet.
    Bytes before the sync word are discarded — a notification stream can resume mid-packet.

    🔴 BOTH CRCs ARE CHECKED, AND UNTIL 2026-09-19 NEITHER WAS. `fig_frame` has always written them —
    the payload CRC32 inside the header struct and a CRC32 over that header — and this function
    unpacked the payload CRC into a discard name and never read the header CRC at bytes 12-16 at all.
    The framing carried its own integrity check and threw it away on arrival, while the payload cipher
    is AES-256-CBC with NO MAC: a flipped payload bit surfaced only if it happened to break the pad or
    the JSON. Nothing else was watching.

    A BAD CRC MUST NOT RETURN None. A caller that keeps its buffer until a frame comes out would have
    the corrupt frame at the head of it forever: every later notification re-parses the same bad bytes
    and stops again, and the link goes permanently deaf. So a failed CRC RESYNCS inside this call, and
    None keeps its one meaning - "no complete frame yet".

    The two failures resync the same way: advance past this sync word only (+4) and rescan.
      * header CRC bad  -> `length` is not trustworthy. A corrupt header costs one resync, never the
        connection.
      * payload CRC bad -> `length` is what the machine SENT, and not what arrived. When the link lost
        bytes, the next frame starts inside that length, and a skip of the whole frame removed that good
        frame too. A sync word in payload bytes costs nothing: a frame is taken only when both CRCs hold,
        and nothing inside the stated length is reported a second time.

    `on_bad_crc(kind)` is called once per corrupt frame skipped, kind in {"header", "payload"}.
    INJECTED rather than imported so this module stays dependency-free (see the module header); the
    production caller wires it to `blestats`, which is what makes the count reachable by a consumer
    instead of dying in a log line - the defect #2670 fixed one layer up.

    THIS CALL HAS NO MEMORY: with the same bytes it reports the same corrupt frames again. A stream of
    notifications goes through `FigReader`, which reports each one once. For that, `on_wait(spent, told)`
    is called when no frame is complete. The first `spent` octets can never be a part of a later frame.
    These are the octets before a frame that is not complete yet. With no such frame they are all octets but
    the last three, which can be the start of a sync word. So a caller that drops them keeps one frame at
    most, and noise with no sync word in it does not add up (residue
    2026-12-27-the-cpap-link-buffer-has-no-upper-limit).
    `told` is an index, and a failure before it lies in the length of a frame that was reported already;
    the caller gives it back with the octets that it kept.
    """
    spent = 0  # the end of the last sync word that failed
    # Each sync word in turn. No length moves the scan, because a failed frame has none that is trustworthy.
    for found in _SYNC_WORD.finditer(buffer):
        start = found.start()
        if len(buffer) - start < FIG_HEADER_LEN:
            spent = start
            break
        header = buffer[start + 4 : start + 12]
        (hcrc,) = struct.unpack_from("<I", buffer, start + 12)
        if zlib.crc32(header) & 0xFFFFFFFF != hcrc:
            if on_bad_crc is not None and start >= told:
                on_bad_crc("header")
            spent = found.end()
            continue
        vcid, length, pcrc = struct.unpack_from("<HHI", buffer, start + 4)
        end = start + FIG_HEADER_LEN + length
        if len(buffer) < end:
            spent = start
            break  # genuinely incomplete: wait for bytes, do not resync
        payload = buffer[start + FIG_HEADER_LEN : end]
        if zlib.crc32(payload) & 0xFFFFFFFF != pcrc:
            if on_bad_crc is not None and start >= told:
                on_bad_crc("payload")
            told = max(told, end)
            spent = found.end()
            continue
        return vcid, payload, buffer[end:]
    else:
        spent = max(spent, len(buffer) - 3)
    if on_wait is not None:
        on_wait(spent, told)
    return None


class FigReader:
    """The frames of a notification stream, each corrupt one reported ONCE.

    A corrupt frame ahead of an incomplete one was read again at each notification until that frame was
    complete, and `fig_crc` counted it each time: one bad frame before a good one in five parts gave 5 or
    more. The reader drops the octets that it is done with, and it keeps the end of the quiet range."""

    def __init__(self, on_bad_crc=None):
        self._on_bad_crc = on_bad_crc
        self._buffer = b""
        self._told = 0

    def feed(self, data) -> list[tuple[int, bytes]]:
        """Take the octets of one notification. Returns each (vcid, payload) that is now complete."""
        self._buffer += bytes(data)
        frames = []
        while r := fig_unframe(self._buffer, on_bad_crc=self._on_bad_crc, told=self._told, on_wait=self._keep):
            vcid, payload, self._buffer = r
            self._told = 0
            frames.append((vcid, payload))
        return frames

    def _keep(self, spent: int, told: int) -> None:
        self._buffer = self._buffer[spent:]
        self._told = told - spent  # below 0 when the quiet range ended: then it holds nothing back


# ── Encrypted payload format (bluetooth_protocol.md §Encrypted payload format) ────────
# The cipher itself lives in the operator probe (dependency-injected, see module header):
#   [iv:16][ AES-256-CBC( [payload_len:2 LE][json][zero-pad to 16-byte boundary] ) ]
#   Length-prefixed zero-pad — NOT PKCS#7. A `seal(payload)->wire` / `unseal(wire)->payload`
#   pair (with the session key bound) is passed into as11_pull's encrypted RPC helpers.


# ── Key material (bluetooth_protocol.md §Session keys) ────────────────────────────────
def session_key(pair_key: bytes, nonce: bytes) -> bytes:
    """SHA256(K || nonce_raw) — the per-connection AES-256 key."""
    if len(pair_key) != 32:
        raise ValueError("master pair key must be 32 bytes")
    return _h(pair_key, nonce)


def session_proof(pair_key: bytes, challenge: bytes) -> bytes:
    """HMAC-SHA256(K, challenge) — the CheckSessionIntegrity response."""
    if len(pair_key) != 32:
        raise ValueError("master pair key must be 32 bytes")
    return hmac.new(pair_key, challenge, hashlib.sha256).digest()


# ── SRP-6a pairing (bluetooth_protocol.md §Pairing table, verbatim) ───────────────────
class SrpClient:
    """Client half of the AS11 pairing exchange. One instance per pairing attempt."""

    def __init__(self, private_value: int | None = None):
        self._a = private_value if private_value is not None else int.from_bytes(os.urandom(32), "big")
        self.A = pow(SRP_G, self._a, SRP_N)

    def public_hex(self) -> str:
        """clientPk for StartKeyExchange — 256-byte big-endian A, hex."""
        return _pad(self.A).hex()

    def prove(self, server_pk_hex: str, salt_hex: str, passkey: str):
        """Return (M1_hex, expected_M2_hex, K) from serverPk/salt + the LCD passkey."""
        B = int(server_pk_hex, 16)
        # RFC 5054 §2.6: the client aborts when B % N is zero, and again when u is zero. Either one
        # makes the shared secret a value an attacker knows without the passkey.
        if B % SRP_N == 0:
            raise ValueError("SRP server key is zero modulo N — the exchange is refused")
        salt = bytes.fromhex(salt_hex)
        k = int.from_bytes(_h(_pad(SRP_N), _pad(SRP_G)), "big")
        x = int.from_bytes(_h(salt, _h(passkey.encode())), "big")
        u = int.from_bytes(_h(_pad(self.A), _pad(B)), "big")
        if u == 0:
            raise ValueError("SRP scrambling parameter u is zero — the exchange is refused")
        S = pow((B - k * pow(SRP_G, x, SRP_N)) % SRP_N, self._a + u * x, SRP_N)
        K = _h(_pad(S))
        hn, hg = _h(_pad(SRP_N)), _h(_pad(SRP_G))
        m1 = _h(bytes(p ^ q for p, q in zip(hn, hg)), salt, _pad(self.A), _pad(B), K)
        m2 = _h(_pad(self.A), m1, K)
        return m1.hex(), m2.hex(), K


# ── RPC envelopes (rpc_protocol.md §Message format) ───────────────────────────────────
def rpc(method: str, params=None, *, rpc_id: int, version: str) -> bytes:
    """Build one JSON-RPC request. params is OMITTED when None (distinct from {} / null)."""
    msg = {"jsonrpc": version, "method": method, "id": rpc_id}
    if params is not None:
        msg["params"] = params
    return json.dumps(msg, separators=(",", ":")).encode()


def request_session(client_id: str, rpc_id: int = 10) -> bytes:
    return rpc("RequestSession", {"clientId": client_id}, rpc_id=rpc_id, version="2.0")


def check_session_integrity(response_hex: str, rpc_id: int = 11) -> bytes:
    return rpc("CheckSessionIntegrity", {"response": response_hex}, rpc_id=rpc_id, version="2.0")


def start_key_exchange(client_pk_hex: str, rpc_id: int = 1) -> bytes:
    return rpc("StartKeyExchange", {"clientPk": client_pk_hex}, rpc_id=rpc_id, version="2.0")


def confirm_key_exchange(m1_hex: str, rpc_id: int = 2) -> bytes:
    return rpc("ConfirmKeyExchange", {"clientConfirmation": m1_hex}, rpc_id=rpc_id, version="2.0")


def get_date_time(rpc_id: int = 13) -> bytes:
    """GetDateTime (cmd 0x04, `all` access). params omitted. Result: {"dateTime":"…Z"} (ISO 8601)."""
    return rpc("GetDateTime", None, rpc_id=rpc_id, version="1.0")


def get_version(rpc_id: int = 18) -> bytes:
    """GetVersion (cmd 0x06, `all` access). params omitted. Result: one identification profile per module.
    ⚠️ The profiles carry the serial number, so a caller keeps named software ids only (`as11_version`)."""
    return rpc("GetVersion", rpc_id=rpc_id, version="2.0")


def get_items(names, rpc_id: int = 12) -> bytes:
    """Get (cmd 0x43) — params MUST be a non-empty array of non-empty strings."""
    names = list(names)
    if not names or not all(isinstance(n, str) and n for n in names):
        raise ValueError("Get takes a non-empty array of non-empty names")
    return rpc("Get", names, rpc_id=rpc_id, version="1.0")


# The shipped `maxSpoolSize`. The device REFUSES a StartSpool that omits the field, so some number
# must go on the wire, and this is the only place that holds one (WU8). The brief raises it from a
# real waveform pull's measurement — bytes per night per selector — and never from an estimate, so a
# box that wants a bigger round today sets `max_spool_size` in its own config instead of editing this.
DEFAULT_MAX_SPOOL_SIZE = 4096


def start_spool(spool_type: str, from_dt: str, max_spool_size: int | None = None, rpc_id: int = 14) -> bytes:
    """StartSpool (cmd 0x5e). One spool type; a REQUIRED ISO-8601 `fromDateTime`.

    `fromDateTime` is mandatory — HARDWARE-CONFIRMED against a real AirSense 11: an empty address
    (`spoolAddress.<type>: {}`) is rejected with `Invalid Params (-32602)`, as is a request that
    omits `maxSpoolSize`. There is no known "from the beginning" sentinel; to pull all retained data,
    pass a far-past date. A falsy `from_dt` therefore raises here rather than building a request the
    device will refuse."""
    if not from_dt:
        raise ValueError("StartSpool requires a fromDateTime (the device rejects an empty address)")
    # `None` means "the shipped number", never "no limit" — an absent config value is not a zero and
    # not an unbounded round (§ABSENCE). A caller that states a size states a positive one.
    size = DEFAULT_MAX_SPOOL_SIZE if max_spool_size is None else max_spool_size
    if size <= 0:
        raise ValueError("maxSpoolSize must be a positive byte count")
    addr = {"fromDateTime": from_dt}
    return rpc("StartSpool", {"spoolAddress": {spool_type: addr}, "maxSpoolSize": size}, rpc_id=rpc_id, version="1.0")


def pull_spool_fragments(
    spool_id: int, max_fragment_size: int = 3000, max_notifications: int = 0, rpc_id: int = 15
) -> bytes:
    """PullSpoolFragments (cmd 0x5f). Advances the open spool reader."""
    return rpc(
        "PullSpoolFragments",
        {"spoolId": spool_id, "maxFragmentSize": max_fragment_size, "maxNotifications": max_notifications},
        rpc_id=rpc_id,
        version="1.0",
    )


# StreamData batches carry at most 5 samples per report window on this firmware — reportIntervalMs is
# bounded at 5× the sample interval. HARDWARE-CONFIRMED against a real AirSense 11 (2026-08-23): a
# StartStream of PatientFlow+MaskPressure at 40 ms / 200 ms answered with per-dataId `valid` flags and a
# `streamId`, then delivered `StreamData` notifications of exactly 5 samples each. See as11_pull.stream.
_STREAM_REPORT_FACTOR = 5
# The sample interval the device accepts, in ms. The monitor refuses a value outside it by this range.
STREAM_INTERVAL_MS = (10, 65000)


def subscribe_event(data_ids, rpc_id: int = 17) -> bytes:
    """SubscribeEvent — ask the device to PUSH EventNotifications for these data ids. READ-ONLY: it
    changes what the device tells us, not what it does. 1–30 non-empty strings, like StartStream; the
    device answers a result echoing the id. Sent over the encrypted channel, BEFORE StartStream, so
    awaiting its ack never consumes a waveform batch (cpap_events)."""
    ids = list(data_ids)
    if not ids or not all(isinstance(d, str) and d for d in ids):
        raise ValueError("SubscribeEvent takes 1–30 non-empty dataId strings")
    if len(ids) > 30:
        raise ValueError("SubscribeEvent takes at most 30 dataIds")
    return rpc("SubscribeEvent", {"dataIds": ids}, rpc_id=rpc_id, version="1.0")


def start_stream(
    data_ids, sample_interval_ms: int = 40, report_interval_ms: int | None = None, rpc_id: int = 16
) -> bytes:
    """StartStream (cmd 0x13) — open a LIVE waveform read over the encrypted channel. READ-ONLY.

    `data_ids`: 1–30 non-empty stream names (BRP `PatientFlow`/`MaskPressure` @ 40 ms; SA2
    `SpO2`/`HeartRate` @ 1000 ms). `sample_interval_ms`: 10–65000. `report_interval_ms` (the batch
    cadence) must be ≤ 5× the sample interval; it defaults to exactly 5× — one `StreamData` per five
    samples, the shape the device was observed to deliver. The device answers with a per-dataId
    `{valid}` list and a `streamId` (consumed by `as11_pull.stream`); there is NO StopStream RPC —
    dropping the BLE link stops the stream."""
    ids = list(data_ids)
    if not ids or not all(isinstance(d, str) and d for d in ids):
        raise ValueError("StartStream takes 1–30 non-empty dataId strings")
    if len(ids) > 30:
        raise ValueError("StartStream takes at most 30 dataIds")
    lo, hi = STREAM_INTERVAL_MS
    if not lo <= sample_interval_ms <= hi:
        raise ValueError(f"sampleIntervalMs must be {lo}–{hi}")
    report = report_interval_ms if report_interval_ms is not None else sample_interval_ms * _STREAM_REPORT_FACTOR
    if not 1 <= report <= sample_interval_ms * _STREAM_REPORT_FACTOR:
        raise ValueError("reportIntervalMs must be between 1 and 5× sampleIntervalMs")
    return rpc(
        "StartStream",
        {"dataIds": ids, "sampleIntervalMs": sample_interval_ms, "reportIntervalMs": report},
        rpc_id=rpc_id,
        version="1.0",
    )
