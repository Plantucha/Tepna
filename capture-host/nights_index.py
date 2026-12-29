# tepna-capture — nights_index.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""The NIGHTS index behind the monitor's Ledger and Capture pages: every night on the box, per analyzer —
what is on disk for it (bytes, files) and how many hours its primary stream covers.

READ-ONLY and DERIVED. Nothing here interprets a signal: a cell is the size of the files an analyzer
would ingest and the wall-clock span between the first and last stamp of its primary stream. "Hours"
is COVERAGE, not quality (§∅: an absent stream is `None`, never 0; a stream whose stamps cannot be read
carries `hours: None` beside its real byte count). The monitor turns a cell into a click that opens the
analyzer with exactly `files` loaded, so the file lists here ARE the ingest — keep them to what each
analyzer's own input accepts (the accept= of its file input), not to everything that mentions the node.

Two stamp layouts are read, both the Clock Contract's: the ISO `YYYY-MM-DDTHH:MM:SS…` every Polar /
sidecar file starts a row with, and the O2Ring vendor layout `HH:MM:SS DD/MM/YYYY` of `_SPO2.csv`
(`parseTimestamp` §2.4, DMY). An EDF's span is `records × record_duration` from its own header."""

from __future__ import annotations

import calendar as _cal
import collections
import collections.abc
import datetime as _dt
import fnmatch
import hashlib
import glob
import itertools
import json
import math
import os
import re
import threading
import stat
import time

import cpap_edf_writer
import nightqc

# analyzer -> (input globs relative to the night dir — `{ymd}` for the CPAP trees keyed by date —, the
# primary glob whose first→last stamp is the covered span). The list order is the ingest order.
# A pattern is one glob, or a tuple of ALTERNATIVE globs: the first alternative with files wins and the
# others are ignored for that night. The CPAP night exists twice on the box — `cpap/` is the SD-card set
# (BRP + PLD + SA2 + EVE + CSL) and `cpap-ble/` the BLE pull of the same session's BRP — and handing both
# to CPAPDex doubled the night (measured 2026-09-19: "14.3 h therapy · 2 sessions" for a 7.2 h night).
# One tree per night; the SD set when it is there, the BLE pull otherwise.
Pattern = str | tuple[str, ...]
CPAP_EDF: tuple[str, ...] = ("cpap/DATALOG/{ymd}/*.edf", "cpap-ble/DATALOG/{ymd}/*.edf")
CPAP_BRP: tuple[str, ...] = ("cpap/DATALOG/{ymd}/*_BRP.edf", "cpap-ble/DATALOG/{ymd}/*_BRP.edf")
# The clock companion (`cpap_clock_companion.FILENAME`) sits beside the EDFs of one date and is not an EDF, so
# `CPAP_EDF` never reached it and CPAPDex read the AS11's ~21 fast minutes as real time (board #10936). It
# is indexed like `CPAP_EDF`: the companion of the SAME tree the EDFs came from, never the other tree's.
CPAP_CLOCK: tuple[str, ...] = ("cpap/DATALOG/{ymd}/Tepna_CPAPCLOCK.json", "cpap-ble/DATALOG/{ymd}/Tepna_CPAPCLOCK.json")
COMPANIONS: dict[str, tuple[str, ...]] = {"CPAPDex": CPAP_CLOCK}
# A PRIMARY STREAM CAN BE A LIST OF ALTERNATIVES TOO, in the order the analyzer prefers them. The hours of a
# cell come from the FIRST alternative that gives a span. With one Verity glob as the primary, a night with
# no Verity (or with the header-only `_PPI.txt` a Verity often leaves) had bytes and no hours in three
# cells, and the page said "not measured yet" for good (board #23704, X3). Each list holds only streams
# that the node's own patterns already name.
PPG_PRIMARY: tuple[str, ...] = ("Polar_VeritySense_*_PPG.txt", "Wellue_O2Ring-S_*_PPG.txt")
PULSE_PRIMARY: tuple[str, ...] = ("Polar_VeritySense_*_PPI.txt", "Polar_H10_*_RR.txt")
MOTION_PRIMARY: tuple[str, ...] = (
    "Polar_VeritySense_*_ACC.txt",
    "Polar_H10_*_ACC.txt",
    "Wellue_O2Ring-S_*_ACCRAW.txt",
)
# THE CPAPDex HOURS ARE RECORDED HOURS, NOT A SPAN. The card writes one `_BRP.edf` for each mask session,
# and the sessions of one machine do not overlap, so the cell holds the SUM of their headers and
# `primaries` holds how many files that sum reads. Each other cell holds first row to last row of one file.
NODES: dict[str, tuple[tuple[Pattern, ...], Pattern | None]] = {
    "ECGDex": (
        ("Polar_H10_*_ECG.txt", "Polar_H10_*_ACC.txt", "Polar_H10_*_HR.txt", "Polar_H10_*_RR.txt"),
        "Polar_H10_*_ECG.txt",
    ),
    "OxyDex": (("Wellue_O2Ring-S_*_SPO2.csv",), "Wellue_O2Ring-S_*_SPO2.csv"),
    "PPGDex": (
        (
            "Polar_VeritySense_*_PPG.txt",
            "Polar_VeritySense_*_PPI.txt",
            "Wellue_O2Ring-S_*_PPG.txt",
            "Wellue_O2Ring-S_*_PPG2W.txt",
            # PpgDex reads the headband's optical channels out of the frame file
            "Muse_*_RAW.txt",
        ),
        PPG_PRIMARY,
    ),
    "PulseDex": (("Polar_VeritySense_*_PPI.txt", "Polar_H10_*_RR.txt"), PULSE_PRIMARY),
    "CPAPDex": ((CPAP_EDF,), CPAP_BRP),
    "MotionDex": (
        ("Polar_H10_*_ACC.txt", "Polar_VeritySense_*_ACC.txt", "Wellue_O2Ring-S_*_ACCRAW.txt"),
        MOTION_PRIMARY,
    ),
    "GlucoDex": ((), None),  # no CGM on the box — always absent, never a fabricated 0
    # HRVDex ingests Welltory CSV or an ECGDex EXPORT — never a raw Polar file (a raw RR.txt handed to
    # it is dropped without a word, measured 2026-09-20). The box holds neither, so like the
    # Integrator its cell is the raw input that reaches it through ECGDex. Unlike the Integrator, it is not a click.
    "HRVDex": (("Polar_H10_*_HR.txt", "Polar_H10_*_RR.txt", "Polar_VeritySense_*_PPI.txt"), "Polar_H10_*_RR.txt"),
    # The Muse S Athena raw frame file (capture.run_muse_athena). Its RUNS and SEAMS sidecars end in
    # `RAWRUNS` / `RAWSEAMS`, so this glob takes the frame file alone. No Muse file: the cell stays None.
    "EEGDex": (("Muse_*_RAW.txt",), "Muse_*_RAW.txt"),
    # The Integrator ingests NODE EXPORTS (ganglior.node-export JSON), which the box does not hold. Its
    # cell is the raw input a fold takes, and the monitor's click opens OverDex with those files: OverDex
    # runs each analyzer in the browser and fuses the exports with the Integrator's engine.
    "Integrator": (
        (
            "Polar_H10_*_ECG.txt",
            "Polar_VeritySense_*_PPG.txt",
            "Wellue_O2Ring-S_*_SPO2.csv",
            "Polar_*_ACC.txt",
            CPAP_EDF,
        ),
        "Polar_VeritySense_*_PPG.txt",
    ),
}
# EEGDex reads the Muse raw frame files of a night as one recording (`EEGDSP.ingestMuseRaw`), so its cell
# opens the app with the night loaded.
NOT_LOADABLE = frozenset({"HRVDex"})
# derived tools: eligible when every required input exists; they open with those inputs loaded
DERIVED: dict[str, tuple[str, ...]] = {
    # the hat's O2Ring corner is the ring's PULSE from its _SPO2.csv (sensor-trio-power-analysis.js role `o2`), not the
    # ring's raw PPG waveform — a ✓ must mean the tool can run, so the requirement names the file it reads
    "3 corner hat": ("Polar_H10_*_HR.txt", "Polar_VeritySense_*_PPG.txt", "Wellue_O2Ring-S_*_SPO2.csv"),
    "PAT": ("Polar_H10_*_ECG.txt", "Polar_VeritySense_*_PPG.txt"),
    # "PAT fused" needs a THIRD corner the plain PAT page does not: the finger leg and the hat are built
    # from the ring's RAW pleth, not its SpO2 CSV, so the requirement names `_PPG.txt` — the same rule the
    # hat entry above states ("a ✓ must mean the tool can run, so the requirement names the file it reads")
    # reaching a different file. A night with the ring's CSV but no raw pleth is PAT-eligible and NOT this.
    "PAT fused": ("Polar_H10_*_ECG.txt", "Polar_VeritySense_*_PPG.txt", "Wellue_O2Ring-S_*_PPG.txt"),
    # THE CLOCK PAGE READS THE PACKET LOGS AND NO SIGNAL (`clock-agreement-night.js`): one
    # `*_PMDARRIVAL.csv` holds the host stamp and the device stamp of each packet. One log is enough to
    # compare one device with the host. The page itself says that a pair needs two.
    "Clocks": ("*_PMDARRIVAL.csv",),
    # the heart rate around each scored breathing event (`event-response-night.js`) — see `DERIVED_CPAP` too
    "Event response": ("Polar_H10_*_RR.txt",),
    # the SpO2 during each stretch of high mask leak (`mask-leak-night.js`) — see `DERIVED_CPAP` too
    "Mask leak": ("Wellue_O2Ring-S_*_SPO2.csv",),
    # the breathing rate of three body signals beside the flow (`breathing-rate-night.js`). No one of the three is
    # required, so `DERIVED_ANY` holds them — see `DERIVED_CPAP` too
    "Breathing rate": (),
}
# A DERIVED TOOL WITH LEGS THAT STAND ALONE needs at least ONE of these. The page answers for each signal that the
# night holds and names the reason for each other one, so a night with the chest ECG and no chest movement can run it.
DERIVED_ANY: dict[str, tuple[str, ...]] = {
    "Breathing rate": ("Polar_H10_*_ACC.txt", "Polar_H10_*_ECG.txt", "Polar_VeritySense_*_PPG.txt"),
}
# WHAT A DERIVED TOOL ALSO NEEDS FROM THE CARD, as file-name ends. The card's tree is keyed by date and not by
# session, so these files are read from the CPAPDex cell. The clock file is a requirement and not a courtesy:
# without it the page cannot place an event or a leak on the other signal, and it refuses the night.
DERIVED_CPAP: dict[str, tuple[str, ...]] = {
    "Event response": ("_EVE.edf", "Tepna_CPAPCLOCK.json"),
    "Mask leak": ("_PLD.edf", "Tepna_CPAPCLOCK.json"),
    "Breathing rate": ("_BRP.edf", "Tepna_CPAPCLOCK.json"),
}
COLUMNS = tuple(NODES) + tuple(DERIVED)
# EVERY device's PACKET-ARRIVAL sidecar (writers.PmdArrivalLogWriter). Not an analyzer's ingest, so not a
# node's file list — a per-night field of its own that the monitor's PAT click hands over: PAT Feasibility's
# corrected lag re-times each leg on its own floor (route-PAT fix, 2026-09-27).
#
# 🔴 ONE WILDCARD, NOT A DEVICE ALLOWLIST, AND THE PREVIOUS COMMENT IS WHY. It read "the ring's sidecar
# carries no PMD stream PAT uses, so it is not listed" — TRUE when written, because the ring's sidecar held
# only `OXYLIVE_DURATION_S` rows. E11 (#3267) made it write one `PPG_FRAME` row per frame, and this list was
# not revisited: the sidecar existed, the worker could read it, and the monitor still handed over two files
# of three. PAT Feasibility then printed its "no arrival sidecar for the O2Ring — a capture from before the
# box restarted on it has none" branch for a night that HAS one (2026-10-04, 22,645 `PPG_FRAME` rows), which
# reads as a statement about the CAPTURE and was a statement about this tuple.
#
# An allowlist keyed on device NAME fails closed in the wrong direction: a device that gains a sidecar, or a
# new device, silently contributes nothing and the page explains the absence with a reason that is false. A
# sidecar is identified by what it IS — `*_PMDARRIVAL.csv`, the one name `PmdArrivalLogWriter` writes — so a
# device added later cannot fall out again. Deciding whether a given sidecar is USABLE belongs to the
# consumer, which already refuses by name (`ring-offset-never-advances`) rather than ignoring the file.
ARRIVAL: tuple[str, ...] = ("*_PMDARRIVAL.csv",)

# EVERY stream's VALIDITY sidecars (writers._RunSidecar, writers._SeamSidecar). Same shape and same
# reason as `ARRIVAL` above: not an analyzer's ingest, so not a node's file list, and the monitor's
# derived clicks hand them over. A page that solves a corner from a stream needs the stream's own
# statement of which spans are real — CLAUDE.md §∅: validity travels OUT OF BAND, and a consumer
# cannot null what it cannot distinguish.
#
# 🔴 ONE WILDCARD, BY THE WRITER'S OWN RULE, NOT A STREAM TABLE. `_RunSidecar` derives `<base>.txt` ->
# `<base>RUNS.txt` and `_SeamSidecar` derives `<base>SEAMS.txt`, both by rule and deliberately not by a
# per-stream table ("derived by rule rather than by a per-stream table that could fall behind",
# writers.py:1388). A glob keyed on a stream name would fall behind the same way the ring's arrival
# sidecar did: the file exists, the consumer reads it, and the monitor hands over a file set with a hole
# in it. These globs match the shape the writers produce, so a stream added later cannot fall out.
#
# These names cannot open a session: `_OPENS` is built from `NODES` alone, and a sidecar is in neither
# the node globs nor this field's reach into them.
SIDECAR: tuple[str, ...] = (
    "*RUNS.txt",
    "*RUNS.csv",
    "*SEAMS.txt",
    "*SEAMS.csv",
    # THE RING'S THREE OTHER COMPANIONS (Tern batch 13, N-1 and N-2; board #10940). OxyDex has a reader for
    # each, and the index published none: the per-CONNECT clock log, the pull's acquisition-evidence
    # envelope, and the live-frame file that alone carries the perfusion index.
    #
    # 🔴 OXYFRAME IS PER DEVICE AND PER SESSION, not box-wide: `capture.py` names it with `capture_filename`
    # (`Wellue_O2Ring-S_<id>_<stamp>_OXYFRAME.txt`), and `writers.BOX_WIDE_SIDECAR_TAGS` lists the tag as
    # "not device data" for the QC pass, which is a classification and not a naming claim. So the stamped
    # glob bands to its own recording like any session file.
    #
    # 🔴 PUBLISHED, NOT INGESTED. OxyDex reads an OXYFRAME file as a recording of its own (a semicolon
    # superset of the SpO2 CSV, `oxydex-dsp.js` DELIMITER), so handing it beside the night's SPO2.csv would
    # load one night twice: the doubling `CPAP_EDF` documents. The field names the file; no node's ingest
    # list and no click carries it.
    #
    # 🔴 THE ENVELOPE GLOB NAMES THE RING. `.meta.json` is written by at least four sites (per-stream envelopes
    # for the H10 and Verity, one per finished CPAP session, and a stampless `recording.meta.json`), and a bare
    # `*.meta.json` claimed all of them: 13 sidecars on a suite night where the comment named three files
    # (Heron's measurement on #6539). OxyDex reads the ring's; the other classes stay unpublished until a
    # reader needs them.
    "*_OXYFRAME.txt",
    "*_RTCLOG.csv",
    "Wellue_O2Ring-S_*.meta.json",
)


# 🔴 ONLY A FILE AN ANALYZER READS OPENS A SESSION. Every `NODES` glob, flattened, minus the date-keyed
# CPAP trees, which carry no session stamp. Any stamped name used to open one, so the ring's hourly
# `_RTCLOG.csv`, the host's `Tepna_<stamp>_LINK.csv` and an 86-byte `_PMDARRIVAL.csv` stub each made a
# recording with no node file in it. Measured 2026-10-31 on the box: a second 2026-10-31 row at 12:31
# from the ring's clock logs alone, every cell None (residue 2026-10-31-a-sidecar-stamp-opens-a-recording).
_OPENS: tuple[str, ...] = tuple(
    sorted(
        {
            g
            for globs, _ in NODES.values()
            for p in globs
            for g in ((p,) if isinstance(p, str) else p)
            if "{ymd}" not in g
        }
    )
)


def _opens_session(path: str) -> bool:
    """True when `path` is a regular, NON-EMPTY file that an analyzer reads.

    ∅ A 0-byte stream file holds no sample. `StreamWriter` flushes only from `_row`, so its header stays
    in the buffer until the first sample lands (NIGHT-IS-THE-RECORDING-2026-10-05 §④′). A Verity on its
    charger refuses every stream and leaves six such files per connect, and a session of them is a
    recording of nothing. A vanished file opens nothing either: it has no bytes to read."""
    if not any(fnmatch.fnmatchcase(os.path.basename(path), g) for g in _OPENS):
        return False
    try:
        st = os.stat(path)
    except OSError:
        return False
    return stat.S_ISREG(st.st_mode) and st.st_size > 0


# ── THE FOLDER IS NOT THE RECORDING (NIGHT-IS-THE-RECORDING-2026-10-05 §⑥) ────────────────────────
# A calendar folder holds every session whose stamp fell on that DATE, which is not one night's sleep:
# 2026-10-04 holds a 00:26 session (the night that began 10-03) AND a 22:00 one (the night that began
# 10-04) — measured, 18 files of two recordings. The monitor handed that whole folder to a page and the
# page had to re-group it, which is how `pat-three-corner` came to pick an ECG from one recording and a
# ring from another and compute a -14.94 h overlap (residue
# 2026-10-05-pat-three-corner-picks-the-biggest-file-per-device-and-straddles-recordings).
#
# So the index publishes the RECORDINGS beside the folder view. Grouping is `nightqc.night_band`, the same
# 18:00→10:00 band the verdict is scoped by (#3292/#3297), so a monitor click and a QC verdict cannot
# disagree about which sessions are one night. The folder-wide keys are UNCHANGED — this is a new field,
# not a new shape, because every existing reader of `files` would otherwise silently see a subset.
_SESSION_STAMP = re.compile(r"_(\d{8})_?(\d{6})(?:_|\.)")


def _band_date(edge: float) -> str:
    """A band edge's own `YYYY-MM-DD`, read in the FLOATING frame the edge is in.

    `fromtimestamp(edge)` without a zone resolves the edge THROUGH THE READER'S ZONE, and
    `nightqc._floating_band` returns floating seconds, so the naive form named a different day either
    side of the offset. It round-tripped correctly while the band was built naive-local too, which is
    why the pair hid: the same wrong frame on both sides gave the right components back. Residue
    `2026-10-12-the-night-band-mixes-a-floating-stamp-with-a-local-epoch`.

    This is the published night KEY, so the day it names is the thing a reader indexes by."""
    return _dt.datetime.fromtimestamp(edge, _dt.timezone.utc).strftime("%Y-%m-%d")


def session_epoch(name: str) -> float | None:
    """The FLOATING epoch of a capture filename's `YYYYMMDD[_]HHMMSS` session stamp, or None.

    ∅ None means "this name carries no session stamp", never a default time. The CPAP trees are keyed by
    DATE rather than by session and carry none, so they are reported unassigned rather than being filed
    under whichever band a fabricated stamp would have landed in.

    Anchored between separators for the same reason the monitor's own classifier is (`pat-feasibility.js`:
    a loose 8-then-6 scan grabs a device serial instead of the date), and accepting both layouts because
    the phone app writes `YYYYMMDD_HHMMSS` and the capture host the same 14 digits unseparated."""
    m = _SESSION_STAMP.search(os.path.basename(name))
    if not m:
        return None
    # 🔴 IT SAID FLOATING AND RETURNED A LOCAL EPOCH, found 2026-10-18 while moving the bands into the
    # floating frame. `.timestamp()` resolved the stamp through the READER'S ZONE, four hours off the
    # components the capture wrote on this box, and `recording_start` published that shifted clock as
    # "what a reader compares against the device's own screen". It hid because the band was naive local
    # too: two wrong frames that cancelled for membership, and only the published field showed it.
    # `floating_stamp_s` is nightqc's one conversion and owns the unreal-stamp case, so the try/except
    # that used to sit here belongs to it rather than to a second copy.
    return nightqc.floating_stamp_s(m.group(1) + m.group(2))


_ISO = re.compile(r"^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})")
_O2 = re.compile(r"^(\d{2}):(\d{2}):(\d{2}) (\d{2})/(\d{2})/(\d{4})")  # HH:MM:SS DD/MM/YYYY (DMY)
_NIGHT = re.compile(r"^\d{4}-\d{2}-\d{2}$")


_ISO_SUBSEC = re.compile(r"^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?)")


def parse_host_stamp(line: str) -> _dt.datetime | None:
    """`parse_stamp`'s zone discipline with the SUB-SECOND digits kept — for readers that measure with it.

    ⚠️ A ZONED STAMP IS LEGAL AND MUST LAND ON THE SAME FLOATING TIME AS ITS ZONELESS TWIN (Clock
    Contract §2 rule 2: the zone is authoritative for the offset, and `tMs` is the components AS WRITTEN).
    `parse_stamp` already gets this right, by accident of anchoring at second precision — its `_ISO` group
    stops before any `+02:00`, so `fromisoformat` never sees a zone and never returns an AWARE datetime.
    A reader that calls `datetime.fromisoformat(cell)` directly does not: it gets an aware value for a
    zoned row, a naive one otherwise, and then any comparison between them raises `TypeError: can't
    compare offset-naive and offset-aware datetimes`. In `solid_night_inputs` that TypeError escaped the
    `except ValueError` beside it, and the poller's catch turned it into a night with NO verdict — which
    §3.1 then reads as unassessed.

    So why not just call `parse_stamp`? It truncates at the second, and its callers measure in HOURS where
    that is noise. `residual_scan` measures a batch residual "quantised to the host stamp's OWN 1 ms
    resolution", so for it the milliseconds are the signal. Two readers, two precisions, ONE zone rule —
    hence a sibling rather than a widened `parse_stamp`, which would silently add microseconds to every
    existing caller.

    The offset itself is deliberately NOT returned: no consumer of this function reads it, and inventing a
    field nothing consumes is worse than naming the omission. A reader that needs the zone should take it
    from the raw cell, which is retained by every caller here."""
    m = _ISO_SUBSEC.match(line)
    if m:
        try:
            return _dt.datetime.fromisoformat(m.group(1))
        except ValueError:
            return None
    return parse_stamp(line)


def parse_stamp(line: str) -> _dt.datetime | None:
    """The row's stamp in the two layouts the box writes, or None — never a fabricated time.

    Second precision, and zone-safe because `_ISO` stops before one — see `parse_host_stamp` above, which
    keeps the sub-second digits for readers that measure with them and states the shared rule."""
    m = _ISO.match(line)
    if m:
        # A STAMP OUT OF RANGE IS NO STAMP, in this layout as in the ring's below. `_ISO` matches digits and
        # not a calendar, so `22:61:00` reached `fromisoformat` and its ValueError left `_session_spans`,
        # which no caller holds: one bad row took the full list of nights with it (board #23704, X4).
        try:
            return _dt.datetime.fromisoformat(m.group(1))
        except ValueError:
            return None
    m = _O2.match(line)
    if m:
        hh, mm, ss, d, mo, y = (int(x) for x in m.groups())
        try:
            return _dt.datetime(y, mo, d, hh, mm, ss)
        except ValueError:
            return None
    return None


def _floating_of(d: "_dt.datetime") -> float:
    """A stamp's own components as FLOATING seconds — `timegm`, never `timestamp()`.

    Clock Contract §1: the components are read as written and resolved through no zone, so the same
    characters give the same number in every reader's zone. `.timestamp()` is the defect this exists to
    keep out of the module (`session_epoch` carried it until 2026-10-18)."""
    return float(_cal.timegm(d.timetuple())) + d.microsecond / 1e6


def _tail_stamp(path: str, tail_bytes: int = 4096, strict: bool = False) -> "_dt.datetime | None":
    """The LAST stamped row's own clock, from one tail read — or None when no row in the tail carries one.

    `strict=True` raises the `OSError` of a file that cannot be read, for the caller that would keep the
    None: a failed read is not a file without a stamp.

    ONE TAIL WALK, TWO CALLERS: `span_hours` differences it against the head, and `cached_row_end` takes
    it as the session's end when the file has no host column. A second copy of a backward walk is the
    thing this module already refused for `floating_stamp_s`.

    ⚠️ THE ROW'S OWN CLOCK IS NOT ALWAYS THE HOST'S. For every stream the box writes, and for a Polar
    Sensor Logger export, the leading column IS the phone stamp. The ring's CSV carries the RING's clock
    (`_O2`), which the phone sets and which drifts from it by seconds — immaterial against
    `nightqc._SESSION_GAP_SEC` at 3600 s, and stated rather than assumed. `cached_row_end` prefers the
    named host column and reaches this only when there is none."""
    try:
        with open(path, "rb") as fh:
            fh.seek(0, os.SEEK_END)
            size = fh.tell()
            fh.seek(max(0, size - tail_bytes))
            tail = fh.read().decode("utf-8", "replace").splitlines()
    except OSError:
        if strict:
            raise
        return None
    for text in reversed(tail):
        got = parse_stamp(text)
        if got:
            return got
    return None


def span_ends(path: str, head_lines: int = 20, tail_bytes: int = 4096) -> tuple[float, float] | None:
    """The first and last stamped rows of a text stream as FLOATING seconds, reading only the head and the
    tail — a 400 MB ECG file costs two small reads. None when either end has no stamp (an empty or
    header-only file, a layout this does not know) or the last row is earlier than the first one."""
    try:
        with open(path, "rb") as fh:
            first = None
            for ln in (fh.readline() for _ in range(head_lines)):
                # NO `if ln` GUARD. At EOF `readline` gives b"", which decodes to "" and parses to None —
                # the same answer the guard produced, so the guard was a branch no input could separate
                # and the mutation gate named it as one (`x_span_hours__mutmut_13`, 2026-10-20). The EOF
                # exit is the `not ln` below, which is reachable and tested.
                first = parse_stamp(ln.decode("utf-8", "replace"))
                if first or not ln:
                    break
            if first is None:
                return None
    except OSError:
        return None
    last = _tail_stamp(path, tail_bytes)
    if last is None or last < first:
        return None
    return _floating_of(first), _floating_of(last)


def span_hours(path: str, head_lines: int = 20, tail_bytes: int = 4096) -> float | None:
    """Hours between the two ends that `span_ends` reads, or None where it gives none."""
    ends = span_ends(path, head_lines, tail_bytes)
    return round((ends[1] - ends[0]) / 3600.0, 2) if ends and ends[1] > ends[0] else None


def edf_hours(path: str) -> float | None:
    """`records × record duration` from the EDF header (bytes 236–252) — the file's own account of its
    span. None for an unreadable header or a non-positive product."""
    try:
        with open(path, "rb") as fh:
            hdr = fh.read(256)
        n = int(hdr[236:244])
        dur = float(hdr[244:252])
    except (OSError, ValueError):
        return None
    hours = n * dur / 3600.0
    return round(hours, 2) if hours > 0 else None


# ── FRAGMENTS + COVERAGE: the span hides a torn night ─────────────────────────────────────────────────
# 2026-09-20 and 2026-09-17 both read "6.1 h" while the 09-20 H10 held 41 % of its samples — the link had
# dropped 151 times (the not-worn power drop on a dry strap) and first→last span cannot see that. So the
# primary stream also reports how many CONTIGUOUS stretches it holds and what fraction of the span they
# cover: a gap is a step of more than GAP_S between consecutive stamps (BLE delivers ~1 s buffers, so 2 s
# is above any normal arrival jitter and below any reconnect), fragments = gaps + 1, coverage =
# 1 − Σgaps / span. The gap threshold is RELATIVE to the stream's own delivery cadence — max(GAP_S,
# 5 × the 95th-percentile step over the first 2 000 rows, THE HEAD'S OWN HOLES REMOVED FIRST) — because
# "consecutive rows" arrive very
# differently per stream: ECG/PPG in ~1 s BLE buffers, the ring's CSV at 1 Hz, the Verity PPI in ~5 s
# batches that share one stamp (a fixed 2 s cut read that stream as 4 434 fragments at 0 % coverage,
# and the ring's one-sample hiccups as 40). A reconnect is ≥ 90 s, far above any of them.
# That is a pass over every stamp, seconds per night, so results are cached per file
# (keyed on size + mtime — a captured file never changes, only grows) in `<root>/run/`, and a request
# computes only what fits in its time budget; the rest reads `pending` and the page asks again.
GAP_S = 2.0
# ── A HOLE MUST NOT SET THE CUT THAT WAS MEANT TO FIND IT ─────────────────────────────────────────────
# `_cadence_gap` took its p95 over EVERY step in the head, holes included. So a stream whose holes are
# more than 5 % of its steps put a hole AT the p95, and 5 × a hole is wider than any hole: 60 bursts of
# 19 rows, each followed by a 30 s hole, read `gap_s` 155 s and `fragments: 1, coverage: 1.0` over a
# stream that holds 37 % of its span. `coverage` then stays above the 0.95 that buys the wear read, so
# the torn night also went unexplained (Tern N-3, board #10940, measured 2026-12-01).
# The cadence is now read from the head WITHOUT its own holes, in three declared steps:
#   · a step of 0 s states no cadence — a Verity PPI batch shares one stamp — so the centre is taken
#     over the NONZERO steps only, and a head of nothing but zeros holds the floor (§∅);
#   · the centre is their p25, which survives a head up to three quarters holes, where a median does
#     not: alternate 1 s and 100 s steps put a 100 s hole at the median;
#   · a step above `_HOLE_K` × that centre is a hole, not this stream's cadence, and is dropped.
# The cut is then 5 × the p95 of what is left, floored at `GAP_S` as before. Every real stream keeps its
# old cut, because none of them holds a hole in its head: ECG 0.008 s → the floor, the ring's CSV at
# 1 Hz → 5 s, the Verity PPI at 5 s → 25 s.
_HOLE_K = 5.0
_MIN_STEPS = 20
_CACHE_NAME = "nights-index-cache.json"
# 🔴 EVERY KEY `stream_stats` PUBLISHES, AND THE CACHE KEY CARRIES ITS FINGERPRINT. #3233 added `gaps_s`
# to the stats dict and `night_entry` reads it unconditionally — correctly, because the magnitude exists
# and publishing null for it would be absence-as-value in reverse. But the per-file key was size+mtime
# only, and a captured file that has stopped growing never changes either, so every entry the pre-#3233
# build wrote for a FINISHED night stayed a hit while lacking the key. `/api/nights` raised
# `KeyError: gaps_s` and the Vigil Nights page read "no nights on disk" for about 3.5 days (owner report
# 2026-10-03; the box's `/api/nights` had been returning that since at least 09-30 06:00).
#
# The fingerprint makes an entry whose SHAPE this reader does not produce a MISS, so it is recomputed
# from the file on disk rather than read as a night with a missing magnitude. It is derived from the key
# set rather than hand-bumped: a version number someone has to remember to raise is the same defect
# waiting for the next key, and `test_the_declared_stats_shape_is_what_stream_stats_actually_returns`
# reds the suite if a key is added here or there without the other.
_STATS_KEYS = frozenset({"fragments", "coverage", "gaps_s", "span_s", "gap_s", "reason"})
_STATS_SHAPE = hashlib.sha256("\0".join(sorted(_STATS_KEYS)).encode()).hexdigest()[:8]
_cache: dict[str, dict] = {}
_cache_loaded_from: str | None = None
#: `(inode, size, mtime)` of the cache file that `_cache` last read or wrote. The filler (`nights_rows.py`)
#: and the web server are two processes with one file, so each reads what the other wrote before it answers.
_cache_seen: tuple[int, int, int] | None = None
#: Each request for the nights list runs in its own worker thread, and all of them share `_cache` and one
#: temporary file. A load or a save holds this lock for its whole length.
_cache_lock = threading.Lock()
# The span-end cache lives in the same file under its own prefix, because `cached_stats` writes a
# relpath's WHOLE entry and would drop a second payload parked inside it.
_END_PREFIX = "end:"
#: The holes of a file that a cell joins (`cached_stretches`), beside its `cached_stats` entry.
_HOLES_PREFIX = "holes:"


def _cache_path(captures: str) -> str:
    return os.path.join(os.path.dirname(captures.rstrip("/")), "run", _CACHE_NAME)


def _cache_merge(path: str) -> None:
    """Take the entries of the cache file into `_cache` when another process wrote it. The caller holds the
    lock. An entry that is only in memory stays, and an entry whose file moved on is a miss at its key.

    Two processes that save at the same moment can lose an entry of one of them. A lost entry costs one new
    compute and gives no incorrect figure."""
    global _cache_loaded_from, _cache_seen
    if _cache_loaded_from != path:
        _cache.clear()
        _cache_loaded_from, _cache_seen = path, None
    try:
        st = os.stat(path)  # before the read: a write between the two shows as a change at the next call
        seen = (st.st_ino, st.st_size, st.st_mtime_ns)
        if seen == _cache_seen:
            return
        with open(path, encoding="utf-8") as fh:
            data = json.load(fh)
    except (OSError, ValueError):
        return
    _cache_seen = seen
    if isinstance(data, dict):
        _cache.update(data)


def _cache_load(captures: str) -> None:
    with _cache_lock:
        _cache_merge(_cache_path(captures))


def _cache_save(captures: str) -> None:
    global _cache_seen
    path = _cache_path(captures)
    with _cache_lock:
        _cache_merge(path)  # or this save would drop each entry that the other process added
        # A reader adds its entry with no lock, and the encoder walks the dictionary in Python. So the
        # encoder gets a copy: `dict.copy()` is one step that another thread cannot interrupt.
        snapshot = _cache.copy()
        try:
            os.makedirs(os.path.dirname(path), exist_ok=True)
            tmp = f"{path}.{os.getpid()}.tmp"  # a name for each process: two of them can save at one time
            with open(tmp, "w", encoding="utf-8") as fh:
                json.dump(snapshot, fh)
            st = os.stat(tmp)
            os.replace(tmp, path)
            _cache_seen = (st.st_ino, st.st_size, st.st_mtime_ns)
        except OSError:
            pass  # a cache that cannot be written is recomputed next time, not an error


def _row_seconds(line: str, iso: bool) -> float | None:
    """Seconds since midnight from a row's stamp, by SLICE — a regex per row costs 10× on a 3 M-row file.
    ISO rows carry `YYYY-MM-DDTHH:MM:SS.mmm`, the ring's CSV `HH:MM:SS DD/MM/YYYY`."""
    try:
        if iso:
            return int(line[11:13]) * 3600 + int(line[14:16]) * 60 + float(line[17:23])
        return int(line[0:2]) * 3600 + int(line[3:5]) * 60 + int(line[6:8])
    except ValueError:
        return None


# A STEP BACK OF THE HOST CLOCK IS A CLOCK SEAM (Tern NI-2, #27555). The stamps on its two sides are not on
# one axis, so a span over them measures nothing: a stream of 2 h whose clock went back 1 h published
# `hours: 1.0, coverage: 1.0`. The owner's rule of 2026-09-17 decides it: a discontinuity refuses with its
# own name. A step of 60 s or less moves `hours` by less than 0.02, and rows of two batches can overlap, so
# it refuses nothing. A step FORWARD stays a hole, because the host column alone cannot tell the two apart.
SEAM_BACK_S = 60.0


def _row_midnight(day: str) -> float | None:
    """The floating second of 00:00 on a row's own date, from the date text alone: `YYYY-MM-DD`, or the
    ring's `DD/MM/YYYY`. None for a text that names no calendar day."""
    try:
        return _floating_of(_dt.datetime.strptime(day, "%d/%m/%Y" if "/" in day else "%Y-%m-%d"))
    except ValueError:
        return None


def _cadence_steps(steps: list[float]) -> list[float]:
    """The head's steps WITHOUT its own holes, sorted — the subset that states delivery cadence.

    A step of 0 s carries no cadence, so it is read out first. Of what is left the p25 is the centre,
    and a step above `_HOLE_K` × the centre is a hole. `[]` when fewer than `_MIN_STEPS` survive either
    cut: that is too little to know the cadence, and the caller then holds its floor (§∅)."""
    nz = sorted(s for s in steps if s > 0)
    if len(nz) < _MIN_STEPS:
        return []
    centre = nz[int(0.25 * len(nz))]
    kept = [s for s in nz if s <= _HOLE_K * centre]
    return kept if len(kept) >= _MIN_STEPS else []


def _cadence_gap(path: str, head_rows: int = 2000, floor: float = GAP_S) -> float:
    """The gap threshold for this stream: max(floor, 5 × p95 of the inter-row steps over the head, the
    head's own holes removed by `_cadence_steps` first). An `OSError` leaves this function: the floor for a
    file nobody read is a cut that `cached_stats` would keep."""
    steps: list[float] = []
    prev: float | None = None
    iso: bool | None = None
    with open(path, encoding="utf-8", errors="replace") as fh:
        for line in fh:
            if iso is None:
                if _ISO.match(line):
                    iso = True
                elif _O2.match(line):
                    iso = False
                else:
                    continue
            t = _row_seconds(line, iso)
            if t is None:
                continue
            if prev is not None and t >= prev:
                steps.append(t - prev)
            prev = t
            if len(steps) >= head_rows:
                break
    kept = _cadence_steps(steps)
    if not kept:  # too few rows to know the cadence: the floor is the honest cut
        return floor
    # The p95 position needs no clamp: `_cadence_steps` returns at least `_MIN_STEPS` steps or
    # nothing at all, and int(0.95 · n) <= n - 1 holds for every n >= 20. A clamp here would be dead
    # code, and dead code is a branch no test can reach.
    return max(floor, 5.0 * kept[int(0.95 * len(kept))])


def stream_stats(path: str, gap_s: float | None = None, holes: list[list[float]] | None = None) -> dict | None:
    """{fragments, coverage, gaps_s, span_s, gap_s, reason} for a stamped text stream — one pass over its
    stamps. None when the stream has no readable stamps. Each row counts from the midnight of its OWN date,
    so a night over midnight, a hole of any length and a file of two days need no wrap rule. `gap_s`
    defaults to the stream's own cadence threshold (`_cadence_gap`). An `OSError` leaves this function: a
    file that cannot be read is not a stream without stamps (Tern NI-3, #27555).

    `reason` is None, or `clock-seam` when a stamp goes back by more than `SEAM_BACK_S`. Then each figure
    over the span is None too, because no span holds over two axes.

    `gaps_s` IS THE MAGNITUDE `coverage` THROWS AWAY, and that is why it is returned (§∅). `coverage` is
    `1 - gaps/span` rounded to 3 dp, so on a long stream it rounds a real hole to nothing: 09-28's ECGDex
    reads `fragments: 2, coverage: 1.0` over 6.77 h, and `(1 - 1.000) * span` recovers 0 s rather than the
    seconds actually lost. A consumer then has a count with no magnitude — "2 fragments" reads as damage
    where "2 fragments, 11 s of 6.77 h" reads as the non-finding it is. The seconds were measured in this
    same loop and discarded by the rounding; returning them costs nothing and is the only way the surface
    can state a bound beside its count.

    `holes` receives the two ends of each hole, for `cached_stretches`."""
    if gap_s is None:
        gap_s = _cadence_gap(path)
    frags = 1
    gaps = 0.0
    first: float | None = None
    prev: float | None = None
    iso: bool | None = None
    midnights: dict[str, float | None] = {}
    with open(path, encoding="utf-8", errors="replace") as fh:
        for line in fh:
            if iso is None:
                if _ISO.match(line):
                    iso = True
                elif _O2.match(line):
                    iso = False
                else:
                    continue
            clock = _row_seconds(line, iso)
            # Each date text is parsed one time, so a long stream pays for one parse per day.
            text = line[:10] if iso else line[9:19]
            if text not in midnights:
                midnights[text] = _row_midnight(text)
            midnight = midnights[text]
            if clock is None or midnight is None:
                continue
            t = midnight + clock
            if prev is None:
                first = t
            elif t < prev - SEAM_BACK_S:
                return {
                    "fragments": None,
                    "coverage": None,
                    "gaps_s": None,
                    "span_s": None,
                    "gap_s": round(gap_s, 2),
                    "reason": "clock-seam",
                }
            elif t - prev > gap_s:
                frags += 1
                gaps += t - prev
                if holes is not None:
                    holes.append([prev, t])
            prev = t
    if first is None or prev is None or prev <= first:
        return None
    span = prev - first
    return {
        "fragments": frags,
        # 🔴 THE DENOMINATOR IS THIS FILE'S OWN FIRST→LAST SPAN, NEVER THE NIGHT. `coverage` says what
        # share of the span it measured holds rows, so a file that starts at 02:00 and ends at 04:00
        # reads 1.0 over a 10 h night. `_cell_figures` joins the files that
        # one device wrote in a night and counts the time between them (Tern N-4, #10940).
        "coverage": round(max(0.0, 1.0 - gaps / span), 3),
        # the summed over-threshold gap, unrounded past 1 dp — see the docstring: `coverage` cannot be
        # inverted back to it once rounded, so it travels on its own or not at all.
        "gaps_s": round(gaps, 1),
        "span_s": round(span, 1),
        "gap_s": round(gap_s, 2),
        "reason": None,
    }


def cached_stats(captures: str, path: str, deadline: float | None) -> tuple[dict | None, bool]:
    """(stats, pending). Cached by relpath + size + mtime; computed now if the deadline allows, else pending.

    An `OSError` WRITES NOTHING (Tern NI-3, #27555). The key is size + mtime, and a finished file never
    changes either, so a None kept from one failed read stayed the answer after the file was readable."""
    _cache_load(captures)
    rel = os.path.relpath(path, captures)
    try:
        st = os.stat(path)
    except OSError:
        return None, False
    key = f"{st.st_size}:{st.st_mtime_ns}:{_STATS_SHAPE}"
    hit = _cache.get(rel)
    if hit and hit.get("key") == key:
        return hit.get("stats"), False
    if deadline is not None and time.monotonic() > deadline:
        return None, True
    try:
        stats = stream_stats(path)
    except OSError:
        return None, False
    _cache[rel] = {"key": key, "stats": stats}
    _cache_save(captures)
    return stats, False


def cached_stretches(captures: str, path: str, deadline: float | None) -> tuple[dict | None, bool]:
    """`({stats, holes}, pending)`: `cached_stats` with the two ends of each hole, for the files that a cell
    must join. It has its own entry, so the finished files that no join needs keep the one they have. None
    with no pending is a file that cannot be read, and it is not kept."""
    _cache_load(captures)
    rel = _HOLES_PREFIX + os.path.relpath(path, captures)
    try:
        st = os.stat(path)
    except OSError:
        return None, False
    key = f"{st.st_size}:{st.st_mtime_ns}:{_STATS_SHAPE}"
    hit = _cache.get(rel)
    if hit and hit.get("key") == key:
        return hit, False
    if deadline is not None and time.monotonic() > deadline:
        return None, True
    holes: list[list[float]] = []
    try:
        stats = stream_stats(path, holes=holes)
    except OSError:
        return None, False
    entry = {"key": key, "stats": stats, "holes": holes}
    _cache[rel] = entry
    _cache_save(captures)
    return entry, False


def cached_row_end(captures: str, path: str, read: bool = True) -> float | None:
    """The file's LAST HOST STAMP as FLOATING seconds, cached by size + mtime — or None when it has none.

    🔴 THIS IS THE SPAN END AS A MEASUREMENT, and `_floating_mtime` is what it replaces. The stamp is
    read as written and resolved through no zone at all (`nightqc.file_last_row_floating_s`), so one file
    gives one end on the capture box, on a laptop and in CI. Measured over the 27-night Aug-2026 tree:
    5585 of 7025 stamped files carry one, and 1622 of 1794 sessions have at least one file that does.

    ⚠️ A `None` IS CACHED TOO, and that is most of why this is cached at all. A file with no
    `Phone timestamp` column never grows one, so the 1440 that cannot answer would be re-read on every
    pass. Cold the read costs 12.2 ms per file (85.9 s over that tree, seek-bound); warm, 0.62 ms (4.4 s).
    `_session_spans` writes the cache once per pass rather than once per file.

    The key omits `_STATS_SHAPE`: this payload is one number with no shape to drift, and it sits under its
    own prefix so `cached_stats`' whole-entry write cannot clobber it.

    `read=False` answers from the cache alone and never opens the file — `_session_spans` passes it once
    its caller's budget is spent, so a file an earlier call already measured still counts."""
    _cache_load(captures)
    rel = _END_PREFIX + os.path.relpath(path, captures)
    try:
        st = os.stat(path)
    except OSError:
        return None  # vanished or unreadable: it carries no end, and the caller's fallback names what it used
    key = f"{st.st_size}:{st.st_mtime_ns}"
    hit = _cache.get(rel)
    if hit and hit.get("key") == key:
        return hit.get("end")
    if not read:
        return None  # `read=False` is the budget-exhausted pass: answer from the cache or not at all
    try:
        end = nightqc.file_last_row_floating_s(path, strict=True)
        got = None if end is not None else _tail_stamp(path, strict=True)
    except OSError:
        return None  # nothing was read, so nothing is kept: the next pass reads the file again (NI-3, #27555)
    if got is not None:
        # THE ROW'S OWN LEADING STAMP, for a stream with no `Phone timestamp` column at all — the ring's
        # CSV is 224 files of the Aug-2026 tree and voted on nothing before this. Still floating, still
        # no zone, and `_tail_stamp` states which clock it is.
        end = _floating_of(got)
    _cache[rel] = {"key": key, "end": end}
    return end


# ── ONE NIGHT IS ONE RECORDING, AND A RECORDING CROSSES MIDNIGHT ────────────────────────────────────
#
# 🔴 THE DEFECT (owner report 2026-10-09→10): the Nights page split ONE night across TWO rows whenever
# the Polar streams started after midnight. The night of 10-09→10-10 is one recording — ring at 21:25 in
# folder 2026-10-09, Verity at 01:47 and H10 at 01:50 in folder 2026-10-10 — and the page showed
# 10-09 (OxyDex + CPAPDex) and 10-10 (the five Polar nodes, plus an OxyDex "0 kB / ?" cell) as two
# nights. Nothing was wrong with the capture; the LISTING grouped by folder.
#
# THE RULE IS THE JUDGE'S, NOT A SECOND DEFINITION OF IT. `solid_night_inputs` already carries the
# owner's ruling (its header, #3297): "A RECORDING is the maximal chain of sessions separated by less
# than `nightqc._SESSION_GAP_SEC`, CLIPPED TO THE NIGHT BAND it begins in", where MEMBERSHIP (is the
# session's START inside the band?) decides the folder set and TRUNCATION bounds the span. So this module
# asks `recording_scope` which folders a night spans and `in_band` which files belong, rather than
# restating either — the one thing `NIGHT-IS-THE-RECORDING-2026-10-05-BRIEF` §④(b) asks for.
#
# ⚠️ AND THE FOLDER BOUNDARY DOES NOT MOVE. `writers.py:766` records why a session's files must stay in
# their start-date folder (`resumable_set` already searches the previous folder for exactly this), so
# `night_dir()`, the folder names and the filenames are untouched. Only the LISTING's grouping changes.
#
# ⚠️ WHAT THIS DOES NOT DO, AND WHY IT IS NOT AN OVERSIGHT: it does not separate a MORNING DAYTIME
# session from the night it shares a band with. Measured: `night_band` for 10-09 is
# `[10-09 18:00, 10-10 10:00)`, so the ring's 09:18 daytime session on 10-10 falls INSIDE 10-09's band —
# the brief's claim (§④) that a 09:52 session "falls in no band" does not hold against the
# implementation, and §⑤ lists the daytime session as one of "two cases the ruling does not yet cover",
# asking "Where does it go, and is it judged at all?".
#
# Separating it needs a rule nobody has given yet, and the obvious one is wrong. A first attempt chained
# sessions by START with `nightqc._SESSION_GAP_SEC` and classified later chains as daytime — which
# CLASSIFIED THE NIGHT'S OWN POLAR SETS AS DAYTIME, because the ring started 21:25 and the H10 at 01:50,
# 4 h 22 m later, while the Polar sessions begin INSIDE the ring's 5.8 h recording. A wear gap is
# END-to-START, and this module has no session end: `session_epoch` reads the start from the NAME, and an
# end would need each file's last row stamp (`span_hours`, I/O per file against this function's deadline)
# or its mtime, which `in_band`'s own docstring warns is the last write and may fall in the next band.
# So the morning session's bytes still merge into the night's cells here, visibly — its files are named in
# the cell's `files` list, and the primary pick is `max(..., key=getsize)`, so the night's own file still
# drives `hours` and the stats. That is a narrower wrong than either guessing a rule or shipping one
# measured to mis-split the night.


def _expand_recording(dirs: list[str], band, pattern: str) -> list[str]:
    """A FOLDER-RELATIVE capture pattern over the recording's folder set, admitted by band.

    🔴 IT TAKES NO `root`, AND THAT IS THE POINT. `root` is read only on the root-relative branch, so
    every caller that can only ever pass a folder-relative pattern was handing over a parameter it could
    not use — and the gate named four `root → None` survivors that NO INPUT could distinguish for exactly
    that reason (`_recording_files`, both `night_entry` sites, and `_expand_alt`'s plain-string branch).
    Measured before splitting: `ARRIVAL` and all three `DERIVED` pattern sets are entirely
    folder-relative — not one contains `/` — and the CPAP trees reach `_expand` only through the
    tuple/`pick` branches, never as a plain string. A parameter a call site cannot reach is a mutant site
    for nothing."""
    import solid_night_inputs as _si  # cycle named in `_expand`

    return sorted(
        p for d in dirs for p in glob.glob(os.path.join(d, pattern)) if os.path.isfile(p) and _si.in_band(p, band)
    )


def _scope_parts(night_dir: str, scope: dict | None) -> tuple[list[str], tuple[float, float] | None]:
    """`(dirs, band)` — the ONE place a scope (or its absence) becomes an enumeration.

    🔴 IT EXISTS BECAUSE `night_dir` WAS A FALLBACK, AND A FALLBACK IS A MUTANT NOBODY CAN KILL. With
    `dirs = (scope or {}).get("dirs") or [night_dir]` inlined at the call sites, `night_dir → None`
    survived three times over: whenever a scope carries dirs — which is every call `night_entry` makes
    for a real night — the parameter is never read. Resolved once here, the enumeration takes only what
    it uses, and the degrade for a folder that names no band (`scope is None` ⇒ this folder alone, no
    band filter, exactly as documented) is stated in one place instead of three."""
    # 🔴 `scope.get("ok")` IS THE LOAD-BEARING HALF, and it is not cosmetic: a REFUSED scope still
    # carries a `band` (the two-folder tripwire computes one before refusing), so trusting it would
    # filter this folder's files by a band the judgement declined to use — admitting a band filter on the
    # strength of a scope that said "do not judge me". A refusal degrades to this folder, unfiltered.
    if scope and scope.get("ok"):
        return (scope.get("dirs") or [night_dir]), scope.get("band")
    return [night_dir], None


def _folder_days(ymd: str) -> list[str]:
    """`[ymd, the day after]`, the two DATALOG folders that can hold sleep day `ymd`. A name that is not
    a date reads its own folder alone."""
    try:
        nxt = _dt.datetime.strptime(ymd, "%Y%m%d").date() + _dt.timedelta(days=1)
    except ValueError:
        return [ymd]
    return [ymd, nxt.strftime("%Y%m%d")]


def _expand(root: str, night_dir: str, pattern: str, scope: dict | None = None) -> list[str]:
    ymd = os.path.basename(night_dir).replace("-", "")
    if "/" in pattern:
        # A ROOT-RELATIVE, DATE-KEYED TREE (the CPAP trees) — left exactly as it was. These carry no
        # session stamp at all (`session_epoch` returns None for them and says why), so there is no start
        # to judge membership by, and globbing them across a second date would file one day's tree under
        # another night on the strength of a guess.
        #
        # 🔴 EXCEPT THAT THE FILE NAME CARRIES THE SESSION START, and the folder can be one day late. The
        # stream writer keyed its folder by calendar date until 2026-11-07, so a 01:00 session sits in
        # folder D+1. Both folders are read, and each file goes to the sleep day its own stamp names
        # (`cpap_edf_writer.datalog_night`). A file with no stamp stays with its folder.
        return sorted(
            p
            for day in _folder_days(ymd)
            for p in glob.glob(os.path.join(root, pattern.format(ymd=day)))
            if os.path.isfile(p) and (cpap_edf_writer.datalog_night(p) or day) == ymd
        )
    dirs, band = _scope_parts(night_dir, scope)
    return _expand_recording(dirs, band, pattern)


def _expand_alt(
    root: str, night_dir: str, pat: Pattern, pick: int | None = None, scope: dict | None = None
) -> tuple[list[str], int | None]:
    """A plain glob expands as is (index None). Alternatives expand to the FIRST one with files and its
    index — or, with `pick`, to exactly that alternative, so a primary reads from the tree the files came from."""
    if isinstance(pat, str):
        # A PLAIN-STRING PATTERN IS ALWAYS FOLDER-RELATIVE here (the date-keyed CPAP trees arrive as a
        # TUPLE of alternatives and take the branches below), so this one needs no `root` — which is why
        # `_expand(None, ...)` survived the gate on this line.
        dirs, band = _scope_parts(night_dir, scope)
        return _expand_recording(dirs, band, pat), None
    if pick is not None:
        return _expand(root, night_dir, pat[pick], scope), pick
    for i, p in enumerate(pat):
        got = _expand(root, night_dir, p, scope)
        if got:
            return got, i
    return [], None


# THE HOST'S OWN CLOCK LOG, one for the box and not one for a device (`Tepna_<stamp>_CLOCK.csv`). Its stamp
# is the start of the DAEMON, so the band rule for a session file does not fit it: the log that covers the
# evening can start in the morning. It is a field of its own for that reason, and no recording owns it.
HOST_CLOCK = "Tepna_*_CLOCK.csv"


def _host_clock_files(night_dir: str, scope: dict | None) -> list[str]:
    """The host clock logs that can cover this night, in time order.

    A log runs from its stamp to the next daemon start or to midnight. So the night needs each log that
    starts in its band, and also the LAST one that starts before the band. The folder of the night is its
    first one, so that log is of the same date. A folder that names no band gives each log it holds."""
    dirs, band = _scope_parts(night_dir, scope)
    every = sorted(
        (t, p) for d in dirs for p in glob.glob(os.path.join(d, HOST_CLOCK)) if (t := session_epoch(p)) is not None
    )
    if band is None:
        return [p for _t, p in every]
    begin, end = band
    before = [p for t, p in every if t < begin]
    return before[-1:] + [p for t, p in every if begin <= t < end]


def _recording_files(night_dir: str, pattern: str, scope: dict | None, stamps: frozenset[float] | None) -> list[str]:
    """The recording's files for one pattern — the scope's folders, admitted by band and by chain.

    🔴 MODULE-LEVEL, AND IT WAS A NESTED CLOSURE UNTIL THE GATE CRASHED ON IT. The diff-scoped mutation
    gate names every `FunctionDef` a diff touches and asks mutmut for that function's mutants; mutmut
    does not generate them for a nested def, so the filter
    `nights_index.x__recording_files__mutmut_*` matched nothing and the run died with
    `AssertionError: Filtered for specific mutants, but nothing matches` — a crash, not a verdict, and
    not the gate's own glitch. A helper inside a function is unmeasurable by construction here."""
    dirs, band = _scope_parts(night_dir, scope)
    got = _expand_recording(dirs, band, pattern)
    if stamps is not None:
        # A STAMPLESS FILE STAYS: it has no start to judge, and `recordings_of` reports it as unassigned
        # rather than filing it under a band. Dropping it here would make the cell lossy to fix a
        # grouping question it is not part of.
        got = [f for f in got if (t := session_epoch(f)) is None or t in stamps]
    return got


# ── WEAR OVER A STREAM: the daemon's own decisions, read beside a cell that would read as loss ──────
# MEASURED on the capture box 2026-11-07: an unworn Verity on a desk streamed from 17:04, and the Nights
# view showed that evening as a red night, "25 frag · 92 % lost". Every one of the daemon's WORN.csv
# decisions over that stream said not worn. The holes were the off-body stream, not a link losing a
# worn night. The cell now carries the seconds each decision held, so the page can say "not worn".
_SERIAL = re.compile(r"_([0-9A-Za-z]+)_\d{14}_")
#: One WORN.csv: {serial: [(floating s, worn)]}, and the (first s after, last s before) of each step back.
_WornLog = tuple[dict[str, list[tuple[float, bool | None]]], list[tuple[float, float]]]
_WORN_MEMO: dict[tuple[str, int, int], _WornLog] = {}


def _worn_rows(path: str) -> _WornLog:
    """The decisions of one WORN.csv per serial, one entry per decision row, and its steps back in time.

    EVERY ROW IS KEPT, not the changes alone. A row that repeats the last decision proves that the daemon
    still had a link and still decided the same, and `worn_seconds` needs that proof (Tern NI-1, #27555).

    A STEP BACK IS READ HERE, in the order of the file and over the rows of every device, because the one
    host clock stamps them all. `worn_seconds` sorts by time, and a sort hides the step.

    The serial is the last word of the `device` cell ("Polar Sense <serial>"), the same token the
    stream's file name carries. A blank `worn` cell is an abstention and reads as None (§∅). A torn row
    holds no decision and is skipped. Memoised by path, size and mtime: the file grows all night."""
    try:
        st = os.stat(path)
    except OSError:
        return {}, []
    key = (path, st.st_size, st.st_mtime_ns)
    hit = _WORN_MEMO.get(key)
    if hit is not None:
        return hit
    out: dict[str, list[tuple[float, bool | None]]] = {}
    times: list[float] = []
    try:
        with open(path, encoding="utf-8", errors="replace") as fh:
            # Each cell is stripped, so a CRLF line or a padded cell still names its column and its decision.
            head = [c.strip() for c in fh.readline().split(";")]
            if not all(k in head for k in ("Phone timestamp", "device", "worn")):
                return {}, []
            i_t, i_d, i_w = head.index("Phone timestamp"), head.index("device"), head.index("worn")
            for line in fh:
                parts = [c.strip() for c in line.split(";")]
                try:
                    t = _floating_of(_dt.datetime.fromisoformat(parts[i_t]))
                    words, cell = parts[i_d].split(), parts[i_w]
                except (IndexError, ValueError):
                    continue  # a torn row or an unparseable stamp holds no decision
                if not words or cell not in ("", "0", "1"):
                    continue
                worn = None if cell == "" else cell == "1"
                out.setdefault(words[-1], []).append((t, worn))
                times.append(t)
    except OSError:
        return {}, []
    log = (out, [(b, a) for a, b in itertools.pairwise(times) if b < a - SEAM_BACK_S])
    for k in [k for k in _WORN_MEMO if k[0] == path]:
        del _WORN_MEMO[k]  # one entry per path: a growing file must not leave every old size behind
    _WORN_MEMO[key] = log
    return log


#: How long a wear decision holds when no later row says the same. The daemon writes a row at least each 60 s
#: while it has a link, and it writes NONE without one. Five minutes is the time that starts and ends a wear.
WORN_HOLD_S = 300.0
_WEAR_PARTS = ("worn_s", "unworn_s", "worn_held_s", "unworn_held_s", "unknown_s")


def _overlap(a: float, b: float, t0: float, t1: float) -> float:
    """The seconds of [a, b] inside [t0, t1]."""
    return max(0.0, min(b, t1) - max(a, t0))


def worn_seconds(dirs: list[str], serial: str, t0: float, t1: float) -> dict | None:
    """The wear of one device over [t0, t1], from the daemon's WORN.csv decisions.

    Five parts that add up to the span: `worn_s` and `unworn_s`, `worn_held_s` and `unworn_held_s`, and
    `unknown_s`. A decision holds for `WORN_HOLD_S`, and never past the next row. When the next row says
    the same less than one recording gap later (`nightqc._SESSION_GAP_SEC`), the state also holds between
    them: a device that is not worn loses its link between two checks, and the daemon writes no row without
    a link. THE SECONDS PAST `WORN_HOLD_S` ARE THEN AN INFERENCE, so they go in the two `held` fields (Tern
    #27584). A log that stopped at 10 min gave its last decision to the full night (NI-1, #27555).

    A step back of the log's clock within one recording gap of the span refuses each part, with
    `"reason": "clock-seam"`: rows of two axes cannot be put in one order, and no hold crosses the step.

    The rest of the span is unknown, never not-worn. None when no folder holds a decision for this
    serial: no reading is not a zero (§∅)."""
    import writers as _w  # the cycle-free import site; `writers` does not import this module

    logs = [_worn_rows(os.path.join(d, _w.WORN_NAME)) for d in dirs]
    seq = sorted((c for rows, _ in logs for c in rows.get(serial, [])), key=lambda c: c[0])
    if not seq or t1 <= t0:
        return None
    gap = nightqc._SESSION_GAP_SEC
    if any(after - gap < t1 and t0 < before + gap for _, steps in logs for after, before in steps):
        return {**dict.fromkeys(_WEAR_PARTS), "reason": "clock-seam"}
    until = [
        b if now is was and b - a < gap else min(b, a + WORN_HOLD_S) for (a, was), (b, now) in itertools.pairwise(seq)
    ]
    until.append(seq[-1][0] + WORN_HOLD_S)
    said: dict[bool | None, float] = collections.defaultdict(float)
    held: dict[bool | None, float] = collections.defaultdict(float)
    for (t, worn), end in zip(seq, until):
        sure = min(end, t + WORN_HOLD_S)
        said[worn] += _overlap(t, sure, t0, t1)
        held[worn] += _overlap(sure, end, t0, t1)
    known = (said[True], said[False], held[True], held[False])
    parts = (round(v, 1) for v in (*known, t1 - t0 - sum(known)))
    return {**dict(zip(_WEAR_PARTS, parts)), "reason": None}


def _with_bytes(files: list[str]) -> list[str]:
    """The files that hold at least one byte. A file of 0 bytes is in no cell and measures nothing: a Verity on
    its charger leaves one at each connect (`_opens_session`), and the cell then offered a file with nothing
    to load (board #23704, X1)."""
    return [f for f in files if os.path.getsize(f) > 0]


def _primary_files(
    root: str, night_dir: str, pat: Pattern, tree: int | None, scope: dict | None, stamps: frozenset[float] | None
) -> list[str]:
    """The files of ONE primary pattern, by the same rule as the cell's files: scope, chain and bytes."""
    got = _expand_alt(root, night_dir, pat, tree, scope)[0]
    if stamps is not None:
        got = [f for f in got if (t := session_epoch(f)) is None or t in stamps]
    return _with_bytes(got)


#: The session stamp in a file name. The name without it is the same for each piece that one device wrote.
_NAME_STAMP = re.compile(r"\d{8}_?\d{6}")


def _has_rows(path: str) -> bool:
    """True when one line follows the header. A file with a header alone holds no piece of a night."""
    try:
        with open(path, encoding="utf-8", errors="replace") as fh:
            lines = (ln for ln in fh if ln.strip() and not ln.startswith("#"))
            first = next(lines, "")
            return parse_stamp(first) is not None or next(lines, None) is not None
    except OSError:
        return True  # a file that cannot be read is not a file without rows


def _no_time(path: str) -> bool:
    """True when no row of the file has a time that can be read. A failed read is no answer, so it is False."""
    try:
        with open(path, encoding="utf-8", errors="replace") as fh:
            return not any(parse_stamp(ln) for ln in fh)
    except OSError:
        return False


def _joined(stretches: list[tuple[float, float]]) -> tuple[float, list[tuple[float, float]]]:
    """`(recorded seconds, gaps)` of the time that at least one stretch covers. An overlap counts one time. A
    gap stays a gap: nothing fills it."""
    recorded = 0.0
    gaps: list[tuple[float, float]] = []
    reach: float | None = None
    for a, b in sorted(stretches):
        if reach is None:
            reach = a
        if a > reach:
            gaps.append((reach, a))
            reach = a
        recorded += max(0.0, b - reach)
        reach = max(reach, b)
    return recorded, gaps


def _pieces(prims: list[str]) -> list[str]:
    """The main files of ONE device that hold a row, in the order of their first rows. A device that drops its
    link starts a new file at the reconnect, so one night can hold several. The device is the file name without
    its session stamp. With two of them the cell shows the one with the most recorded time (Tern #30325)."""
    of: dict[str, list[str]] = collections.defaultdict(list)
    for f in prims:
        if _has_rows(f):
            of[_NAME_STAMP.sub("", os.path.basename(f))].append(f)
    ends = {f: span_ends(f) for files in of.values() for f in files}

    def most(files: list[str]) -> tuple[float, int]:
        known = [e for f in files if (e := ends[f])]
        return _joined(known)[0], sum(os.path.getsize(f) for f in files)

    best = max(of.values(), key=most, default=[])
    return sorted(best, key=lambda f: (ends[f] or (math.inf, math.inf), f))


#: A cell with no figure. `between_s` is the time between two pieces and `break_s` the breaks of one recording
#: gap or more; each one is `null` where nothing measured it, never 0.
_NO_FIGURE = dict.fromkeys(
    ("hours", "reason", "fragments", "coverage", "gaps_s", "gap_s", "span_s", "between_s", "break_s")
)


def _figures(stretches: list[tuple[float, float]]) -> tuple[dict, list[tuple[float, float]]]:
    """The figures of these stretches of signal, and the parts of the clock between two breaks.

    ONE BASE FOR EACH FIGURE (Tern #30325): `hours` is the recorded time, `span_s` is first row to last row,
    and `coverage` is the first over the second. A BREAK of `nightqc._SESSION_GAP_SEC` or more is in neither,
    because a file cannot tell a lost link from a device on the table. `break_s` states it (#30327)."""
    recorded, gaps = _joined(stretches)
    if recorded <= 0 and not gaps:
        return {}, []  # no row, or one: there is no span
    breaks = [g for g in gaps if g[1] - g[0] >= nightqc._SESSION_GAP_SEC]
    lost = sum(b - a for a, b in gaps) - sum(b - a for a, b in breaks)
    cuts = [min(a for a, _ in stretches), *itertools.chain(*breaks), max(b for _, b in stretches)]
    return {
        "hours": round(recorded / 3600.0, 2),
        "fragments": len(gaps) + 1,
        "coverage": round(recorded / (recorded + lost), 3) if recorded + lost > 0 else None,
        "gaps_s": round(lost, 1),
        "span_s": round(recorded + lost, 1),
        "break_s": round(sum(b - a for a, b in breaks), 1),
    }, list(zip(cuts[::2], cuts[1::2]))


def _cell_figures(
    captures: str, pieces: list[str], deadline: float | None
) -> tuple[dict, bool, list[tuple[float, float]]]:
    """`(figures, pending, parts)` of the pieces of one device together; `parts` are the spans for the wear.

    `reason` refuses or limits the figures by name:
      · `clock-seam`: the clock went back inside one piece. No hours.
      · `pieces-overlap`: two pieces overlap by more than `SEAM_BACK_S`. One device writes one file at a time,
        so the clock went back between them. No hours.
      · `piece-unread`: one piece has rows and no time that can be read. The hours are those of the others, so
        they are a minimum, and there is no coverage.
      · `no-readable-time`: each piece has rows and none has such a time. No later count gives a figure."""
    ends = {p: span_ends(p) for p in pieces}
    known = [e for p in pieces if (e := ends[p])]
    reach = -math.inf
    for a, b in known:
        if min(reach, b) - a > SEAM_BACK_S:
            return {**_NO_FIGURE, "reason": "pieces-overlap"}, False, []
        reach = max(reach, b)
    early = _figures(known)[0]
    between = None
    if len(pieces) > 1 and len(known) == len(pieces):
        between = round(sum(b - a for a, b in _joined(known)[1] if b - a < nightqc._SESSION_GAP_SEC), 1)
    # The two ends of each piece give these before a pass over its rows finds the holes.
    first = {**_NO_FIGURE, "hours": early.get("hours"), "between_s": between, "break_s": early.get("break_s")}

    if len(pieces) == 1:
        # The entry that a finished night holds is enough, unless a hole can be a break.
        stats, pending = cached_stats(captures, pieces[0], deadline)
        if stats is None and not pending and _no_time(pieces[0]):
            return {**_NO_FIGURE, "reason": "no-readable-time"}, False, []
        if pending or stats is None:
            return first, pending, []
        if stats["reason"]:
            return {**_NO_FIGURE, "reason": stats["reason"]}, False, []
        if stats["gaps_s"] < nightqc._SESSION_GAP_SEC:
            hours = round((stats["span_s"] - stats["gaps_s"]) / 3600.0, 2)
            return {**first, **stats, "hours": hours, "break_s": 0.0}, False, known

    stretches: list[tuple[float, float]] = []
    bounds: list[float] = []
    unread = False
    for p in pieces:
        got, pending = cached_stretches(captures, p, deadline)
        if pending:
            return first, True, []
        stats, e = got["stats"] if got else None, ends[p]
        if stats and stats["reason"]:
            return {**_NO_FIGURE, "reason": stats["reason"]}, False, []
        if got is None or e is None:
            unread = True
            continue
        cuts = [e[0], *itertools.chain(*got["holes"]), e[1]]
        stretches += zip(cuts[::2], cuts[1::2])
        if stats:
            bounds.append(stats["gap_s"])
    figures, parts = _figures(stretches)
    if unread:
        if not known and all(_no_time(p) for p in pieces):
            return {**_NO_FIGURE, "reason": "no-readable-time"}, False, []
        hours = figures.get("hours")
        return {**_NO_FIGURE, "hours": hours, "reason": "piece-unread" if hours is not None else None}, False, []
    if not figures:
        return first, False, []
    return {**first, **figures, "gap_s": max(bounds, default=None)}, False, parts


def _wear(dirs: list[str], serial: str, parts: list[tuple[float, float]]) -> dict | None:
    """`worn_seconds` over each part of the recording, added. A break is no part, so no wear state fills it."""
    got = [w for a, b in parts if (w := worn_seconds(dirs, serial, a, b))]
    refused = [w for w in got if w["reason"]]
    if refused or not got:
        return refused[0] if refused else None
    return {**{k: round(sum(w[k] for w in got), 1) for k in _WEAR_PARTS}, "reason": None}


def _primary_hours(prims: list[str]) -> tuple[float | None, int | None]:
    """`(hours, files summed)` of one primary's files. EDF files give the SUM of their headers and the number
    of headers that gave a figure. A text stream gives the time that the pieces of one device span, and no
    number, because `night_entry` counts the pieces itself."""
    f = max(prims, key=os.path.getsize)
    if not f.lower().endswith(".edf"):
        return _figures([e for p in _pieces(prims) if (e := span_ends(p))])[0].get("hours"), None
    got = [h for p in prims if (h := edf_hours(p)) is not None]
    # Each figure holds two decimals, so the sum is made in hundredths: 2.2 + 1.1 is not 3.3 in binary.
    return (sum(round(h * 100) for h in got) / 100, len(got)) if got else (None, None)


def _stamped(night_dir: str, pattern: str, scope: dict | None, stamps: frozenset[float] | None) -> bool:
    """True when one file of the pattern holds a stamped row. A file of 0 bytes or a header alone has the
    correct name and nothing a tool can run on, so it satisfies no requirement (board #23704, X1)."""
    return any(_tail_stamp(f) is not None for f in _recording_files(night_dir, pattern, scope, stamps))


def _cell_files(
    root: str, night_dir: str, scope: dict | None, stamps: frozenset[float] | None
) -> dict[str, tuple[list[str], int | None]]:
    """`{node: (files, tree)}` for each node: the files its cell lists, by scope, chain and bytes, and the
    index of the CPAP tree that gave them. `night_entry` and `night_lists` both read it, so the list a click
    fetches is the list the row was counted from."""
    cells: dict[str, tuple[list[str], int | None]] = {}
    for node, (patterns, _primary) in NODES.items():
        files: list[str] = []
        tree: int | None = None
        for p in patterns:
            got, i = _expand_alt(root, night_dir, p, scope=scope)
            files += got
            tree = i if tree is None else tree
        companion = COMPANIONS.get(node)
        if companion is not None and tree is not None:
            files += _expand(root, night_dir, companion[tree])  # a date-keyed tree: `scope` never reaches this branch
        files = _with_bytes(sorted(set(files)))
        if stamps is not None:
            files = [f for f in files if (t := session_epoch(f)) is None or t in stamps]
        cells[node] = (files, tree)
    return cells


def _side_lists(root: str, night_dir: str, scope: dict | None, stamps: frozenset[float] | None) -> dict[str, list[str]]:
    """The three lists of a night that belong to no node: packet arrivals, validity sidecars, host clock logs."""
    return {
        "arrival": sorted(
            os.path.relpath(f, root) for p in ARRIVAL for f in _recording_files(night_dir, p, scope, stamps)
        ),
        "sidecars": sorted(
            os.path.relpath(f, root) for p in SIDECAR for f in _recording_files(night_dir, p, scope, stamps)
        ),
        "host_clock": [os.path.relpath(f, root) for f in _host_clock_files(night_dir, scope)],
    }


def night_entry(
    root: str,
    night_dir: str,
    deadline: float | None = None,
    stamps: frozenset[float] | None = None,
    names_only: bool = False,
) -> dict:
    """One night, every column. A node with no input is `None`; a derived tool is True/False. A node's
    `fragments`/`coverage` come from its primary stream (None for EDF primaries, which have no row
    stamps; `pending: True` when the deadline left no time to compute them yet).

    `stamps` narrows the row to ONE RECORDING — the session starts that chain together. New, optional and
    last, so every existing caller keeps the old meaning: without it the row is the band's FULL
    membership, which is what a caller asking "what is in this night folder's band" wants. `index_nights`
    passes it, because one band can carry two rows when a doff gap splits it (owner ruling 2026-10-10:
    row identity is `(night band, recording start)`).

    `names_only` passes over no stream. Each cell then holds its files and bytes, no figure, and
    `pending: True`. The derived tools still read the tail of some streams (`_stamped`)."""
    import solid_night_inputs as _si  # the cycle is named in `_expand`

    out: dict = {"night": os.path.basename(night_dir)}
    if stamps:
        # THE SECOND HALF OF THE ROW IDENTITY. `night` is the band; this is the recording's own start, and
        # without it two rows in one band are indistinguishable to every consumer — the page, a cache key,
        # a test. Published as wall-clock because that is what a reader compares against the device's own
        # screen; the epoch is `min(stamps)` and stays internal.
        # FLOATING, like the stamps themselves (`session_epoch`). `fromtimestamp` without a zone read
        # them through the READER'S ZONE, so the published field was four hours off the device's own
        # screen on the box — the exact opposite of what the line above says it is for. Same frame fix
        # as `_band_date`, same residue.
        began = _dt.datetime.fromtimestamp(min(stamps), _dt.timezone.utc)
        out["recording_start"] = began.strftime("%Y-%m-%d %H:%M")
        # ⚠️ A ROW THE SLEEP BAND ADMITS NOTHING INTO, AND THE FLAG IS WHAT MAKES IT READABLE. A 13:00
        # session gets a row, and `in_band` keeps every one of its files out: measured 2026-10-18, each
        # node cell comes back `None` and `recordings` is empty. Read without the flag that row says
        # "recorded nothing" about a session that recorded fine — §∅ with the roles reversed, OUR
        # grouping publishing an absence the capture does not have. `daytime` is what stops that reading.
        #
        # ⏪ THE KEY MOVED AND THE ADMISSION DID NOT, which is the half of this that changed. Under the
        # 18/10 band the 13:00 session was also KEYED to the previous evening, so its empty row landed
        # among that night's rows; the owner's 2026-10-13 noon-to-noon ruling keys it to its own day
        # instead. Its cells are still `None`, and deliberately so: 13:00 is not sleep, and admitting it
        # would manufacture night signal out of daytime wear. So the row is now a daytime sitting under
        # its own date rather than an empty night under someone else's.
        #
        # THE HOURS ARE `nightqc`'s OWN EDGES, never a second copy of them: a start at or after
        # `_DAYTIME_BEGIN_H` and before `_DAYTIME_END_H` carries the flag. The flag is the START's, not
        # the span's — a night session running past 10:00 is still the night's.
        #
        # ⚠️ THE FLAG NO LONGER READS A GAP IN THE BAND, and that is why it has its own two constants.
        # The band tiled the clock under the owner's 2026-10-13 noon-to-noon ruling, so
        # `_NIGHT_END_H <= h < _NIGHT_BEGIN_H` is empty for every hour and the old expression flagged
        # nothing. The ruling gave the flag its own window, 10:00 through 18:00, and a flagged session is
        # never judged as a night. So the flag OVERLAPS the band deliberately rather than partitioning
        # it — every daytime session is also inside some night's band, and the flag is what says it is
        # not that night.
        #
        # ⚠️ AND IT DOES NOT REACH THE 09:18 CASE, which is deliberate and is NOT the same question. Both
        # edges are owner rulings rather than refits (`nightqc`: 20 → 18 on 2026-10-05, then noon-to-noon
        # on 2026-10-13), and 09:18 is below `_DAYTIME_BEGIN_H`, so it is INSIDE 10-09's band, carries no
        # flag, and its files are rightly admitted; it is a second RECORDING in that band
        # and `recording_start` is what distinguishes it. Flagging it would need a wear rule nobody has
        # given — `_recordings`' docstring and §⑤ both record that it is open.
        #
        # 🔴 EVERY START, NOT THE FIRST. A recording is a CHAIN, and on vigil the daemon writes a session
        # file every hour of the day, so from 2026-10-18 each chain began in the afternoon and ran into
        # the night: every row read daytime, and the page hid the solid verdicts for 10-14 to 10-17 behind
        # "not judged". A chain is daytime only when no session in it starts outside the window.
        out["daytime"] = all(
            nightqc._DAYTIME_BEGIN_H <= _dt.datetime.fromtimestamp(t, _dt.timezone.utc).hour < nightqc._DAYTIME_END_H
            for t in stamps
        )
    # THE RECORDING'S FOLDER SET, ASKED OF THE JUDGE ONCE PER NIGHT. Once, because `recording_scope`
    # counts files per folder and `_expand` is called per node per pattern — asking it there would pay
    # that walk dozens of times against a deadline this function is explicitly budgeted by.
    # A scope that is not `ok` (the folder is not a date, or the two-folder tripwire fired) falls back to
    # this folder alone: the listing degrades to the pre-#3297 folder view rather than guessing a scope.
    # The `ok` check lives in `_scope_parts`, NOT here. As a ternary it was a mutant site
    # (`(_sc.get("ok")) or True`) whose two sides both degraded to this folder with no band filter —
    # because a not-ok scope carries no `dirs` — so it read as unkillable while being a real branch.
    # Asking once, where the answer is load-bearing, removes the site and keeps the behaviour.
    scope = _si.recording_scope(night_dir)

    # STEP 1 — gather what the band admits, per node, WITHOUT computing anything expensive. The daytime
    # chain has to be removed BEFORE `span_hours`/`cached_stats` run, or the night's cells would carry a
    # recording the night does not contain.
    cells = _cell_files(root, night_dir, scope, stamps)

    for node, (_patterns, primary) in NODES.items():
        files, tree = cells[node]
        if not files:
            out[node] = None
            continue
        hours = None
        pending = names_only and primary is not None
        # 🔴 THE PRIMARY IS ENUMERATED BY THE SAME RULE AS THE FILES — scope AND chain — or a cell lists
        # bytes it never measures. Without the scope this re-read saw the evening folder alone, so a
        # recording whose Polar sets start after midnight (their bytes under the next date) carried its
        # files and `hours: null` — 2026-10-09 on the box: H10 and Verity "not measured yet" beside a
        # measured ring. Without the chain, `max(…, key=getsize)` could measure a second recording in the
        # same band instead of this row's.
        #
        # A tuple primary on a tree-keyed node names the SAME tree as the files (CPAP). On each other node it
        # is a list of alternatives, and the first one that gives hours is the primary. An alternative with
        # files and no span measures nothing, so it is no primary and the next one is read.
        if primary is None or names_only:
            alts: tuple[Pattern, ...] = ()
        elif isinstance(primary, tuple) and tree is None:
            alts = primary
        else:
            alts = (primary,)
        prims: list[str] = []
        summed: int | None = None
        for alt in alts:
            got = _primary_files(root, night_dir, alt, tree, scope, stamps)
            if got:
                hours, summed = _primary_hours(got)
                if hours is not None:
                    prims = got
                    break
                # No alternative may give hours. The first one with files is then still read, because a
                # clock that went back past its own start gives no hours and has a reason to publish.
                prims = prims or got
        figures = dict(_NO_FIGURE)
        pieces: list[str] = []
        parts: list[tuple[float, float]] = []
        if prims:
            if prims[0].lower().endswith(".edf"):
                figures["hours"] = hours
            elif pieces := _pieces(prims):
                figures, pending, parts = _cell_figures(root, pieces, deadline)
        measured = figures["span_s"] is not None or figures["reason"] is not None
        wear = None
        # Only a cell that would read as loss pays for the wear read: a full cell has nothing to explain.
        if (
            figures["coverage"] is not None
            and figures["coverage"] < 0.95
            and (m := _SERIAL.search(os.path.basename(pieces[0])))
        ):
            wear = _wear(_scope_parts(night_dir, scope)[0], m.group(1), parts)
        out[node] = {
            "bytes": sum(os.path.getsize(f) for f in files),
            # A COUNT TRAVELS WITH ITS BOUND AND ITS MAGNITUDE, or the surface cannot state either.
            # `fragments` counts the holes wider than `gap_s` in the pieces of ONE DEVICE; QC's `gaps_in_night`
            # is a different question over the judged session, and the two disagreed on 09-28 (no gaps in
            # the night, 2 fragments on ECGDex) with nothing on either surface saying they measure
            # different things. Publishing the threshold and the seconds lost is what lets the monitor
            # say which question it answered (residue 2026-09-29-two-gap-measures-one-surface).
            **figures,
            # How many files the figures describe. A file with a header alone is no piece. `null` for an EDF.
            "pieces": len(pieces) or None,
            # HOW MANY PRIMARY FILES WITH ROWS THE NIGHT HOLDS. More than `pieces` means that a second device
            # wrote the same kind of file, and the figures do not describe it. §∅ owner ruling 2026-09-17:
            # reduced coverage ANNOTATES, so the count travels (Tern N-4, #10940). `null` when nothing was
            # measured. An EDF primary gives the number of files in its sum.
            "primaries": sum(map(_has_rows, prims)) if pieces and measured else summed,
            "pending": pending,
            "files": [os.path.relpath(f, root) for f in files],
            "loadable": node not in NOT_LOADABLE,
            # The daemon's wear decisions over the primary stream, read only when coverage < 95 %.
            "wear": wear,
        }

    # ⚠️ THESE TWO TAKE THE SCOPE AND THE FILTER TOO, and I first wired only the node cells — which left
    # the adopted row's `arrival` EMPTY (it globbed a band folder that does not exist) and `DERIVED`
    # judging the wrong recording. A test caught it. One enumeration rule, applied at every site that
    # enumerates, or the row is assembled from two different definitions of "this night".
    for tool, required in DERIVED.items():
        card = (out.get("CPAPDex") or {"files": []})["files"]
        either = DERIVED_ANY.get(tool)
        out[tool] = (
            all(_stamped(night_dir, p, scope, stamps) for p in required)
            and (either is None or any(_stamped(night_dir, p, scope, stamps) for p in either))
            and all(any(f.endswith(end) for f in card) for end in DERIVED_CPAP.get(tool, ()))
        )
    out.update(_side_lists(root, night_dir, scope, stamps))
    # the RECORDINGS beside the folder view — see `recordings_of`. Additive: every key above is unchanged.
    out["recordings"], out["recordings_unassigned"] = recordings_of(out)
    return out


def recordings_of(entry: dict) -> tuple[list[dict], list[str]]:
    """A night entry's file lists partitioned into RECORDINGS, plus the files that carry no session stamp.

    PURE — it reads the entry the caller already built and touches no filesystem, so grouping costs nothing
    on top of the walk and can be unit-tested without a tree.

    A recording is named by the EVENING date its band is anchored on, which is what makes two folders'
    halves of one night carry the SAME name: the 22:00 session in folder 2026-10-04 and a 03:00 session in
    folder 2026-10-05 both band to `2026-10-04`. That is the point — the monitor can hand a page one night
    even when the bytes live under two dates.

    ∅ A file with no session stamp is RETURNED SEPARATELY, never filed under a band. The CPAP trees are
    keyed by date and carry none; assigning them to whichever band the folder's name suggests would be a
    guess presented as grouping, and dropping them would make the monitor's own handoff lossy. The caller
    names them.

    Ordered by band start, so "the first recording" is the earliest and a two-recording folder reads in the
    order the nights happened."""
    by_band: dict[str, dict] = {}
    unassigned: list[str] = []
    # The two NON-NODE lists travel the same way, and both are named here rather than in the loop below:
    # a sidecar list that stayed out of this partition would read EMPTY on every adopted recording, which
    # is the defect the comment above `DERIVED` records for `arrival`.
    lists: list[tuple[str, list[str]]] = [
        ("arrival", list(entry.get("arrival") or [])),
        ("sidecars", list(entry.get("sidecars") or [])),
    ]
    for node in NODES:
        cell = entry.get(node)
        if isinstance(cell, dict) and cell.get("files"):
            lists.append((node, list(cell["files"])))
    for key, files in lists:
        for f in files:
            ts = session_epoch(f)
            if ts is None:
                if f not in unassigned:
                    unassigned.append(f)
                continue
            # THE KEY BAND, NOT THE SLEEP BAND. Only `strftime` of the begin edge is kept, so this site
            # asks "which night?" and never "is this signal?" — the owner's 2026-10-13 noon-to-noon
            # ruling governs exactly this question. `night_key_band`'s docstring carries why passing it
            # to `in_band` or `night_view` would be wrong.
            b0, b1 = nightqc.night_key_band(ts)
            name = _band_date(b0)
            r = by_band.setdefault(
                name,
                {
                    "recording": name,
                    "begin": b0,
                    "end": b1,
                    "first": ts,
                    "arrival": [],
                    "sidecars": [],
                    "files": {},
                },
            )
            r["first"] = min(r["first"], ts)
            if key in ("arrival", "sidecars"):
                r[key].append(f)
            else:
                r["files"].setdefault(key, []).append(f)
    out = []
    for name in sorted(by_band):
        r = by_band[name]
        r["arrival"] = sorted(r["arrival"])
        r["sidecars"] = sorted(r["sidecars"])
        r["files"] = {k: sorted(v) for k, v in sorted(r["files"].items())}
        out.append(r)
    return out, sorted(unassigned)


# ── THE FILE LISTS TRAVEL APART FROM THE ROWS (migration step 1, 2026-12-26) ─────────────────────────
# A row held each file name of its night two times: in the cells and in `recordings`. A reader needs the
# names of ONE night, at a click. So a row can leave without its lists, and `night_lists` gives them for one
# night. The page still draws each cell from names (which device, which corner, how many files), so the lean
# row keeps ONE REAL PATH AND A COUNT for each kind of file. The page repeats the path that many times and
# runs its own rules over the result, so no rule about names has a second copy here.
_SIDE_LISTS = ("arrival", "sidecars", "host_clock", "recordings_unassigned")
#: What differs between two files of one kind: the date of the folder, the serial number and the stamp. A
#: short number stays, because `H10` and `SPO2` name a device and a stream.
_KIND = re.compile(r"\d{4}-\d{2}-\d{2}|\d{4,}")


def split_lists(row: dict) -> tuple[dict, dict | None]:
    """`(the row without its file lists, the lists)`. The lists are None for a night that was not indexed,
    because such a row holds an error and no list."""
    if "recordings" not in row:
        return row, None
    nodes = {n: row[n]["files"] for n in NODES if row[n] is not None}
    lists = {"nodes": nodes, "recordings": row["recordings"], **{k: row[k] for k in _SIDE_LISTS}}
    rest = {k: v for k, v in row.items() if k not in lists}
    for n in nodes:
        rest[n] = {k: v for k, v in row[n].items() if k != "files"}
    return rest, lists


def _kinds(files: list[str]) -> list[list]:
    """`[[first path, count], ...]`, one pair for each kind of file, in the order the list first names it."""
    seen: dict[str, list] = {}
    for f in files:
        seen.setdefault(_KIND.sub("#", f), [f, 0])[1] += 1
    return list(seen.values())


def lean_row(row: dict) -> dict:
    """The row with `kinds` in the place of its file lists. `kinds` has the shape of the lists that
    `night_lists` gives, with a `[path, count]` pair for each kind of file and not a path for each file."""
    rest, lists = split_lists(row)
    if lists is None:
        return rest
    kinds = {k: _kinds(lists[k]) for k in _SIDE_LISTS}
    nodes = {n: _kinds(files) for n, files in lists["nodes"].items()}
    recordings = [
        {
            **r,
            "arrival": _kinds(r["arrival"]),
            "sidecars": _kinds(r["sidecars"]),
            "files": {n: _kinds(files) for n, files in r["files"].items()},
        }
        for r in lists["recordings"]
    ]
    return {**rest, "kinds": {"nodes": nodes, "recordings": recordings, **kinds}}


def _night_starts(night_dir: str) -> frozenset[float]:
    """Each session start that the night's key band holds, from the names alone. A session file lies in the
    folder of its own start date and the band runs from noon to noon, so two folders can hold one."""
    import solid_night_inputs as _si  # the cycle is named in `_expand`

    night = os.path.basename(night_dir)
    return frozenset(
        t
        for d in (night_dir, _si._next_day_dir(night_dir))
        for f in glob.glob(os.path.join(d, "*"))
        if (t := session_epoch(f)) is not None
        and _band_date(nightqc.night_key_band(t)[0]) == night
        and _opens_session(f)
    )


def night_lists(root: str, night: str) -> dict:
    """The file lists of ONE night, as `split_lists` gives them for that night's row. It opens no stream and
    computes no figure. An `OSError` leaves this function: a folder that cannot be read has no empty list."""
    import solid_night_inputs as _si  # the cycle is named in `_expand`

    captures = os.path.join(root, "captures")
    night_dir = os.path.join(captures, night)
    _open_folder(night_dir)
    scope = _si.recording_scope(night_dir)
    stamps = _night_starts(night_dir)
    entry: dict = {
        n: {"files": [os.path.relpath(f, captures) for f in files]} if files else None
        for n, (files, _tree) in _cell_files(captures, night_dir, scope, stamps).items()
    }
    entry.update(_side_lists(captures, night_dir, scope, stamps))
    entry["recordings"], entry["recordings_unassigned"] = recordings_of(entry)
    lists = split_lists(entry)[1]
    assert lists is not None  # `recordings` was written two lines above
    return lists


def names_row(root: str, night: str) -> dict:
    """The row of a night that has no figures yet: names, sizes, and `_stamped` for the derived tools."""
    captures = os.path.join(root, "captures")
    night_dir = os.path.join(captures, night)
    try:
        return night_entry(captures, night_dir, stamps=_night_starts(night_dir), names_only=True)
    except OSError as exc:  # a file that goes away between two reads must not hide the other nights
        return {"night": night, "error": f"{type(exc).__name__}: {exc}"}


def list_nights(root: str) -> list[str]:
    """The night folders, oldest first. `[]` only where no `captures` folder exists. Each other `OSError`
    leaves this function: `[]` for a folder that cannot be read said "no nights on disk" (NI-4, #27555)."""
    captures = os.path.join(root, "captures")
    try:
        names = os.listdir(captures)
    except FileNotFoundError:
        return []
    return sorted(
        os.path.join(captures, n) for n in names if _NIGHT.match(n) and os.path.isdir(os.path.join(captures, n))
    )


def _open_folder(path: str) -> None:
    """Raise the `OSError` of a folder that is there and cannot be listed. `glob` answers such a folder with
    no names, which reads as an empty one. A folder that is not there is a fact, so it raises nothing."""
    try:
        os.scandir(path).close()
    except FileNotFoundError:
        return


def _session_spans(
    root: str, deadline: float | None = None, unread: set[float] | None = None, ends: dict | None = None
) -> dict[float, float]:
    """`{session_start_epoch: session_end_epoch}` over EVERY date folder, as one pass.

    `ends` receives the KNOWN ends alone. A session without one is in the answer at its own start, which is
    right for a chain and is no end to publish (Tern NI-5, #27555).

    🔴 THE END IS WHY THIS EXISTS, and getting it from the START was my first version's defect. A
    recording is "the maximal chain of sessions separated by less than `nightqc._SESSION_GAP_SEC`"
    (`solid_night_inputs`' header, the owner's ruling) — and a WEAR gap is END-to-START. Chaining on
    starts alone split last night in two: the ring began 21:25 and the H10 01:50, 4 h 22 m later, while
    the Polar sessions begin INSIDE the ring's 5.8 h recording. Measured before this was rewritten.

    ⚠️ THE END IS THE SESSION'S OWN LAST HOST STAMP, and the last write only for a file that carries
    none. That reverses this function's first answer, and the measurement is the reason. `mtime` is an
    absolute instant while every other value here is floating, so placing it needs the WRITER's zone —
    and a tree read anywhere else had its chain decided by the READER's zone instead (row
    `2026-10-18-nights-index-spans-assume-the-writers-host-zone`). Measured over the 27-night Aug-2026
    tree: 32 recordings under `America/New_York`, 26 under `Asia/Tokyo` and 26 under UTC. The 4 h and 13 h
    deltas both dwarf `nightqc._SESSION_GAP_SEC`, which is 3600 s. A last-row stamp carries no zone, so it
    is one number for every reader. `in_band`'s docstring still warns mtime off MEMBERSHIP, which the
    stamp in the NAME decides and still does.

    🔴 A MEASURED END NEVER MIXES WITH A PREMISED ONE, and the two dicts below are not a tidy-up. A
    session's files are maxed together, and on a tree read west of the writer the premised `mtime` end is
    the LATER of the two — so one host-column-less sibling would win the max and put the whole session
    back on the reader's zone. A session with any voting file therefore ignores its siblings' mtimes.

    ∅ A SESSION WITH NO STAMP IN ANY OF ITS FILES REACHES ONLY ITS OWN START, and that is the whole of
    why the reader's zone leaves this module. A session that recorded nothing extends no chain, and its
    start is a fact of its own filename. Measured: dropping the `mtime` premise for those 11 sessions of
    1794 is what takes the three zones from 32 / 31 / 32 rows to 32 / 32 / 32, IDENTICAL rows — and on the
    writer's own zone the listing does not move at all, 32 rows with the same sessions in each.

    ⏳ THE DEADLINE BUYS A COLD CACHE ONE SWEEP WITHOUT SOME ENDS. Cold, the vote costs 12.2 ms per file
    (85.9 s over that tree, seek-bound), which is five budgets; warm it is 0.62 ms and the whole pass is
    0.09 s. So past the deadline a file answers from the cache, or from its mtime on the offset its night
    RECORDED. A night that recorded none gets NO end on this pass, and its session lands in `unread`:
    the mtime would need the reader's zone to stand in for the writer's, which is the premise this
    function exists to remove (row `2026-10-20-a-span-pass-past-its-budget-ends-on-the-reader-zone`).
    `index_nights` marks a row that holds such a session `pending`, so the page asks again, and the next
    call measures what this one skipped. A session still being written reads as ending at its last row, which
    merges it with the night in progress — the right answer for a live row."""
    captures = os.path.join(root, "captures")
    starts: set[float] = set()
    measured: dict[float, float] = {}
    premised: dict[float, float] = {}
    waiting: set[float] = set()
    # `list_nights`, NOT a raw `????-??-??` glob: it already filters by the night regex AND `isdir`, so a
    # stray `status.json`, the `stored/` tree and a name like `2026-09-99` are excluded by the one
    # enumeration this module already vetted. My first version globbed, which orphaned this function and
    # would have admitted an impossible date as a night.
    for d in list_nights(root):
        # ONE OFFSET PER FOLDER, READ ONCE, BEFORE THE FILES. `recorded_writer_offset` opens one small
        # sidecar; reading it per file would open it as many times as the night has sessions for an answer
        # that cannot differ between them. Only the budget-exhausted branch below consumes it, and it is
        # read here anyway: a lazy read would need a sentinel for "not looked at yet", and a falsy empty
        # dict is the trap `timeline.build` already states for this same value.
        rec = nightqc.recorded_writer_offset(d)
        # SORTED, so the scan order is FIXED. `glob` returns filesystem order, which made a
        # `continue` → `break` mutant on the skip below survive: a test can only see that mutant if the
        # skipped file is guaranteed to come BEFORE a file that must still be scanned, and an unsorted
        # walk cannot guarantee it. Determinism is also the cheaper property to reason about.
        for f in sorted(glob.glob(os.path.join(d, "*"))):
            t = session_epoch(f)
            if t is None or not _opens_session(f):
                continue
            starts.add(t)
            spent = deadline is not None and time.monotonic() > deadline
            end = cached_row_end(captures, f, read=not spent)
            if end is not None:
                measured[t] = max(measured.get(t, end), end)
                continue
            if not spent:
                continue  # no stamp anywhere in this file, so it names no end and its session keeps its own
            if rec is None:
                waiting.add(t)  # no recorded offset: the mtime has no frame to land in, so no end yet
                continue
            try:
                end = _floating_mtime(f, rec)
            except OSError:
                continue  # vanished between glob and stat — it carries no span to add
            premised[t] = max(premised.get(t, end), end)
    # A MEASURED END REPLACES A PREMISE outright and not by `max`, which is the frame rule the docstring
    # states. An end before its own start is a clock that went back, so it is no end of this session.
    known = {t: e for t, e in {**premised, **measured}.items() if e >= t}
    if ends is not None:
        ends.update(known)
    # A session keeps waiting even when a sibling file gave it an end: the unread file may reach later.
    # The next call reads that file before its deadline, so the set empties as the cache fills.
    if unread is not None:
        unread.update(waiting)
    _cache_save(captures)
    # THE SEED IS THE START: without it a stampless session's row goes away entirely.
    return {t: known.get(t, t) for t in starts}


def _floating_mtime(path: str, recorded: dict) -> float:
    """A file's last write as a FLOATING second — the frame `session_epoch` returns.

    🔴 A SPAN NEEDS ONE FRAME AND THIS FUNCTION HAS TWO SOURCES. The start comes from the NAME and is
    civil (`session_epoch`); the end comes from the filesystem and is an absolute instant. Differencing
    them directly is the defect `floating_stamp_s` warns about in capitals, and it was invisible here
    only while `session_epoch` resolved its stamp through the reader's zone too — two wrong frames that
    cancelled. Measured on 2026-10-18 once the start was corrected: in EDT every span grew by the 4 h
    offset, which swallowed the 2 h doff gaps and merged three recordings into one row.

    ⚠️ `recorded` IS THE OFFSET THE WRITER WROTE DOWN, and it is the only path here that measures
    anything. `briefs/SESSION-SPAN-WRITER-OFFSET-2026-09-28-BRIEF.md` §1 rules that the night's own
    writer offset is the ONE place a floating value becomes an instant, and this conversion crosses the
    same seam in the other direction. So a night that recorded its offset takes an exact subtraction and
    assumes nothing — every night from 2026-10-05, and every night from here on.

    ∅ A NIGHT THAT RECORDED NO OFFSET NEVER REACHES THIS FUNCTION. Its only frame would be the reader's
    zone standing in for the writer's, which is right on the box that wrote the files and wrong by a
    whole UTC offset anywhere else. The one caller reaches this function only past its own deadline, and
    there a night with no recorded offset adds no end at all and names the session `unread` instead
    (row `2026-10-20-a-span-pass-past-its-budget-ends-on-the-reader-zone`). A DST seam, where
    `recorded_writer_offset` refuses, takes that same path."""
    m = os.path.getmtime(path)
    # MINUS, because `offset_sec` RAISES a floating stamp into the `mtime` frame (`nightqc`'s sign,
    # EDT = +14400). This brings an mtime DOWN into the floating frame, which is the way every other
    # value in this module already points.
    return m - float(recorded["offset_sec"])


def _recordings(
    root: str, deadline: float | None = None, unread: set[float] | None = None, ends: dict | None = None
) -> list[tuple[str, frozenset[float]]]:
    """`[(band_evening_date, stamps)]` — one entry per RECORDING, newest first. PURE given the tree.

    ROW IDENTITY IS `(night band, recording start)` (owner ruling 2026-10-10), so this enumerates BANDS
    OVER THE UNION OF FOLDERS rather than folders themselves. Two consequences, both deliberate:
      · ONE BAND CAN CARRY TWO ROWS. A morning session after a doff gap is a second recording in the same
        band — which is what the 09:18 ring session on 2026-10-10 is, and it gets its own row instead of
        merging into the night or needing a "daytime" rule §⑤ left open.
      · A SESSION WHOSE BAND-DATE FOLDER DOES NOT EXIST IS ADOPTED. The row is keyed by the band, and
        `night_entry` reaches the files through `recording_scope`'s folder set, so a 00:26 session sitting
        alone in folder D+1 is listed under band D even though no folder D was ever created. Enumerating
        folders is what dropped it."""
    captures = os.path.join(root, "captures")
    # `deadline` bounds the span pass alone and is `index_nights`' own budget: the spans come first, so a
    # tree whose ends are already cached leaves the whole budget to the per-night stats.
    # `ends` hands the caller each KNOWN session end from this one pass, so `index_nights` can publish a
    # recording's span without a second walk. Optional and last: every other caller keeps its call.
    spans = _session_spans(root, deadline, unread, ends)
    by_band: dict[str, list[float]] = {}
    # 🔴 A NIGHT WITH NO SESSION STAMP ANYWHERE STILL GETS A ROW, and leaving this out LOST one. The CPAP
    # trees are DATE-KEYED and carry no stamp (`session_epoch` returns None and says why), so a night
    # whose only data is CPAP produces no recording — and enumerating recordings alone dropped it from
    # the listing entirely. Measured on a CPAP-only fixture: 0 rows for a night that is on disk. That is
    # the exact trap `_night_row`'s docstring names one layer down — "an omitted night reads as a night
    # that was never captured".
    #
    # ⚠️ ONLY where the date-keyed tree EXISTS, never for every folder: a folder whose files all band to
    # the PREVIOUS evening must stay rowless, or the phantom second row the owner reported comes back.
    stampless: set[str] = set()
    for pat in ("cpap/DATALOG/????????", "cpap-ble/DATALOG/????????"):
        for d in glob.glob(os.path.join(captures, pat)):
            folder = os.path.basename(d)
            # EACH FILE NAMES ITS OWN SLEEP DAY. A 01:00 session the stream filed in folder D+1 made a
            # CPAP-only phantom row for D+1 (owner, 2026-11-07: "cpap is on wrong day"). `_expand` reads
            # the same key, so the row and its files agree.
            for f in glob.glob(os.path.join(d, "*")):
                if os.path.isfile(f):
                    ymd = cpap_edf_writer.datalog_night(f) or folder
                    # `ymd[6:]`, not `[6:8]`: a key is 8 digits, so the two are identical and `[6:9]`
                    # survived the gate. An end index that cannot differ is a mutant site for nothing.
                    stampless.add(f"{ymd[:4]}-{ymd[4:6]}-{ymd[6:]}")
    # A FOLDER THAT CANNOT BE LISTED GETS A ROW TOO, and `_night_row` puts the error in it. Its files are
    # invisible to the span pass, so without this the night was not in the list (Tern NI-4, #27555).
    for d in list_nights(root):
        try:
            _open_folder(d)
        except OSError:
            stampless.add(os.path.basename(d))
    for t in sorted(spans):
        # NO `if band is None` GUARD — `nightqc.night_band` has no such return. Measured: for a stamp
        # before 18:00 it anchors to the PREVIOUS evening, so every plausible epoch gets a band and the
        # guard I first wrote was unreachable.
        #
        # ⏪ THE BAND USED TO NOT CONTAIN THE STAMP, and that is now fixed rather than recorded. Under
        # the sleep band 14:00 sat in the 8 h gap and `night_band` handed back the previous evening's
        # `[18:00, 10:00)`, which ended four hours before it; this comment used to say "the mismatch is
        # `nightqc`'s to fix". It was fixed by the owner's 2026-10-13 noon-to-noon ruling, which keys a
        # 14:00 session to its OWN day. A midday session still gets its own row rather than merging into
        # a night, because `recording_start` is what distinguishes two recordings in one band.
        band = nightqc.night_key_band(t)
        key = _band_date(band[0])
        by_band.setdefault(key, []).append(t)
    out: list[tuple[str, frozenset[float]]] = []
    # `stampless - by_band.keys()` rather than `setdefault(key, [])`: the sentinel `[]` was a mutant site
    # whose mutations (`None`, or the argument dropped) reached the SAME branch below, so none could be
    # killed. A date-keyed night is now named by its own loop and carries no placeholder list at all.
    for key in sorted(stampless - by_band.keys()):
        out.append((key, frozenset()))
    for key, starts in by_band.items():
        # `-inf`, NOT `None`: the sentinel only existed to be `or`-ed away, and `reach = ""` survived the
        # gate because `"" or spans[t]` and `None or spans[t]` are the same thing. With `-inf` the first
        # element needs no special case, the `reach is not None` conjunct disappears, and a mutated
        # sentinel (`+inf`) WOULD be observable: it never breaks a chain, so a two-recording band
        # collapses to one row.
        # NO SENTINEL. `reach = None` was mutable to `""` and `float("-inf")` to `float("-INF")` —
        # Python parses those identically — and both survived because a sentinel's only job is to be
        # replaced on the first element. Taking the first start explicitly removes the sentinel, the
        # `chain and …` guard, and both unkillable mutants with it.
        it = iter(starts)
        first = next(it)
        chain, reach = [first], spans[first]
        for t in it:
            if t - reach >= nightqc._SESSION_GAP_SEC:
                out.append((key, frozenset(chain)))
                chain, reach = [t], spans[t]
                continue
            chain.append(t)
            reach = max(reach, spans[t])
        # NOT `if chain:` — UNREACHABLE. `starts` is non-empty here (the empty case returned above) and
        # the loop appends every element, so the final chain always holds at least one start. A guard no
        # input can falsify is a branch the mutation gate can neither kill nor excuse, which is the
        # reasoning `solid_night_inputs` already records for its own `max_dirs` tripwire.
        out.append((key, frozenset(chain)))
    # newest first: by band date, then by the recording's own start — the row identity, in order
    # `sorted(stamps)[:1]` — a LIST, not a number with a default. `min(..., default=0.0)` needed a
    # numeric sentinel for the date-keyed nights (no recording start), and the gate named `default=1.0`
    # as a survivor because no real session epoch is anywhere near either value. A one-element slice is
    # `[]` for a date-keyed night and `[start]` otherwise, and `[] < [start]` without a sentinel at all.
    # The FULL sorted list, not `[:1]`: a slice bound is a mutant site (`[:2]` survived — two recordings
    # in one band always differ at their FIRST start, so a wider slice cannot change the order), and the
    # whole list orders identically while leaving nothing to mutate. `[]` for a date-keyed night.
    out.sort(key=lambda kv: (kv[0], sorted(kv[1])), reverse=True)
    return out


def index_nights(root: str, limit: int = 60, budget_s: float | None = 15.0) -> list[dict]:
    """The newest `limit` nights, oldest first. `root` is the box root (`config.root`); its `captures/`
    holds the night directories and the CPAP trees the CPAPDex globs reach into. `budget_s` bounds the
    fragment/coverage passes this call may run (newest nights first, so the ones being looked at fill
    first); nodes left uncomputed carry `pending: True` and a later call finishes them from the cache."""
    captures = os.path.join(root, "captures")
    deadline = None if budget_s is None else time.monotonic() + budget_s
    unread: set[float] = set()
    ends: dict[float, float] = {}
    nights = _nights(_recordings(root, deadline, unread, ends))[: max(1, limit)]
    rows = [_indexed(captures, band, chains, deadline, ends, unread) for band, chains in nights]
    return list(reversed(rows))


def _indexed(
    captures: str,
    band: str,
    chains: list[frozenset[float]],
    deadline: float | None,
    ends: dict[float, float],
    unread: set[float],
) -> dict:
    """One night's whole row: its cells, its recordings with their ends, and the mark of an unread end."""
    stamps: frozenset[float] = frozenset().union(*chains)
    row = _night_row(captures, os.path.join(captures, band), deadline, stamps)
    if stamps:
        row["sessions"] = [_session_of(chain, ends) for chain in sorted(chains, key=min)]
    # A recording whose chain rests on a session the budget left without an end is not settled: its
    # recordings may split or merge on the next call. `span` is a node-shaped `pending`, so
    # `pending_count` counts it and the page asks again instead of keeping a cold pass's chain.
    if stamps & unread:
        row["span"] = {"pending": True}
    return row


def whole_rows(root: str, wanted: collections.abc.Collection[str]) -> collections.abc.Iterator[tuple[str, dict]]:
    """`(night, row)` for each wanted night, newest first, with no time budget, so no figure is `pending`. The
    span pass runs one time for all of them. A caller can keep each row before the next one is computed."""
    captures = os.path.join(root, "captures")
    ends: dict[float, float] = {}
    for band, chains in _nights(_recordings(root, None, None, ends)):
        if band in wanted:
            yield band, _indexed(captures, band, chains, None, ends, set())


def _nights(recs: list[tuple[str, frozenset[float]]]) -> list[tuple[str, list[frozenset[float]]]]:
    """`_recordings`' chains grouped into ONE ENTRY PER NIGHT BAND, newest band first.

    🔴 THE ROW IS THE NIGHT, AND A RECORDING IS A SESSION INSIDE IT (owner ruling 2026-11-01, which
    reverses the 2026-10-10 row identity `(night band, recording start)`). A gap over
    `nightqc._SESSION_GAP_SEC` still splits two recordings, but inside the row, so one night never shows
    twice on the page. `_recordings` sorts by band first, so one band's chains are adjacent. A date-keyed
    night keeps its one empty chain."""
    out: list[tuple[str, list[frozenset[float]]]] = []
    for band, stamps in recs:
        if out and out[-1][0] == band:
            out[-1][1].append(stamps)
        else:
            out.append((band, [stamps]))
    return out


def _session_of(chain: frozenset[float], ends: dict[float, float]) -> dict:
    """One recording of a night: its first start, the latest end of its sessions, and its daytime flag.

    THE END IS NULL WHEN NO SESSION GIVES ONE. `ends` holds the known ends alone. An end before the last
    start of the chain is not the recording's end either: a later session ran, and nothing says how long.

    FLOATING, like `recording_start`: the epochs are wall-clock encoded as UTC, so `timezone.utc` reads
    them back as the device's own screen showed them. `daytime` is `night_entry`'s rule over this chain
    alone, so the page can say which recording the sleep band keeps out of the cells."""

    def clock(t: float) -> str:
        return _dt.datetime.fromtimestamp(t, _dt.timezone.utc).strftime("%Y-%m-%d %H:%M")

    last = max(chain)
    reach = [ends[t] for t in chain if t in ends and ends[t] >= last]
    return {
        "start": clock(min(chain)),
        "end": clock(max(reach)) if reach else None,
        "daytime": all(
            nightqc._DAYTIME_BEGIN_H <= _dt.datetime.fromtimestamp(t, _dt.timezone.utc).hour < nightqc._DAYTIME_END_H
            for t in chain
        ),
    }


def _night_row(captures: str, night_dir: str, deadline: float | None, stamps: frozenset[float] | None = None) -> dict:
    """One night's row, or a row naming why that night could not be indexed.

    ONE BAD NIGHT IS NOT NINETY. `index_nights` used to be a bare comprehension, so the first night that
    raised took the whole listing with it — `/api/nights` returned a single `{"error": …}` and the page
    said "no nights on disk" about a box holding 90 of them. That is the shape the `gaps_s` KeyError hit,
    and the same would be true of any future read of a field one night happens to lack.

    The error row keeps the night's DATE and says what failed, so the page can show the night as
    unindexed rather than omitting it — an omitted night reads as a night that was never captured, which
    is the absence-as-value trap one level up from the field. It carries no node keys at all, so nothing
    downstream can mistake it for a night with no data: `pending_count` skips non-dict values, and a
    consumer looking for a node finds the key missing rather than null."""
    try:
        _open_folder(night_dir)
        return night_entry(captures, night_dir, deadline, stamps)
    except Exception as exc:  # noqa: BLE001 — one night's defect must not hide the other eighty-nine
        return {"night": os.path.basename(night_dir), "error": f"{type(exc).__name__}: {exc}"}


def pending_count(rows: list[dict]) -> int:
    return sum(1 for r in rows for v in r.values() if isinstance(v, dict) and v.get("pending"))
