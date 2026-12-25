# tepna-capture — polar_psftp.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# Polar PS-FTP (RFC60 + RFC76) client — list and DOWNLOAD the onboard offline recordings a Polar
# device (Verity Sense / H10) stores in its own flash when you press the button to record without a
# phone. This is the Polar sibling of pull_session.py (which does the same for the Wellue O2Ring over
# the OxyII protocol): the device's own backstop record, pulled straight off flash over BLE.
#
# WIRE FORMAT, not vendor code. This module is an original interoperability implementation of Polar's
# PS-FTP transport, written against the protocol Polar publishes with its BLE SDK (`NOASSERTION` /
# `Polar_SDK_License.txt` — proprietary, and NOT a dependency of this repo: nothing here links to,
# vendors, or redistributes it). What is reproduced below are protocol facts — characteristic UUIDs,
# framing rules, protobuf field numbers — which is what interoperability requires. See `THIRD-PARTY.md`
# § Device protocols. The format:
#   * All request+response traffic rides ONE characteristic — the PFTP MTU char FB005C51 (write the
#     framed request, reassemble the response from its notifications). FB005C52/53 are unused here.
#   * A request is wrapped twice: an RFC60 2-byte little-endian length prefix over the protobuf, then
#     RFC76 air-packets (1-byte header: bit0=next, bits1-2=status MORE/LAST, bits4-7=seq 0..15).
#   * GET on a directory path -> response payload is a serialized PbPFtpDirectory; GET on a file path
#     -> the raw file bytes. Only GET (read-only) is used — this module never writes/deletes on-device.
#
#   IMPORTANT: a Polar device holds ONE BLE link. STOP the live capture daemon (or use the monitor's
#   pull button, which pauses capture) before pulling, or the connect will fail. The link must be
#   BONDED first (bonding.ensure_bonded) — Polar gates PS-FTP behind an encrypted link.
#
#   CLI:  python polar_psftp.py --address AA:BB:CC:DD:E0:15 list
#         python polar_psftp.py --address AA:BB:CC:DD:E0:15 pull --session /U/0/20260716/E/170114/ \
#                               --out /srv/tepna/captures/incoming/verity-offline
from __future__ import annotations
import argparse, asyncio, json, logging, os, time
from bleak import BleakClient, BleakScanner

import acq_evidence_polar
import oxy_inventory  # §12: the ONE content-hash helper this tree has — never a second one

log = logging.getLogger(__name__)


async def _bt_disconnect(address: str):
    """Best-effort: drop any BlueZ-held link before we connect. A bonded+trusted Polar device is
    auto-reconnected by BlueZ, which then fights bleak for the device's single BLE slot and surfaces
    as 'failed to discover services, device disconnected'. Clearing it first lets bleak own the link."""
    try:
        p = await asyncio.create_subprocess_exec(
            "bluetoothctl", "disconnect", address, stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL
        )
        await asyncio.wait_for(p.wait(), timeout=6.0)
        await asyncio.sleep(2.0)  # let the controller settle before re-connecting
    except Exception:
        pass  # BEST-EFFORT BY CONSTRUCTION. This clears a link that may not exist, before a
        # reconnect that reports its own failure — so there is no outcome here worth
        # raising: if the disconnect mattered and did not happen, the connect says so.


# Three attempts must fit inside the caller's 300 s offline-op watchdog (capture._OFFLINE_OP_TIMEOUT_S)
# with room for the backoffs, or the retry cannot run and the watchdog reports "abandoned" instead of the
# real fault. 3 x 75 + 2 x 2 = 229 s.
_LIST_ATTEMPT_TIMEOUT_S = 75.0

# The backoff `pull_recording` waits between its attempts, named so a test can set it to zero. It is the
# `_with_retry` default made explicit, NOT a new value (2.0 s). Left implicit, a mutant that makes the
# transfer fail cost `attempts-1` real sleeps per test, and 55 of that function's 238 mutants read
# TIMEOUT (unmeasured) instead of killed — which made the diff-scoped mutation gate refuse any change
# inside the function.
_PULL_RETRY_BACKOFF_S = 2.0

MTU_CHAR = "fb005c51-02e7-f387-1cad-8acd2d8df0c8"  # RFC77_PFTP_MTU_CHARACTERISTIC
GET = 0  # PbPFtpOperation.Command.GET
USER_ROOT = "/U/0/"


# ── minimal protobuf (proto2, hand-rolled — no runtime dep) ──
def _uvarint(n: int) -> bytes:
    out = bytearray()
    while True:
        b = n & 0x7F
        n >>= 7
        out.append(b | (0x80 if n else 0))
        if not n:
            return bytes(out)


def _encode_operation(command: int, path: str) -> bytes:
    p = path.encode("utf-8")
    return bytes([0x08, command]) + b"\x12" + _uvarint(len(p)) + p  # field1 command, field2 path


class TruncatedProtobuf(ValueError):
    """A length-delimited field declared more bytes than the buffer actually holds.

    ⚠️ THIS IS THE FAILURE A PYTHON SLICE HIDES. `buf[i:i + ln]` with `ln` past the end returns the
    SHORT remainder — no exception, no signal — so a cut-off reply decodes into a plausible, WRONG
    message. Measured on the real Verity `0C301E3F` over the USB HID pipe, 2026-08-09: `/U/0/` came
    back one 64-byte report, flagged END by the device, ending mid-record on
    `0a0d 0a09 "20"` — an entry declaring a 9-byte name and delivering 2. The old reader turned that
    into the file `"20"` and returned FOUR entries plus that fabrication. The BLE mirror taken from
    the same device lists SIX: `20260802/` was corrupted into `"20"` and `20260803/` — 22 PPG/ACC/GYRO
    recordings — vanished entirely, while the caller reported success.

    The same reader serves the BLE walk (`list_dir` -> `walk` -> `polar_mirror`), so a link that cuts
    a listing short silently mirrors a subset and writes a MANIFEST that says it is complete. That is
    the repo's standing bug class (CLAUDE.md §👥.4b) inside the one tool whose job is to prove what is
    on the device."""

    def __init__(self, need: int, have: int):
        super().__init__(f"protobuf field declares {need} bytes, buffer holds {have}")
        self.need, self.have = need, have


def _read_varint(buf, i):
    shift = val = 0
    while True:
        try:
            b = buf[i]
        except IndexError:  # a varint running off the end IS truncation
            raise TruncatedProtobuf(i + 1, len(buf)) from None
        i += 1
        val |= (b & 0x7F) << shift
        if not (b & 0x80):
            return val, i
        shift += 7


def _iter_fields(buf, strict: bool = False):
    """Yield `(field_number, value)`. With `strict`, raise TruncatedProtobuf instead of yielding a
    silently-shortened value — see that class for why the default is not simply changed: several
    callers parse small fixed replies where a partial read has always meant "field absent", and
    turning those into exceptions is a behaviour change this repo would have to re-verify on hardware.
    New readers should pass `strict=True`; `_parse_directory_ex` does."""
    i, n = 0, len(buf)
    while i < n:
        tag, i = _read_varint(buf, i)
        fn, wt = tag >> 3, tag & 7
        if wt == 0:
            v, i = _read_varint(buf, i)
            yield fn, v
        elif wt in (1, 2, 5):
            ln = 8 if wt == 1 else 4 if wt == 5 else None
            if ln is None:
                ln, i = _read_varint(buf, i)
            if strict and i + ln > n:
                raise TruncatedProtobuf(ln, n - i)
            yield fn, buf[i : i + ln]
            i += ln
        else:
            raise ValueError(f"bad protobuf wire type {wt}")


def _parse_pb_fields(buf) -> dict:
    """{field_number: value} for a flat protobuf message — last occurrence wins. Used for the small
    PbDate / PbTime / GET_LOCAL_TIME replies; _parse_directory handles the repeated-entry case."""
    return {fn: val for fn, val in _iter_fields(buf)}


def _parse_directory_ex(buf) -> tuple[list[tuple[str, int]], bool]:
    """`(entries, truncated)` — the COMPLETE entries, and whether the payload was cut short.

    A partial trailing record is DROPPED rather than decoded: a name field promising 9 bytes and
    delivering 2 does not name a file that exists, and a caller that walks it GETs a path the device
    has never heard of. Reporting the cut is the whole point — `truncated` is the answer, the short
    list is not."""
    entries: list[tuple[str, int]] = []
    truncated = False
    try:
        for fn, val in _iter_fields(buf, strict=True):
            if fn == 1 and isinstance(val, (bytes, bytearray)):
                name, size = None, 0
                for efn, ev in _iter_fields(val, strict=True):
                    if efn == 1 and isinstance(ev, (bytes, bytearray)):
                        name = ev.decode("utf-8", "replace")
                    elif efn == 2 and isinstance(ev, int):
                        size = ev
                if name is not None:
                    entries.append((name, size))
    except TruncatedProtobuf:
        truncated = True
    return entries, truncated


def _parse_directory(buf) -> list[tuple[str, int]]:
    """PbPFtpDirectory { repeated PbPFtpEntry entries=1 } ; PbPFtpEntry { name=1, size=2 }.

    Back-compat shape (a bare list). It can no longer FABRICATE an entry from a partial record, but a
    list alone still cannot say the listing was cut — read `_parse_directory_ex` if that matters, and
    it does for anything that walks or mirrors."""
    return _parse_directory_ex(buf)[0]


# ── RFC76 framing ──
class _Seq:
    __slots__ = ("seq",)

    # Split across two lines DELIBERATELY, and not for style. As `def __init__(self): self.seq = 0`
    # this was the module's ONLY partial branch (`172->173`) and the last thing holding capture-host
    # below the 100 % floor. It was never an untested branch: `_Seq` is instantiated at two call sites
    # and by `test_psftp_protocol`, and `inc()` is exercised — coverage.py simply cannot express an arc
    # for a same-line compound `def`, so line 172 carried both the definition and the body and one of
    # its two successors was unreachable by construction. Verified by experiment: instantiating `_Seq`
    # and calling `inc()` 17 times leaves the partial in place, and splitting the line clears it with
    # no test change. Writing a test for it would have been writing a test for nothing.
    def __init__(self):
        self.seq = 0

    def inc(self):
        self.seq = self.seq + 1 if self.seq < 0x0F else 0


# ── PS-FTP QUERY (as opposed to a file REQUEST) ─────────────────────────────────────────────────────
# RFC60's 2-byte header carries the LENGTH for a request, but the QUERY ID for a query, with the top bit
# of byte 1 set to mark it (BlePsFtpUtility.makeCompleteMessageStream). Everything after that — the RFC76
# air-packet chunking — is identical, so both share _chunk_rfc76 below.
#
# SAFETY: the PbPFtpQuery enum also contains PREPARE_FIRMWARE_UPDATE (12), REQUEST_START_RECORDING (14)
# and friends. A wrong id here would do something far worse than set a clock, and this module is
# otherwise strictly read-only — so query sending is restricted to the three TIME ids by allowlist.
SET_SYSTEM_TIME, SET_LOCAL_TIME, GET_LOCAL_TIME = 1, 3, 4
_ALLOWED_QUERIES = frozenset({SET_SYSTEM_TIME, SET_LOCAL_TIME, GET_LOCAL_TIME})

# ── onboard-recording queries (POLAR-ONBOARD-BACKUP §6 Q1 / FOLLOWUPS §4) ───────────────────────────
# A SECOND, deliberately separate allowlist — NOT a widening of `_ALLOWED_QUERIES`. `query()` and every
# time path keep the strict three-id set, so no accidental id can start a recording; the recording ids
# are reachable ONLY through the named `recording_*` methods below, which exist for exactly one
# purpose: the H10 RR-acceptance probe and the onboard-backup leg it gates. PREPARE_FIRMWARE_UPDATE
# (12) and the sync/exercise ids stay unreachable from every path in this module, deliberately.
# Wire facts verified against polarofficial/polar-ble-sdk `pftp_request.proto` / `pftp_response.proto`
# / `types.proto` (2026-09-01): REQUEST_START_RECORDING=14 · STOP=15 · STATUS=16;
# PbPFtpRequestStartRecordingParams{sample_type=1 (enum), recording_interval=2 (PbDuration),
# sample_data_identifier=3 (string)}; PbDuration{hours=1,minutes=2,seconds=3,millis=4};
# PbSampleType: SAMPLE_TYPE_HEART_RATE=1, SAMPLE_TYPE_RR_INTERVAL=16;
# PbRequestRecordingStatusResult{recording_on=1 (bool), sample_data_identifier=2 (string)}.
REQUEST_START_RECORDING, REQUEST_STOP_RECORDING, REQUEST_RECORDING_STATUS = 14, 15, 16
SAMPLE_TYPE_HEART_RATE, SAMPLE_TYPE_RR_INTERVAL = 1, 16
_RECORDING_QUERIES = frozenset({REQUEST_START_RECORDING, REQUEST_STOP_RECORDING, REQUEST_RECORDING_STATUS})


def _encode_query_header(query_id: int, params: bytes = b"", recording: bool = False) -> bytes:
    allowed = _ALLOWED_QUERIES | (_RECORDING_QUERIES if recording else frozenset())
    if query_id not in allowed:
        raise ValueError(
            f"refusing PS-FTP query id {query_id}: not a time query (allowlist "
            f"{sorted(allowed)}) — this module must not trigger firmware "
            f"update / sync operations, and recording ids are reachable only "
            f"through the deliberate recording_* path"
        )
    return bytes([query_id & 0xFF, ((query_id >> 8) & 0x7F) | 0x80]) + params  # top bit 1 = QUERY


# ── minimal proto2 encoders (same hand-rolled approach as _encode_operation) ────────────────────────
def _pb_uint(field: int, value: int) -> bytes:
    return bytes([(field << 3) | 0]) + _uvarint(value)


def _pb_int32(field: int, value: int) -> bytes:
    # proto2 `int32` is a PLAIN varint (not zigzag); negatives are sign-extended to 64 bits.
    return bytes([(field << 3) | 0]) + _uvarint(value & 0xFFFFFFFFFFFFFFFF if value < 0 else value)


def _pb_msg(field: int, payload: bytes) -> bytes:
    return bytes([(field << 3) | 2]) + _uvarint(len(payload)) + payload


def _pb_date(y: int, mo: int, d: int) -> bytes:  # PbDate{year=1, month=2, day=3}
    return _pb_uint(1, y) + _pb_uint(2, mo) + _pb_uint(3, d)


def _pb_time(h: int, mi: int, s: int, ms: int = 0) -> bytes:  # PbTime{hour,minute,seconds,millis}
    return _pb_uint(1, h) + _pb_uint(2, mi) + _pb_uint(3, s) + _pb_uint(4, ms)


def encode_set_local_time(dt, tz_offset_min: int) -> bytes:
    """PbPFtpSetLocalTimeParams{date=1, time=2, tz_offset=3 (minutes)} — `dt` is LOCAL civil time."""
    return (
        _pb_msg(1, _pb_date(dt.year, dt.month, dt.day))
        + _pb_msg(2, _pb_time(dt.hour, dt.minute, dt.second, dt.microsecond // 1000))
        + _pb_int32(3, tz_offset_min)
    )


def encode_set_system_time(dt_local) -> bytes:
    """PbPFtpSetSystemTimeParams{date=1, time=2, trusted=3}; trusted=True (host is NTP-disciplined).
    NOTE: callers pass LOCAL CIVIL time here on purpose — see set_local_time for why (Clock Contract)."""
    return (
        _pb_msg(1, _pb_date(dt_local.year, dt_local.month, dt_local.day))
        + _pb_msg(2, _pb_time(dt_local.hour, dt_local.minute, dt_local.second, dt_local.microsecond // 1000))
        + _pb_uint(3, 1)
    )


def _pb_str(field: int, value: str) -> bytes:
    return _pb_msg(field, value.encode("utf-8"))


def encode_start_recording(sample_type: int, interval_s: int, identifier: str | None = None) -> bytes:
    """PbPFtpRequestStartRecordingParams{sample_type=1, recording_interval=2 (PbDuration),
    sample_data_identifier=3}. `interval_s` rides PbDuration.seconds (=3); 1 s is the H10's documented
    sampletime and the probe's only need — hours/minutes/millis stay unsent (proto2 optional, default 0)."""
    p = _pb_uint(1, sample_type) + _pb_msg(2, _pb_uint(3, interval_s))
    if identifier:
        p += _pb_str(3, identifier)
    return p


def parse_recording_status(raw: bytes) -> tuple[bool | None, str | None]:
    """PbRequestRecordingStatusResult{recording_on=1 (bool), sample_data_identifier=2 (string)} →
    (recording_on, identifier). (None, None) when the reply does not parse — the honest absence,
    never a fabricated False: "not recording" and "could not read the status" are different claims."""
    try:
        f = _parse_pb_fields(raw)
    except Exception:
        return None, None
    on = f.get(1)
    if not isinstance(on, int):
        return None, None
    ident = f.get(2)
    return bool(on), ident.decode("utf-8", "replace") if isinstance(ident, bytes) else None


def _chunk_rfc76(stream: bytes, frame_mtu: int) -> list[bytes]:
    packets, seq, nxt, i, n = [], _Seq(), 0, 0, len(stream)
    while True:
        remaining = n - i
        if remaining > (frame_mtu - 1):
            status, take = 0x06, frame_mtu - 1  # MORE
        else:
            status, take = 0x02, remaining  # LAST
        packets.append(bytes([nxt | status | (seq.seq << 4)]) + stream[i : i + take])
        seq.inc()
        i += take
        nxt = 1
        if status == 0x02:
            return packets


def _build_request_packets(protobuf: bytes, frame_mtu: int) -> list[bytes]:
    hs = len(protobuf)
    return _chunk_rfc76(bytes([hs & 0xFF, (hs >> 8) & 0x7F]) + protobuf, frame_mtu)  # top bit 0 = REQUEST


def _build_query_packets(query_id: int, params: bytes, frame_mtu: int, recording: bool = False) -> list[bytes]:
    return _chunk_rfc76(_encode_query_header(query_id, params, recording=recording), frame_mtu)


#: Codes that say the device does not do this operation: INVALID_COMMAND, OPERATION_NOT_PERMITTED,
#: NOT_IMPLEMENTED (polar-ble-sdk `pftp_error.proto`). Every other code is about this one try: a busy device,
#: an empty battery, a value it does not accept, an error it does not name.
REFUSAL_CODES = frozenset({101, 106, 201})


class PsFtpError(RuntimeError):
    """The device ANSWERED, with an error code. A lost packet or a dead link stays a plain RuntimeError."""

    def __init__(self, code: int):
        super().__init__(f"PS-FTP error {code}")
        self.code = code


class PolarPsFtp:
    """Bonded PS-FTP session over bleak. `async with PolarPsFtp(address) as fs: await fs.list_dir(...)`."""

    def __init__(self, address: str, adapter: str | None = None):
        self.address = address
        # bluez={"adapter": ...}, not the deprecated bare `adapter=` kwarg — see capture.adapter_kw() for
        # why a silently-dropped pin is the dangerous failure mode here.
        self._kw = {"bluez": {"adapter": adapter}} if adapter else {}
        self._client: BleakClient | None = None
        self._q: asyncio.Queue = asyncio.Queue()
        # True while a reply is not finished. See `get`.
        self._reply_open = False
        self._frame_mtu = 20
        # Directories whose listing came back CUT SHORT. A walk cannot simply raise — the mirror is
        # resumable and a partial pass beats none — but it must not report a subset as the whole, so
        # the cut is accumulated here and lands in the manifest. Empty is the honest "nothing was lost".
        self.truncated_dirs: list[str] = []

    async def __aenter__(self):
        await _bt_disconnect(self.address)
        # A bonded+trusted Polar device that isn't advertising a fresh packet right now (idle on the
        # nightstand, or oscillating in BlueZ's auto-reconnect) is missed by find_device_by_address, which
        # needs to catch a live advertisement. But BlueZ already KNOWS the bonded device by path, so a
        # direct BleakClient(address).connect() resolves it without a fresh advert — the same way the
        # capture daemon connects. Prefer the scan (returns a rich device object), fall back to the address.
        dev = await BleakScanner.find_device_by_address(self.address, timeout=15.0, **self._kw)
        if not dev:
            dev = self.address
        self._client = BleakClient(dev, timeout=25.0, **self._kw)
        try:
            await self._client.connect()
            try:
                if hasattr(self._client, "_acquire_mtu"):
                    await self._client._acquire_mtu()
            except Exception:
                pass  # OPTIONAL negotiation on a private bleak API. Failing it costs speed,
                # never correctness: the line below falls back to the advertised
                # mtu_size, or to the BLE minimum of 23 if even that is absent.
            self._frame_mtu = max(20, (getattr(self._client, "mtu_size", 23) or 23) - 3)
            await self._client.start_notify(MTU_CHAR, lambda _s, d: self._q.put_nowait(bytes(d)))
        except Exception:
            # never leak a half-open link — a lingering connection blocks the device's single BLE slot
            try:
                await self._client.disconnect()
            except Exception:
                pass  # already failing, and `raise` below carries the REAL error —
                # a cleanup failure must not replace the cause with itself
            raise
        return self

    # TEARDOWN MUST BE BOUNDED. This runs while the caller's asyncio.wait_for is CANCELLING the op — and
    # `wait_for` does not return until the cancelled task finishes unwinding. Both awaits below go to the
    # same wedged BlueZ that caused the timeout, so leaving them unbounded means the caller's timeout can
    # never fire: capture stays paused and the connect lock stays held, for the rest of the night. The
    # `except Exception` around each is NOT enough — a hang raises nothing.
    _TEARDOWN_TIMEOUT_S = 10.0

    async def __aexit__(self, *exc):
        if self._client:
            for make_op in (lambda: self._client.stop_notify(MTU_CHAR), lambda: self._client.disconnect()):
                try:
                    await asyncio.wait_for(make_op(), self._TEARDOWN_TIMEOUT_S)
                except Exception:
                    # BOUNDED, so this must not raise (see the note above) — but it is not free: a
                    # disconnect that never completed leaves the device's single BLE slot occupied,
                    # and the NEXT pull is the one that pays. Debug rather than warning because the
                    # bounded timeout firing during a cancel is ordinary, not a fault.
                    log.debug(
                        "psftp teardown step did not complete within %.0fs", self._TEARDOWN_TIMEOUT_S, exc_info=True
                    )

    async def _read_response(self, timeout: float) -> bytes:
        seq, out, expect_next = _Seq(), bytearray(), 0
        self._reply_open = True  # stays True on a timeout, a lost packet or a loss of sync
        while True:
            pkt = await asyncio.wait_for(self._q.get(), timeout=timeout)
            b0 = pkt[0]
            status = (b0 >> 1) & 0x03
            sq = (b0 >> 4) & 0x0F
            if sq != seq.seq:
                raise RuntimeError(f"air packet lost (expected seq {seq.seq}, got {sq})")
            seq.inc()
            if expect_next != (b0 & 0x01):
                raise RuntimeError("PS-FTP stream out of sync")
            expect_next = 1
            if status == 0x00:  # ERROR_OR_RESPONSE
                self._reply_open = False  # the device answered, with an error or without one
                err = (pkt[1] | (pkt[2] << 8)) if len(pkt) >= 3 else 0
                if err == 0:
                    return bytes(out)
                raise PsFtpError(err)
            out += pkt[1:]
            if status == 0x01:  # LAST
                self._reply_open = False
                return bytes(out)
            # MORE -> continue

    @property
    def reply_open(self) -> bool:
        """True when a reply on this link did not finish, so this link refuses each new request."""
        return self._reply_open

    def _refuse_open_reply(self, what: str) -> None:
        """Refuse a new request when an earlier reply on this link never finished.

        A reply carries no path and no request number, and each reply starts at sequence 0. After a
        timeout the late reply is therefore a valid answer to the NEXT request: the listing of one
        session would be stored under the path of another, or read as a recording status. A new link has
        an empty queue."""
        if self._reply_open:
            raise RuntimeError(f"an earlier PS-FTP reply never finished on this link — {what} needs a new link")

    async def get(self, path: str, timeout: float = 60.0) -> bytes:
        """Read one path. See `_refuse_open_reply` for the one refusal."""
        assert self._client is not None  # only reachable inside the `async with`, which connects first
        self._refuse_open_reply(path)
        for pkt in _build_request_packets(_encode_operation(GET, path), self._frame_mtu):
            await self._client.write_gatt_char(MTU_CHAR, pkt, response=False)
        return await self._read_response(timeout)

    async def list_dir(self, path: str) -> list[tuple[str, int]]:
        return _parse_directory(await self.get(path))

    async def list_dir_ex(self, path: str) -> tuple[list[tuple[str, int]], bool]:
        """`(entries, truncated)`. Use this anywhere the ANSWER matters — a walk, a mirror, a "does
        this recording exist" check. `list_dir` cannot express "and there was more", so a listing cut
        short by a dropped link reads as a short directory (see TruncatedProtobuf)."""
        return _parse_directory_ex(await self.get(path))

    async def query(self, query_id: int, params: bytes = b"", timeout: float = 20.0) -> bytes:
        """Send a PS-FTP QUERY. Restricted to the time ids (see _ALLOWED_QUERIES) — this is the ONLY
        write this module performs; everything else is strictly read-only."""
        assert self._client is not None  # only reachable inside the `async with`, which connects first
        self._refuse_open_reply(f"query {query_id}")
        for pkt in _build_query_packets(query_id, params, self._frame_mtu):
            await self._client.write_gatt_char(MTU_CHAR, pkt, response=False)
        return await self._read_response(timeout)

    async def set_local_time(self, when=None, tz_offset_min: int | None = None, with_system_time: bool = True) -> None:
        """Set the device clock. Polar stamps EVERY sample with device time (ns since 2000-01-01), and an
        unset device runs from a firmware default — an H10 resets to 2019-01-01 whenever it leaves the
        strap. Setting it from the NTP-disciplined host makes `sensor timestamp [ns]` a real wall clock
        and puts sibling devices on a COMMON origin, which is what cross-device timing (PAT) needs.
        LOCAL civil time per the Clock Contract; SET_SYSTEM_TIME additionally takes UTC."""
        import datetime as _dt

        # NAIVE UTC. `.replace(tzinfo=None)` is required, not cosmetic: encode_set_local_time reads the
        # component fields and the caller compares against naive values, so an aware datetime from the
        # utcnow() replacement would silently change what gets written to the device clock.
        when = when or _dt.datetime.now(_dt.timezone.utc).replace(tzinfo=None)  # UTC — see the note below
        # WE SET DEVICE CLOCKS IN UTC, deliberately, and it is not the same decision as the Clock
        # Contract's floating local-civil wall clock (which still governs the file's `Phone timestamp`
        # column and every Dex node — that convention is frozen).
        # Reason: the Verity's PMD SAMPLE clock is immovably UTC. Setting local time, setting system
        # time with local civil, and tz_offset=0 were each tried on hardware 2026-07-18 and none moved
        # it — GET_LOCAL_TIME reported the local time we set while samples kept arriving +4 h. Since one
        # device cannot be moved off UTC, the only way to put SIBLING devices on a COMMON timebase — the
        # precondition PAT needs — is to set the settable ones (H10) to UTC as well. Device stamps are
        # used for relative/inter-sample timing, so this changes nothing downstream except that
        # cross-device alignment becomes exact instead of needing a per-device offset table.
        if tz_offset_min is None:
            # tz_offset = 0 ON PURPOSE. The device derives its SYSTEM (UTC) clock from local+tz_offset,
            # and PMD stamps every sample with the SYSTEM clock — so sending the true offset (-240) made
            # the Verity stamp 4 h ahead of the H10 (which has no system clock and stamps local),
            # measured 2026-07-18. Declaring tz_offset=0 makes device time == local civil == what stamps
            # the samples, which is exactly the Clock Contract's floating wall-clock: local civil time
            # encoded as if it were UTC (CLAUDE.md §1). One timebase across every sensor.
            tz_offset_min = 0  # device time IS UTC, so the declared offset is zero
        # Device families differ (PolarBleApiImpl.setLocalTime switches on fileSystemType):
        #   h10FileSystem   -> SET_LOCAL_TIME only; SET_SYSTEM_TIME answers NOT_IMPLEMENTED (error 201)
        #   polarFileSystemV2 (Verity Sense / OH1) -> both
        await self.query(SET_LOCAL_TIME, encode_set_local_time(when, tz_offset_min))
        if with_system_time:
            await self.query(SET_SYSTEM_TIME, encode_set_system_time(when))

    async def get_local_time(self):
        """Read the device clock back → datetime (local civil, as the device holds it), or None."""
        import datetime as _dt

        raw = await self.query(GET_LOCAL_TIME)
        # §∅ A CUT REPLY IS NO TIME. Read without `strict`, a reply that lost its seconds gave 13:45:00 for
        # 13:45:30, and one that lost its whole time gave midnight. The caller compares that value with the
        # host clock, so an invented minute reads as a device that drifted. In the message definition of
        # Polar the date, the hour, the minute and the seconds are `required`, thus a missing one refuses as
        # well. Only the milliseconds are optional, with 0 as the declared default.
        try:
            f = dict(_iter_fields(raw, strict=True))
            dd, tt = dict(_iter_fields(f[1], strict=True)), dict(_iter_fields(f[2], strict=True))
            return _dt.datetime(dd[1], dd[2], dd[3], tt[1], tt[2], tt[3], tt.get(4, 0) * 1000)
        except (KeyError, TypeError, ValueError):  # TruncatedProtobuf is a ValueError
            return None

    # ── onboard recording (H10 leg — POLAR-ONBOARD-BACKUP §6 Q1 / FOLLOWUPS §4) ─────────────────────
    # The ONLY path to the recording query ids. Deliberately named methods rather than a widened
    # `query()`, so the time paths keep their strict allowlist and a wrong id still refuses.
    async def _recording_query(self, query_id: int, params: bytes = b"", timeout: float = 20.0) -> bytes:
        if query_id not in _RECORDING_QUERIES:
            raise ValueError(f"not a recording query id: {query_id}")
        client = self._client
        if client is None:
            raise RuntimeError("not connected — recording queries need an open PS-FTP session")
        self._refuse_open_reply(f"recording query {query_id}")
        for pkt in _build_query_packets(query_id, params, self._frame_mtu, recording=True):
            await client.write_gatt_char(MTU_CHAR, pkt, response=False)
        return await self._read_response(timeout)

    async def recording_status(self) -> tuple[bool | None, str | None]:
        """REQUEST_RECORDING_STATUS (16) → (recording_on, sample_data_identifier). Read-only."""
        return parse_recording_status(await self._recording_query(REQUEST_RECORDING_STATUS))

    async def start_recording(self, sample_type: int, interval_s: int = 1, identifier: str | None = None) -> None:
        """REQUEST_START_RECORDING (14). WRITES DEVICE STATE: the H10 holds ONE onboard slot, and a
        recording left running fills it and blocks the next (FOLLOWUPS §4's fabricated-absence class) —
        a caller that starts must own stopping. The device answers a PS-FTP error frame if it refuses
        the sample type (`_read_response` raises), which is exactly the §6 Q1 measurement."""
        await self._recording_query(
            REQUEST_START_RECORDING, encode_start_recording(sample_type, interval_s, identifier)
        )

    async def stop_recording(self) -> None:
        """REQUEST_STOP_RECORDING (15). Idempotence is the DEVICE's business: stopping when nothing
        records may error — callers treat that as a state report, not a failure."""
        await self._recording_query(REQUEST_STOP_RECORDING)

    async def walk(self, path: str = USER_ROOT, maxdepth: int = 6, _depth: int = 0, descend=None):
        """Yield (full_path, size, is_dir) for everything under `path`.

        `descend(full_path) -> bool` (optional, added last to keep the existing signature) decides
        whether to RECURSE into a directory; it never suppresses the directory's own row. Every level
        costs a PS-FTP round trip over a 23-byte-MTU link, so on a device with a large unrelated
        subtree the difference between pruning and not is minutes, not milliseconds."""
        try:
            entries, truncated = await self.list_dir_ex(path)
        except Exception:
            yield (path, -1, False)
            return
        if truncated:
            # NOT an error row: what did arrive is real and worth walking. What must not happen is the
            # caller reading the short list as the directory's contents — on the USB pipe that lost 2 of
            # 6 entries in `/U/0/`, one of them a session dir holding 22 recordings (TruncatedProtobuf).
            self.truncated_dirs.append(path)
            log.warning(
                "PS-FTP listing of %s was TRUNCATED — %d complete entries, more were cut off", path, len(entries)
            )
        for name, size in entries:
            full = path + name
            is_dir = name.endswith("/")
            yield (full, size, is_dir)
            if is_dir and _depth < maxdepth and (descend is None or descend(full)):
                async for row in self.walk(full, maxdepth, _depth + 1, descend):
                    yield row

    @property
    def mtu(self):
        return getattr(self._client, "mtu_size", None)


async def _with_retry(coro_factory, attempts: int = 3, backoff: float = 2.0, per_attempt_timeout: float | None = None):
    """Retry a PS-FTP op on transient BLE faults (BlueZ 'device disconnected' mid-discovery is common).

    `per_attempt_timeout` (optional, added last) bounds ONE attempt. Without it the retry is dead code
    in the case it exists for: a wedged link does not raise, it hangs, so attempt 1 consumes the
    caller's entire budget and attempts 2 and 3 never run. Measured 2026-08-02 — a Verity listing held
    the offline lock for the full 300 s watchdog and was killed mid-first-attempt.

    ⚠️ `attempts` IS REFUSED BELOW 1, and the bound is `< 1`, not `<= 1`: ONE attempt is a legitimate
    caller ("try it, do not retry"), and only ZERO is nonsense. This function used to end in
    `raise last` with `last = None` above the loop, so `attempts <= 0` ran no iteration and raised
    `TypeError: exceptions must derive from BaseException` from inside the retry helper — burying
    whatever the caller was doing under a wrong error in a wrong place. Nothing calls it that way
    today; the guard is what lets the final attempt re-raise IN PLACE instead, which is both what a
    reader expects and what made mypy's `Exception must be derived from BaseException` go away."""
    if attempts < 1:
        raise ValueError(f"attempts must be >= 1, got {attempts}")
    # THE LOOP CANNOT COMPLETE, and the proof is two lines above and three below: `attempts >= 1` is
    # enforced, and the final iteration either returns or re-raises. There is no normal exit to cover
    # — the same property that let the old `raise last` tail go, and the house rule for the pragma
    # (pyproject.toml) is exactly that it name such a proof rather than "hard to test".
    for i in range(attempts):  # pragma: no branch
        try:
            if per_attempt_timeout is None:
                return await coro_factory()
            return await asyncio.wait_for(coro_factory(), timeout=per_attempt_timeout)
        except Exception as e:
            if isinstance(e, asyncio.TimeoutError):
                log.warning("PS-FTP attempt %d/%d exceeded %.0fs — retrying", i + 1, attempts, per_attempt_timeout)
            if i >= attempts - 1:
                raise  # the LAST attempt's error IS the caller's error
            await asyncio.sleep(backoff)
    # Holding the error in a `last` variable and raising it after the loop is what hid all of this —
    # from a reader, and from mypy, which reported `raise last` as `Exception must be derived from
    # BaseException` because `last` starts as None and nothing ruled out an empty loop.


def leaves_the_folder(rel: str) -> bool:
    """True when `rel`, a name the DEVICE chose, points outside the folder it is joined to.

    An absolute name counts: `os.path.join` drops the folder in front of one. Such a name is refused, never
    cleaned, because a cleaned name can fall on a file that is already there."""
    return rel.startswith("/") or ".." in rel.split("/")


def _session_meta(path: str) -> dict:
    """Derive {kind,date,time,start_local} from a recording path /U/0/YYYYMMDD/{E|R}/HHMMSS/."""
    parts = [p for p in path.split("/") if p]  # ['U','0','YYYYMMDD','E','HHMMSS']
    date = time = None
    for p in parts:
        if len(p) == 8 and p.isdigit():
            date = p
        elif len(p) == 6 and p.isdigit():
            time = p
    kind = "exercise" if "/E/" in path else ("offline" if "/R/" in path else "other")
    start_local = None
    if date and time:
        start_local = f"{date[:4]}-{date[4:6]}-{date[6:]}T{time[:2]}:{time[2:4]}:{time[4:]}"
    return {"kind": kind, "date": date, "time": time, "start_local": start_local}


def _session_descend(full: str) -> bool:
    """Should `walk` recurse into this directory when hunting for sessions?

    A session is exactly `/U/0/<8-digit date>/<E|R>/<6-digit time>/`, and the filter at the bottom of
    `list_recordings` has always known that — it just applied it AFTER walking everything. On the real
    Verity `/U/0/` also holds `S/` (plus `DBDC.DAT`, `USERID.BPB`), so the old walk descended a large
    subtree that cannot contain a session and threw the result away. Every directory costs a PS-FTP
    round trip on a link stuck at MTU 23, which is why that waste is measured in minutes.

    Shape-based rather than a name blocklist: an unknown future sibling of `S/` is pruned by default
    instead of silently re-introducing the cost."""
    segs = [s for s in full.split("/") if s]
    root = [s for s in USER_ROOT.split("/") if s]
    rel = segs[len(root) :]
    if not rel:
        return True  # USER_ROOT itself
    if len(rel) == 1:
        return len(rel[0]) == 8 and rel[0].isdigit()  # a date folder
    if len(rel) == 2:
        return rel[1] in ("E", "R")  # exercise / offline recording
    if len(rel) == 3:
        return len(rel[2]) == 6 and rel[2].isdigit()  # a time folder = the session
    return True  # inside a session: take everything


async def recording_control(
    address: str, action: str, sample_type: int = SAMPLE_TYPE_RR_INTERVAL, adapter: str | None = None
) -> dict:
    """One recording op, and — after any WRITE — a status READBACK.

    `action` ∈ status | start | stop. The readback is the point, not a nicety: a write that timed out
    may still have taken effect on the device, so the wrapper's answer is what the device now REPORTS,
    never what we asked for (the same claim-vs-readback discipline the O2Ring RTC path keeps). For the
    §6 Q1 probe the acceptance answer IS the readback: start(RR) followed by `recording_on: true` with
    an RR identifier is a yes; a PS-FTP error frame from the start is the no, and it propagates as the
    raised error so the refusal code is visible rather than flattened into False.

    NO retry, deliberately — `_with_retry` is for reads. Blindly re-sending a START that may have
    landed converts "unknown outcome" into "two claims and no knowledge".

    A WRITE WITH NO ANSWER IS STILL READ BACK. The timeout used to go up before the status query, so a
    START that the device accepted was reported as an error, and the one recording slot of the H10 stayed
    in use with nobody told. The status read then uses a NEW link, because on the old one the late answer
    to the write would be taken for the status. `write_answered` says which case this was. When the new
    link fails as well, that error goes up: the state of the device is then not known."""

    async def _once():
        async with PolarPsFtp(address, adapter) as fs:
            if action == "status":
                on, ident = await fs.recording_status()
                return {"recording_on": on, "sample_data_identifier": ident}
            if action not in ("start", "stop"):
                raise ValueError(f"unknown recording action: {action!r} (status|start|stop)")
            try:
                if action == "start":
                    await fs.start_recording(sample_type)
                else:
                    await fs.stop_recording()
            except asyncio.TimeoutError:
                answered = False
            else:
                answered = True
                on, ident = await fs.recording_status()
        if not answered:
            log.warning("PS-FTP %s: no answer to the recording %s — reading the status on a new link", address, action)
            async with PolarPsFtp(address, adapter) as fs:
                on, ident = await fs.recording_status()
        return {"recording_on": on, "sample_data_identifier": ident, "readback": True, "write_answered": answered}

    return await _once()


async def list_recordings_ex(address: str, adapter: str | None = None) -> tuple[list[dict], dict]:
    """Enumerate real recordings on the device: exercise sessions (/U/0/DATE/E/TIME/) and offline
    recordings (/U/0/DATE/R/TIME/). Returns (sessions, enumeration): one dict per session with its
    files + total bytes, and a block saying whether that list is the WHOLE list.

    §∅ THE ENUMERATION SAYS WHETHER IT IS COMPLETE. Two absences reached this function and died in
    it. A directory whose listing came back CUT SHORT landed in `fs.truncated_dirs`, which nothing
    here read; a path whose own listing RAISED arrives as a -1 size and was dropped by the
    `size >= 0` filter below, taking every file under it with it. Either one shortens what this
    function reports, and the bare `list[dict]` had no field in which a reader could tell a
    short list from a device that holds fewer recordings. Measured on the injected tree (board
    #4237, finding 10): a truncated root listing returned 1 session of 2 with no marker, and a root
    listing that raised returned an empty list no different from an empty device.

    `pull_recording` one function down already answers this for the files INSIDE a session — the §∅
    block at its verdict reads "a positive verdict is published only over answered reads". This is
    the same rule one level up, where the walk decides which sessions exist at all."""

    async def _once(paths=(USER_ROOT,)):
        async with PolarPsFtp(address, adapter) as fs:
            rows = []
            t0 = time.monotonic()
            for path in paths:
                async for r in fs.walk(path, descend=_session_descend):
                    rows.append(r)
                    # Progress, because the alternative is what actually happened on 2026-08-02: the op
                    # ran for the full 300 s watchdog and was killed having logged NOTHING, so "device
                    # busy", "tree too large" and "link wedged" were indistinguishable after the fact. A
                    # hang must name where it hung.
                    if len(rows) % 25 == 0:
                        log.info(
                            "PS-FTP %s: walked %d entries in %.0fs (last: %s)",
                            address,
                            len(rows),
                            time.monotonic() - t0,
                            r[0],
                        )
            log.info("PS-FTP %s: walk complete — %d entries in %.1fs", address, len(rows), time.monotonic() - t0)
            # The cut is read INSIDE the context manager, because `fs` does not outlive it. A retry
            # replaces both halves together, so the counts always describe the attempt that answered.
            return rows, list(fs.truncated_dirs)

    rows, truncated_dirs = await _with_retry(_once, per_attempt_timeout=_LIST_ATTEMPT_TIMEOUT_S)
    # ONE SECOND LOOK AT THE PATHS THAT DID NOT LIST. `walk` turns a listing fault into a -1 row, so
    # `_with_retry` saw no exception and a link that dropped in the walk got one attempt only. The
    # second look walks those paths alone, on a new link. When it fails too, the first answer stands.
    failed = [full for full, size, _is_dir in rows if size < 0]
    if failed:
        log.info("PS-FTP %s: %d path(s) did not list — one second look on a new link", address, len(failed))
        try:
            more, cut = await _with_retry(
                lambda: _once(failed), attempts=1, per_attempt_timeout=_LIST_ATTEMPT_TIMEOUT_S
            )
        except Exception as e:
            log.warning("PS-FTP %s: the second look failed: %r", address, e)
        else:
            rows = [row for row in rows if row[1] >= 0] + more
            truncated_dirs += cut
    # a session dir = a time-folder (6 digits) directly under an E/ or R/ segment
    sessions: dict[str, dict] = {}
    unreadable_dirs: list[str] = []
    for full, size, is_dir in rows:
        segs = [s for s in full.split("/") if s]
        # find a 6-digit time segment whose parent is E or R
        for idx in range(len(segs)):
            if len(segs[idx]) == 6 and segs[idx].isdigit() and idx >= 1 and segs[idx - 1] in ("E", "R"):
                sess = "/" + "/".join(segs[: idx + 1]) + "/"
                sessions.setdefault(sess, {"path": sess, **_session_meta(sess), "files": [], "total_bytes": 0})
                if not is_dir and size >= 0:
                    sessions[sess]["files"].append({"name": full[len(sess) :], "path": full, "size": size})
                    sessions[sess]["total_bytes"] += size
                elif not is_dir:
                    # A -1 size is a path whose own listing RAISED: `walk` yields it that way so a
                    # caller can tell an unreadable subtree from an empty one. The `size >= 0` filter
                    # dropped it, and with it every file under it, so the session reads smaller than
                    # it is — and when the row IS the session directory, the session reads EMPTY.
                    # `pull_recording` names the same rows `unreadable_dirs`; so does this.
                    unreadable_dirs.append(full)
                break
        else:
            # A -1 row OUTSIDE any session path is the same absence one level up: `/U/0/`, a date
            # folder or an E/R folder whose listing RAISED. It matches no session, so skipping it let a
            # root that never answered return [] marked complete — an empty device by another name.
            # `size < 0` alone: only `walk`'s raise row carries -1 (always is_dir False), and a listed
            # entry's size is an unsigned varint, so an `is_dir` guard here could never decide anything.
            if size < 0:
                unreadable_dirs.append(full)
    out = sorted(sessions.values(), key=lambda s: (s.get("date") or "", s.get("time") or ""))
    enumeration = {
        "truncated_dirs": truncated_dirs,
        "unreadable_dirs": unreadable_dirs,
        # ONE number a caller can branch on, beside the two lists that say WHICH absence it was.
        "unlisted": len(truncated_dirs) + len(unreadable_dirs),
        "complete": not truncated_dirs and not unreadable_dirs,
    }
    if not enumeration["complete"]:
        # LOUD and unconditional, so a caller that never reads the second half of the tuple still
        # leaves a trace. A silent short list is what let a four-entry listing stand as the device's
        # filesystem for a week (VERITY-OFFLINE-VS-STREAMING, the probe's truncation verdict).
        log.warning(
            "PS-FTP %s: the recording list is INCOMPLETE — %d director(ies) came back cut short, "
            "%d would not list at all. %d session(s) is a floor, not the device's total.",
            address,
            len(truncated_dirs),
            len(unreadable_dirs),
            len(out),
        )
    return out, enumeration


async def pull_recording(
    address: str, session: str, out_dir: str, adapter: str | None = None, on_progress=None, device_id: str | None = None
) -> dict:
    """Download every file under `session` (a /U/0/DATE/{E|R}/TIME/ dir) into out_dir, mirroring the
    on-device tree. Returns a manifest {session, files:[...], total_bytes, out_dir}.

    `device_id` is the device's LOGICAL identity (`VERITY-01`), the token every other acquisition
    envelope joins on, and it is optional because it is a FACT THE CALLER HOLDS and this function
    cannot derive: all it has is the BLE address, which lives in a different namespace. Both production
    callers read it off the configured device. When nobody passes one the envelope reports the identity
    as absent rather than substituting the address (§5). The address is not lost: it travels beside the
    envelope in the same sidecar, under the `device` key it has always used."""
    if not session.endswith("/"):
        session += "/"
    os.makedirs(out_dir, exist_ok=True)
    manifest = {"session": session, "out_dir": out_dir, "files": [], "total_bytes": 0}
    looks = 0
    # What earlier attempts of THIS call put on disk, by name, with the digest of the bytes that arrived. A
    # retry finds such a file at its full size and skips it, so without this record the manifest called a
    # file that this call transferred an old one, with no digest.
    landed: dict[str, str] = {}

    async def _once():
        nonlocal looks
        looks += 1
        m = {"files": [], "new_files": [], "short": [], "refused": [], "total_bytes": 0}
        async with PolarPsFtp(address, adapter) as fs:
            # A LISTING THAT DID NOT ANSWER IS NOT AN EMPTY DIRECTORY. `walk` yields (path, -1, False)
            # for a directory whose listing RAISED, and records a TRUNCATED one in `fs.truncated_dirs`
            # — and the `s >= 0` filter here used to drop the first silently while nothing ever read
            # the second, so the pull ran over a subset of unknown size and said `ok`.
            walked = [(f, s) async for f, s, is_dir in fs.walk(session) if not is_dir]
            files = [(f, s) for f, s in walked if s >= 0]
            m["unreadable_dirs"] = [f for f, s in walked if s < 0]
            # `walk` hides a listing fault from `_with_retry`, so the first one is raised here, before
            # a file is read. A path that fails again is named in the manifest and the rest is pulled.
            if m["unreadable_dirs"] and looks == 1:
                raise RuntimeError(f"{len(m['unreadable_dirs'])} path(s) did not list")
            # ∅ N3-2 (2026-11-15) — THE SUM IS REPORTED AS MEASURED, zero included. The `or 1` here
            # published a one-byte total for a session of nothing but empty files, and the consumers
            # then divided 0 by 1 and drew 0 % — the very "stuck at half" class the mutant-45 test was
            # written against, one step along. It guarded a division that now lives in the consumers,
            # each of which answers 100 % for a total of zero and null for no total at all.
            total = sum(sz for _, sz in files)  # PS-FTP has no per-chunk hook, so report
            done = 0  # per-FILE completion — coarse but honest
            for full, size in files:
                rel = full[len(session) :]
                if leaves_the_folder(rel):
                    m["refused"].append(rel)
                    log.warning("PS-FTP %s: the name %r goes outside the output folder — not pulled", session, rel)
                    continue
                dst = os.path.join(out_dir, rel)
                os.makedirs(os.path.dirname(dst) or out_dir, exist_ok=True)
                # SKIP WHAT WE ALREADY HAVE, COMPLETE. `pull_polar_offline_all` has always DOCUMENTED
                # this ("Idempotent: pull_recording skips a file already on disk at the same size"), and
                # it was never implemented: every on-charger auto-pull re-downloaded the device's whole
                # flash over BLE with live capture paused, and reported every file as new. The `.part`
                # of a short read deliberately does NOT satisfy this, or a truncation is never repaired.
                if os.path.exists(dst) and os.path.getsize(dst) == size:
                    if rel in landed:
                        m["new_files"].append(rel)
                        old = {"sha256": landed[rel]}
                    else:
                        old = {"skipped": True, "sha256": None}
                    m["files"].append(
                        # §∅ `sha256: None` IS THE POINT for a file of an EARLIER call. This branch matched it
                        # by SIZE and read none of its bytes, so it holds no digest of anything. Hashing the copy on disk
                        # instead would answer a DIFFERENT question — what we hold, not what arrived —
                        # and filing that answer under the same key would make the two indistinguishable.
                        {
                            "name": rel,
                            "bytes": size,
                            "declared": size,
                            "ok": True,
                            **old,
                            "dst": dst,
                        }
                    )
                    m["total_bytes"] += size
                    done += size
                    if on_progress:
                        try:
                            on_progress(done, total)
                        except Exception:
                            pass  # a PROGRESS callback must never fail a transfer that is
                            # succeeding — the caller loses a readout, not the recording
                    continue
                data = await fs.get(full, timeout=180.0)
                # A SHORT READ IS NOT A VALID FILE — the standard `cpap_harvest.short_read` states for
                # the identical condition ("accepting one writes a corrupt EDF that parses far enough to
                # look real"), and the posture it uses: land in `.part`, promote to the real name only
                # once the length checks out. This used to write the truncated bytes straight to `dst`
                # and record `ok: False` in a manifest no caller read, so a cut-short backup of a night
                # the live link had already lost looked like a successful pull.
                part = dst + ".part"
                with open(part, "wb") as fh:
                    fh.write(data)
                # HASH WHAT ARRIVED, WHERE THE RING PULL HASHES IT (`pull_session.py` hashes `data`
                # before the commit rename, not the file after it). The device declares a SIZE in its
                # listing and no hash, so this digest deepens nothing about validation — it is the
                # artifact identity a later reader needs to show that the bytes on disk are still the
                # bytes this pull received. A short read gets one too: its bytes are real, and `.part`
                # already says they are incomplete.
                sha = oxy_inventory.sha256_bytes(data)
                short = len(data) != size
                if short:
                    m["short"].append(
                        f"{rel}: declared {size}, got {len(data)} bytes — left as {os.path.basename(part)}"
                    )
                else:
                    os.replace(part, dst)
                    m["new_files"].append(rel)
                    landed[rel] = sha
                m["files"].append(
                    {
                        "name": rel,
                        "bytes": len(data),
                        "declared": size,
                        "ok": not short,
                        "sha256": sha,
                        "dst": dst if not short else part,
                    }
                )
                m["total_bytes"] += len(data)
                done += len(data)
                if on_progress:
                    try:
                        on_progress(done, total)
                    except Exception:
                        pass  # a UI hook must never break the transfer
            # Read INSIDE the `async with`, while `fs` is still the session that did the walking.
            m["truncated_dirs"] = list(fs.truncated_dirs)
        return m

    got = await _with_retry(_once, backoff=_PULL_RETRY_BACKOFF_S)
    manifest["files"] = got["files"]
    manifest["new_files"] = got["new_files"]
    manifest["short"] = got["short"]
    manifest["refused"] = got["refused"]
    manifest["unreadable_dirs"] = got["unreadable_dirs"]
    manifest["truncated_dirs"] = got["truncated_dirs"]
    # ONE verdict a caller can branch on. The per-file `ok` existed before and was read by nobody;
    # `pull_polar_offline_all` and the /api pull handler now both surface this.
    #
    # §∅: A POSITIVE VERDICT IS PUBLISHED ONLY OVER ANSWERED READS. `not short` was computed over the
    # files that were ENUMERATED, so a session whose listing came back truncated (`truncated_dirs`) or
    # raised (`unreadable_dirs`) published `ok` for a file set of unknown size — the pull was complete
    # over what it happened to see. Neither absence reached this line: one was recorded on the client
    # object and read by nobody, the other was dropped by an `s >= 0` filter. The counts travel beside
    # the verdict so a caller can tell "nothing was missing" from "we could not tell".
    manifest["unenumerated"] = len(got["unreadable_dirs"]) + len(got["truncated_dirs"])
    manifest["ok"] = not got["short"] and not got["refused"] and manifest["unenumerated"] == 0
    manifest["total_bytes"] = got["total_bytes"]
    # a small sidecar so the pull is self-describing (mirrors pull_session.py's .meta.json)
    sess_meta = _session_meta(session)
    meta = {
        **sess_meta,
        **{k: manifest[k] for k in ("session", "total_bytes")},
        "device": address,
        # manifest is a heterogeneous dict; mypy infers dict[str, object] and
        # len(object) is an error. The value is always a list here (built above).
        "n_files": len(manifest["files"]),  # type: ignore[arg-type]
    }
    # ACQUISITION EVIDENCE CONTRACT (ACQ-EVIDENCE-CONTRACT-2026-08-24-BRIEF): the four fields above are
    # what this sidecar has always carried, and none of them states what is KNOWN about the acquisition
    # — not whether every file matched the size the device declared, not whether the listing was even
    # answered, not which clock stamped the bytes. The live Polar streams gained that envelope first, so
    # the stored half read as evidence-free beside them (residue
    # `2026-10-21-the-polar-ps-ftp-pull-carries-no-acquisition-evidence`). Assembled from the manifest
    # built above and the path meta already derived — nothing is re-read and nothing is re-hashed (§12).
    #
    # IT NEVER RAISES INTO THE PULL, the posture `capture._emit_polar_live_evidence` keeps for the live
    # half: the envelope is a REPORT ABOUT the transfer, so failing to assemble one must not discard the
    # manifest that tells the caller which bytes landed on disk. The sidecar is still written without it.
    try:
        meta["acquisition_evidence"] = acq_evidence_polar.assemble_pull(
            manifest, device_id=device_id, session_meta=sess_meta
        ).to_dict()
    except Exception:  # noqa: BLE001 — see above: the report must never damage the pull it describes
        log.exception("PS-FTP %s: acquisition-evidence envelope failed — the pulled files are unaffected", session)
    with open(os.path.join(out_dir, "recording.meta.json"), "w") as fh:
        json.dump(meta, fh, indent=2)
    return manifest


def main():
    ap = argparse.ArgumentParser(description="Polar PS-FTP: list / pull onboard offline recordings")
    ap.add_argument("--address", required=True, help="BLE MAC of the Polar device (must be bonded)")
    ap.add_argument("--adapter", default=None, help="BlueZ adapter e.g. hci1 (omit = default)")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("list")
    p = sub.add_parser("pull")
    p.add_argument("--session", help="session dir e.g. /U/0/20260716/E/170114/ (omit = pull all recordings)")
    p.add_argument("--out", required=True, help="output directory")
    a = ap.parse_args()

    async def run() -> bool:
        """True when the device holds nothing this run failed to bring. `list` answers True: it brings nothing."""
        whole = True
        if a.cmd == "list":
            recs, enumeration = await list_recordings_ex(a.address, a.adapter)
            print(json.dumps({"recordings": recs, "enumeration": enumeration}, indent=2))
            if enumeration["complete"]:
                print(f"\n{len(recs)} recording(s).")
            else:
                # The count alone read as the device's total. It is a floor whenever the walk was cut,
                # so the line that carries the number carries the reason too.
                print(
                    f"\n{len(recs)} recording(s) — AT LEAST. "
                    f"{len(enumeration['truncated_dirs'])} director(ies) came back cut short and "
                    f"{len(enumeration['unreadable_dirs'])} would not list at all, "
                    f"so this list is incomplete."
                )
        # No `else`: the subparser is `required=True` with exactly these two names, so argparse has
        # already exited on anything else and the both-false arm cannot be reached.
        elif a.cmd == "pull":  # pragma: no branch
            if a.session:
                sessions = [a.session]
            else:
                # §∅ PULLING "ALL" OVER A CUT LIST BACKS UP A SUBSET. This arm is the one an operator
                # runs by hand to empty a device before wiping it, so the stdout it reads has to say
                # whether the set it just pulled was the whole set.
                recs, enumeration = await list_recordings_ex(a.address, a.adapter)
                sessions = [r["path"] for r in recs]
                whole = enumeration["complete"]
                if not enumeration["complete"]:
                    print(
                        f"WARNING: this pull covers {len(sessions)} session(s) — AT LEAST. "
                        f"{len(enumeration['truncated_dirs'])} director(ies) came back cut short and "
                        f"{len(enumeration['unreadable_dirs'])} would not list at all, so the device "
                        f"may hold recordings this pull never saw. Do not wipe it on this run."
                    )
            for s in sessions:
                out = os.path.join(a.out, s.strip("/").replace("/", "_"))
                print(f"pulling {s} -> {out}")
                m = await pull_recording(a.address, s, out, a.adapter)
                for f in m["files"]:
                    print(f"  {f['bytes']:>8}  {f['name']}  {'OK' if f['ok'] else 'MISMATCH'}")
                print(f"  {len(m['files'])} files, {m['total_bytes']} bytes")
                whole = whole and m["ok"]
                for rel in m["refused"]:
                    print(f"  REFUSED — {rel!r} goes outside the output folder, so it was not pulled")
                # §∅: `pull_recording` computes `unenumerated` and gates `ok` on it, and this arm read
                # neither. The pull-all arm above already warns about a session list it could not
                # enumerate; nothing said the same about the files INSIDE the session a --session run
                # just pulled, so a pull over a cut or unreadable subtree printed exactly like a clean
                # one. The manifest was right the whole time; the operator's report was not.
                if m["unenumerated"]:
                    print(
                        f"  INCOMPLETE — {m['unenumerated']} director(y/ies) of this session would not "
                        "list, or listed short, so this pull may omit files the session holds. The two "
                        "counts above are over what it enumerated. Do not wipe the device on this run."
                    )

        return whole

    # THE EXIT CODE IS THE PART A SCRIPT READS, and it read 0 for a short file and for a cut list.
    if not asyncio.run(run()):
        print("INCOMPLETE — do not wipe the device on this run.")
        raise SystemExit(1)


if __name__ == "__main__":
    main()
