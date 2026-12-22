# tepna-capture — cpap_record.py
# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
"""CPAP hardening P1 — the durable raw record (INV9: the live bus is not the sole authoritative copy).

A stream SINK (`open`/`on_batch`/`close`, the same duck-typed seam `EdfSink` and the bus sink use) that
writes an append-only JSONL raw record on disk BESIDE the bus. Wired via `stream_to_bus(..., extra_sinks=)`
and ordered BEFORE the bus push, so a crash after the durable append still has the batch. One file per
`session_id` (INV1). Device time and raw samples are stored VERBATIM — never converted, never host-
substituted (INV3/INV4); the device's OWN `interval_ms` is recorded, never the requested rate (INV5).

The canonical CPAP observation (findings spec §11): one decoded batch of raw device samples + provenance.
The P4 committed store and the CPAPDex comparator's live side are projections of THIS record.
"""

import json
import os
import time

_CLOSED, _OPEN = 0, 1


def _truncate_torn_tail(path):
    """A partial final line (the append a crash interrupted) is truncated back to the last complete
    record before we reopen — appending after a torn row would fuse two records. StreamWriter's idiom."""
    try:
        with open(path, "rb") as f:
            data = f.read()
    except FileNotFoundError:
        return
    if not data or data.endswith(b"\n"):
        return
    cut = data.rfind(b"\n")
    with open(path, "r+b") as f:
        f.truncate(cut + 1 if cut >= 0 else 0)


def _channel_meta(channels):
    """`channels` is the open-time metadata map {device_id: (key, label, unit)} (NOT the per-batch
    samples). Record key+label+unit so a reader knows what each sample column is, in device units."""
    out = {}
    for did, spec in (channels or {}).items():
        key, label, unit = spec
        out[str(did)] = {"key": key, "label": label, "unit": unit}
    return out


def _iso_utc(epoch_s):
    """Host wall clock as a UTC ISO stamp — the capture box's stratum-1 time, recorded BESIDE the device
    stamp (never replacing it, INV4). Millisecond precision, explicit Z."""
    t = time.gmtime(epoch_s)
    ms = int((epoch_s - int(epoch_s)) * 1000)
    return "%04d-%02d-%02dT%02d:%02d:%02d.%03dZ" % (t.tm_year, t.tm_mon, t.tm_mday, t.tm_hour, t.tm_min, t.tm_sec, ms)


def new_session_id(now=None, entropy=None):
    """A HOST-AUTHORED acquisition-run id — it names OUR capture attempt, not the device session (the
    device timeline is preserved per-batch in `device_start`). Sortable UTC stamp + short entropy
    (`YYYYMMDDTHHMMSSZ-<6hex>`) so records sort chronologically and survive a same-second restart. The
    P2 follow-up makes `AcqLifecycle` the ISSUER of this id — the generator moves, the shape does not."""
    t = time.gmtime(now if now is not None else time.time())
    stamp = "%04d%02d%02dT%02d%02d%02dZ" % (t.tm_year, t.tm_mon, t.tm_mday, t.tm_hour, t.tm_min, t.tm_sec)
    raw = entropy if entropy is not None else os.urandom(3)
    return stamp + "-" + raw.hex()[:6]


class RawRecordSink:
    """Durable append-only JSONL raw record for one CPAP acquisition session."""

    def __init__(self, path, *, device_id, session_id, provenance, mono=time.monotonic, wall=None):
        self._path = path
        self._device_id = device_id
        self._session_id = session_id
        self._provenance = provenance
        self._mono = mono
        # host_wall is injectable for tests; default is the real host wall clock as UTC ISO.
        self._wall = wall if wall is not None else (lambda: _iso_utc(time.time()))
        self._fh = None
        self._seq = 0
        self._state = _CLOSED
        # _CLOSED is ALSO the never-opened state, so the state alone cannot answer "did this record
        # ever exist?". acq_facts needs that distinction: a never-opened sink must not report a clean
        # close (which the envelope reads as VALID) for a record that was never written.
        self._ever_opened = False
        # The acquisition's START, kept VERBATIM as the device wrote it (INV3/INV4 — the raw stamp is
        # never converted or substituted here). The envelope needs a time to be joinable to a night;
        # this is where it comes from, and the conversion happens at the envelope boundary, not here.
        self._first_device_start = None

    def open(self, channels, fs):
        """Open the record file (torn-tail-safe) and write the session header once."""
        if self._state == _OPEN:
            raise RuntimeError("RawRecordSink.open called twice")
        _truncate_torn_tail(self._path)
        self._fh = open(self._path, "a", encoding="utf-8")
        self._state = _OPEN
        self._ever_opened = True
        self._write(
            {
                "record": "cpap-raw",
                "v": 1,
                "session_id": self._session_id,
                "device_id": self._device_id,
                "provenance": self._provenance,
                "channels": _channel_meta(channels),
                "fs": fs,
            }
        )

    def on_batch(self, batch):
        """Append one canonical observation. Device stamp + samples verbatim; observed interval, not
        requested; two host clocks recorded beside the device clock, never in place of it."""
        if self._state != _OPEN:
            raise RuntimeError("RawRecordSink.on_batch called before open")
        self._seq += 1
        if self._first_device_start is None:
            self._first_device_start = batch.get("start_time")
        self._write(
            {
                "seq": self._seq,
                "stream_id": batch.get("stream_id"),
                "device_start": batch.get("start_time"),  # raw device ISO, VERBATIM (INV3/INV4)
                "device_interval_ms": batch.get("interval_ms"),  # OBSERVED; None if the device omitted it (INV5)
                "host_mono": self._mono(),
                "host_wall": self._wall(),
                # raw decoded samples per device_id, VERBATIM (INV3); None if the batch carried none —
                # never {}, which would read as "the device emitted no samples"
                "samples": batch.get("channels"),
            }
        )

    def acq_facts(self):
        """The facts the Acquisition Evidence Contract assembles from this record (Phase B).

        A read-only projection of what this sink already holds — it opens nothing, hashes nothing and
        changes no state, so the envelope stays a pure consumer of the durable record (INV9's
        authoritative copy). `closed` is the validation input the adapter needs; `records` is the batch
        count actually written. `size` is the file's size on disk, or None when it is not there to
        stat — None, never 0, because an unstattable file is UNKNOWN, not empty."""
        try:
            size = os.path.getsize(self._path)
        except OSError:
            size = None
        return {
            "session_id": self._session_id,
            "device_id": self._device_id,
            "path": self._path,
            "records": self._seq,
            # verbatim device stamp of the FIRST batch, or None when nothing streamed — the caller
            # converts it; an absent one stays absent rather than becoming a fabricated date.
            "first_device_start": self._first_device_start,
            # cleanly closed ⇒ opened, then closed. A never-opened sink is NOT "closed" — it has no
            # record to validate, and reporting a clean close would manufacture VALID out of nothing.
            "closed": self._ever_opened and self._state == _CLOSED and self._fh is None,
            "size": size,
        }

    def close(self):
        """Idempotent close — flush + fsync so a clean shutdown is durable and re-close is a no-op."""
        if self._state != _OPEN:
            return
        self._fh.flush()
        os.fsync(self._fh.fileno())
        self._fh.close()
        self._fh = None
        self._state = _CLOSED

    def _write(self, obj):
        # fsync every record: at ~1 batch/s the cost is negligible and INV9 wants the batch on disk the
        # instant it is recorded, not at the next periodic flush.
        self._fh.write(json.dumps(obj, separators=(",", ":")) + "\n")
        self._fh.flush()
        os.fsync(self._fh.fileno())
