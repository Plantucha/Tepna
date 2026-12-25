# tepna-capture — cpap_edf.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# BIT-ACCURATE ResMed EDF / EDF+ WRITER (and a matching reader for verification). Turns BLE-captured
# CPAP data into STR.edf / BRP.edf / PLD.edf / EVE.edf files that OSCAR and SleepHQ read exactly like a
# night pulled off the SD card. The suite already DECODES these (cpapdex-edf.js); this is the inverse.
#
# WHY BIT-ACCURATE IS ACHIEVABLE. Every field layout, signal scaling, and the per-record checksum were
# reverse-engineered from REAL AirSense 11 files in uploads/ and are pinned by a round-trip test:
# decode a genuine file → re-encode here → the bytes are IDENTICAL. The checksum is the crux —
#
#   ResMed Crc16 = CRC-16/CCITT-FALSE (poly 0x1021, init 0xFFFF, no reflect, no xorout),
#   computed over every data byte of a record EXCEPT the trailing Crc16 int16 itself.
#
# Confirmed against three consecutive BRP records (0xdf1e/0xca15/0x6735). The suite's reader and OSCAR
# both IGNORE the checksum, so it is not needed for a file to OPEN — but reproducing it is what makes a
# written file byte-identical to what the device would have written.
#
# EDF STRUCTURE (Kemp & Olivan 2003; EDF+ Kemp & Roessen 2013): a 256-byte main header, then ns × 256
# byte signal headers (field-major), then data records of int16-LE samples (signal-major within a
# record). Physical value = digital × (physMax-physMin)/(digMax-digMin) + offset. All header fields are
# ASCII, left-justified, space-padded — reproduced verbatim so a re-encode is byte-exact.
from __future__ import annotations

import datetime as _dt
import os
import re
import struct

# ── CRC-16/CCITT-FALSE, table-driven (the ResMed EDF checksum) ────────────────────────────────────────
_CRC16_TABLE = []
for _b in range(256):
    _c = _b << 8
    for _ in range(8):
        _c = ((_c << 1) ^ 0x1021) & 0xFFFF if _c & 0x8000 else (_c << 1) & 0xFFFF
    _CRC16_TABLE.append(_c)


def crc16_ccitt(data: bytes) -> int:
    """CRC-16/CCITT-FALSE over `data` — the ResMed EDF per-record checksum. init 0xFFFF, no reflect."""
    c = 0xFFFF
    for byte in data:
        c = ((c << 8) & 0xFFFF) ^ _CRC16_TABLE[(c >> 8) ^ byte]
    return c


_MAIN = 256
_SIGHDR = 256


def _fld(raw: bytes, off: int, length: int) -> str:
    return raw[off : off + length].decode("latin1")


def _pad(value, width: int) -> bytes:
    """One EDF field: ASCII, left-justified, space-padded (0x20) to `width`. Overlong is truncated,
    which the EDF spec forbids — callers pass values that fit, and the round-trip test proves it."""
    s = str(value)
    return s.encode("latin1")[:width].ljust(width, b" ")


class Signal:
    """One EDF signal: its header fields (raw, for byte-exact reproduction) plus its int16 samples per
    record, flat. `samples` length is `spr * n_records`. The Crc16 lane is a Signal like any other."""

    __slots__ = (
        "label",
        "transducer",
        "dim",
        "pmin",
        "pmax",
        "dmin",
        "dmax",
        "prefilter",
        "spr",
        "reserved",
        "samples",
    )

    def __init__(self, label, transducer, dim, pmin, pmax, dmin, dmax, prefilter, spr, reserved, samples):
        self.label, self.transducer, self.dim = label, transducer, dim
        self.pmin, self.pmax, self.dmin, self.dmax = pmin, pmax, dmin, dmax
        self.prefilter, self.spr, self.reserved = prefilter, spr, reserved
        self.samples = samples


class Edf:
    """A decoded/constructed EDF: the raw main-header fields plus the signals. `raw_reserved` /
    `version` etc. are kept verbatim so re-encoding is byte-exact."""

    __slots__ = (
        "version",
        "patient_id",
        "recording_id",
        "startdate",
        "starttime",
        "reserved",
        "n_records",
        "record_duration",
        "signals",
    )

    def __init__(
        self, version, patient_id, recording_id, startdate, starttime, reserved, n_records, record_duration, signals
    ):
        self.version = version
        self.patient_id = patient_id
        self.recording_id = recording_id
        self.startdate = startdate
        self.starttime = starttime
        self.reserved = reserved
        self.n_records = n_records
        self.record_duration = record_duration
        self.signals = signals


def read_span(raw: bytes):
    """`(n_records, record_duration_str)` from the 256-byte MAIN header alone.

    Split out of `read_edf` so a caller that only needs the DURATION of a recording does not decode
    every sample to learn it — a QC pass re-reading a night every 10 minutes cannot afford that, and
    the alternative it reaches for otherwise is copying the offsets 236/244 into its own file. There
    is one place that knows where those fields are, and this is it."""
    if len(raw) < _MAIN:
        raise ValueError(f"EDF too short: {len(raw)} bytes (need >={_MAIN} header)")
    return int(_fld(raw, 236, 8)), _fld(raw, 244, 8)


def read_start(raw: bytes):
    """The civil start of the recording from the 256-byte MAIN header, or None when it holds none.

    `DD.MM.YY` and `HH.MM.SS`, as the EDF standard writes them. The result has no zone: it is the clock of
    the device. A blank or impossible stamp is None, never a default date."""
    m = re.fullmatch(r"(\d\d)\.(\d\d)\.(\d\d) (\d\d)\.(\d\d)\.(\d\d)", f"{_fld(raw, 168, 8)} {_fld(raw, 176, 8)}")
    if m is None:
        return None
    d, mo, y, hh, mi, ss = (int(g) for g in m.groups())
    try:
        # EDF writes two digits of the year and pivots at 85, the first year of the format.
        return _dt.datetime(y + (1900 if y >= 85 else 2000), mo, d, hh, mi, ss)
    except ValueError:
        return None


def read_span_file(fh):
    """`read_span` for an open EDF FILE, with the body MEASURED against the count the header states.

    WXT-13 (Shrike 855 S2): A HEADER COUNT IS A CLAIM UNTIL THE BYTES BACK IT. The writer puts the whole
    header first, so a write cut anywhere in the body leaves a valid main header over a short body.
    `read_span` alone takes that count at its word, and two callers summed it into a night's stream
    minutes and a recording's end. This reads the main header and the signal headers, never a sample,
    and raises ValueError when the file holds fewer bytes than `n_records` whole records need. A
    negative count (EDF's `-1`, "still recording") states no body, so no body is required of it."""
    raw = fh.read(_MAIN)
    n_records, record_duration = read_span(raw)
    ns = int(raw[252:_MAIN])  # the last field of the main header, so the slice ends at the header's end
    hdr_bytes = int(_fld(raw, 184, 8))
    if ns < 1 or hdr_bytes != _MAIN + ns * _SIGHDR:
        raise ValueError(f"header-bytes {hdr_bytes} != 256 + {ns}×256")
    # A torn signal header needs no guard of its own: a blank count raises in int(), and a cut later
    # in the header leaves the file shorter than `hdr_bytes`, which the size test below refuses.
    sig = fh.read(hdr_bytes - _MAIN)
    at = ns * 216  # the samples-per-record column, as `read_edf` lays the signal header out
    rec_bytes = 2 * sum(int(_fld(sig, at + i * 8, 8)) for i in range(ns))
    if n_records >= 0:
        need = hdr_bytes + n_records * rec_bytes
        size = os.fstat(fh.fileno()).st_size
        if size < need:
            raise ValueError(
                f"EDF body short: the header states {n_records} records ({need} bytes), the file holds {size}"
            )
    return n_records, record_duration


def read_edf(raw: bytes) -> Edf:
    """Parse an EDF/EDF+ file into an Edf. Preserves every header field VERBATIM (trailing spaces
    included) so `write_edf(read_edf(x)) == x`. Samples are read as signed int16 LE, signal-major
    within each data record."""
    if len(raw) < _MAIN:
        raise ValueError(f"EDF too short: {len(raw)} bytes (need ≥{_MAIN} header)")
    version = _fld(raw, 0, 8)
    patient_id = _fld(raw, 8, 80)
    recording_id = _fld(raw, 88, 80)
    startdate = _fld(raw, 168, 8)
    starttime = _fld(raw, 176, 8)
    hdr_bytes = int(_fld(raw, 184, 8))
    reserved = _fld(raw, 192, 44)
    n_records, record_duration = read_span(raw)
    ns = int(_fld(raw, 252, 4))
    if hdr_bytes != _MAIN + ns * _SIGHDR:
        raise ValueError(f"header-bytes {hdr_bytes} != 256 + {ns}×256")

    def col(off, width):
        base = _MAIN + off
        return [_fld(raw, base + i * width, width) for i in range(ns)]

    labels = col(0, 16)
    transducers = col(ns * 16, 80)
    dims = col(ns * 16 + ns * 80, 8)
    o = ns * 16 + ns * 80 + ns * 8
    pmins = col(o, 8)
    pmaxs = col(o + ns * 8, 8)
    dmins = col(o + ns * 16, 8)
    dmaxs = col(o + ns * 24, 8)
    prefilters = col(o + ns * 32, 80)
    sprs = [int(x) for x in col(o + ns * 32 + ns * 80, 8)]
    reserveds = col(o + ns * 40 + ns * 80, 32)

    rec_samples = sum(sprs)
    data = raw[hdr_bytes:]
    # each record is rec_samples int16 LE, laid out signal-major (all of sig0, then sig1, …)
    per_sig: list[list[int]] = [[] for _ in range(ns)]
    for r in range(n_records):
        base = r * rec_samples * 2
        p = base
        for s in range(ns):
            cnt = sprs[s]
            per_sig[s].extend(struct.unpack_from(f"<{cnt}h", data, p))
            p += cnt * 2

    signals = [
        Signal(
            labels[i],
            transducers[i],
            dims[i],
            pmins[i],
            pmaxs[i],
            dmins[i],
            dmaxs[i],
            prefilters[i],
            sprs[i],
            reserveds[i],
            per_sig[i],
        )
        for i in range(ns)
    ]
    return Edf(version, patient_id, recording_id, startdate, starttime, reserved, n_records, record_duration, signals)


# Signals whose name marks them as the checksum lane — recomputed on write, never trusted on read.
def _is_crc(label: str) -> bool:
    return "crc" in label.strip().lower()


def _encode_record(edf: Edf, r: int, crc_idx: int | None) -> bytes:
    """One data record's bytes. Depends ONLY on record `r`'s own samples — see `write_edf`'s cache."""
    rec = bytearray()
    for i, s in enumerate(edf.signals):
        if i == crc_idx:
            # the checksum over every data byte of the record SO FAR (ResMed places Crc16 last, so
            # this is the whole non-CRC payload); computed, never copied from the source.
            rec += struct.pack("<H", crc16_ccitt(bytes(rec)))
        else:
            base = r * s.spr
            rec += struct.pack(f"<{s.spr}h", *s.samples[base : base + s.spr])
    return bytes(rec)


def write_edf(edf: Edf, *, record_cache: dict[int, bytes] | None = None) -> bytes:
    """Encode an Edf to bytes, byte-exact against a device file. The Crc16 lane (if present) is
    RECOMPUTED from the other signals' bytes per record — copying it would not prove the algorithm.

    `record_cache` is an OPTIONAL dict the caller owns across calls, for a writer that re-encodes a
    growing file. The output is byte-identical with it and without it; see the loop below for the one
    record it refuses to cache."""
    ns = len(edf.signals)
    hdr_bytes = _MAIN + ns * _SIGHDR
    crc_idx = next((i for i, s in enumerate(edf.signals) if _is_crc(s.label)), None)

    out = bytearray()
    out += _pad(edf.version, 8)
    out += _pad(edf.patient_id, 80)
    out += _pad(edf.recording_id, 80)
    out += _pad(edf.startdate, 8)
    out += _pad(edf.starttime, 8)
    out += _pad(hdr_bytes, 8)
    out += _pad(edf.reserved, 44)
    out += _pad(edf.n_records, 8)
    out += _pad(edf.record_duration, 8)
    out += _pad(ns, 4)
    for s in edf.signals:
        out += _pad(s.label, 16)
    for s in edf.signals:
        out += _pad(s.transducer, 80)
    for s in edf.signals:
        out += _pad(s.dim, 8)
    for s in edf.signals:
        out += _pad(s.pmin, 8)
    for s in edf.signals:
        out += _pad(s.pmax, 8)
    for s in edf.signals:
        out += _pad(s.dmin, 8)
    for s in edf.signals:
        out += _pad(s.dmax, 8)
    for s in edf.signals:
        out += _pad(s.prefilter, 80)
    for s in edf.signals:
        out += _pad(s.spr, 8)
    for s in edf.signals:
        out += _pad(s.reserved, 32)
    assert len(out) == hdr_bytes

    for r in range(edf.n_records):
        # ⚠️ A RECORD IS CACHEABLE ONLY WHILE A LATER RECORD EXISTS. `EdfSink` rewrites the whole
        # `.part` once per record, so every flush re-encoded every record already in the file. At 436
        # records of 6002 bytes the CRC alone walked 572 MB across one night, ON THE SHARED EVENT
        # LOOP: vigil's stall sampler named `crc16_ccitt` in 595 of 831 stalls at or over 500 ms over
        # 2026-12-02 to 2026-12-07, and the median lag climbed 528 to 784 ms from hour 00 to 04. A
        # record's bytes depend only on its OWN samples, because the `_BRP_SPECS` ranges are fixed and
        # `_digital` never rescales an earlier record when a later sample arrives. The final record is
        # the one exception: `_pad_records` zero-pads a partial tail into it, so it changes at the next
        # flush. Skipping it here keeps the invariant in the encoder, so a caller cannot hold a stale
        # entry by forgetting to drop one.
        if record_cache is not None and r != edf.n_records - 1:
            rec = record_cache.get(r)
            if rec is None:
                rec = _encode_record(edf, r, crc_idx)
                record_cache[r] = rec
        else:
            rec = _encode_record(edf, r, crc_idx)
        out += rec
    return bytes(_stamp_header_crcs(out, hdr_bytes))


# ── the TWO HEADER CRCs the AS11 writes into the patient field ────────────────────────────────────────
# `patient` on a real card is "X X X X F69F D4BA", not the "X X X X" this writer used to emit — so a
# written file was well-formed, opened correctly, and was still distinguishable from a device file at
# byte 8. The module header claims output "byte-identical to what the device would have written"; until
# this landed, the patient field was an unstated exception to that claim.
#
# MEASURED over the card, 1351 EDFs of all five types, re-verified before implementing:
#   crc1 = CRC16/CCITT-FALSE over hdr[0x19:256]           1351 / 1351
#   crc2 = CRC16/CCITT-FALSE over the signal block        1351 / 1351
#   an all-zeros control                                     0 / 1351   (it discriminates)
#
# 🔴 WHY WRITING THE CRC CANNOT INVALIDATE IT, which is what makes this implementable: crc1 starts at
# 0x19 = byte 25, and the longest such patient string ("X X X X F69F D4BA", 17 chars) ends at byte 24.
# The covered range begins exactly one byte past the values being written. Bytes 25..87 are spaces
# whatever the patient field holds, so the pre-state does not matter — three candidate pre-states were
# tested and all matched 1351/1351: one hypothesis confirmed with its boundary explained, not three
# hypotheses surviving.
#
# crc2 covers the signal-header block only, which is byte-identical across every BRP on the card — that
# is why it reads as a per-device constant while crc1 varies with the dates in the header.
_CRC1_FROM = 0x19  # [HW] one past the end of the longest patient string — see above
_PATIENT_AT = 8
_PATIENT_LEN = 80


def _stamp_header_crcs(buf: bytearray, hdr_bytes: int) -> bytearray:
    """Write `X X X X <crc1> <crc2>` into the patient field of an assembled EDF buffer, in place.

    Called LAST, after every other byte is final, because crc1 covers the header and crc2 the signal
    block — computing either earlier would hash a buffer still being appended to. A buffer too short to
    carry a signal block is returned untouched, so a malformed input fails where it already failed."""
    if len(buf) < hdr_bytes or hdr_bytes <= _MAIN:
        return buf
    crc1 = crc16_ccitt(bytes(buf[_CRC1_FROM:_MAIN]))
    crc2 = crc16_ccitt(bytes(buf[_MAIN:hdr_bytes]))
    buf[_PATIENT_AT : _PATIENT_AT + _PATIENT_LEN] = _pad(f"X X X X {crc1:04X} {crc2:04X}", _PATIENT_LEN)
    return buf


# ── Constructors: build files from DATA (BLE capture) with the exact ResMed signal specs ──────────────
# Field specs are (label, dim, pmin, pmax, dmin, dmax) — verbatim from real AirSense 11 files, so a
# constructed file's headers are byte-for-byte what the device writes. spr is set from the record length.
_CRC = ("Crc16", "", "-32768.0", "32767.00", "-32768", "32767")  # phys strings are asymmetric ON PURPOSE
_BRP_SPECS = [
    ("Flow.40ms", "L/s", "-2.00", "3.00", "-1000", "1500"),
    ("Press.40ms", "cmH2O", "0.00", "40.00", "0", "2000"),
]
_PLD_SPECS = [
    ("MaskPress.2s", "cmH2O", "0.00", "40.00", "0", "2000"),
    ("Press.2s", "cmH2O", "0.00", "50.00", "0", "2500"),
    ("EprPress.2s", "cmH2O", "0.00", "30.00", "0", "1500"),
    ("Leak.2s", "L/s", "0.00", "2.00", "0", "100"),
    ("RespRate.2s", "bpm", "0.00", "90.00", "0", "450"),
    ("TidVol.2s", "L", "0.00", "4.00", "0", "200"),
    ("MinVent.2s", "L/min", "0.00", "30.00", "0", "240"),
    ("Snore.2s", "", "0.00", "5.00", "0", "250"),
    ("FlowLim.2s", "", "0.00", "1.00", "0", "100"),
]
_ANN = ("EDF Annotations", "", "-32768.0", "32767.00", "-32768", "32767")
_EMPTY80 = " " * 80
_RES32 = " " * 32


def _unclamped(value: float, pmin: float, pmax: float, dmin: int, dmax: int) -> int:
    """Physical → digital, before the range of the channel holds it."""
    return round((value - pmin) * (dmax - dmin) / (pmax - pmin) + dmin)


def _digital(value: float, pmin: float, pmax: float, dmin: int, dmax: int) -> int:
    """Physical → digital int16, clamped to [dmin, dmax]. Inverse of the EDF read scaling."""
    return max(dmin, min(dmax, _unclamped(value, pmin, pmax, dmin, dmax)))


def _spec_scale(spec):
    """The four scaling numbers a spec carries, parsed once rather than once per sample."""
    _label, _dim, pmin_s, pmax_s, dmin_s, dmax_s = spec
    return float(pmin_s), float(pmax_s), int(dmin_s), int(dmax_s)


def _dig_signal(spec, digital_values, spr):
    """A Signal from DIGITAL values, bypassing `_digital`'s clamp.

    🔴 `_num_signal` cannot be used for a channel that carries the AS11's -1 sentinel. It routes
    every value through `_digital`, which clamps to [dmin, dmax]; SpO2.1s declares dmin 0, so -1
    would clamp to 0 and every "no reading" would become a genuine 0 % — a fabricated desaturation,
    written into a file that looks entirely normal. The card writes a sentinel outside its own
    declared range on purpose, and reproducing the card means reproducing that.

    `build_brp(..., digital=True)` passes already-scaled samples here for a second reason: a caller
    that streams scales each sample ONCE, so a `.part` rewrite never re-scales what is already on disk.
    """
    label, dim, pmin_s, pmax_s, dmin_s, dmax_s = spec
    return Signal(label, _EMPTY80, dim, pmin_s, pmax_s, dmin_s, dmax_s, _EMPTY80, spr, _RES32, list(digital_values))


def _num_signal(spec, physical, spr):
    """One numeric Signal from physical values, scaled to int16 by its spec. `physical` length must be a
    whole number of records of `spr` samples (pad upstream)."""
    pmin, pmax, dmin, dmax = _spec_scale(spec)
    samples = [_digital(v, pmin, pmax, dmin, dmax) for v in physical]
    return _dig_signal(spec, samples, spr)


def _crc_signal(n_records):
    return Signal(
        _CRC[0], _EMPTY80, _CRC[1], _CRC[2], _CRC[3], _CRC[4], _CRC[5], _EMPTY80, 1, _RES32, [0] * n_records
    )  # values are recomputed on write; placeholders here


_MONTHS = ("JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC")


def _dates(y, mo, d, hh, mm, ss):
    """ResMed header timing: startdate DD.MM.YY, starttime HH.MM.SS, and the recording-ID prefix."""
    startdate = f"{d:02d}.{mo:02d}.{y % 100:02d}"
    starttime = f"{hh:02d}.{mm:02d}.{ss:02d}"
    rid_date = f"{d:02d}-{_MONTHS[mo - 1]}-{y:04d}"
    return startdate, starttime, rid_date


def _recording_id(rid_date, serial, mid, vid):
    # mid/vid are always supplied by the build_* callers (each carries its own default), so no default
    # here — a defaulted value nothing exercises is an unkillable mutant, not a convenience.
    return f"Startdate {rid_date} X X X SRN={serial} MID={mid} VID={vid}"


def _pad_records(values, spr, fill=0.0):
    """Pad a sample list up to a whole number of `spr`-sample records. `fill` carries the pad value in
    the list's OWN units, so a digital caller passes the digital form of its physical fill."""
    values = list(values)
    rem = len(values) % spr
    if rem:
        values += [fill] * (spr - rem)
    return values


def brp_to_digital(flow_lps, press_cmh2o):
    """The two BRP channels, physical → digital, so a streaming caller scales each sample ONCE.

    ⚠️ A SCALE IS NOT FREE AT THIS RATE. `EdfSink` rewrites the whole `.part` once per record, and
    scaling inside `build_brp` re-ran `_digital` over every sample already written. Measured on the
    rig 2026-12-07 at 25 Hz over two channels: one build cost 164 ms at 480 records against 5 ms over
    digital samples, so a 480-record night spent about 40 s of the shared event loop on work it had
    already done. A sample's digital value reads only its own channel's `_BRP_SPECS` range, which is
    fixed, so a later sample never re-scales an earlier one.
    """
    flow_scale = _spec_scale(_BRP_SPECS[0])
    press_scale = _spec_scale(_BRP_SPECS[1])
    return [_digital(v, *flow_scale) for v in flow_lps], [_digital(v, *press_scale) for v in press_cmh2o]


def brp_clamped(flow_lps, press_cmh2o):
    """How many samples of each channel the EDF range holds back, as (flow, pressure).

    EDF requires each digital value inside the declared range, so `_digital` clamps. The byte it writes is
    then the same byte a true value AT the rail gives, and no reader of the file can separate the two. The
    count is the only trace of the difference. A value that ROUNDS onto the rail is not clamped."""

    def count(values, spec):
        scale = _spec_scale(spec)
        return sum(not scale[2] <= _unclamped(v, *scale) <= scale[3] for v in values)

    return count(flow_lps, _BRP_SPECS[0]), count(press_cmh2o, _BRP_SPECS[1])


def rate_label(label, interval_ms):
    """A signal label at another sample interval: `Flow.40ms` at 160 gives `Flow.160ms`, at 2000 `Flow.2s`,
    which is the form the card itself uses for its slow channels."""
    name = label.partition(".")[0]
    return f"{name}.{interval_ms}ms" if interval_ms % 1000 else f"{name}.{interval_ms // 1000}s"


def build_brp(flow_lps, press_cmh2o, start, serial, *, record_seconds=60, mid=46, vid=3, digital=False, interval_ms=40):
    """A bit-accurate BRP.edf from flow (L/s) + mask pressure (cmH2O). `start` is (y,mo,d,hh,mm,ss).
    `interval_ms` is the sample interval, 40 on a card. An EDF states its rate as whole samples per
    record, so a record that does not hold a whole number of samples raises.
    The two channels must be the same length; they are zero-padded to a whole number of records.

    `digital=True` declares that the caller already scaled both channels with `brp_to_digital`, which a
    STREAMING caller must do — see that function for the cost of a scale here instead. The pad value
    crosses `_digital` under either call, so a partial tail holds one byte in both."""
    spr, part = divmod(record_seconds * 1000, interval_ms)
    if part:
        raise ValueError(f"a {record_seconds} s record holds no whole number of {interval_ms} ms samples")
    if not digital:
        flow_lps, press_cmh2o = brp_to_digital(flow_lps, press_cmh2o)
    flow = _pad_records(flow_lps, spr, fill=_digital(0.0, *_spec_scale(_BRP_SPECS[0])))
    press = _pad_records(press_cmh2o, spr, fill=_digital(0.0, *_spec_scale(_BRP_SPECS[1])))
    if len(flow) != len(press):
        raise ValueError("flow and pressure must have the same sample count")
    n = len(flow) // spr
    sd, st, rd = _dates(*start)
    specs = [(rate_label(spec[0], interval_ms), *spec[1:]) for spec in _BRP_SPECS]
    signals = [_dig_signal(specs[0], flow, spr), _dig_signal(specs[1], press, spr), _crc_signal(n)]
    return Edf("0", "X X X X", _recording_id(rd, serial, mid, vid), sd, st, "EDF", n, f"{record_seconds}.00", signals)


def build_pld(channels, start, serial, *, record_seconds=60, mid=46, vid=3):
    """A bit-accurate PLD.edf from the nine 0.5 Hz (2 s) derived channels. `channels` maps each
    _PLD_SPECS label to its physical samples; missing channels are zero-filled."""
    spr = record_seconds // 2
    lengths = {len(v) for v in channels.values() if v}
    base = max(lengths) if lengths else 0
    n = -(-base // spr) if base else 0
    total = n * spr
    signals = []
    for spec in _PLD_SPECS:
        vals = list(channels.get(spec[0], []))
        vals += [0.0] * (total - len(vals))
        signals.append(_num_signal(spec, vals, spr))
    signals.append(_crc_signal(n))
    sd, st, rd = _dates(*start)
    return Edf("0", "X X X X", _recording_id(rd, serial, mid, vid), sd, st, "EDF", n, f"{record_seconds}.00", signals)


# ── SA2.edf — oximetry, the one ResMed type this box can fill ─────────────────────────────────────
# The AS11 writes SA2.edf on every therapy night whether or not the optional wired oximeter is
# attached; with none attached both channels are the sentinel for the whole session. So the CONTAINER
# is exceptionally well evidenced even on a machine that never populates it, and the reverse
# direction — put the O2Ring's SpO2 into the channel the machine leaves empty — is open precisely
# because CPAP-SA2-OXIMETRY-SOURCE-2026-08-01 refuted the forward one.
#
#   [HW] over 386 SA2 files on this card (2026-12-02 read; 294 at the first): 2 signals + Crc16, record_seconds 60.00, spr 60 (1 Hz),
#        Pulse.1s bpm phys 0..300 dig 0..300, SpO2.1s % phys 0..100 dig 0..100 — both 1:1.
#   [HW] the absent-sample sentinel is -1, on every sample of every file.
#   [INF] the encoding of REAL samples. The 1:1 mapping below is taken from the DECLARED ranges, not
#        from observed samples — and that is now a measured limit rather than a local one.
#
#        MEASURED 2026-09-04, whole corpus rather than one card: 267 SA2.edf across
#        `uploads/vigil-captures/cpap/DATALOG/*/`, every `SpO2.1s` and `Pulse.1s` channel decoded and
#        histogrammed — **zero non-sentinel samples in any of them.** So the claim is not "the file I
#        happened to open was empty"; there is no populated SA2 anywhere we can reach.
#        CPAP-SA2-OXIMETRY-SOURCE records one 2.5 h populated session (2026-06-13) which is in none of
#        these trees. ⚠️ RE-RUN THAT SCAN BEFORE TRUSTING THIS: the day a populated file appears, the
#        mapping becomes checkable and this note is what tells you it was never checked.
_SA2_SPECS = [("Pulse.1s", "bpm", "0.00", "300.00", "0", "300"), ("SpO2.1s", "%", "0.00", "100.00", "0", "100")]

SA2_ABSENT = -1  # [HW]; deliberately BELOW dig_min — see build_sa2


def device_start_from_host(host_start, clock_offset):
    """Move a HOST-axis civil start onto the DEVICE axis, so a written EDF lands beside its siblings.

    🔴 THIS IS THE ONE PLACE AN SA2 CROSSES CLOCKS, AND IT REFUSES RATHER THAN GUESSES.

    `build_brp` is DEVICE-stamped — `cpap_edf_writer` takes the AS11's own civil stamp verbatim as
    floating wall-clock, because the Clock Contract puts host-axis correction downstream and never at
    the capture edge (§7/§12). So every file in a day folder sits on the AS11's clock. Oximetry fed
    from the O2Ring does NOT: the ring is host-stamped. Handing a host start straight to `build_sa2`
    writes a valid EDF onto the wrong timeline, and the AS11 runs ~21 min fast — `as11_clock.py` — so
    the SA2 would miss its own BRP by that much while both files look perfectly well-formed.
    `CPAP-SA2-OXIMETRY-SOURCE` §2 measured what that costs: r = 0.296 at a −79 min best lag.

    ⚠️ SIGN. `ClockOffset.offset_sec` is POSITIVE when the DEVICE reads LATER than the reference. The
    AS11 reads ~21 min fast, so it carries ~ +1260 s, and the instant the host calls 22:00:00 the
    device calls 22:21:00 — hence PLUS. Do not re-derive this from `as11_clock.analyze`, which uses
    the opposite convention (`median(host − device)`, negative when the device runs ahead) and is
    negated once at its own boundary. Getting it backwards turns a 21-minute discrepancy into a
    42-minute one, which still looks like a plausible clock story.

    **An UNMEASURED offset raises.** `ClockOffset.unknown()` means nobody measured the difference, and
    writing anyway would assert an alignment that was never established — the same fabrication
    `offset_for_envelope` refuses when it declines to render `None` as a zero. A caller with no
    measurement has no axis-correct SA2 to write, and that is the honest outcome rather than a file
    that is wrong by an unknown amount.
    """
    if not clock_offset.measured:
        raise ValueError(
            "cannot place an SA2 on the device axis: the clock offset is UNKNOWN. The AS11 is "
            "device-stamped and the ring is host-stamped, so without a measured offset any start "
            "written here is wrong by an unmeasured amount — and the file would look correct. "
            "Measure via AS11CLOCK.csv (as11_clock.offset_for_envelope) or do not write the file."
        )
    base = _dt.datetime(*host_start) + _dt.timedelta(seconds=float(clock_offset.offset_sec))
    return (base.year, base.month, base.day, base.hour, base.minute, base.second)


def build_sa2(samples, device_start, serial, *, record_seconds=60, mid=46, vid=3):
    """A ResMed-layout SA2.edf from 1 Hz oximetry. `device_start` is (y, mo, d, hh, mm, ss).

    ⚠️ THE START IS ON THE **DEVICE** AXIS, and the parameter is named for it because the two axes are
    structurally identical tuples. `build_brp` is device-stamped (`cpap_edf_writer`, Clock Contract
    §7/§12), so an SA2 written beside it must be too. Oximetry sourced from the host-stamped O2Ring
    must go through `device_start_from_host` FIRST — that function refuses on an unmeasured offset,
    which is the point. This builder stays a pure encoder and applies no correction of its own.

    `samples` is an iterable of `(offset_s, spo2_pct, pulse_bpm)` with `offset_s` whole seconds from
    `device_start`; either reading may be None for "no value".

    ⚠️ IT TAKES OFFSETS, NOT TWO LISTS, AND THAT IS THE POINT. Gaps are FILLED with the device's own
    sentinel rather than closed up. A caller handing over a plain list with a dropout simply omitted
    would shift every later sample earlier, and the file would look continuous while being wrong by
    the length of the gap — the same silent-time-axis failure as assuming 1 Hz in `parse_dat`, and as
    stepping a day with `t -= 86400`. Absence has to be representable or it gets compressed away.

    The O2Ring is a native fit: `parse_dat` yields 1 Hz samples with None for finger-off. Check
    `parse_dat.implied_interval_s` before trusting that a given .dat really is 1 Hz — the file does
    not record its own cadence.
    """
    spr = record_seconds  # 60 samples per 60 s record = 1 Hz [HW]
    seen = {}
    for offset, spo2, pulse in samples:
        offset = int(offset)
        if offset < 0:
            raise ValueError(
                f"negative sample offset {offset}: a sample before the start instant "
                "cannot be placed on the record grid"
            )
        if offset in seen:
            raise ValueError(
                f"duplicate sample offset {offset}: two readings claim the same second, "
                "so one would silently overwrite the other"
            )
        seen[offset] = (spo2, pulse)

    n_seconds = max(seen) + 1 if seen else 0
    # ⚠️ NO TERNARY HERE. `n_seconds` is 0 or at least 1, and the ceil of 0 is 0, so a guard on it
    # decided nothing: a mutant that made the condition always true survived every test (#7413).
    n = -(-n_seconds // spr)
    total = n * spr
    pulse_d, spo2_d = [], []
    for i in range(total):
        spo2, pulse = seen.get(i, (None, None))
        pulse_d.append(SA2_ABSENT if pulse is None else int(pulse))
        spo2_d.append(SA2_ABSENT if spo2 is None else int(spo2))

    sd, st, rd = _dates(*device_start)
    signals = [
        _dig_signal(_SA2_SPECS[0], pulse_d, spr),
        _dig_signal(_SA2_SPECS[1], spo2_d, spr),
        _crc_signal(n),
    ]
    return Edf("0", "X X X X", _recording_id(rd, serial, mid, vid), sd, st, "EDF", n, f"{record_seconds}.00", signals)


def declaration_matches(kind, header_signals, dictionary):
    """Differences between a real file's signal block and the derived dictionary; [] means identical.

    `header_signals` is a sequence of (label, unit, pmin, pmax, dmin, dmax, spr) read off disk, all
    ASCII and **TRIMMED**. Returns human-readable differences rather than a bool: "it differs" is not
    actionable, "Leak.2s dig_max 100 vs 200" is.

    ⚠️ `read_edf` returns these fields space-padded to their EDF field widths and does not strip, so a
    caller passing its output straight in gets a difference on every field. Trim first. The
    dictionary holds trimmed ASCII because that is what the generator writes; comparing trimmed to
    padded is the one mistake this function cannot detect for you, since a padded value really is
    different text.
    """
    spec = dictionary.get(kind)
    if spec is None:
        return [f"{kind}: not in the dictionary (derived from a card that never wrote this type)"]
    want = spec["signals"]
    out = []
    if len(header_signals) != len(want):
        out.append(f"{kind}: {len(header_signals)} signals on disk, {len(want)} in the dictionary")
    names = ("label", "unit", "phys_min", "phys_max", "dig_min", "dig_max", "spr")
    for i, (got, exp) in enumerate(zip(header_signals, want)):
        for j, field in enumerate(names):
            if got[j] != exp[j]:
                out.append(f"{kind} sig[{i}] {exp[0]} {field}: disk={got[j]!r} dict={exp[j]!r}")
    return out


def _tal_record(onset, duration, label, byte_width):
    """One EVE data record: the mandatory timekeeping TAL (+0) then one annotation TAL, zero-padded to
    `byte_width` bytes. EDF+ markers: 0x15 splits onset/duration, 0x14 ends each field, 0x00 terminates."""
    dur = "" if duration is None else str(duration)
    b = b"+0\x14\x14\x00" + f"+{onset}".encode("latin1")
    b += (b"\x15" + dur.encode("latin1")) if dur != "" else b""
    b += b"\x14" + label.encode("latin1") + b"\x14\x00"
    if len(b) > byte_width:
        raise ValueError(f"annotation {label!r} exceeds the {byte_width}-byte record")
    return b.ljust(byte_width, b"\x00")


def build_eve(events, start, serial, *, ann_spr=31, mid=46, vid=3):
    """A bit-accurate EVE.edf (EDF+D annotations) from respiratory events. `events` is a list of
    (onset_seconds:int, duration_seconds:int|None, label:str), device convention = one event per record.
    A leading 'Recording starts' TAL is prepended if absent, matching the device."""
    evs = list(events)
    if not evs or evs[0][2] != "Recording starts":
        evs = [(0, 0, "Recording starts")] + evs
    byte_width = ann_spr * 2
    n = len(evs)
    ann_samples = []
    for onset, dur, label in evs:
        rec = _tal_record(onset, dur, label, byte_width)
        ann_samples.extend(struct.unpack(f"<{ann_spr}h", rec))
    ann = Signal(_ANN[0], _EMPTY80, _ANN[1], _ANN[2], _ANN[3], _ANN[4], _ANN[5], _EMPTY80, ann_spr, _RES32, ann_samples)
    sd, st, rd = _dates(*start)
    return Edf("0", "X X X X", _recording_id(rd, serial, mid, vid), sd, st, "EDF+D", n, "0.00", [ann, _crc_signal(n)])
