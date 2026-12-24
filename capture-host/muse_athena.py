# tepna-capture — muse_athena.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# Muse S Athena: tokeniser and field unpackers for the notifications of data characteristic
# 273e0013-4c4d-454d-96be-f03bac821358. PURE (no bleak, no I/O).
#
# WIRE FORMAT, not vendor code, and CLEAN ROOM: every layout fact below was measured from this
# project's own captures of the owner's headband and is recorded, with the capture as evidence, in
# `briefs/MUSE-ATHENA-PROTOCOL-2026-11-14-BRIEF.md`. No third-party decoder source was read or copied.
#
# What is MEASURED (brief §2): the packet frame, the five record tags and their sizes, the per-tag
# record index, the 24-bit device tick field, and the bit packing of the optics and motion records.
# Measured on the worn probe of 2026-11-14 (brief §6): the GATT table, the control channel and its
# start sequence, the battery in record 0x88, the EEG record as 2 samples x 8 channels, and the sizes
# of three more tags (0x11, 0x34, 0x35). 0x11 and 0x35 have layouts INFERRED from their sizes only, so
# this module tokenises them and returns their bytes raw. It never guesses a layout. The 0x34 layout
# was measured on the worn test of 2026-11-15: see `optics4`.
#
# ABSENCE (CLAUDE.md §∅): a packet that does not tokenise is refused with a named reason and yields
# no sample; a jump in a counter is reported as a count of lost packets or records. Nothing is filled.

from __future__ import annotations
import json as _json
from dataclasses import dataclass, replace

SERVICE = "0000fe8d-0000-1000-8000-00805f9b34fb"  # brief §6.2
CONTROL_CHAR = "273e0001-4c4d-454d-96be-f03bac821358"  # write-without-response + notify: commands and JSON replies
DATA_CHAR = "273e0013-4c4d-454d-96be-f03bac821358"  # notify; the only characteristic in the evidence capture
CHAR_0014 = "273e0014-4c4d-454d-96be-f03bac821358"  # write + indicate; meaning not measured (brief §6.2)
CHAR_0015 = "273e0015-4c4d-454d-96be-f03bac821358"  # write-without-response + notify; meaning not measured
# The probe client subscribed to every notify or indicate characteristic, and it streamed. The
# recorder subscribes to the same set, so the one sequence that was measured is the one it runs.
NOTIFY_CHARS = (CONTROL_CHAR, DATA_CHAR, CHAR_0014, CHAR_0015)

HEADER_LEN = 9  # [length u8][packet counter u8][7 bytes, see brief §2.1]
RECORD_HEAD = 5  # [tag u8][record index u8][device tick field, 24 bit little-endian]

TAG_EEG = 0x12
TAG_OPTICS = 0x36
TAG_MOTION = 0x47
TAG_53 = 0x53  # meaning unresolved
TAG_88 = 0x88  # fuel gauge: percent, capacities, voltage, current, temperature (brief §6.4): see `gauge`
TAG_BATTERY = TAG_88
TAG_11 = 0x11  # layout INFERRED from the size only (brief §6.7): kept raw
TAG_34 = 0x34  # 4 optical channels, 3 samples a record at 64 Hz: see `optics4`
TAG_35 = 0x35  # layout INFERRED from the size only: kept raw

# Whole record size per tag, head included. Solved from the capture: with the first five sizes all
# 58 075 packets of the evidence capture tokenise to their last byte (brief §2.2). The last three
# were solved from single-record packets of the preset probe (brief §6.7).
RECORD_SIZE = {
    TAG_EEG: 33,
    TAG_OPTICS: 45,
    TAG_MOTION: 41,
    TAG_53: 29,
    TAG_88: 25,
    TAG_11: 33,
    TAG_34: 35,
    TAG_35: 45,
}

TICK_HZ = 10_000_000  # device ticks per second: 78 125 per EEG record at 128 records/s (brief §2.4)
NS_PER_TICK = 1_000_000_000 // TICK_HZ  # 100 ns per tick
# The device clock folds every 2^28 ns (0.268 s), which is 2 684 354.56 ticks: no integer tick count.
# Measured on one 632 s session, 2779 EEG folds: 1567 imply 2 684 355 ticks, 1212 imply 2 684 354
# (share 0.564, the fraction of 2^28/100). In ns the modulus is an exact integer, so the unwrap runs in ns.
WRAP_NS = 1 << 28

EEG_FIELDS = 16  # 14-bit, LSB-first: 2 samples x 8 channels, sample after sample (brief §6.5)
EEG_WIDTH = 14
EEG_CHANNELS = 8
EEG_SAMPLES = 2
# The four electrodes pinned by the owner's events in the worn capture (brief §6.5). Channels 4-7
# are not identified, so they keep their wire number and no name.
EEG_ELECTRODES = ("left-ear", "left-forehead", "right-forehead", "right-ear")
OPTICS_CHANNELS = 16  # 20-bit, LSB-first, one sample per record
OPTICS_WIDTH = 20
# THE 0x34 RECORD: 3 samples x 4 optical channels, 20-bit LSB-first, sample after sample.
# MEASURED on the worn test of 2026-11-15 (632 s, preset p1045, 13 537 records):
#   · the most common device-tick step from record to record is 46.875 ms (12 892 of 13 536 steps),
#     which is 3/64 s, so a record holds 3 samples at 64 Hz;
#   · read sample-major, each of the 4 channels shows the same pulse period over the last 180 s
#     (autocorrelation peak 0.87-0.93 at 1.03 s, 58 bpm, 2 s detrend); read channel-major, none does;
#   · PPGDex on these channels found 594 beats, HR 58, RMSSD 40.8.
# All 4 channels pulse, so none is an ambient channel. Which LED or photodiode each one is stays
# unmeasured, so they keep a wire number and no name.
OPTICS4_CHANNELS = 4
OPTICS4_SAMPLES = 3
OPTICS4_HZ = 64.0
OPTICS4_LABELS = ("optic 1", "optic 2", "optic 3", "optic 4")
MOTION_CHANNELS = 6  # int16 little-endian, sample-major
MOTION_SAMPLES = 3
MOTION_HZ = 52.0  # brief §2.6: 3 samples a record, 17.58 records/s received
# WIRE ORDER, and nothing else. Brief §2.6 measured the first three values as an accelerometer and
# §4 keeps "units and scales of every field" OPEN, so a channel keeps its wire number and no axis
# name. A name here would travel into the capture file's header columns, and §∅ holds captured bytes
# immutable: an inference written as a column name cannot be taken back out of the night.
MOTION_LABELS = ("motion 1", "motion 2", "motion 3", "motion 4", "motion 5", "motion 6")
MOTION_ACCEL_FIELDS = 3  # brief §2.6: the first three of the six are the accelerometer
# A CHECK CONSTANT, never a scale applied to a sample. Brief §2.6 measured 16 384 counts per g on ONE
# record of ONE capture, and §4 requires a second capture before the recorder relies on §2. So the
# recorder writes raw counts, exactly as the ring's `accraw` stream does for the same reason, and uses
# this number only to ask whether the three fields read as gravity.
MOTION_ACCEL_COUNTS_PER_G = 16384.0
MOTION_GRAVITY_TOL_G = 0.02  # brief §2.6: the norm sat within 2 % of 1 g on the tested record


@dataclass(frozen=True)
class Record:
    tag: int
    index: int  # per-tag counter, +1 modulo 256 from one record of this tag to the next
    tick: int  # the device clock in TICK_HZ units, folded at 2^28 ns (see WRAP_NS)
    data: bytes


@dataclass(frozen=True)
class Packet:
    counter: int  # +1 modulo 256 from one notification to the next
    header: bytes  # bytes 2..8 of the notification, kept verbatim
    records: tuple[Record, ...]


def _records(pkt: bytes, off: int) -> tuple[tuple[Record, ...], str | None]:
    """Records from `off` to the end of `pkt`, or a refusal reason. Recursion, not a hand-advanced
    index: a packet holds at most nine records, and a wrong size cannot loop."""
    if off == len(pkt):
        return (), None
    size = RECORD_SIZE.get(pkt[off])
    if size is None:
        return (), "unknown-tag"
    if off + size > len(pkt):
        return (), "truncated-record"
    rest, why = _records(pkt, off + size)
    if why is not None:
        return (), why
    rec = Record(
        pkt[off],
        pkt[off + 1],
        int.from_bytes(pkt[off + 2 : off + RECORD_HEAD], "little"),
        bytes(pkt[off + RECORD_HEAD : off + size]),
    )
    return (rec,) + rest, None


def tokenise(pkt: bytes) -> tuple[Packet | None, str | None]:
    """One notification → (Packet, None), or (None, reason). A refused packet yields nothing."""
    if len(pkt) < HEADER_LEN:
        return None, "short"
    if pkt[0] != len(pkt):
        return None, "length-byte"
    recs, why = _records(pkt, HEADER_LEN)
    if why is not None:
        return None, why
    if not recs:
        return None, "no-record"
    return Packet(pkt[1], bytes(pkt[2:HEADER_LEN]), recs), None


def lost_between(prev: int | None, cur: int) -> int:
    """Packets (or records of one tag) lost between two consecutive 8-bit counters. The counter is
    modulo 256, so a loss of exactly 256 reads as 0 and a repeated counter reads as 255: the caller
    pairs this with the device tick when the stream has one."""
    if prev is None:
        return 0
    return (cur - prev - 1) % 256


def signed_tick(tick: int) -> int:
    """The 24-bit tick as a signed number. A record that starts just before a fold carries a small
    NEGATIVE time, which the unsigned field shows as a value just under 2^24. Read unsigned, the step
    into that record is 67 ms too long and the step out of it is 67 ms too short."""
    return tick - 0x1000000 if tick >= 0x800000 else tick


def tick_seconds(prev: int, cur: int) -> float:
    """Device time from one tick to a later one, in seconds, across at most one 2^28 ns fold."""
    return ((signed_tick(cur) - signed_tick(prev)) * NS_PER_TICK % WRAP_NS) / 1e9


def unpack_lsb(data: bytes, width: int, signed: bool = False) -> list[int]:
    """Consecutive `width`-bit fields, least-significant bit first; trailing bits are dropped."""
    v = int.from_bytes(data, "little")
    mask = (1 << width) - 1
    out = [(v >> (width * j)) & mask for j in range(len(data) * 8 // width)]
    if signed:
        out = [x - (1 << width) if x >> (width - 1) else x for x in out]
    return out


def eeg_fields(rec: Record) -> list[int] | None:
    """The 16 raw 14-bit fields of an EEG record, in WIRE ORDER. Not channels: see brief §4."""
    if rec.tag != TAG_EEG or len(rec.data) != RECORD_SIZE[TAG_EEG] - RECORD_HEAD:
        return None
    return unpack_lsb(rec.data, EEG_WIDTH)[:EEG_FIELDS]


def optics(rec: Record) -> list[int] | None:
    """The 16 raw 20-bit optical values of one sample, in wire order."""
    if rec.tag != TAG_OPTICS or len(rec.data) != RECORD_SIZE[TAG_OPTICS] - RECORD_HEAD:
        return None
    return unpack_lsb(rec.data, OPTICS_WIDTH)[:OPTICS_CHANNELS]


def optics4(rec: Record) -> list[tuple[int, ...]] | None:
    """The 3 samples of 4 raw 20-bit optical values in one 0x34 record, sample after sample.

    The record tick is read as the LAST sample, as for the other records. Raw counts: the scale is
    not measured."""
    if rec.tag != TAG_34 or len(rec.data) != RECORD_SIZE[TAG_34] - RECORD_HEAD:
        return None
    v = unpack_lsb(rec.data, OPTICS_WIDTH)
    return [tuple(v[s * OPTICS4_CHANNELS : (s + 1) * OPTICS4_CHANNELS]) for s in range(OPTICS4_SAMPLES)]


def motion(rec: Record) -> list[tuple[int, ...]] | None:
    """Three samples of six signed 16-bit values each, in wire order (sample after sample)."""
    if rec.tag != TAG_MOTION or len(rec.data) != RECORD_SIZE[TAG_MOTION] - RECORD_HEAD:
        return None
    v = unpack_lsb(rec.data, 16, signed=True)
    return [tuple(v[s * MOTION_CHANNELS : (s + 1) * MOTION_CHANNELS]) for s in range(MOTION_SAMPLES)]


def accel_norm_g(sample: tuple[int, ...]) -> float | None:
    """The norm of the first `MOTION_ACCEL_FIELDS` values of one motion sample, in g.

    FOR THE GRAVITY CHECK ONLY. No sample is ever written in g: `MOTION_ACCEL_COUNTS_PER_G` comes from
    one record of one capture (brief §2.6) and §4 holds the scales open, so the recorder writes counts.

    `None`, never 0.0, for a sample too short to hold the three fields. A norm of zero is a LEGAL
    reading (free fall), so zero can never stand for "there was nothing to measure"."""
    if len(sample) < MOTION_ACCEL_FIELDS:
        return None
    sq = sum(float(v) * float(v) for v in sample[:MOTION_ACCEL_FIELDS])
    return sq**0.5 / MOTION_ACCEL_COUNTS_PER_G


def accel_reads_as_gravity(sample: tuple[int, ...]) -> bool | None:
    """Is the norm of the first field triple within `MOTION_GRAVITY_TOL_G` of 1 g?

    This answers "do these three fields read as an accelerometer", for one sample, at one instant. It
    is NOT a verdict on a recording: a headband in motion reads a norm far from 1 g, and that is a
    true reading, not a decode fault. `None` when `accel_norm_g` could not look."""
    norm = accel_norm_g(sample)
    if norm is None:
        return None
    return abs(norm - 1.0) <= MOTION_GRAVITY_TOL_G


def eeg_samples(rec: Record) -> list[tuple[int, ...]] | None:
    """The two samples of eight channels in one EEG record, sample after sample (brief §6.5). Channels
    0-3 are `EEG_ELECTRODES`; 4-7 are unidentified. Raw 14-bit counts: the scale is not measured."""
    f = eeg_fields(rec)
    if f is None:
        return None
    return [tuple(f[s * EEG_CHANNELS : (s + 1) * EEG_CHANNELS]) for s in range(EEG_SAMPLES)]


def battery_pct(rec: Record) -> float | None:
    """Battery percent from a 0x88 record: the first two data bytes, little-endian, over 256. Held
    against the device's own `bp` reply in 18 presets, largest difference 0.09 points (brief §6.4)."""
    if rec.tag != TAG_BATTERY or len(rec.data) != RECORD_SIZE[TAG_BATTERY] - RECORD_HEAD:
        return None
    return int.from_bytes(rec.data[:2], "little") / 256


@dataclass(frozen=True)
class Gauge:
    """The resolved fields of one 0x88 record. `remaining`, `full` and `current` are raw gauge counts: their
    absolute scale depends on a sense resistor that is not known."""

    percent: float
    remaining: int
    full: int
    cell_mv: int | None  # None for a zero field: a cell at 0 V powers nothing, so that is no reading
    current: int  # signed, negative on discharge
    temp_c: float


def gauge(rec: Record) -> Gauge | None:
    """The fuel-gauge fields of a 0x88 record (brief §6.4). Little-endian 16-bit fields; bytes 6-13 stay
    unread because their meaning is not measured.

    The percent is the gauge's own estimate and it reads LOW near empty. On the night of 2026-11-21 it read
    1 % for 3 h 54 min while the headband streamed at full rate, until the cell reached 3.01 V. The voltage is
    the second witness: it does not depend on the capacity the gauge believes."""
    pct = battery_pct(rec)
    if pct is None:
        return None

    def u16(at: int, signed: bool = False) -> int:
        return int.from_bytes(rec.data[at : at + 2], "little", signed=signed)

    return Gauge(
        percent=pct,
        remaining=u16(2),
        full=u16(4),
        cell_mv=round(u16(14) * 78.125 / 1000) or None,
        current=u16(16, signed=True),
        temp_c=u16(18, signed=True) / 256,
    )


def frame_counter(pkt: bytes) -> int | None:
    """The packet counter of a notification whose frame header holds, or None. It reads the header
    only, so a packet that `tokenise` refuses for a record fault still keeps its place in the counter
    sequence. A short packet or a wrong length byte has no trusted header and gives None."""
    if len(pkt) < HEADER_LEN or pkt[0] != len(pkt):
        return None
    return pkt[1]


def packet_seq(pkt: Packet) -> int:
    """The 16-bit packet counter: +1 modulo 65536 from one packet to the next (brief §4, unit `musehdr`)."""
    return pkt.counter + 256 * pkt.header[0]


def header_folds(pkt: Packet) -> int:
    """The device Unix time of the packet header, in units of 2^28 ns. It is 0 when the header has none,
    and it can be STALE in the first packets of a stream."""
    return int.from_bytes(pkt.header[1:6], "little")


EEG_RECORD_NS = 78_125 * NS_PER_TICK  # one EEG record, 128 a second (brief §2.4)
INDEX_CYCLE = 256  # records after which the per-tag index repeats
# Past one index cycle a counted loss must also sit this close to the host gap. `eegdex-dsp.js` reads the
# same header with the same bound (MUSE_GAP_HOST_TOL_NS).
HOST_TOL_NS = 10_000_000_000


@dataclass(frozen=True)
class _EegMark:
    """One EEG record on every clock that `TickClock` compares."""

    index: int
    header_ns: int  # header time + tick: the whole device time, folds included
    clock_ns: int  # what TickClock gave this record
    host_s: float  # arrival on the host's monotonic clock


def _folds_lost(a: _EegMark, b: _EegMark) -> int:
    """The ns that the folded tick lost between two EEG records, or 0 when the header step has no witness.

    The header alone is no proof. On 22 recordings, 31 of the 40 header steps of 0.134 s or more had no
    packet loss behind them, and most sat in the stale first packets of a stream (board #8326). So the
    record index must confirm the step, and the host clock too when the step is longer than one index
    cycle. A packet that the link delivers late steps BACK by its true age under the same rule."""
    step = b.header_ns - a.header_ns
    records = round(step / EEG_RECORD_NS)
    if (records - 1 - lost_between(a.index, b.index)) % INDEX_CYCLE:
        return 0
    if abs(records) > INDEX_CYCLE and abs((b.host_s - a.host_s) * 1e9 - step) > HOST_TOL_NS:
        return 0
    return step - (b.clock_ns - a.clock_ns)


class TickClock:
    """The device tick unwrapped into a running device time in nanoseconds.

    The tick field folds at 2^28 ns, so the clock works in ns, where the modulus is an exact integer.
    `feed` reads each step as a SIGNED step of less than half the modulus (0.134 s). A record a little
    older than the last read steps back a little and never forward by a whole fold. A packet can carry a
    tick one fold above the modulus, and the signed step absorbs it.

    A silence longer than 0.134 s loses whole folds of 0.268 s in that reading. `packet` puts them back
    from the header time, after a break in the packet counter and only when `_folds_lost` finds a witness.
    With no witness the clock keeps the signed step. A break in packets with no EEG record stays open until
    the next EEG record."""

    def __init__(self) -> None:
        self.ns_now: int | None = None
        self._seq: int | None = None
        self._broken = False  # the packet counter broke since the last EEG record
        self._eeg: _EegMark | None = None

    def feed(self, tick: int) -> int:
        """The unwrapped device time of `tick` in ns, exact to within the 100 ns of one tick."""
        v = signed_tick(tick) * NS_PER_TICK
        if self.ns_now is None:
            self.ns_now = v
        else:
            step = (v - self.ns_now) % WRAP_NS
            if 2 * step >= WRAP_NS:  # half a fold or more forward reads as a step back
                step -= WRAP_NS
            self.ns_now += step
        return self.ns_now

    def packet(self, pkt: Packet, host_s: float) -> list[int]:
        """The device time in ns of each record of `pkt`, in order. Call it once per packet."""
        seq = packet_seq(pkt)
        if self._seq is not None and seq != (self._seq + 1) % 65536:
            self._broken = True
        self._seq = seq
        times = [self.feed(r.tick) for r in pkt.records]
        base = header_folds(pkt) * WRAP_NS
        marks = [
            _EegMark(r.index, base + signed_tick(r.tick) * NS_PER_TICK, t, host_s)
            for r, t in zip(pkt.records, times, strict=True)
            if r.tag == TAG_EEG
        ]
        if not marks:
            return times
        lost = _folds_lost(self._eeg, marks[0]) if self._broken and self._eeg is not None else 0
        self._broken = False
        self.ns_now = times[-1] + lost
        self._eeg = replace(marks[-1], clock_ns=marks[-1].clock_ns + lost)
        return [t + lost for t in times]


# ── The control channel (brief §6.3) ──────────────────────────────────────────────────────────────
# A command is [length + 1][ASCII][0x0a], the public convention of the earlier Muse models. A reply is
# JSON, sent as fragments of [length][ASCII] on the control characteristic.


def command(text: str) -> bytes:
    """One control command on the wire."""
    body = text.encode("ascii") + b"\n"
    return bytes([len(body)]) + body


def start_sequence(preset: str) -> tuple[str, ...]:
    """The commands that started a stream in the probe client of 2026-11-14 (brief §6.3), in order.
    What `L1` does, and whether the second `dc001` is needed, is not measured: the sequence is kept
    whole, because it is the one that was seen to work."""
    return ("h", "v6", "s", "h", preset, "s", "dc001", "dc001", "L1")


STOP_SEQUENCE = ("s", "h")

# The presets the headband ACCEPTED in the probe of 2026-11-14 (reply `rc 0` and `ps` changed), with the
# data records each one sent and the battery fall over about 22 s (brief §6.7). The ten it refused
# (`rc 69`) are absent, so the Devices page cannot offer them. The two presets of each pair differ in
# a way not identified; the label says so rather than inventing a difference.
DEFAULT_PRESET = (
    "p1045"  # EEG + 4 optics + motion: the the night preset; 11 h 37 min on one charge, measured (brief §6.9)
)
PRESETS: dict[str, str] = {
    "p1045": "EEG + optics 0x34 + motion · 0.08–0.11 pt / 22 s (night default)",
    "p1046": "EEG + optics 0x34 + motion · 0.08–0.11 pt / 22 s (pair of p1045)",
    "p1043": "EEG + optics 0x35 + motion · 0.20–0.21 pt / 22 s",
    "p1044": "EEG + optics 0x35 + motion · 0.20–0.21 pt / 22 s (pair of p1043)",
    "p1041": "EEG + 16 optics + motion · 0.39–0.47 pt / 22 s",
    "p1042": "EEG + 16 optics + motion · 0.39–0.47 pt / 22 s (pair of p1041)",
    "p1025": "EEG + 16 optics + motion · 0.39–0.47 pt / 22 s",
    "p1022": "EEG only · 0.06 pt / 22 s",
    "p1024": "motion only · 0.05 pt / 22 s",
    "p1023": "battery record only, 50 per s · 0.11 pt / 22 s",
    "p21": "0x11 + motion · 0.10–0.11 pt / 22 s",
    "p1021": "0x11 + motion · 0.10–0.11 pt / 22 s",
    "p1031": "0x11 + 16 optics + motion · 0.34–0.45 pt / 22 s",
    "p1032": "0x11 + 16 optics + motion · 0.34–0.45 pt / 22 s",
    "p1033": "0x11 + optics 0x35 + motion · 0.20 pt / 22 s",
    "p1034": "0x11 + optics 0x35 + motion · 0.20 pt / 22 s",
    "p1035": "0x11 + optics 0x34 + motion · 0.10–0.11 pt / 22 s",
    "p1036": "0x11 + optics 0x34 + motion · 0.10–0.11 pt / 22 s",
}


def preset_name(ps: object) -> str | None:
    """The preset name of a `ps` control reply: 4161 = 0x1041 → `p1041` (brief §6.3). None when absent."""
    if isinstance(ps, bool) or not isinstance(ps, int) or ps < 0:
        return None
    return f"p{ps:x}"


# The longest reply measured is the `v6` reply, near 140 characters (brief §6.3).
REPLY_MAX = 512


def _scan_replies(text: str) -> tuple[list, str, bool]:
    """(whole replies, the text of the reply still open, whether that open reply is torn).

    A brace inside a JSON string is text. An open reply is TORN, so a fragment of it was lost, when it is
    longer than REPLY_MAX, or when a `{` stands where JSON allows none: inside an object a `{` can only
    follow a colon, a comma or a bracket, so any other one opens the next reply."""
    out: list = []
    depth = start = 0
    in_text = escaped = False
    prev = ""  # the last character that is not a space
    for i, ch in enumerate(text):
        if in_text:
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == '"':
                in_text = False
        elif depth == 0:
            if ch == "{":
                start, depth = i, 1
        elif ch == '"':
            in_text = True
        elif ch == "{":
            if prev not in ":,[":
                return out, text[start:], True
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                out.append(_reply(text[start : i + 1]))
        if not ch.isspace():
            prev = ch
    rest = text[start:] if depth else ""
    return out, rest, len(rest) > REPLY_MAX


class ControlReplies:
    """Joins the fragments of the control channel into whole JSON replies.

    A fragment is [n][n bytes of text]; a reply is complete when its braces balance. Text that does not
    parse is returned as a string. A torn reply is dropped, and the text after its first brace is read
    again, so the whole replies behind it come out. An object nested in a torn reply can come out too."""

    def __init__(self) -> None:
        self._buf = ""

    def feed(self, frag: bytes) -> list:
        if not frag:
            return []
        self._buf += frag[1 : 1 + frag[0]].decode("ascii", errors="replace")  # the slice stops at the end
        # An open reply waits for its next fragment; text outside any reply is dropped.
        out, self._buf, torn = _scan_replies(self._buf)
        while torn:  # each pass drops the first brace, so the text gets shorter
            more, self._buf, torn = _scan_replies(self._buf[1:])
            out += more
        return out


def _reply(text: str):
    try:
        return _json.loads(text)
    except ValueError:
        return text
