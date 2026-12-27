# tepna-capture — cpap_edf_writer.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# CPAP live BLE waveform → a bit-accurate BRP.edf on disk. The disk PEER of the bus tap: the same
# StreamData batches that cpap_stream pushes to the telemetry bus are accumulated here and, on session
# close, written as a ResMed-compatible BRP.edf via cpap_edf.build_brp/write_edf (the byte-accurate
# builder proven in #1669). The bus, this writer, and a future raw sidecar are PEERS on one ingestion
# seam — none is the sole consumer.
#
# ── TWO INVARIANTS, both tested ──────────────────────────────────────────────────────────────────────
# 1. QUARANTINE-UNTIL-PINNED. The physical scale of the StreamData PatientFlow channel (L/s vs L/min) is
#    NOT YET verified — the device streams physical floats in an unconfirmed unit, and a 60x-off flow
#    that still parses cleanly is exactly the "valid-looking file, wrong data" class this repo keeps
#    paying for. So while `flow_scale_verified` is False (the DEFAULT), files land under a PENDING
#    subtree that is provably OUTSIDE the harvest ingest root — a possibly-wrong flow cannot enter the
#    trusted CPAPDex therapy set. The factor is pinned by regressing a night's StreamData against the
#    same night's SD-card BRP.edf (see CPAP-EDF-WRITER-FOLLOWUPS brief); then flow_scale_verified flips.
# 2. ATOMIC. A .part file is rewritten in place as data accumulates (crash-safe: a killed capture leaves
#    a readable .part with everything up to the last flush) and os.replace'd to its final name on close,
#    so the final path only ever appears complete.
#
# The flow→L/s conversion is a single injectable `flow_to_lps` at this tap: identity by default (the
# unit tests verify the pipeline, not the physical scale), the real factor pinned in the follow-up.
from __future__ import annotations

import datetime
import logging
import calendar
import contextlib
import os
import re
import threading

import cpap_edf
from cpap_continuity import parse_device_stamp_ms

_log = logging.getLogger("tepna.cpap")

# A card's BRP.edf is 25 Hz. The sink takes the rate that the stream was asked for, and then the rate
# the device states on its first batch, so the header always carries the rate of the samples.
_CARD_INTERVAL_MS = 40
_RECORD_SECONDS = 60
# The breath detector that reads a BRP file counts up to 50 breaths a minute. Below 2 Hz a fast breath
# aliases into a slow one, so the file would state a breath rate that nobody had.
_SLOWEST_FLOW_MS = 500

# The device start_time, per the Clock Contract: an explicit regex, NEVER a locale parse. The device
# labels its stream clock with a trailing Z, but these machines carry no real zone — the stamp is local
# civil time wearing a Z, so the components are taken VERBATIM as floating wall-clock (§1), which is also
# exactly the zone-free civil convention the SD-card BRP.edf filenames use. Any real ±HH:MM offset is
# tolerated in the match and likewise ignored for the civil start; the box applies its host-axis
# correction downstream, never here at the capture edge (§7/§12).
_ISO_RE = re.compile(r"^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-]\d{2}:\d{2})?$")

# The BRP data ids this writer consumes, and which EDF channel each feeds. PatientFlow → flow (L/s in the
# EDF), MaskPressure → pressure (cmH2O, confirmed at the idle capture). Keyed by the StreamData dataId.
FLOW_ID = "PatientFlow"
PRESS_ID = "MaskPressure"


def _identity(x: float) -> float:
    """Default flow→L/s conversion: pass the device float through unchanged. Replaced by the pinned
    factor once a same-night SD-card BRP.edf confirms the StreamData PatientFlow unit."""
    return x


def edf_refusal(interval_ms, record_seconds=_RECORD_SECONDS) -> str | None:
    """Why no BRP.edf can carry a stream at `interval_ms`, or None when one can."""
    if interval_ms > _SLOWEST_FLOW_MS:
        return f"no EDF at {interval_ms} ms: flow sampled slower than 2 Hz does not show each breath"
    if interval_ms % 1 or record_seconds * 1000 % interval_ms:
        return f"no EDF at {interval_ms} ms: a {record_seconds} s record holds no whole number of samples"
    return None


# The header of the `_SKIPPED.txt` sidecar (`EdfSink._add_row`). The kind is `unpaired` for a skipped batch,
# and `hole` or `overlap` for a step of the device stamps, which has a length and no samples.
SKIPPED_HEAD = "samples before;device start time;flow samples;pressure samples;kind;length ms\n"
# How far a batch stamp can stand from the time that is due before the sidecar gets a row. The start of an EDF
# is written in whole seconds, so a smaller step is finer than the times that the file itself states.
HOLE_TOLERANCE_MS = 1000


class EdfSink:
    """A stream sink that accumulates the live BRP channels and writes one BRP.edf on close.

    Peers with the bus sink on cpap_stream's ingestion seam. `serial` is the device serial (from the
    pairing identification), used verbatim in the EDF recording-id. `out_root` is this writer's OWN root
    (never the harvest ingest root); while `flow_scale_verified` is False the file is quarantined under a
    PENDING subtree of it. `flow_to_lps` converts a device PatientFlow sample to L/s (identity — the pin
    confirmed L/s, 2026-08-23). The EDF start is the DEVICE's own start_time — nothing here reads a wall
    clock for the recording INSTANT — but a zoned (UTC) stamp is rendered in the box's LOCAL civil time so
    the file matches the SD-card/OSCAR convention (see `_start_components`); only the timezone comes from
    the host, never the instant."""

    PENDING = "PENDING"

    def __init__(self, out_root, serial, *, flow_scale_verified=False, flow_to_lps=_identity, record_seconds=60):
        self._out_root = out_root
        self._serial = serial
        self._verified = bool(flow_scale_verified)
        self._flow_to_lps = flow_to_lps
        self._record_seconds = record_seconds
        # DIGITAL samples, scaled once on arrival by `cpap_edf.brp_to_digital`. A `.part` rewrite then
        # reads them as they stand. Holding the PHYSICAL samples instead cost one full re-scale per
        # rewrite: 164 ms at 480 records on the shared event loop, against 5 ms here (measured on the
        # rig 2026-12-07; residue 2026-12-07-the-part-rewrite-rescaled-every-physical-sample-on-the-loop).
        self._flow_dig: list[int] = []
        self._press_dig: list[int] = []
        self._start = None  # (y, mo, d, hh, mm, ss) from the device start_time, set on batch 1
        self._start_iso = None  # the verbatim device stamp, kept for provenance
        self._part = None  # the .part path once the start is known
        self._final = None  # the final path
        self._flushed_records = 0  # whole records already written to .part
        # The encoded bytes of every record a later record follows, reused across flushes. Without it
        # each rewrite re-encoded the whole file, and the CRC alone walked 572 MB over a 436-record
        # night on the shared event loop (residue 2026-12-07-edf-part-rewrite-recrcs-every-record-on-
        # the-loop). The cost is one copy of the record bytes in memory, 2.6 MB for such a night.
        self._record_cache: dict[int, bytes] = {}
        # Samples outside the range the EDF declares, written as the rail value (`cpap_edf.brp_clamped`).
        self.clamped_flow = 0
        self.clamped_press = 0
        self.unpaired_batches = 0  # batches carrying one channel only, skipped to keep flow/pressure aligned
        self._skipped_rows: list[str] = []  # the `_SKIPPED.txt` sidecar: one row for each of them and each hole
        self._due_ms: float | None = None  # the device time that the next batch must start at
        self._skip_mode = "w"  # "a" once the sidecar on disk has every earlier row
        self._interval_ms = _CARD_INTERVAL_MS
        self._interval_checked = False  # the device's own interval, taken from the first batch that states it
        self.refused: str | None = None  # why this session writes no file
        self._closed = False
        # The one `.part` rewrite in flight, and the error of the last one that failed. Only one runs at a
        # time, so two rewrites never share the temporary file.
        self._rewrite: threading.Thread | None = None
        self._rewrite_error: OSError | None = None

    # ── the ingestion-seam interface (open/on_batch/close), shared with the bus sink ──────────────────
    def open(self, channels, fs):
        """Called once before the first batch. `channels`/`fs` are accepted for parity with the bus sink.
        The requested rate stands until a batch states the device's own."""
        if isinstance(fs, (int, float)) and fs > 0:
            self._interval_ms = round(1000 / fs)

    def _settle_rate(self, batch):
        """Take the sample interval from the batch, or keep the requested one when the batch states none."""
        iv = batch.get("interval_ms")
        if isinstance(iv, (int, float)) and iv > 0:
            self._interval_checked = True
        else:
            iv = self._interval_ms
        self.refused = edf_refusal(iv, self._record_seconds)
        if self.refused:
            _log.warning("CPAP EDF sink: %s", self.refused)
        elif iv != self._interval_ms:
            self._interval_ms = int(iv)
            self.settle()  # a rewrite in flight counts records of the old rate
            # Records encoded at the old rate are not records of this file.
            self._record_cache.clear()
            self._flushed_records = 0

    def on_batch(self, batch):
        """One StreamData batch: set the start from the DEVICE clock on the first, then accumulate the
        flow and pressure samples.

        ∅ A BATCH CARRYING ONLY ONE OF THE TWO CHANNELS IS SKIPPED FOR BOTH (ABSENCE-SURVEY 47172a6147cd).
        This docstring used to say a partial batch "never shifts the two channels out of lockstep" because
        they are padded at build time — but padding at the END cannot undo a shift in the MIDDLE: once flow
        ran ahead by one batch, every later pressure sample was paired with a flow sample from another
        instant. Keeping the pair aligned costs the lone channel's samples for that batch; they are counted
        in `unpaired_batches` and logged, so the loss is visible rather than silent misalignment.

        A batch whose two channels differ in LENGTH is skipped for the same reason: which samples are
        missing is unknown, so nothing says how to pair the rest.

        The file has no gap at a skipped batch: the next batch goes directly behind the last one, so every
        later sample stands too early. The same holds when the DEVICE left a hole: a batch whose stamp is
        later than the batches before it reach. `_add_row` states each place beside the file."""
        # The rate comes BEFORE the start: a refused session must not create a night folder or a path.
        if not self._interval_checked and not self.refused:
            self._settle_rate(batch)
        if self.refused:
            return
        if self._start is None:
            self._set_start(batch.get("start_time"))
        chans = batch.get("channels") or {}
        flow, press = chans.get(FLOW_ID) or [], chans.get(PRESS_ID) or []
        self._note_hole(batch.get("start_time"), max(len(flow), len(press)))
        if len(flow) != len(press):
            self.unpaired_batches += 1
            self._add_row(batch.get("start_time"), "unpaired", flow=len(flow), press=len(press))
            if flow and press:
                _log.warning(
                    "CPAP EDF sink: a batch carried %d flow and %d pressure samples — skipped for both so the "
                    "channels stay aligned (%d unpaired batch(es) so far)",
                    len(flow),
                    len(press),
                    self.unpaired_batches,
                )
                return
            _log.warning(
                "CPAP EDF sink: a batch carried %s but not %s — skipped for both so the channels stay aligned "
                "(%d unpaired batch(es) so far)",
                "flow" if flow else "pressure",
                "pressure" if flow else "flow",
                self.unpaired_batches,
            )
            return
        flow_lps = [self._flow_to_lps(v) for v in flow]
        flow_dig, press_dig = cpap_edf.brp_to_digital(flow_lps, press)
        self._count_clamped(*cpap_edf.brp_clamped(flow_lps, press))
        self._flow_dig.extend(flow_dig)
        self._press_dig.extend(press_dig)
        self._flush()

    def _count_clamped(self, flow, press):
        """Add one batch to the clamp counts, and log the first batch that clamps. `close` gives the total."""
        if (flow or press) and not (self.clamped_flow or self.clamped_press):
            _log.warning(
                "CPAP EDF sink: a batch holds %d flow and %d pressure sample(s) outside the EDF range — the "
                "file carries the rail value for each; a raw record, if the box keeps one, holds the true one",
                flow,
                press,
            )
        self.clamped_flow += flow
        self.clamped_press += press

    def close(self):
        """Session ended (after the pump DRAINED any late batch). Write the final EDF and promote the
        .part to its final name. Idempotent — a double close is a no-op."""
        if self._closed:
            return
        self._closed = True
        self._drop_unpaired_tail()
        if self._start is None or not self._flow_dig:
            self._write_skipped_sidecar()  # every batch can have been a skipped one
            return  # nothing ever streamed — no file
        # The rewrite in flight goes first: both use one temporary file, and the older bytes must not land
        # last. Its error does not stop the close, because the write below carries every sample it held.
        self.settle()
        self._write(self._part)
        os.replace(self._part, self._final)
        self._write_skipped_sidecar()
        self._write_clamp_sidecar()

    def _drop_unpaired_tail(self):
        """Cut the longer channel to the shorter one and name what goes. `on_batch` keeps the two equal, so
        this should find nothing. Without it a fault there costs the whole final file, because
        `cpap_edf.build_brp` refuses two lengths."""
        flow, press = len(self._flow_dig), len(self._press_dig)
        if flow == press:
            return
        paired = min(flow, press)
        _log.error(
            "CPAP EDF sink: the session holds %d flow and %d pressure samples — the file carries the first %d "
            "of each, and the rest has no pair",
            flow,
            press,
            paired,
        )
        del self._flow_dig[paired:], self._press_dig[paired:]

    def _write_clamp_sidecar(self):
        """State the clamped samples beside the file, because the file cannot (`cpap_edf.brp_clamped`). A
        session that clamped nothing writes no sidecar."""
        if not (self.clamped_flow or self.clamped_press):
            return
        of = len(self._flow_dig)
        _log.warning(
            "CPAP EDF sink: %d flow and %d pressure of %d sample(s) sit at the EDF rail, not at their true value",
            self.clamped_flow,
            self.clamped_press,
            of,
        )
        text = (
            "channel;clamped samples;samples\n"
            f"flow;{self.clamped_flow};{of}\n"
            f"pressure;{self.clamped_press};{len(self._press_dig)}\n"
        )
        self._store(text.encode(), self._final.removesuffix(".edf") + "_CLAMP.txt")

    def _note_hole(self, start_time, samples):
        """Compare the device stamp of a batch with the time that the batches before it reach, and add one
        row when the two differ by more than `HOLE_TOLERANCE_MS`: a `hole` for a late batch, an `overlap`
        for an early one. The file itself does not change, so every sample after a hole stands too early
        in it by the length of the hole.

        A smaller move keeps the time that was due, so small moves in one direction add up and get a row
        when the sum passes the tolerance. A stamp that does not parse moves nothing: that batch counts by
        its own samples."""
        start = parse_device_stamp_ms(start_time)
        if start is not None:
            if self._due_ms is None:
                self._due_ms = start
            late = start - self._due_ms
            if abs(late) > HOLE_TOLERANCE_MS:
                kind = "hole" if late > 0 else "overlap"
                _log.warning(
                    "CPAP EDF sink: %s of %d ms before the batch of %s — the file does not show it, and every "
                    "later sample stands at the wrong time by that length",
                    kind,
                    abs(late),
                    start_time,
                )
                self._add_row(start_time, kind, length_ms=round(abs(late)))
                self._due_ms = start
        if self._due_ms is not None:
            self._due_ms += samples * self._interval_ms

    def _add_row(self, start_time, kind, *, flow="", press="", length_ms=""):
        """Add one row to the sidecar at once, so a session that never closes keeps it. The place is the
        number of samples per channel that the file holds before the batch. A batch with no device stamp
        gets an empty field, and so does a value that the kind of the row does not have."""
        row = f"{len(self._flow_dig)};{start_time or ''};{flow};{press};{kind};{length_ms}\n"
        self._skipped_rows.append(row)
        # The first row starts the file new: a killed session with the same start stamp can have left one. A
        # row after a failed write brings the lost rows with it.
        mode, self._skip_mode = self._skip_mode, "w"
        text = row if mode == "a" else self._skipped_text()
        try:
            with open(self._skipped_path(), mode) as fh:
                fh.write(text)
            self._skip_mode = "a"
        except OSError as e:
            _log.warning("CPAP EDF sink: the skipped-batch file took no row (%s) — the close writes it again", e)

    def _write_skipped_sidecar(self):
        """Write the whole sidecar again, atomically. It also stands for a session whose every batch was
        skipped, which has no EDF. A session with no skipped batch and no hole writes no sidecar."""
        if self._skipped_rows:
            self._store(self._skipped_text().encode(), self._skipped_path())

    def _skipped_text(self):
        return SKIPPED_HEAD + "".join(self._skipped_rows)

    def _skipped_path(self):
        return self._final.removesuffix(".edf") + "_SKIPPED.txt"

    # ── paths + writing ──────────────────────────────────────────────────────────────────────────────
    def _set_start(self, start_iso):
        self._start = _start_components(start_iso)
        if self._start is None:
            # A stream with no parseable device stamp cannot be honestly dated (Clock Contract §2.6 — a
            # missing stamp is null, never fabricated as now()). Refuse to write rather than invent a date.
            raise ValueError(f"StreamData start_time {start_iso!r} is unparseable — refusing to date the EDF")
        self._start_iso = start_iso
        y, mo, d, hh, mm, ss = self._start
        # Provenance: record the resolution (the raw device stamp → the local-civil components written), so
        # a UTC-vs-local question later has the conversion on the record rather than needing re-derivation.
        _log.info(
            "CPAP EDF start: device stamp %s resolved to local civil %04d-%02d-%02d %02d:%02d:%02d "
            "(SD-card/OSCAR convention)",
            start_iso,
            y,
            mo,
            d,
            hh,
            mm,
            ss,
        )
        stamp = f"{y:04d}{mo:02d}{d:02d}_{hh:02d}{mm:02d}{ss:02d}"
        night = datalog_night(stamp)  # the sleep day, as the SD card files it: see `datalog_night`
        base = self._out_root if self._verified else os.path.join(self._out_root, self.PENDING)
        night_dir = os.path.join(base, "DATALOG", night)
        os.makedirs(night_dir, exist_ok=True)
        self._final = os.path.join(night_dir, f"{stamp}_BRP.edf")
        self._part = self._final + ".part"

    def settle(self):
        """Wait for the `.part` rewrite in flight, if there is one."""
        if self._rewrite is not None:
            self._rewrite.join()

    def _write(self, path):
        self._store(self._encode(), path)

    def _encode(self):
        """The whole file as bytes. Runs on the caller's thread, because it reads the sample lists."""
        edf = cpap_edf.build_brp(
            self._flow_dig,
            self._press_dig,
            self._start,
            self._serial,
            record_seconds=self._record_seconds,
            digital=True,
            interval_ms=self._interval_ms,
        )
        return cpap_edf.write_edf(edf, record_cache=self._record_cache)

    @staticmethod
    def _store(blob, path):
        """Put `blob` at `path` through a temporary file and an fsync. It reads no state of the sink, so a
        worker thread can run it."""
        tmp = path + ".tmp"
        # CLEAR-TEXT EDF ON DISK IS BY DESIGN — and why CodeQL's py/clear-text-storage-sensitive-data on
        # the write below is a false positive. (1) An EDF is a plain-file format by necessity: OSCAR and
        # SleepHQ read it directly, so encrypting it at rest would defeat the entire purpose of writing it.
        # (2) The device's OWN SD card already stores byte-identical EDFs in clear text — this box merely
        # captures the same data over BLE. (3) There is NO credential in this data path: the pairing key
        # and session key live in the pump (as11_pull/cpap_stream); an EdfSink only ever sees batch dicts
        # (channels + start_time). The two sources CodeQL classifies "private" are the EDF's patient_id —
        # the DE-IDENTIFIED constant "X X X X" that the BRP builder writes, never a real identity — and the
        # device serial (SRN), a device not a person, on a private single-user box. Flagged by field name,
        # not by carrying any personal data.
        # WXT-13 (Shrike 856 S2): A FAILED REWRITE LEAVES NOTHING BEHIND. A cut `.tmp` holds a whole
        # header over a short body, and a reader that globs the night folder would take its count. The
        # previous `.part` is still whole, so removing the temporary loses no flushed record.
        try:
            with open(tmp, "wb") as f:
                f.write(blob)
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp, path)
        except BaseException:
            with contextlib.suppress(OSError):
                os.unlink(tmp)
            raise

    def _flush(self):
        """Rewrite the .part atomically once at least one whole record has accumulated, so a killed
        overnight capture leaves everything up to the last whole minute on disk. One rewrite per record,
        i.e. per `record_seconds`. Only ever called from on_batch after the start is set, so no None-start
        guard is needed here.

        THE DISK HALF RUNS IN A WORKER THREAD. `on_batch` runs on the event loop that also receives each
        BLE packet, and the fsync waits for the disk. The stall sampler filed a 1027 ms stall in `_write`
        on 2026-12-17, in therapy. The encode stays here: it reads the lists that the next batch extends.

        A rewrite that failed raises on the next batch, so the stream still counts it as a sink error."""
        if self._rewrite is not None and self._rewrite.is_alive():
            return  # the disk is slower than one record: a later batch writes what this one adds
        if self._rewrite_error is not None:
            error, self._rewrite_error = self._rewrite_error, None
            raise error
        held_ms = min(len(self._flow_dig), len(self._press_dig)) * self._interval_ms
        whole = held_ms // (self._record_seconds * 1000)
        if whole >= self._flushed_records + 1:
            self._rewrite = threading.Thread(
                target=self._rewrite_part, args=(self._encode(), whole), name="tepna-cpap-edf", daemon=True
            )
            self._rewrite.start()

    def _rewrite_part(self, blob, whole):
        """The worker's half of `_flush`."""
        try:
            self._store(blob, self._part)
        except OSError as e:
            self._rewrite_error = e
            return
        # WXT-13 (Shrike 856 F1): the counter moves AFTER the bytes reach the disk, so a rewrite that
        # failed is tried again on a later batch instead of waiting for a record that may not come.
        self._flushed_records = whole

    @property
    def path(self):
        """The final path (None until the first dated batch). Quarantined under PENDING while unverified."""
        return self._final


def _fixed_zone(zone):
    """A `±HH:MM` suffix → a datetime.timezone."""
    sign = 1 if zone[0] == "+" else -1
    return datetime.timezone(sign * datetime.timedelta(hours=int(zone[1:3]), minutes=int(zone[4:6])))


def device_stamp_to_tms(iso):
    """A raw device ISO stamp → Clock-Contract FLOATING tMs (ms), or None when it cannot be dated.

    PUBLIC because the acquisition envelope needs the same answer the EDF writer needs, and the
    Clock Contract allows exactly ONE parser per node (§2): duplicating the regex here would be the
    second implementation it forbids, so this delegates to `_start_components` rather than re-deriving.

    The components come back already resolved to LOCAL CIVIL time (see below), which IS the floating
    basis §1 defines — so `calendar.timegm` over them yields floating tMs directly, with no second
    timezone step. An unparseable or calendar-invalid stamp returns None; it is never dated to now
    (§2.6), matching the EDF writer's own refusal to date a file it cannot place."""
    parts = _start_components(iso)
    if parts is None:
        return None
    y, mo, d, hh, mm, ss = parts
    return calendar.timegm((y, mo, d, hh, mm, ss, 0, 0, 0)) * 1000.0


# A RESMED SLEEP DAY RUNS NOON TO NOON, labelled by the evening date. The SD card files a 01:59 session
# under the previous evening's folder, and the owner's 2026-10-13 night-key ruling uses the same window
# (`nightqc._KEY_BEGIN_H`). Measured on the capture box 2026-11-07: this writer keyed the folder by the
# calendar date, so a session that began at 01:00 sat one day late, and the Nights view listed a CPAP-only
# phantom night. 7 of 76 stream BRPs were one day late; 0 of 361 SD-card BRPs were.
_SLEEP_DAY_BEGIN_H = 12
_STAMP_RE = re.compile(r"^(\d{8})_(\d{2})\d{4}")


def datalog_night(name):
    """The `DATALOG/<YYYYMMDD>` folder a session belongs to, from the stamp that starts its file name.

    A stamp before noon belongs to the previous evening. A name with no valid stamp returns None, and
    the caller keeps the folder it found the file in: an absent stamp is never guessed."""
    m = _STAMP_RE.match(os.path.basename(name or ""))
    if not m:
        return None
    try:
        day = datetime.datetime.strptime(m.group(1), "%Y%m%d").date()
    except ValueError:
        return None
    if int(m.group(2)) < _SLEEP_DAY_BEGIN_H:
        day -= datetime.timedelta(days=1)
    return day.strftime("%Y%m%d")


def _start_components(iso):
    """An ISO-8601 device stamp → the (y, mo, d, hh, mm, ss) to write as the EDF start, or None when
    unparseable/out-of-range.

    ⚠️ RESOLVED TO LOCAL CIVIL TIME, matching the SD-card BRP.edf, OSCAR, and the house Clock Contract (a
    floating LOCAL-civil wall clock — §1). The device's live StreamData stamp is UTC ('…Z'), but its own
    SD recording and OSCAR use local civil, so writing the UTC components verbatim mis-dates the EDF by the
    UTC offset — measured 2026-08-23, a clean 4 h (EDT), which the pin comparator's 698 s alignment surfaced.
    So a ZONED stamp (Z or ±HH:MM) is converted to the box's local civil time; an UNZONED stamp is already
    floating local civil and is taken verbatim. Explicit regex, not a locale parse (§2.4); components are
    validated by round-trip so a calendar-invalid stamp is None, not a silently rolled instant (§2.7); the
    one legal overflow is 24:00:00 → next-day 00:00:00."""
    if not iso:
        return None
    m = _ISO_RE.match(iso.strip())
    if not m:
        return None
    y, mo, d, hh, mm, ss, zone = m.groups()
    y, mo, d, hh, mm, ss = int(y), int(mo), int(d), int(hh), int(mm), int(ss)
    roll = False
    if (hh, mm, ss) == (24, 0, 0):  # ISO end-of-day → 00:00:00 the next calendar day
        hh, roll = 0, True
    try:
        dt = datetime.datetime(y, mo, d, hh, mm, ss)
    except ValueError:
        return None
    if roll:
        dt += datetime.timedelta(days=1)
    if zone:  # a real instant → resolve to the box's LOCAL civil wall time
        tz = datetime.timezone.utc if zone == "Z" else _fixed_zone(zone)
        dt = dt.replace(tzinfo=tz).astimezone().replace(tzinfo=None)
    return (dt.year, dt.month, dt.day, dt.hour, dt.minute, dt.second)
