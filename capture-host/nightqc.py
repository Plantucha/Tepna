# tepna-capture — nightqc.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# PER-NIGHT QC SUMMARY. "Did last night actually capture?" used to mean opening files by hand. This walks
# a night directory and answers it at a glance: per configured (device, stream), how many rows landed, and
# which expected streams produced NOTHING — the header-only files a rejected PMD START or a never-worn
# sensor leaves behind. Surfaced in status.json (`qc`) and written as <night>/QC-SUMMARY.json.
#
# Pure + cheap: it reads filenames and counts newlines, no vendor-format parsing. Capture files are the
# writers.capture_filename() layout — `<vendor>_<model>_<deviceid>_<YYYYMMDDHHMMSS>_<STREAM>.<ext>` — and
# every writer emits exactly one header line, so rows = newlines − 1.
from __future__ import annotations

import calendar
from array import array as _array
from typing import Any
import json
import cmath
import math
import os
import re
import time as _time
import logging
import subprocess

import allan
import clock_offset
import muse_athena
import polar_pmd
import writers
from collections.abc import Callable, Sequence
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo
from localstamp import LocalStampResolver, capture_zone, fold_candidates_ms

log = logging.getLogger("tepna-capture")

# Sidecars the box writes that are NOT a device capture stream — excluded from the per-device rollup so a
# LINK/CLOCK/QC file never masquerades as sensor data.
#
# `OXYLIFE` joined this set on 2026-10-03 (E16). It was ALREADY excluded everywhere it mattered, but by
# accident: the writer uses ONE FIXED name per night (`OXYLIFE.csv` — deliberately unstamped, so the
# append is idempotent; `writers.OxyLifeLogWriter`), and a name with no `_` does not parse as a capture
# name AT ALL, so `parse_capture_name` returned None and every consumer dropped it for the wrong reason.
# Stamp that writer the way LINK and CLOCK are stamped — a one-line change nothing here would object to —
# and `Tepna_<box>_OXYLIFE.csv` starts parsing, with tag `OXYLIFE` absent from this set: it would then
# count as DEVICE DATA in all six places that filter on this set, and the first symptom would be
# `newest_data_mtime` tracking the daemon's own chatter, which moves `_current_night` and restarts the
# settle clock `data_settled` exists to run down. The ring's lifecycle log is the box talking about
# itself by the definition this set already states, exactly as `OXYFRAME` is, so it belongs here. No
# observable behaviour changes today — no parseable OXYLIFE file exists — and that is the point: the
# exclusion now holds BY RULE instead of by a filename that happens to lack an underscore.
# The list itself moved to `writers.BOX_WIDE_SIDECAR_TAGS` on 2026-10-12, because the night now
# carries a note NAMING its box-wide sidecars and a note generated from a second copy of this set
# would eventually describe a different night than the one this pass judges. Same six filter
# sites, same semantics; the only change is that there is one list.
# 2026-11-05: the per-device clock logs joined the set (`writers.DEVICE_CLOCK_SIDECAR_TAGS`).
_SIDECAR_TAGS = set(writers.NOT_DEVICE_DATA_TAGS)

# 🔴 A PER-STREAM SIDECAR IS NOT THE DEVICE'S DATA EITHER, and it set the night's span until 2026-11-06.
# Each stream may carry files that the box writes ABOUT it: the packet-arrival log (`_PMDARRIVAL.csv`),
# the held-value and seam witnesses (`_ACCRUNS.txt`, `_PPGSEAMS.txt`, ...) and the `.meta.json` beside a
# stream file. Their tags vary with the stream, so a fixed set cannot hold them; a suffix rule can.
# MEASURED on vigil, night 2026-11-05: a Verity that failed to start wrote a header-only arrival log
# every 9 min from 16:03, and the devices began at 18:34, so the session opened 2.5 h early. The RUNS
# sidecars, rewritten when the daemon stopped at 08:55, stretched the last session from 06:09 to 08:55.
# Every device read 60 to 69 % of a night it recorded whole.
_STREAM_SIDECAR_SUFFIXES = ("PMDARRIVAL", "RUNS", "SEAMS", ".META")


def is_sidecar(tag: object) -> bool:
    """True when a parsed capture-name tag names a file the box writes, not samples a device sent.

    The one test for "device data" that `summarize`, `daemon_starts`, `newest_data_mtime` and
    `timeline` share, so no two of them can disagree about what a session is made of."""
    return tag in _SIDECAR_TAGS or (isinstance(tag, str) and tag.endswith(_STREAM_SIDECAR_SUFFIXES))


# ⚠️ A NAME-KEYED GUARD WAS ADDED HERE AND THE MUTATION GATE REFUTED IT. I wrote
# `_DAEMON_FIXED_NAMES = {"OXYLIFE.csv"}` beside the tag above and claimed in the commit that "both
# halves are needed". They are not: `or n in _DAEMON_FIXED_NAMES` survived mutation to `and`
# (nightqc.x_newest_data_mtime__mutmut_4) because nothing reaches it that was not already excluded —
# the BARE name has no `_` so `parse_capture_name` returns None and the next branch drops it, and any
# STAMPED form parses to tag `OXYLIFE`, which is in `_SIDECAR_TAGS`. One rule covers both spellings, so
# the second guard was dead code wearing a safety argument. If a future fixed-name log is spelled so
# that it DOES parse, the fix is its tag in the set above, not a second list of names here.

# ── DEPLOY-FILE DRIFT, CHECKED NIGHTLY ──────────────────────────────────────────────────────────────
# `deploy/check-system-files.sh` is the ONLY instrument that can see an installed helper diverging from
# the repo, and nothing ran it on a schedule — so drift surfaced when somebody happened to look. On
# 2026-08-15 that was three weeks after the brief, and the stale file was `tepna-restart.sh` missing the
# `deploy` verb: the fix for the Deploy button had been MERGED FOR A DAY with CI green while the field
# stayed broken. Nothing in the repo could have said so.
#
# ⚠️ IT REPORTS, IT DOES NOT JUDGE. This deliberately does NOT feed `ok`. QC already returns ok=false on
# ~10 of 11 nights for a benign doffing gap, and a drifted deploy file is an OPERATOR action (`--install`,
# or a hand `rm` for a superseded leftover) rather than a bad night's capture. Another axis in an alarm
# nobody reads is worth nothing.
#
# ⚠️ COUNTS, NOT THE EXIT CODE. The exit code is a single bit and the two classes need OPPOSITE responses.
# (It does carry SUPERSEDED, contrary to a first reading — line ~168 increments `drift` as well as
# `stale_etc`, measured exit 1 — but "something drifted" still cannot say WHICH.)
_SYSTEM_FILES_SH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "deploy", "check-system-files.sh")
_SYSTEM_FILES_TIMEOUT_S = 60.0
_DEPLOYED_MARKER = "/usr/local/lib/tepna"  # helper_path.SYSTEM_DIRS[0]; absent on a dev checkout
_CHECKOUT_DIR = "/opt/tepna"  # the tree tepna-update.sh fast-forwards


def system_file_drift(
    script: str = _SYSTEM_FILES_SH,
    *,
    timeout: float = _SYSTEM_FILES_TIMEOUT_S,
    marker: str = _DEPLOYED_MARKER,
    runner=None,
) -> "dict | None":
    """Counts from `check-system-files.sh --json`, or `None` when no claim can be made.

    `None` for every unhappy path — not a deployed host, script absent, timed out, unparseable — because
    a zeroed record would read as "nothing has drifted", which is the one wrong answer available here.
    The script is read-only without `--install`, never restarts anything and never deletes, so it is
    safe on a schedule.
    """
    if not os.path.isdir(marker):
        return None  # a dev checkout has nothing installed to drift
    if not os.path.exists(script):
        return None
    run = runner or subprocess.run
    try:
        p = run(["bash", script, "--json"], capture_output=True, text=True, timeout=timeout)
    except Exception:  # noqa: BLE001 — a QC extra may never break QC
        return None
    try:
        out = json.loads((p.stdout or "").strip().splitlines()[-1])
    except Exception:  # noqa: BLE001
        return None
    if not isinstance(out, dict):
        return None
    out["exit"] = p.returncode
    out["checkout_clean"] = _checkout_clean(runner=run)
    return out


def _checkout_clean(checkout: str = _CHECKOUT_DIR, *, runner=None) -> "bool | None":
    """Is the deploy checkout clean? `None` when it cannot be said.

    ⚠️ THIS IS THE CONDITION; HEAD-CURRENCY IS A LAGGING SYMPTOM OF IT. `tepna-update.sh` refuses a dirty
    tree — *"ERROR: /opt/tepna has uncommitted changes — refusing to touch it"* — which is correct (it
    will not fast-forward over someone's work) and severe: ONE stray untracked file silently halts every
    future deploy, and the only outward sign is a `systemctl --failed` entry on a box nobody logs into.
    It has happened: an untracked `capture-host/vigil.sh` plus a `chmod +x` that git counted as a mode
    change were together enough.

    A dirty tree does NOT make HEAD stale at the moment it appears — it makes it stale from the NEXT
    merge. So a HEAD-currency check reads green for up to an hour after the box has actually stopped
    deploying, and catches the breakage only after the first missed pull. This catches it when it breaks.
    (Suggested in review, and it is the same move as measuring the tree rather than the ref.)

    ⚠️ `core.fileMode=true` here, so `chmod +x` on a tracked file IS a modification — fixing an exec bit
    by hand creates the very dirt that blocks the updater. Let the commit carry the mode.
    """
    if not os.path.isdir(os.path.join(checkout, ".git")):
        return None
    run = runner or subprocess.run
    try:
        p = run(
            ["git", "-C", checkout, "status", "--porcelain"],
            capture_output=True,
            text=True,
            timeout=_SYSTEM_FILES_TIMEOUT_S,
        )
    except Exception:  # noqa: BLE001 — a QC extra may never break QC
        return None
    if p.returncode != 0:
        return None
    return not (p.stdout or "").strip()


_SUMMARY_NAME = "QC-SUMMARY.json"

# A gap this long between two capture SESSIONS starts a new one, so coverage is judged against the CURRENT
# session's span, not the whole date folder. A date dir rolls by the session's START date (writers.night_dir),
# so a box that ran all day piles the daytime tests AND the evening's sleep session into one YYYY-MM-DD dir —
# and measuring a stream that is streaming perfectly RIGHT NOW against that ~19 h wall-clock span reads it as
# ~0 % (a false 'degraded', the very inversion of the false-confidence bug coverage exists to catch). One hour
# comfortably spans reconnect churn / a bathroom break (kept in one session) but splits a genuine new sitting.
_SESSION_GAP_SEC = 3600.0
# How far into a day a capture may open and still be ASKED whether it continues last night. A cost
# guard on the probe, not a correctness threshold — see prev_probe_window, whose second arm asks on
# behalf of a folder that holds no night signal at all, whatever the clock says.
_PREV_PROBE_SEC = 12 * 3600.0
# Stamp parsing moved to writers.file_stamp (audit F5) — anchored, year-validated, one implementation.


# ── THE NIGHT BAND ──────────────────────────────────────────────────────────────────────────────────
# A capture SESSION is not a night. Contiguity was a workable proxy while the box recorded only at night;
# under continuous recording a 1 h gap almost never splits, so sessions measured 31.73 h, 16.24 h and
# 20.39 h on 2026-08-13/14/15 — QC called a 31.7-hour block "the night".
#
# ⚠️ THE FOLDER PROBLEM IS ALREADY SOLVED and this is NOT that. Sessions merge across midnight and
# `searched_dirs` spans both folders (QC-SCOPE-RESOLUTION-2026-07-28); all three judged sessions above
# cross midnight correctly. What remains is day-vs-night INSIDE one contiguous session.
#
# 18:00 -> 10:00 deliberately WIDE. The upper edge was measured over 28 nights
# (HRVDEX-ALL-NIGHT-SCOPE-2026-07-20): 27 started 21:00-23:00 and one started at 01:06, and a
# `getUTCHours() < 10` "morning only" rule kept 1 of 28. A band fitted to the mode drops the outlier
# night entirely, which is the failure this inherits rather than repeats. 16 h is longer than anyone
# sleeps ON PURPOSE — it bounds where a night may fall, it does not claim the subject was in bed for it.
#
# 🔴 THE LOWER EDGE WAS MOVED 20 -> 18 BY OWNER RULING ON 2026-10-05, NOT BY A REFIT. "The recording
# defines the night", and a recording begins at the first donning after 18:00; the 28-night measurement
# above never bore on this edge, since every one of those nights began at 21:00 or later (and one at
# 01:06). Recorded as a ruling so a later reader does not mistake it for a measured result and
# "correct" it back.
# ⚠️ AND IT IS NOT A NO-OP, measured before the edit over the vigil mirror (73 nights, 4060 distinct
# sessions): 437 sessions start in [18:00, 20:00) — the ONLY window this constant can reassign — and
# they sit in 50 of the 73 nights. Under 20 a 18:30 donning anchored to the PREVIOUS evening's band, a
# band that does not even contain it (the [10:00, begin) hours fall in no band that contains them);
# under 18 it anchors to the evening it started in, which is what the ruling asks for. The 23 nights
# with no 18:00-19:59 session are unchanged by construction.
#
# ── TWO BANDS, BECAUSE THIS ONE WAS DOING TWO JOBS ──────────────────────────────────────────────────
#
# 🔴 MEASURED 2026-10-18, implementing the owner's noon-to-noon ruling: making THIS band tile the clock
# reds 24 tests across six files, and reading them is what separated the two jobs it holds.
#
#   1 · ATTRIBUTION — WHICH night a session belongs to. `nights_index` calls `night_band` and keeps only
#       `strftime("%Y-%m-%d")` of the begin edge, so for those two sites the band is a KEY and its edges
#       never touch a number. The owner's 2026-10-13 ruling governs this job, and `night_key_band` below
#       now serves it.
#   2 · ADMISSION — WHAT counts as this night's signal. `night_view` CLIPS rows to this band, so a
#       session entirely in daylight yields no night rows; `solid_night_inputs.band_of` feeds `in_band`,
#       which keeps an afternoon file out of a night's evidence and refuses a noon clock sidecar as a
#       night's comparison. These edges ARE numbers, and a 24 h band would make every one of them
#       vacuous — a daylight sitting would contribute its rows to the night, and a noon sidecar would
#       vouch for a night that never had a comparison. That is §∅ inverted: night signal manufactured
#       out of daytime wear. The ruling does not ask for it, and its own words ("a flagged session is
#       never judged as a night") ask for the opposite.
#
# So THIS band keeps job 2 at 18/10 and the measurements below stand. The key is a separate function.
_NIGHT_BEGIN_H = 18
_NIGHT_END_H = 10

# ── THE NIGHT KEY — OWNER RULING, 2026-10-13 ────────────────────────────────────────────────────────
# 🔴 Noon-to-noon, labelled by the EVENING date (AskUserQuestion, relayed by Kestrel). It replaces an
# earlier "start − 6 h" reading and answers `NIGHT-IS-THE-RECORDING-2026-10-05-BRIEF` §⑤'s first bullet.
# A session starting from 12:00 on D through 11:59 on D+1 belongs to night D. The owner's reason:
# research actigraphy tools use this window, and a 06:00 cut splits a 06:30 re-pair off its night.
#
# ⚠️ THIS BAND TILES THE CLOCK, which is the ruling's "no session falls between two nights", and that is
# the whole difference from the band above. Under 18/10 the eight hours [10:00, 18:00) fell in no band
# containing them, so a 13:00 session was keyed to the previous evening — a band that ended at 10:00 and
# did not contain it. `nights_index`' own comment recorded that mismatch as "`nightqc`'s to fix"; this
# fixes it.
#
# ⏪ A TILING BAND MADE THE DST HOUR VISIBLE, where a 16 h band hid it: naive local arithmetic put
# consecutive anchors 23 or 25 real hours apart on the two changeover days against a computed 24 h width,
# so the keys left a 1 h gap or shared a 1 h overlap at the seam. 2026-10-18 moved both bands into the
# FLOATING frame, which has no DST, so the tiling is exact on every day of the year. `_floating_band`
# carries the measurement and what the frame costs in exchange.
_KEY_BEGIN_H = 12

# ── THE DAYTIME FLAG'S OWN EDGES ────────────────────────────────────────────────────────────────────
# Ruled separately in the same 2026-10-13 answer: a session starting from 10:00 through 18:00 carries a
# `daytime` flag, and a flagged session is never judged as a night.
#
# ⚠️ THESE TWO NUMBERS EQUAL `_NIGHT_END_H` AND `_NIGHT_BEGIN_H` TODAY, and they are still their own
# constants. The flag used to be computed from the sleep band's uncovered gap, which made it an artefact
# of that band: the next ruling that moves a sleep edge would move the published flag with it, silently
# and in a surface the owner ruled separately. Coincident is not derived.
_DAYTIME_BEGIN_H = 10
_DAYTIME_END_H = 18


def _floating_band(ts: float, begin_h: int, width_h: int) -> tuple:
    """`[begin, end)` as FLOATING seconds for the band of width `width_h` h that opens at `begin_h`.

    THE FRAME IS THE WHOLE POINT, and it changed on 2026-10-18. Both bands used to decompose `ts` with
    `datetime.fromtimestamp` and rebuild the edge with `.timestamp()`, which resolves civil components
    THROUGH THE READER'S ZONE. Every stamp a band is given is floating — `_session_of`,
    `floating_stamp_s` and `nights_index.session_epoch` all say so — so the anchor test
    `d.hour >= begin_h` compared a reader-shifted hour against a civil constant.

    🔴 THE DAMAGE WAS A WHOLE DAY, not a shifted edge. Measured 2026-10-18 on the floating stamp
    `20261004130000`: the key band began 2026-10-04 12:00 in UTC, 2026-10-03 16:00 in New York and
    2026-10-04 03:00 in Tokyo. The night KEY moved by a day, and in two of the three zones the edge was
    not the noon the function names. Residue
    `2026-10-12-the-night-band-mixes-a-floating-stamp-with-a-local-epoch`; CLAUDE.md §🔒 requires an
    identical clock under a changed `TZ`.

    Both sides are civil here — a floating stamp and a civil hour — so the zone cancels and the band
    needs no writer offset at all. That is `_midnight_of`'s reasoning applied to the edges, and
    `floating_stamp_s`'s docstring carries the rule: a floating second is comparable to another floating
    second, and only reaching the `mtime` frame costs an offset.

    ⏪ AND THE DST WARNING THESE FUNCTIONS CARRIED IS GONE RATHER THAN SUPPRESSED. Naive local
    arithmetic put consecutive anchors 23 or 25 real hours apart on the two changeover days while the
    width stayed a computed 24 h, so the key bands left a 1 h gap or shared a 1 h overlap at the seam.
    The floating frame has no DST, so the tiling is now exact on every day of the year. The band stops
    describing real ELAPSED hours on those two days, which is right for a function whose whole job is
    attribution by civil hour — and `recover_writer_offset` is still the one place a real duration comes
    from.
    """
    d = datetime.fromtimestamp(ts, timezone.utc)
    anchor = d.date() if d.hour >= begin_h else (d - timedelta(days=1)).date()
    begin = float(calendar.timegm(anchor.timetuple())) + begin_h * 3600.0
    return begin, begin + width_h * 3600.0


def night_band(ts: float) -> tuple:
    """The [begin, end) night band containing `ts`, as epochs.

    Anchored on the EVENING date: a stamp at or after `_NIGHT_BEGIN_H` belongs to the band starting that
    evening, a stamp before it belongs to the previous evening's. So 02:42 and 22:30 either side of one
    midnight land in the SAME band, which is the whole point.

    FLOATING on both sides, matching `_midnight_of` — `_floating_band` carries the frame and what the
    old naive-local arithmetic cost.

    ⚠️ THIS IS THE SLEEP WINDOW, NOT THE NIGHT KEY. It decides what counts as a night's signal, and
    `night_key_band` decides which night a session belongs to. `_NIGHT_BEGIN_H`'s comment carries the
    measurement that separated them.
    """
    return _floating_band(ts, _NIGHT_BEGIN_H, 24 - _NIGHT_BEGIN_H + _NIGHT_END_H)


def night_key_band(ts: float) -> tuple:
    """The [begin, end) NOON-TO-NOON band containing `ts`, as epochs — the band a night is KEYED by.

    Owner ruling 2026-10-13: a session starting from 12:00 on D through 11:59 on D+1 belongs to night D,
    and the key is the EVENING date. `_KEY_BEGIN_H`'s comment carries the ruling and its consequences.

    ⚠️ IT TILES THE CLOCK, AND THAT IS THE POINT. Every stamp lands in exactly one band, so no session
    falls between two nights — the one thing the 16 h sleep band cannot give, because the eight hours it
    does not cover have to be charged somewhere. Width is a fixed 24 h.

    ⚠️ NEVER PASS THIS TO `in_band` OR `night_view`. It admits everything, so it would clip nothing and
    exclude nothing: a daylight sitting's rows would land in the night and an afternoon sidecar would
    stand as the night's clock evidence. Admission is `night_band`'s job, and `_NIGHT_BEGIN_H`'s comment
    carries the 24-test measurement that separated the two.
    """
    return _floating_band(ts, _KEY_BEGIN_H, 24)


def in_night_band(ts: float) -> bool:
    """Is this floating session start NIGHT SIGNAL at all — inside the band it is attributed to?

    `night_band(ts)` answers which band a stamp is ATTRIBUTED to, and for a DAYLIGHT stamp that band does
    not contain it: the 16 h window leaves [10:00, 18:00) uncovered, so a 13:00 session is attributed to
    the previous evening's band, which ended at 10:00. Containment is therefore the question and the band
    lookup alone is not. `_NIGHT_BEGIN_H`'s note carries why admission keeps the 16 h band while the key
    tiles the clock.

    ⚠️ CONTAINMENT, NEVER `_overlaps_band`. A session start is one instant, `_overlap` of a zero-width
    interval is 0.0, and an overlap test therefore refuses every point. `solid_night_inputs.in_band` asks
    this same question of a FILENAME and compares the same way.

    ⚠️ NEVER `night_key_band`, which is the noon-to-noon KEY band and tiles the clock with no hole — it
    contains every stamp, so this predicate would answer True always and say nothing."""
    b0, b1 = night_band(ts)
    return b0 <= ts < b1


def _overlap(a0: float, a1: float, b0: float, b1: float) -> float:
    """Seconds two intervals share; 0 when they do not touch."""
    return max(0.0, min(a1, b1) - max(b0, a0))


def _band_in_frame(ts: float, offset_sec: float | None) -> tuple:
    """`night_band(ts)` expressed in the SAME frame `ts` is in — floating when `offset_sec` is None,
    the `mtime` frame when it is a number.

    🔴 A BAND IS CIVIL AND A SESSION MAY NOT BE. `sessions` and `judged_session` are instants whenever
    `recover_writer_offset` returned a number and floating civil values when it refused (`summarize`
    publishes which under `writer_offset.frame`), while a band edge is always civil. Comparing the two
    without this conversion is correct in exactly one of those two cases and wrong by a whole UTC offset
    in the other — which is what a local `night_band` used to hide: it matched the recovered case and
    broke the refusing one, and moving the band into the floating frame on 2026-10-18 traded one for the
    other until this helper named the conversion.

    The sign is `recover_writer_offset`'s: `offset_sec` RAISES a floating value into the `mtime` frame
    (EDT = +14400), so the midpoint comes DOWN into the civil frame to choose the band and the edges go
    back UP to meet the sessions.
    """
    if offset_sec is None:
        return night_band(ts)
    b0, b1 = night_band(ts - offset_sec)
    return b0 + offset_sec, b1 + offset_sec


def _overlaps_band(s0: float, s1: float, b0: float, b1: float) -> bool:
    """MEASURED overlap with the band — the only test a JOIN may act on.

    A join absorbs a session, and the hole before it, into the judged night. That is the opposite power
    from `_gap_class`'s, which can only keep a red, so the two cannot share one answer about a session
    whose geometry was never measured: a session that is a POINT in time (`start == end`, which
    `merge_sessions` emits) scores 0.0 here and never joins, even when the point lies inside the band.
    The night keeps the exclusion and `_gap_class` labels it `in-night` — both conservative, in opposite
    directions, which is why this reads `> 0` where that one reads containment."""
    return _overlap(s0, s1, b0, b1) > 0


def _gap_sec_inside(a0: float, a1: float, holes: list[tuple[float, float]]) -> float:
    """Seconds of `holes` lying inside `[a0, a1]` — time no judged session was running.

    The judged window is the envelope across the joined sessions, and the holes between them are not
    capture. Subtracting them is what keeps a joined night from charging a device for time the box
    itself was down: residue `2026-09-25-coverage-spans-two-capture-sessions` measured a union span
    reporting 0.46-0.52 on streams that recorded perfectly through one of the two sessions."""
    return sum(_overlap(a0, a1, h0, h1) for h0, h1 in holes)


def _gap_class(excluded: list, b0: float, b1: float) -> str:
    """Is excluded capture a HOLE IN THIS NIGHT, or capture lying outside the judged night's band?

    `excluded` is the list of sessions left out of the judgement; `b0`/`b1` are the night band of the
    session that WAS judged. Returns `"in-night"` or `"outside-band"`.

    ⚠️ THE CLASS IS "outside-band", NOT "daytime", AND THE DIFFERENCE IS REAL. `FINISHED-WORK` §D
    words this as "in-night hole vs post-night daytime", but the test that actually discriminates is
    placement against THE JUDGED NIGHT'S band, and something can be outside it while being the middle
    of the night — a 00:15 sitting belongs to the PREVIOUS night's band, not to the day. Labelling it
    "daytime" would state a fact not in evidence. What is in evidence is that it does not bear on the
    night being judged, which is the only thing `ok` needs.

    ⚠️ FAILS CLOSED, and every branch here is that rule. Any excluded session overlapping the band —
    including one merely straddling its edge — makes the whole entry `in-night`. Only when EVERY
    excluded session lies wholly outside the band is it out of scope. A band that is not a band
    (`b1 <= b0`) classifies as in-night, because a rule that cannot see must not grant a green.

    The asymmetry is deliberate: this function's only power is to turn a red into a labelled green, so
    it may act on positive evidence that the excluded time was outside the night, never on absence.
    That is the same posture as `unarchived_nights` — a second copy you can currently SEE."""
    if not (b1 > b0):
        return "in-night"
    for sess in excluded:
        s0, s1 = sess[0], sess[1]
        if not (s1 > s0):
            # A POINT IN TIME, NOT AN INTERVAL, and `_overlap` scores it 0.0 against every band — so
            # the `> 0` test below read a point sitting INSIDE the night as outside it, which is the
            # one direction a fail-closed rule must never fail in. `merge_sessions` emits
            # `start == end` on inputs that are documented-normal, so the shape arrives. Placed by
            # containment, the idiom `night_view` already uses for a file of unknown or zero span.
            if b0 <= s0 < b1:
                return "in-night"
            continue
        if _overlap(s0, s1, b0, b1) > 0:
            return "in-night"
    return "outside-band"


def night_view(session, files, offset_sec: float | None = None) -> "dict | None":
    """What of a session actually fell in the night band — span, and rows APPORTIONED to it.

    ⚠️ **Rows are apportioned PRO RATA over each file's own span, not counted.** QC reads filenames and
    counts newlines; it never parses a timestamp (that is what makes it cheap enough to run every ten
    minutes), so it cannot know WHICH rows fell inside the band. Each file contributes
    `rows * overlap(file, band) / file_span`, which assumes a roughly uniform row rate WITHIN one file —
    true for a capture stream, and the assumption is stated here rather than hidden because it is the
    one thing that could make these numbers wrong.

    Measured 2026-08-13..15: a 20.39 h session becomes a 10.42 h night carrying 63 % of its rows, while a
    3.35 h session that was entirely night reads 1.00.

    ⚠️ **REPORTED, NOT JUDGED.** `ok`, `coverage` and `missing` are deliberately untouched. Flipping the
    verdict onto this changes every number in an alarm with no ground truth to validate against; the
    band and the pro-rata assumption should be watched on real nights first. Same stance as
    `system_files`.
    """
    if not files:
        return None
    s0, s1 = session[0], session[1]
    b0, b1 = _band_in_frame((s0 + s1) / 2.0, offset_sec)
    span = _overlap(s0, s1, b0, b1)
    rows = 0.0
    for f in files:
        st = f.get("session")
        if st is None:
            continue
        # `or 0.0` here would collapse UNKNOWN into ZERO — precisely what `file_span_sec`'s contract
        # forbids ("Callers must treat None as unknown, never as zero"). The two are the same arm in
        # this function, because a file whose span we cannot measure has to be placed SOMEWHERE and a
        # point at its start stamp is the only defensible choice — but they are separated here so the
        # distinction survives, and so a future caller reading this does not learn the wrong idiom.
        if f["rows"] is None:
            continue  # unreadable: no row count to place (count_rows); named at the summary level
        raw = f.get("span_sec")
        dur = 0.0 if raw is None else float(raw)
        if dur <= 0:
            rows += f["rows"] if b0 <= st < b1 else 0.0  # unknown or zero span ⇒ a point in time
            continue
        rows += f["rows"] * _overlap(st, st + dur, b0, b1) / dur
    total = known_rows(files)
    return {
        "begin": round(b0),
        "end": round(b1),
        "span_sec": round(span),
        "rows": round(rows),
        "row_fraction": (rows / total) if total else None,
    }


def floating_stamp_s(stamp: str) -> float | None:
    """A `YYYYMMDDHHMMSS` capture stamp as FLOATING seconds, or None — the one conversion, §🔒 §1.

    The stamp is local civil time written by `writers.capture_filename` with NO ZONE, so the only
    viewer-independent reading of it is the components as written: `timegm` encodes them as if UTC,
    exactly as the Clock Contract's `Date.UTC(...)` does for `tMs`. `strptime(...).timestamp()` does the
    opposite — it resolves those components THROUGH THE READER'S ZONE — and that is how the same night
    came to measure 116,853 s on a UTC box, 102,453 s in New York and 149,253 s in Tokyo, one whole
    offset apart each time (residue 2026-09-24-...-readers-zone, reproduced on 2026-09-09).

    ⚠️ A FLOATING SECOND IS NOT AN INSTANT and must never be differenced against one. `mtime` is an
    absolute instant; subtracting a floating stamp from it is the defect above, not a duration. Two
    floating values may be differenced (the zone cancels). To reach the `mtime` frame a floating value
    must be RAISED by the writer's UTC offset, and `recover_writer_offset` is the one place that offset
    is obtained — by measurement, with a refusal.

    Single-sourced because there were two conversions of this one stamp — here and `timeline._stamp_ms`
    — and a comment in the latter already noted both consumers read what one writer wrote. Two copies of
    a rule is what put `summarize` and `timeline` on different sessions for 27 of 64 nights.
    """
    try:
        return float(calendar.timegm(datetime.strptime(stamp, "%Y%m%d%H%M%S").timetuple()))
    except (ValueError, TypeError):
        return None  # a plausible-year run that is not a real datetime


def _session_of(fname: str) -> float | None:
    """The capture SESSION a file belongs to — the `_YYYYMMDDHHMMSS_` START stamp
    writers.capture_filename() embeds, as FLOATING seconds (see `floating_stamp_s`) — or **None when the
    name carries no such stamp**.

    ⚠️ NONE RATHER THAN THE FILE'S `mtime`, which this returned before, and the change is a FRAME
    correction rather than a policy one. This field is floating by contract; an mtime is an absolute
    instant, so the old fallback put two frames in one field and whatever `file_interval` did to the
    field it did to both. A file with no stamp has nothing floating to place it by, and saying so lets
    `file_interval` use its mtime AS an instant — which is what it already is — instead of raising it by
    an offset it never needed.

    Measured over the corpus, 3 of 10,913 scanned files take this path and all three are analysis
    artifacts (an ECGDex summary, a PulseDex summary, a computed-RR export), none of which defines a
    capture session."""
    stamp = writers.file_stamp(fname)
    return floating_stamp_s(stamp) if stamp else None


def _worn_end(wear: dict | None, name: object) -> dict | None:
    """One device's `worn_end` out of a `loss_audit.wear_ends`-shaped mapping, or None.

    `name` is typed `object` rather than `str` because it arrives as `dev.get("name")`, which is
    legitimately None for a device configured without one — and a missing key is exactly the "cannot say"
    this function already answers with None, so there is nothing to narrow it to.

    ⚠️ ABSENCE IS NULL AT EVERY HOP, and there are four of them: no mapping was supplied, the device is
    not in it, its wear block is unavailable (no usable file), or the block has no `worn_end`. Each is a
    different reason for not knowing and NONE of them is "the device was worn to the end", so every one
    returns None rather than a value the caller could mistake for a measurement."""
    if not isinstance(wear, dict):
        return None
    block = wear.get(name)
    if not isinstance(block, dict):
        return None
    end = block.get("worn_end")
    return end if isinstance(end, dict) else None


def _worn_end_reason(wear: dict | None, name: object) -> str | None:
    end = _worn_end(wear, name)
    reason = end.get("reason") if end else None
    return reason if isinstance(reason, str) and reason else None


def _worn_end_at(wear: dict | None, name: object) -> str | None:
    end = _worn_end(wear, name)
    at = end.get("at") if end else None
    return at if isinstance(at, str) and at else None


def _off_body_tail(
    wear: dict | None, name: object, device_end: object, offset_sec: float | None
) -> tuple[int | None, str | None]:
    """`(seconds, None)` or `(None, reason)` — how long this device kept writing after it came off.

    🔴 THE SPAN IS NOT CUT, AND THAT IS THE DECISION THIS HELPER CARRIES (board #4724). Measured
    2026-11-08 on the 09-23 fixture geometry: the H10 ends the session, its doff stands 1691 s before
    its last write, and `span_sec` reads 20089 over 40179 rows at `coverage` 1.0. A span cut at the
    doff leaves 18398 s against the SAME 40179 rows, so coverage reads 1.0919 — the coverage-above-one
    class #4625 fixed, manufactured on every night whose doff the audit does name. The device sent
    those rows, so the span keeps them, and the tail stands beside it.

    ⚠️ THE TWO TERMS ARE IN DIFFERENT FRAMES, which is why `offset_sec` is an argument and not a
    convenience. `device_end` is an `mtime` — an absolute instant. `worn_end_at` is a CIVIL stamp,
    because every `worn_end` in `loss_audit` comes from a data row or a filename and never from an
    mtime. Subtracting the one from the other needs the writer's UTC offset, and `recover_writer_offset`
    is the one place that offset comes from (§🔒 §1, and `_session_of`'s own frame correction). Reading
    the civil stamp through the READER's zone instead puts the rig 4 h from CI on the same night.

    §∅: the tail is a measurement, or it is `null` with a named reason, never 0. A night whose offset
    was not recovered has no tail of 0 s. It has a tail nobody could place, and a reader must read the
    two apart. FLOORED AT ZERO: a device whose last write precedes its own wear end stopped before it
    came off, which `stopped_early_s` already reports.
    """
    # `or {}` rather than the `if end else` the two readers above use: this function reads a SECOND
    # field off the same block, and mypy cannot carry a narrowing of `end` across the `at` guard.
    end = _worn_end(wear, name) or {}
    at = end.get("at")
    if not isinstance(at, str) or not at:
        return None, "the audit names no wear end for this device"
    reason = end.get("reason")
    if reason != "doff":
        return None, f"the wear end is `{reason}`, which a doff and a loss share (§3.3)"
    # `object` rather than `float | None`: this field arrives from a summary dict, which a reader may
    # have loaded from QC-SUMMARY.json, so a non-number is as absent as a None and both read the same
    # refusal. The check also narrows the type for the arithmetic below.
    if not isinstance(device_end, int | float):
        return None, "this device has no numeric last write to measure a tail against"
    if offset_sec is None:
        return None, "the night's writer offset was not recovered, so a civil wear end cannot meet an mtime"
    try:
        worn = calendar.timegm(datetime.fromisoformat(at).timetuple())
    except ValueError:
        return None, f"the wear end `{at}` is not an ISO-8601 civil stamp"
    return max(0, round(device_end - (worn + offset_sec))), None


def _folder_date(night_dir: str):
    """The datetime.date a YYYY-MM-DD night folder is named for, or None if the basename isn't a date."""
    try:
        return datetime.strptime(os.path.basename(night_dir.rstrip("/")), "%Y-%m-%d").date()
    except ValueError:
        return None


def _prev_day_dir(night_dir: str):
    """Sibling folder for the PREVIOUS calendar day (…/captures/<date-1>), or None if the basename isn't a
    date. The place the pre-midnight half of a cross-midnight session lives."""
    d = _folder_date(night_dir)
    if d is None:
        return None
    return os.path.join(os.path.dirname(night_dir.rstrip("/")), (d - timedelta(days=1)).isoformat())


def _hhmm(epoch: float) -> str:
    """`HH:MM` of a FLOATING second, for a human-readable gap description. Clock Contract §5: decomposed
    in UTC, so every reader of one night names the same minute whatever its own zone. A value in the
    absolute frame comes down to floating first (`_hhmm_in_frame`, `_instant_to_floating`)."""
    return datetime.fromtimestamp(epoch, timezone.utc).strftime("%H:%M")


def _hhmm_in_frame(t: float, offset_sec: float | None) -> str:
    """`HH:MM` of a value in the frame `offset_sec` selects: the inverse of `file_interval`'s raise.
    None is the floating frame (read as it is); a number means an absolute instant, lowered by it."""
    return _hhmm(t if offset_sec is None else t - offset_sec)


def _instant_to_floating(epoch: float, offset_sec: float | None, zone: ZoneInfo | None) -> float:
    """The writer's floating second for an absolute host instant: the inverse of `LocalStampResolver`.
    The writer's offset first, else the zone the resolver read (None is the process zone, as there)."""
    if offset_sec is not None:
        return epoch - offset_sec
    return float(calendar.timegm(datetime.fromtimestamp(epoch, zone).timetuple()))


def prev_probe_window(earliest: float, midnight, *, no_night_here: bool = False) -> bool:
    """Is it worth ASKING the previous folder whether its session runs into this one?

    Purely a cost guard, never a correctness one — the pooling decision is made by contiguity, and this
    only decides whether that question gets asked at all. The cheap near-midnight gate beside it answers
    the common case for free; this widens the probe to the small hours, where a cross-midnight
    continuation is the only thing a session can be. Noon is deliberately generous: the cost of being
    wrong here is one scan, and the cost of being too tight is a night judged as two broken halves.

    ⚠️ `no_night_here` IS THE SECOND REASON TO ASK, and the clock arm cannot state it. A capture opening
    at 15:00 cannot be last night's SESSION, which is the only question the clock arm answers; whether
    last night's FILES sit next door is a different one. A folder whose stamped sessions ALL sit in the
    band's daylight hole holds no night signal at all, so no session test here can say anything about the
    night — and the night may still have crossed midnight into this date.

    Measured 2026-11-15 under PR #5094, logged as row
    `2026-11-15-nightqc-prev-probe-window-reaches-noon-only`: the clause that pools exactly that folder
    sat behind this guard, so a first capture at 14:00 never reached it, and QC kept a verdict over an
    unrelated afternoon sitting while the neighbour held a flawless tri-device night. The price is one
    directory scan per daylight-only folder, and the scan decides nothing on its own —
    `test_summarize_does_not_pool_a_mid_day_session` pins an afternoon folder that now probes and still
    refuses, because the neighbour stopped before this folder's midnight."""
    if midnight is None:
        return False
    if no_night_here:
        return True
    return 0 <= earliest - midnight < _PREV_PROBE_SEC


def _midnight_of(night_dir: str):
    """This folder's date at 00:00 as FLOATING seconds, or None — the frame `f["session"]` is in. Used to
    decide whether the folder's earliest session began just after midnight (⇒ possibly the tail of the
    previous night's session).

    ⚠️ FLOATING, and it changed: this used `.timestamp()` while `earliest` is a floating stamp, so
    `earliest − midnight` mixed frames and the POOLING DECISION moved with the reader's zone — the
    cross-midnight fix could engage in one zone and not another for the same night, which is the
    `0 <= earliest - midnight < _SESSION_GAP_SEC` window shifting bodily by the offset. Both sides are
    civil time here (a folder NAME and a filename stamp), so this needs no offset at all: read both as
    written and the zone cancels."""
    d = _folder_date(night_dir)
    # Through `floating_stamp_s`, not a hand-built 9-tuple: ONE conversion for the whole module, and the
    # tuple's last three members (wday, yday, isdst) were dead weight — `calendar.timegm` reads only the
    # first six, so nothing could ever observe what they held.
    return floating_stamp_s(d.strftime("%Y%m%d") + "000000") if d else None


# NOMINAL sample rate (Hz) per (model, stream) — the honest denominator for a coverage figure. Mirrors the
# rates in webmon's _BPS_BY_MODEL (the second tuple element); duplicated rather than imported because
# nightqc is a pure, dependency-light reporter. A device config's own `rates` override wins over this (the
# Verity ACC is configured at 52 Hz, not its 200 Hz nominal), so this is only the fallback default.
# Annotated because the literals mix int and float ("hr": 1 beside "ppg": 125.738), which mypy
# joins to `object` — so `_NOMINAL_HZ[model].get(stream)` read as a call on `object`. The values
# are all rates; float is the honest common type.
_NOMINAL_HZ: dict[str, dict[str, float]] = {
    "H10": {"ecg": 130, "acc": 200, "hr": 1},
    # NO `ppi` HERE, AND IT MUST NEVER COME BACK. PPI is not a timed stream: the Verity emits one row
    # per BEAT, so a row count over a span measures the heart rate and not the completeness of the
    # capture. A nominal 1 Hz published over-unity coverage for every resting rate above 60 bpm --
    # measured read-only on vigil 2026-10-12 from `/srv/tepna/captures/2026-10-08/QC-SUMMARY.json`:
    # device `Polar Sense 0C301E3F`, 26024 ppi rows over a 24229 s span, `coverage.ppi` 1.07 against a
    # 0.5 floor. `_EVENT_STREAMS` below carries it instead, with the reason it has no coverage.
    # `2026-10-12-ppi-coverage-exceeds-one-on-a-one-hz-denominator`.
    "Verity": {"ppg": 55, "acc": 52, "gyro": 52, "mag": 50},
    # O2Ring ppg is the observed ROW rate (~125.7), NOT the 125.000 ADC clock: the file counts one row per
    # sample PLUS one per inserted `156` beat marker, and a coverage figure divides ROW count by span — so
    # the honest denominator here is the row rate. DEVICE-RATE-TRUTH §2; distinct from capture.O2PPG_FS_DEFAULT.
    # O2Ring `acc` is the RECORD rate (~9.979), and that is deliberate for the same reason `ppg` above
    # is a row rate: `measured_hz` reads rows off the file and `_expected_hz` is what it is compared
    # against, so a denominator that is not the row rate reports a healthy stream as mismatched. The
    # ring's ACC is a ZERO-ORDER HOLD — it MEASURES at 1.5625 Hz and the capture path writes 10 Hz
    # records, so ~84 % of records repeat the previous value (measured over two nights: record rate
    # 9.979–10.000, distinct-value rate 1.562–1.565, 6.387–6.396 records per distinct value = 32/5).
    # Coverage asks "did the stream keep arriving", which the record rate answers. Anything asking
    # "how much was MEASURED" — epoch grids, independent-sample counts, information content — must use
    # `_MEASUREMENT_HZ` below instead, or it is 6.4x wrong.
    "O2Ring": {"spo2": 1, "ppg": 125.738, "acc": 9.979},
}

# The rate at which a device actually MEASURES, where that differs from the rate it emits records at.
# Separate from `_NOMINAL_HZ` on purpose: they answer different questions and conflating them is the
# defect this table exists to prevent. Absent ⇒ the two are the same and the record rate is the
# measurement rate. NEVER use this as a coverage denominator against a row count.
_MEASUREMENT_HZ = {
    "O2Ring": {"acc": 1.5625},
}

# Streams that carry ONE ROW PER EVENT rather than one row per time tick. They have no nominal rate, so
# no row count over a span is a coverage for them, and the value maps each to the reason published in
# its place (∅: an output over absent input reports the absence, with a NAMED reason).
#
# ⚠️ THIS IS NOT A GAP THAT A BETTER DENOMINATOR WOULD CLOSE. A partial PPI loss is not decidable
# from a row count at all: 26024 rows and 20000 rows are a fast heart and a slow one as readily as a
# complete capture and a lossy one. A stream that delivered NOTHING is still caught -- `rows == 0`
# reaches `missing` above this guard -- so what is given up is a degraded-PPI signal that never existed.
_EVENT_STREAMS: dict[str, str] = {
    "ppi": "one row per beat, not per second — a row count measures heart rate, never completeness",
}

# Below this fraction of the expected rows a stream that DID produce data is still "degraded" — the trickle
# that reads green under a bare zero/non-zero test (the Verity IMU delivering ~40% of nominal, a stream that
# died at hour one) but is not a healthy night. Coverage is an ESTIMATE (span from file mtimes), so the bar
# is deliberately generous — it flags a real hole, not normal jitter.
_DEGRADED_BELOW = 0.5

#: The Polar device epoch, in Unix milliseconds. Device stamps are ns since 2000-01-01
#: (polar-ble-sdk `TimeSystemExplained.md`; `capture.py:_POLAR_EPOCH` carries the same instant), and
#: `Phone timestamp` is a Unix instant — so an arrival offset MUST difference them on one epoch.
#: Anchored in UTC deliberately, and both halves are stated by the producer: the device counter is UTC
#: (`capture.py:_utcnow` — "Device clocks are set in UTC ... so skew is measured against UTC") while the
#: host column is naive LOCAL civil time (`writers._phone_ts`, written from `_now()`), so `.timestamp()`
#: converts the host side and this constant converts the device side. 946 684 800 000 ms is the
#: 1970→2000 delta, and it is exactly what was being added to every reading before this was subtracted.
_POLAR_EPOCH_MS = datetime(2000, 1, 1, tzinfo=timezone.utc).timestamp() * 1000.0
_MIN_SPAN_SEC = 300.0  # too little elapsed capture to judge a rate — report coverage as unknown, not low


def _model_of(dev: dict) -> str:
    blob = f"{dev.get('model', '')} {dev.get('name', '')}".lower()
    return "H10" if "h10" in blob else ("Verity" if ("verity" in blob or "sense" in blob) else "O2Ring")


# The markers that make a device RECOGNISED. `_model_of` defaults an unknown device to "O2Ring" so its
# callers always get a string; that default must never reach the nominal-rate table, because a sensor
# this suite has never seen would then inherit the O2Ring's rates and be judged against them. A user can
# change any device's rate at any time and can attach sensors whose rates are documented nowhere — the
# honest answer for those is "no reference rate", not "the last model in the if-chain".
_MODEL_MARKERS = (("H10", ("h10",)), ("Verity", ("verity", "sense")), ("O2Ring", ("o2ring", "wellue", "viatom")))


def _recognised_model(dev: dict):
    """The model, only if the device actually matches a known marker. None for anything else."""
    blob = f"{dev.get('model', '')} {dev.get('name', '')}".lower()
    for name, marks in _MODEL_MARKERS:
        if any(m in blob for m in marks):
            return name
    return None


def measurement_hz(dev: dict, stream: str):
    """The rate this device MEASURES `stream` at, when that differs from the rate it writes records.

    The O2Ring's ACC is the case this exists for: it measures at 1.5625 Hz and the capture path writes
    ~10 Hz records, so 84 % of records are a zero-order hold of the previous value. That is the §7
    DRAWN-AXIS shape and NOT the §∅ absence shape — the held value is real data at a real, lower rate,
    so it must not be recorded as absence, and a run-length rule keyed on constant runs would convict
    the device for working as designed (99.8 % of its runs are length 6 or 7).

    None ⇒ no separate measurement rate is known, so the record rate IS the measurement rate. A caller
    computing independent samples, an epoch grid or information content must use this and not
    `_expected_hz`; a caller computing coverage must use `_expected_hz` and not this."""
    dev_rate = (dev.get("measurement_rates") or {}).get(stream)
    if dev_rate:
        return float(dev_rate)
    model = _recognised_model(dev)
    if model is None:
        return None
    return _MEASUREMENT_HZ.get(model, {}).get(stream)


def _expected_hz(dev: dict, stream: str):
    """The rate to judge coverage against: the device's CONFIGURED rate for this stream if set, else the
    model nominal for a RECOGNISED model, else None (unknown — no coverage claim for a stream we have no
    reference rate for, and no borrowed one from a model this device is not)."""
    rate = (dev.get("rates") or {}).get(stream)
    if rate:
        return float(rate)
    model = _recognised_model(dev)
    if model is None:
        return None
    # Direct subscript, not `.get(model, {})`: `_recognised_model` returns a key of this table or None,
    # and None already returned above — so a default here is an arm no input can reach, and an
    # unreachable arm is removed rather than tested.
    return _NOMINAL_HZ[model].get(stream)


# How many rows to read when measuring a rate off a stream file. The device stamp is monotonic and the
# rate is constant within a session, so a few thousand rows settle it — and a 456 MB PPG file must never
# be read whole just to name its rate.
_RATE_SAMPLE_ROWS = 4000
_RATE_MIN_ROWS = 200  # below this the span is too short to divide by
_RATE_MISMATCH_TOL = 0.10  # 10 % — wider than crystal error, far narrower than a rate SWAP


#: The longest step from one packet to the next that still counts as signal. The Muse sends many packets
#: a second, so a longer step is a silence. It also stops a loss of 256 packets, which the counter cannot show.
_PACKET_STEP_MAX_S = 1.0


#: The header of a file with one row per radio packet: the raw file of the Muse.
_PACKET_HEAD = writers.StreamWriter.HEADERS["muse"]


def _above_100(share: float) -> str:
    """The reason that stands in place of a coverage of more than 100 %."""
    return f"above-100-percent: {share:.0%} of the time, so the rate or the span is wrong"


def packet_signal_s(path: str) -> float | None:
    """The seconds of signal in a file of numbered packets, or None for each other layout.

    THESE ROWS HAVE NO RATE. A packet holds a varying number of records, so the packets of one second
    depend on the preset and the radio: 96.7 in the evidence capture of MUSE-ATHENA-PROTOCOL §2, and
    other speeds elsewhere. No source declares one. The packets come in bunches, so the median step of the
    first rows gives different rates for one and the same speed, and the coverage could pass 100 %.

    THE DECLARED VALUE IS THE PACKET COUNTER (§2.1). The device adds 1 for each packet that it sends, so a
    step of `n` means that `n - 1` packets are lost, and one part in `n` of that time arrived."""
    try:
        with open(path, "rb") as fh:
            if fh.readline().strip() != _PACKET_HEAD.encode():
                return None
            got = 0.0
            prev: tuple[int, int] | None = None
            for line in fh:
                parts = line.split(b";")
                try:
                    at, count = int(parts[1]), int(parts[2])
                except (IndexError, ValueError):
                    continue  # no trusted counter or no device time: the next row steps over it, as over a loss
                if prev is not None:
                    step = (at - prev[0]) / 1e9 / (muse_athena.lost_between(prev[1], count) + 1)
                    # A small step back counts as itself, so a pair of packets out of order adds nothing.
                    if abs(step) <= _PACKET_STEP_MAX_S:
                        got += step
                prev = (at, count)
    except OSError:
        return None
    return got


def measured_hz(path: str, max_rows: int = _RATE_SAMPLE_ROWS):
    """The rate a stream file ACTUALLY carries, read off its device timestamps. None when unsayable.

    ⚠️ THE CONFIGURED RATE IS A REQUEST, NOT A FACT, and the gap between them is a documented way to
    lose a night. `polar_pmd`'s SDK-MODE block records it: every stream must be STOPPED before SDK mode
    is entered, or the device answers `ERROR_INVALID_STATE` (0x0C) — and 0x0C sits in
    `TRANSIENT_STATUS`, so a caller that only asks `is_transient` reads the refusal as "try again
    later" and records the whole night at 55 Hz believing it asked for 176.

    `capture.py` already logs `{"want": ..., "got": ...}` for the NEGOTIATED rate, which is a different
    claim: negotiation is what the device said it would do. This is what the bytes on disk actually are,
    and it is the only one of the three that cannot be wrong about itself.

    Uses the `sensor timestamp [ns]` column — the DEVICE clock — deliberately, not the host stamp: the
    host column is back-timed across each packet from one arrival, so it measures the packet cadence
    rather than the sample rate.

    ⚠️ THE ANSWER IS NOT THE NOMINAL RATE, AND THE FRACTION IS REAL. Measured on the 2026-08-11/12 box
    captures, with the mechanism identified for each:

      H10 ecg     129.995 Hz   ~-38 ppm from 130 (ecgdex-dsp records 129.9866-129.9966)
      H10 acc      50.788 Hz   delta is EXACTLY 645 ticks of a 32768 Hz clock: 32768/645 = 50.7876.
                               Never 50 Hz, and not a drifting 50 — a divided watch crystal.
      Verity ppg   55.114 Hz   |  one timebase: 176.429/55.114 = 3.2013 against a nominal 3.2, so both
      Verity ppg  176.429 Hz   |  sit ~+2000 ppm above nominal. Consistent, not noise.

    These match the negotiated rates `polar_pmd` already records ("ECG 129.94 vs 130, H10 ACC 50.72 vs
    50, Verity PPG 55.11 vs 55"), and row-inflation was ruled out directly: file rows equal the summed
    `n_samples` the device reported, ratio 1.000000 on all three Polar streams.

    ⚠️ THAT LAST CHECK IS WHY THIS IS PMD-ONLY. The O2Ring's pleth file writes one row per sample PLUS
    one per inserted `156` beat marker, so counting its rows yields ~125.7 for a 125.000 Hz ADC — a row
    rate wearing a sample rate's units. This function would report that inflated figure as a rate. It is
    saved only by the layout guard above (the ring's file carries no `sensor timestamp` column, so it
    returns None), which is luck rather than design: do NOT relax that guard.
    """
    ns: list[int] = []
    try:
        # errors="replace", like every other text reader here: invalid bytes must degrade to a
        # row that fails to parse (already handled, and bounded by _RATE_MIN_ROWS below), never
        # to a UnicodeDecodeError — that is a ValueError, so the `except OSError` around this
        # would NOT catch it and one corrupt file would take the whole night's QC with it.
        with open(path, encoding="utf-8", errors="replace") as fh:
            head = fh.readline()
            if "sensor timestamp" not in head:
                return None  # not a PMD stream layout — say nothing rather than guess
            if head.strip() == _PACKET_HEAD:
                return None  # one row per packet at uneven steps: see `packet_signal_s`
            for i, line in enumerate(fh):
                if i >= max_rows:
                    break
                parts = line.split(";")
                if len(parts) < 2:
                    continue
                try:
                    ns.append(int(parts[1]))
                except ValueError:
                    continue  # BOUNDED BY A FLOOR, which is why this one stays quiet: if
                    # enough rows drop, `len(ns) < _RATE_MIN_ROWS` refuses below
                    # and returns None rather than a rate built from scraps
    except OSError:
        return None
    if len(ns) < _RATE_MIN_ROWS:
        return None
    # MEDIAN INTER-SAMPLE DELTA, not (n-1)/span across the endpoints. A single dropout inside the
    # window inflates the span and makes an endpoint estimate UNDER-report the rate — the worst
    # direction, because a 176 Hz stream with one gap would then read as ~55 and be filed as a failed
    # rate swap. The median ignores any minority of gaps entirely.
    deltas = sorted(ns[i] - ns[i - 1] for i in range(1, len(ns)))
    step_ns = deltas[len(deltas) // 2]
    if step_ns <= 0:
        return None  # a stalled or drawn counter cannot name a rate
    return 1e9 / step_ns


def _rate_key(dev: dict) -> str:
    """The identity `rate_reality` files a measurement under, and `summarize` looks it up by.

    ⚠️ SHARED SO THE TWO CANNOT DISAGREE — they did. `rate_reality` keyed its rows
    `dev.get("name") or dev.get("model") or "?"` while `summarize` looked up
    `d.get("name") or d.get("device_id")`. Identical for a NAMED device, and for a nameless one the
    measurement is filed under the model and sought under the id, so it is never found: coverage
    falls back to the CONFIGURED rate, which is exactly the failure `measured_hz` exists to catch
    ("you asked for 176 and recorded 55"). A nameless device is a supported shape — `summarize`'s own
    `or did` fallback is what says so.

    Same reasoning as `merge_sessions` being shared by `summarize` and `timeline.build` "so the two
    cannot disagree about what the session is" — they had, and the fix was one definition rather than
    two that happen to match.

    ⚠️ THE `device_id` FALLBACK IS NOT COVERED BY A TEST, and saying so is the point. Once both callers
    share this function they agree whatever it returns, so the clause cannot change a lookup — it only
    keeps two devices with NEITHER a name NOR a model from both keying to "?" and shadowing each
    other's measurement. That scenario is real but I could not build it with the current fixture
    harness in reasonable time, so the clause is defensive and UNVERIFIED rather than proven. It is
    kept because removing a guard one failed to test is not the same as showing it unnecessary."""
    return dev.get("name") or dev.get("model") or dev.get("device_id") or "?"


# 🔴 A CONFIGURED STREAM NAME IS NOT ALWAYS ITS FILE TAG, and assuming so is silent in BOTH
# directions. The config asks for `acc`; `capture.py` writes the O2Ring's accelerometer through
# `StreamWriter(accraw_path, "accraw")`, so the file lands as `..._ACCRAW.txt` while the Polar
# Verity's identical `acc` lands as `..._ACC.txt`. Two devices, one config word, two tags.
#
# Measured on vigil 2026-09-05: `stream.upper()` matched neither the 38 ACCRAW files on disk nor
# 2.1 MB of accelerometer data in the live session, so QC reported `missing stream(s):
# Wellue O2Ring-S:acc` every ~10 min against data that was arriving perfectly. That is a false
# alarm in the ONE channel whose whole job is to announce data loss — the cost is not the wrong
# line, it is that a reader who sees it nightly stops believing the true one.
#
# The two consumers fail differently from the same cause, which is why this is a shared helper and
# not a patch at one site: coverage reports a stream MISSING (loud and wrong), while `rate_reality`
# finds no candidate file and emits no row at all (silent and wrong).
# The Muse S Athena writes its EEG frame file as `_RAW.txt` (`capture.run_muse_athena` builds it with
# `_path("raw", "txt")`, and its own comment reads `<base>_RAW.txt`), so a configured `eeg` stream
# matched neither `EEG` nor anything else and the Muse read absent on every night it recorded. Same
# cause, same two consumers as `acc` above. The RUNS / SEAMS sidecars end in `RAWRUNS` / `RAWSEAMS`,
# so `_RAW.txt` cannot match them — stated here because it is the reason the union is safe.
_STREAM_FILE_TAGS = {"acc": ("ACC", "ACCRAW"), "eeg": ("EEG", "RAW")}


def stream_file_tags(stream: str) -> tuple[str, ...]:
    """Every file tag a configured stream may legitimately be written under, upper-case.

    Default is the name upper-cased, which is right for every stream but the exception above. A
    UNION rather than a per-device mapping on purpose: no device writes both tags (verified on the
    real corpus — 38 `_ACCRAW.` against 2 `_ACC.` on 2026-09-05, disjoint by device), so accepting
    either cannot mask one device's loss with another's data, and a device that changes which it
    writes does not silently become `missing`."""
    return _STREAM_FILE_TAGS.get(stream, (stream.upper(),))


def pmd_negotiations(night_dir: str) -> dict:
    """`(device, stream) -> {"chosen": hz|None, "offered": str|None, "starts": n}` from `PMDNEG.csv`.

    The middle term `rate_reality` never had. Until this sidecar existed it compared the CONFIG against
    the FILE, so "the device refused the rate" and "the link dropped packets" arrived at the reader as
    the same disagreement. What the device agreed to sits between them.

    ⚠️ ONLY STARTED negotiations count toward `chosen`, and the vocabulary is DERIVED from
    `polar_pmd`, never restated here — a second copy of "which ack means started" is how the sidecar
    and the daemon would come to disagree about the same night. Refused starts still raise `starts`,
    so a stream that negotiated five times and began none reports its count with a null rate.

    ⚠️ Disagreeing starts give **None**, not a first or a majority: a session that began at 55 Hz and
    reconnected at 176 was not captured at either, and averaging them would invent a rate no sample
    was taken at (§∅). The count is published beside it so the reader sees the denominator."""
    started = {polar_pmd.CTRL_STATUS[c] for c in polar_pmd.CTRL_STATUS if polar_pmd.is_started(c)}
    out: dict = {}
    path = os.path.join(night_dir, writers.PMDNEG_NAME)
    try:
        with open(path, encoding="utf-8", errors="replace") as fh:
            rows = fh.read().splitlines()
    except OSError:
        return out
    for line in rows[1:]:
        p = line.split(";")
        if len(p) < 9:
            continue  # a torn row is skipped, exactly as every sidecar reader does
        key = (p[1], p[3])
        rec = out.setdefault(
            key, {"chosen": None, "chosen_min": None, "offered": None, "starts": 0, "_seen": set(), "_menus": set()}
        )
        rec["starts"] += 1
        # THE MENU IS A PROPERTY OF THE DEVICE, NOT OF THE OUTCOME, so it is read from every row —
        # a refused START still carries the settings block the device reported before refusing.
        # Measured on the box the day this shipped: a Verity left on its charger refused 63 ACC
        # starts in an hour, every row recording `offered 52`, and this reported `offered: None`
        # while the file said 52 sixty-three times — a null where a measurement exists, which is
        # §∅ inverted. `chosen` stays started-only (below): what was captured at IS an outcome.
        if p[5]:
            rec["_menus"].add(p[5])
        if p[7] not in started:
            continue
        try:
            rec["_seen"].add(int(p[6]))
        except ValueError:
            pass  # a blank or torn rate is an ABSENCE, not a zero
    for rec in out.values():
        rec["chosen"] = next(iter(rec["_seen"])) if len(rec["_seen"]) == 1 else None
        # The LOWEST agreed rate, which starts that disagree still state. `chosen` cannot answer "did each
        # start run above X", because it is None when no start ran and also when two starts differ.
        rec["chosen_min"] = min(rec["_seen"], default=None)
        rec["offered"] = next(iter(rec["_menus"])) if len(rec["_menus"]) == 1 else None
        del rec["_seen"], rec["_menus"]
    return out


# The highest PPG rate a Verity streams OUTSIDE SDK mode. A start above it is the witness of SDK mode,
# where the device serves no PPI and no HR (briefs/POLAR-ONBOARD-BACKUP-2026-08-01-BRIEF.md).
VERITY_NORMAL_PPG_MAX_HZ = 55
_SDK_ONLY_ABSENT_STREAMS = ("ppi", "hr")


def sdk_mode_witnessed(night_dirs) -> set[str]:
    """The devices whose every agreed PPG start in `night_dirs` ran above `VERITY_NORMAL_PPG_MAX_HZ`.

    The witness is the rate the device AGREED TO in `PMDNEG.csv`, never the config. A device with no
    agreed PPG start, or with one start at or below 55 Hz, is not in the set, so its absent PPI still
    reads as absent. The LOWEST rate of each folder decides: a folder whose starts differ gave no rate
    here before, so one start at 55 Hz beside one at 176 Hz was dropped and the device stayed in the set. Measured on the capture box 2026-11-08: the Sense started PPG at 176 Hz, served
    no PPI, and the QC digest reported a FAIL for a stream the device does not serve in that mode."""
    rates: dict[str, set[int]] = {}
    for nd in night_dirs:
        for (dev, stream), rec in pmd_negotiations(nd).items():
            if stream == "ppg" and rec["chosen_min"] is not None:
                rates.setdefault(dev, set()).add(rec["chosen_min"])
    return {dev for dev, hz in rates.items() if min(hz) > VERITY_NORMAL_PPG_MAX_HZ}


def rate_reality(night_dir: str, devices: list[dict], *, only: frozenset[str] | None = None) -> list[dict]:
    """Per stream: the rate ASKED FOR against the rate the file actually carries.

    Exists because "ready for any Hz" is a property nothing else in this reporter checks. Coverage does
    notice a rate swap, but only as a side effect and with the wrong name: at a configured 176 Hz that
    silently recorded 55, delivered rows are 31 % of expected, so the stream reports `degraded` — which
    reads as "the radio dropped packets" when the truth is "the rate you asked for was refused". One is
    a link fault you might chase for hours; the other is a one-line config answer.

    ⚠️ `matches_config` IS NOT A FAULT FLAG, and nothing gates on it. A user may change a device's rate
    at any time, for any sensor, and a future sensor may offer rates nobody has documented — so the
    capture must simply RUN at whatever arrives, and it does: coverage divides by the measured rate,
    back-timing uses the negotiated one, and the optical worn detector refuses outside its calibrated
    domain rather than guessing. A disagreement here means "the config no longer describes this
    device", which is information about the CONFIG, not a defect in the night.

    It is still worth reporting, because the one case that does cost a night is invisible otherwise: a
    rate that was ASKED for and silently refused (`polar_pmd`'s SDK-MODE trap 2, where 0x0C reads as
    transient and the whole night records at 55 Hz believing it asked for 176). Saying "you got 55, you
    configured 176" is a one-line answer; leaving it to coverage names it `degraded` and sends you
    after the radio.

    False only when both numbers exist and differ by more than 10 % — far wider than any crystal error
    (tens of ppm), far narrower than any step on a device menu (28/44/55/135/176). None where either is
    unknown: an unmeasurable rate is not a pass, and a stream with no `sensor timestamp` column is not
    judged at all rather than judged wrong. A device with no configured rate is likewise unjudged,
    which is the correct answer for a sensor this suite has never seen.

    `only` limits the read to those file names. `summarize` gives it for a pooled neighbour folder, whose
    other files belong to another night. Each row names its `folder`, because two folders of one night
    can hold two rates.
    """
    out: list = []
    try:
        names = [n for n in sorted(os.listdir(night_dir)) if only is None or n in only]
    except OSError:
        return out
    negotiated = pmd_negotiations(night_dir)
    for dev in devices or []:
        for stream in sorted((dev.get("streams") or [])):
            want = _expected_hz(dev, stream)
            suffixes = tuple("_" + t + ".txt" for t in stream_file_tags(stream))
            cand = [n for n in names if n.endswith(suffixes) and _dev_matches(n, dev)]
            if not cand:
                continue
            # the LARGEST file of the session — the shortest ones are re-connect fragments whose few
            # hundred rows cannot settle a rate, and would report a spurious mismatch
            path = max((os.path.join(night_dir, n) for n in cand), key=lambda p: _size(p))
            got = measured_hz(path)
            meas = measurement_hz(dev, stream)
            ok = None
            if got is not None and want:
                ok = bool(abs(got - want) <= _RATE_MISMATCH_TOL * want)
            out.append(
                {
                    "device": _rate_key(dev),
                    "stream": stream,
                    "folder": os.path.basename(night_dir.rstrip("/")),
                    "requested_hz": want,
                    "measured_hz": None if got is None else round(got, 2),
                    "matches_config": ok,
                    # Where a device MEASURES more slowly than it emits records, the two rates are reported
                    # side by side and the ratio is named. Without this a reader has only the record rate
                    # and no way to know that 6.4 of every 7 rows repeat the previous value — the ring's
                    # ACC writes ~9.979 Hz records from a 1.5625 Hz sensor. `held_ratio` is records per
                    # measurement: 1.0 (or None) means every record is its own measurement.
                    "measurement_hz": meas,
                    "held_ratio": None if not (meas and want) else round(want / meas, 3),
                    # THE MIDDLE TERM (PMDNEG.csv). `requested_hz` is what the config asked for and
                    # `measured_hz` what the file carries; between them is what the DEVICE agreed to and
                    # the menu it agreed from. Null where the night has no sidecar — an older night, or a
                    # stream that never negotiated — which is an absence, not an agreement.
                    **_negotiated_fields(negotiated.get((dev.get("name"), stream))),
                }
            )
    return out


def _negotiated_fields(rec) -> dict:
    """The three sidecar fields, null-shaped when the night has no negotiation for this stream."""
    if not rec:
        return {"negotiated_hz": None, "offered_hz": None, "negotiated_starts": None}
    return {"negotiated_hz": rec["chosen"], "offered_hz": rec["offered"], "negotiated_starts": rec["starts"]}


def _size(p: str) -> int:
    try:
        return os.path.getsize(p)
    except OSError:
        return 0


def _dev_matches(name: str, dev: dict) -> bool:
    """Does this filename belong to this configured device? Matches on the device id when one is set,
    since two Polar devices in one night differ only by that field."""
    did = str(dev.get("device_id") or "")
    if did and did in name:
        return True
    if did:
        for alias in dev.get("device_id_aliases") or []:
            if str(alias) and str(alias) in name:
                return True
        return False
    model = _model_of(dev).lower()
    return model in name.lower() or (model == "verity" and "veritysense" in name.lower())


def parse_capture_name(fname: str) -> tuple[str, str] | None:
    """(STREAM_TAG, ext) from a capture filename, or None if it is not one. The stream is the last
    `_`-delimited token before the extension (device_id/model may not contain `_`, which holds for every
    real config), so this is robust to the vendor/model prefix."""
    base, dot, ext = fname.rpartition(".")
    if not dot or "_" not in base:
        return None
    tag = base.rsplit("_", 1)[1]
    if not tag:
        return None
    return tag.upper(), ext


def count_rows(path: str) -> int | None:
    """Data rows in a capture file = newline count − 1 (the single header line). 0 for an empty or
    header-only file. Counts newlines in binary chunks so a multi-GB ECG file is cheap and never loaded
    whole into memory.

    None when the file cannot be READ (ABSENCE-SURVEY d2ab13a24151). This returned 0, so a file that exists
    and could not be opened reported "the device delivered nothing" — a measurement nobody made, and one
    that landed its stream in `missing` and convicted the device. An unreadable file is neither empty nor
    delivered: callers keep it out of every row sum and name it (`unreadable` / `unreadable_files`)."""
    newlines = 0
    try:
        with open(path, "rb") as fh:
            while True:
                chunk = fh.read(1 << 20)
                if not chunk:
                    break
                newlines += chunk.count(b"\n")
    except OSError:
        return None
    return max(0, newlines - 1)


def known_rows(files: list[dict]) -> int:
    """The row sum over the files whose rows COULD be counted. Named for what it is: an unreadable file
    (`rows: None`) is left out rather than counted as 0, and every published sum built on this sits beside
    `unreadable_files`, which names what was left out."""
    return sum(f["rows"] for f in files if f["rows"] is not None)


def recorded_nothing(files: list[dict]) -> bool:
    """True only when every file here was READABLE and they hold zero rows between them.

    ∅ THIS IS NOT `known_rows(files) == 0`, and the difference is the whole reason it has a name.
    `known_rows` leaves an unreadable file out rather than counting it as zero, so a group whose files
    could not be read sums to 0 and would answer "recorded nothing" when the honest answer is that
    nobody knows. A caller acting on this subtracts time from a measurement, so it must act on
    DEMONSTRATED emptiness: every file readable, and every readable file holding zero rows.

    A session whose rows are UNKNOWN therefore keeps its duration, which is the conservative side —
    the span stays as wide as it is today and the night keeps whatever shortfall that produces, rather
    than a narrower span granting a green over files nothing could read."""
    return not any(f["rows"] is None for f in files) and not known_rows(files)


def file_span_sec(path: str) -> float | None:
    """Elapsed time THE FILE ITSELF records, from its own device-clock column. None when it cannot say.

    The honest per-file duration, and the reason it exists: `rows / fs` needs an `fs`, and the only one
    available at read time is the rate configured TODAY. Rates change — re-negotiated ranges, a corrected
    `rates:` entry — so an old night measured against today's number over-states its own duration, which
    is one of the three mechanisms that put `coverage_pct` at 196.7 % on the real 2026-07-16 H10 ACC
    (CAPTURE-HOST-DEEP-AUDIT §A4c). The device clock in the file is era-correct by construction: it was
    written by the device that recorded it.

    O(1) — header + first row + a tail read, never the whole file (an ECG night is ~500 MB). The last
    line may be a partial write on a still-open file, so parsing walks backwards to the newest line that
    actually parses instead of trusting the final one."""
    try:
        with open(path, "rb") as fh:
            header = fh.readline().decode("utf-8", "replace").rstrip("\r\n")
            cols = [c.strip().lower() for c in header.split(";")]
            try:
                idx = cols.index("sensor timestamp [ns]")
            except ValueError:
                return None  # HR/RR/PPI and the CSV layouts carry no device clock — say so
            first = _ns_at(fh.readline().decode("utf-8", "replace"), idx)
            if first is None:
                return None
            size = fh.seek(0, os.SEEK_END)
            fh.seek(max(0, size - (1 << 13)))
            tail = fh.read().decode("utf-8", "replace").split("\n")
    except OSError:
        return None
    for line in reversed(tail):
        last = _ns_at(line, idx)
        if last is not None and last >= first:
            span = (last - first) / 1e9
            # A span of EXACTLY zero is not a duration, it is a column that never moved — the shape a
            # stream with no device clock leaves behind (the three O2Ring raw-buffer opcodes wrote a
            # literal 0 on every row until 2026-09-07). Returning 0.0 hands the caller a measurement
            # of no elapsed time; None says the file cannot answer, which is the truth and is what
            # every caller is documented to expect. Kept for a BLANK column too — `_ns_at` returns
            # None there, so first is None and we never reach here — this guards the legacy files
            # already on disk, which will carry literal zeros forever.
            return span if span > 0 else None
    return None


#: A capture folder is named for its own local date.
_DATE_FOLDER = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")

ZONE_REASONS = ("stated", "carried", "configured", "absent", "no-sidecar", "zone-changed", "zone-unloadable")
#: The two reasons that REFUSE. A consumer that cannot resolve the fold in the night's own frame
#: must not resolve it in its own: the answer would read as a measurement of this night. The other
#: five reasons hand back a usable zone, or an absence the caller already reports (§∅).
ZONE_REFUSALS = ("zone-changed", "zone-unloadable")

#: Every `arrival_quality` field below reads the HOST axis, so a night whose zone refuses has
#: none of them. `offset` is absent from the list because it carries its own refusal shape
#: (`{"ok": False, "reason", "n"}`), and the device-only fields (`quantised`, `device_epoch`,
#: `device_stamp_constant`) stay: the device counter needs no zone to read.
_ZONE_REFUSED_HOST_FIELDS = (
    "jitter",
    "lattice",
    "u_time",
    "stability",
    "tau0_uniformity",
    "transport",
    "floor_spread_ms",
    "floor_ok",
)


def _start_zone_names(night_dir: str) -> list[str] | None:
    """The zone name of each daemon start in `STARTS.csv`, in file order. None when no file opens.

    A row older than the column, or a torn one, names no zone and reads as ""."""
    try:
        with open(os.path.join(night_dir, writers.STARTS_NAME), encoding="utf-8", errors="replace") as fh:
            rows = fh.read().splitlines()[1:]
    except OSError:
        return None
    cells = [line.split(";") for line in rows]
    return [c[6].strip() if len(c) > 6 else "" for c in cells]


def _carried_zone_name(night_dir: str) -> str:
    """The zone of the daemon that was already running when this folder opened, or "".

    Each daemon start appends a row to the folder of its own date, so a date folder WITHOUT the file
    saw no start: the daemon of the last start before it wrote every stamp in it. Only that last row
    answers. When it names no zone the answer is an absence, never an older row's name.

    A folder that is not there was not written, so it gets no zone either."""
    parent, name = os.path.split(os.path.abspath(night_dir))
    if not _DATE_FOLDER.fullmatch(name) or not os.path.isdir(night_dir):
        return ""
    for day in sorted((d for d in os.listdir(parent) if _DATE_FOLDER.fullmatch(d) and d < name), reverse=True):
        names = _start_zone_names(os.path.join(parent, day))
        if names:
            return names[-1]
    return ""


def night_zone(night_dir: str, *, configured: bool = True) -> tuple[ZoneInfo | None, str]:
    """`(zone, reason)` — the zone that WROTE this night's stamps, from the night's own `STARTS.csv`.

    🔴 THE NIGHT STATES ITS ZONE, AND A READER NEVER BORROWS ITS OWN (owner, 2026-12-04; brief
    VIGIL-ZONE-TRAVELS). The box records in the local zone of wherever it is, so the zone is a fact
    about the NIGHT. A reader in `UTC` and a reader in `Asia/Tokyo` must resolve one night's fold the
    same way, and only a stated name can give them that.

    Precedence, and the reasons it reports:
      · `stated` — one zone name in the sidecar. It wins over every configuration.
      · `carried` — the folder has no sidecar because no daemon started on that date, and the last
        start before it names the zone. The same daemon wrote both folders. 2026-12-18 was such a
        day, and its CPAP clock companion then refused under `host-zone-unstated`. One case stays
        open: a zone set from the settings page while the daemon runs appends no start row.
      · `configured` — the sidecar names none, and `TEPNA_CAPTURE_TZ` does. The deployment answers
        for a night that predates the column. `configured=False` leaves it out, for a reader that
        must not put one zone on each old night by hand; the reason is then `absent` or `no-sidecar`.
      · `absent` / `no-sidecar` — nothing names a zone, so the answer is `None` (§∅). The caller
        reads its own `zone_stated` as false and says so.
      · `zone-changed` — the night holds TWO zone names, so no single zone describes it. A travelling
        box crossed a `timedatectl set-timezone` mid-night. This REFUSES and does NOT fall back to a
        configured zone, because a fall-back would answer with a zone the night contradicts.
      · `zone-unloadable` — the stated name does not load here. The tzdata of the READER is short,
        which is a fact about this machine and never a reason to substitute another zone.

    A refusal and a configured fall-back are deliberately different roads. `capture_zone()` RAISES on
    an unknown name, because that name is an operator's own configuration. A name read from a file is
    DATA, so it refuses with a reason instead and leaves every other night readable."""

    def _configured(why: str) -> tuple[ZoneInfo | None, str]:
        # ONE call, because `capture_zone()` RAISES on a name it cannot load and a second call would
        # read the variable twice for one answer.
        cfg = capture_zone() if configured else None
        return (cfg, "configured") if cfg is not None else (None, why)

    rows, why = _start_zone_names(night_dir), "stated"
    if rows is None:
        rows, why = [_carried_zone_name(night_dir)], "carried"
    names = list(dict.fromkeys(n for n in rows if n))
    if not names:
        return _configured("no-sidecar" if why == "carried" else "absent")
    if len(names) > 1:
        return None, "zone-changed"
    try:
        return ZoneInfo(names[0]), why
    except (KeyError, OSError, ValueError):
        # Every loader failure reads the same here — an unknown key, a short tzdata, an unreadable
        # file. The night still stated a zone, and this machine cannot resolve it.
        return None, "zone-unloadable"


def file_host_span_sec(path: str, *, zone: ZoneInfo | None = None, zone_reason: str | None = None) -> float | None:
    """Elapsed time the file's HOST stamps cover — for a stream that carries no device clock at all.

    `file_span_sec` is preferred wherever it can answer, because the device clock is era-correct by
    construction. Some streams have no device column to answer FROM: the O2Ring's three raw-buffer
    opcodes write `sensor timestamp [ns]` blank (a literal 0 before 2026-09-07), and `_expected_hz`
    returns None for them on purpose, so neither of the two existing bases exists. The host stamps are
    then the only record of when those rows arrived.

    ⚠️ THIS IS A DIFFERENT QUANTITY AND THE CALLER MUST NAME IT. It measures when the HOST was writing,
    not what the device clocked, so it cannot be differenced against a device span or fed to anything
    that quotes a rate. For COVERAGE it is the right question — "was this stream delivering across the
    window" is host-side by nature — which is why it is a last resort here rather than a third opinion
    about duration.

    Two failure modes, deliberately NOT treated alike:
      * A torn or partial row is SKIPPED, exactly as `file_span_sec` walks back past one. Its stamp is
        missing, and a missing endpoint is not a wrong one.
      * An AMBIGUOUS row refuses the whole file. Inside a DST fall-back hour a naive stamp names two
        instants an hour apart (Clock Contract §3), and this is a DIFFERENCE, so the choice is worth
        3600 s — over 12 % of a night's coverage. Walking past it to an earlier row would hand back a
        silently SHORTENED span, which reads as a gap that never happened; refusing says so instead.
    O(1) by design — header, a bounded look for the first usable row, and one tail read; an ECG night is
    hundreds of MB and must never be read whole to state its span.
    """
    # ONE read for the whole file: the zone that WROTE these stamps. It makes the ambiguity test
    # below a property of the file rather than of the reader's own zone (residue
    # 2026-12-02-localstamp-reads-the-fold-through-the-readers-zone).
    # `zone` IS THE NIGHT'S OWN, and a caller that already resolved it passes it rather than reading
    # the sidecar once per file. `None` asks, and `night_zone` reads the file's own folder.
    if zone is None and zone_reason is None:
        zone, zone_reason = night_zone(os.path.dirname(path))
    if zone_reason in ZONE_REFUSALS:
        # THE NIGHT'S OWN FRAME IS UNDECIDABLE, so the ambiguity test below has nothing to run in.
        # Before the night stated its zone this read `capture_zone()`, and falling through to the
        # READER's zone would turn a refusal into a confident span (§∅). The reason travels from
        # `night_zone`, so one undecidable night refuses and every other night still answers.
        return None
    try:
        with open(path, "rb") as fh:
            # LEADING COMMENTS COME FIRST IN THESE FILES, and skipping them is not cosmetic: the ring's
            # host-disciplined streams open with `# timebase=host-disciplined`, so reading line 1 as the
            # header made every one of them report "no host column" — measured on the real 2026-09-09
            # `_PPG2W.txt`, which refused while its sibling `_PLETHA.txt` (no comment line) answered.
            for _ in range(_HOST_SPAN_SCAN_ROWS):
                raw_head = fh.readline()
                if not raw_head:
                    return None
                # `strip()` and not `rstrip("\r\n")`: a line of only spaces is a BLANK line, and
                # reading it as the header made the file report "no host column". It also lets the
                # `#` test below see an indented comment. Neither form is observable through `cols`,
                # which strips every field anyway.
                header = raw_head.decode("utf-8", "replace").strip()
                if header and not header.startswith("#"):
                    break
            else:
                return None
            cols = [c.strip().lower() for c in header.split(";")]
            try:
                idx = cols.index("phone timestamp")
            except ValueError:
                return None  # no host column either — the file genuinely cannot say
            for _ in range(_HOST_SPAN_SCAN_ROWS):
                raw_row = fh.readline()
                if not raw_row:
                    return None
                first, amb = _host_ms_at(raw_row.decode("utf-8", "replace"), idx, zone)
                if amb:
                    return None
                if first is not None:
                    break
            if first is None:
                return None
            size = fh.seek(0, os.SEEK_END)
            # Step back AT MOST the tail budget, so a file smaller than it reads from 0 with no
            # clamp of its own. `splitlines()` and not `split("\n")`: it also ends a line on a bare
            # `\r`, which a torn tail can carry.
            fh.seek(size - min(size, _HOST_SPAN_TAIL_BYTES))
            tail = fh.read().decode("utf-8", "replace").splitlines()
    except OSError:
        return None
    for text in reversed(tail):
        last, amb = _host_ms_at(text, idx, zone)
        if amb:
            return None  # see the docstring: shortening is worse than refusing
        if last is not None and last >= first:
            span = (last - first) / 1000.0
            # Zero is not a duration here either: one row, or every row inside the same millisecond.
            return span if span > 0 else None
    return None


#: How far `file_host_span_sec` will look for a header or a first usable row before giving up. Bounded
#: because the promise is an O(1) read: without it, a large file whose stamps never parse would be read
#: whole just to conclude it cannot say.
_HOST_SPAN_SCAN_ROWS = 64

#: How much of the file's END `file_host_span_sec` reads to find the last usable row. The span is a
#: DIFFERENCE, so only the first and the last row matter, and an ECG night is hundreds of MB. A file
#: shorter than this budget is read whole.
_HOST_SPAN_TAIL_BYTES = 1 << 13


def _host_ms_at(line: str, idx: int, zone: ZoneInfo | None = None) -> tuple[float | None, bool]:
    """`(epoch_ms, ambiguous)` for the host stamp in column `idx`.

    `(None, False)` is "this line has no readable stamp" — a comment, a header, a torn row — and the
    caller may walk past it. `(None, True)` is "this stamp names two instants": Clock Contract §3/§4,
    a naive local stamp inside a DST fall-back hour. `fold_candidates_ms` returns both candidates and
    equality means unambiguous. The two are separated because one is safe to skip and the other is not.

    `zone` names the zone that WROTE the stamp, and without it `fold_candidates_ms` reads the process
    zone. A reader outside the capture zone then sees equal candidates for a fall-back stamp and gets
    `(value, False)` — a confident instant for a label naming two. Pass `capture_zone()`.
    """
    # `strip()` and not `rstrip("\r\n")`: the line-level strip is observable only through the
    # NUMBER of fields, which no strip changes because it removes no `;`, and through the field at
    # `idx`, which is stripped on the next line regardless.
    parts = line.strip().split(";")
    if len(parts) <= idx:
        return (None, False)
    raw = parts[idx].strip()
    if not raw:
        return (None, False)
    try:
        dt = datetime.fromisoformat(raw)
    except ValueError:
        return (None, False)
    if dt.tzinfo is not None:
        return (dt.timestamp() * 1000.0, False)  # a real zone was carried: nothing to resolve
    a, b = fold_candidates_ms(dt, zone=zone)
    return (a, False) if a == b else (None, True)


def _ns_at(line: str, idx: int) -> int | None:
    parts = line.rstrip("\r\n").split(";")
    if len(parts) <= idx:
        return None
    try:
        return int(parts[idx])
    except ValueError:
        return None


#: The QUANTUM of the quantity being recovered, not a tolerance that was tuned to the corpus. Every UTC
#: offset in use since 1972 is a whole multiple of 15 minutes (the 45-minute ones — Nepal, the Chatham
#: Islands — included), so a vote bucketed this wide either names the offset exactly or names a different
#: one. Widening it would merge two real zones; narrowing it would split one zone across buckets on the
#: lag alone. Note the consequence for the quantizer: because the true value is always a multiple of this
#: width it lies exactly ON a boundary, which is why votes are ROUNDED (see `recover_writer_offset`).
_OFFSET_BUCKET_SEC = 900.0

#: A REFUSAL BOUND, NOT A CLAMP — the same discipline as the Clock Contract's `CK_AXIS_MAX_PPM` (§🔒 §7).
#: No UTC offset in use is outside −12:00 … +14:00, so a vote beyond this is not a zone: it is a file
#: whose host column does not hold host arrival stamps. Such a vote is DISCARDED (the file falls through to
#: its other basis, or does not vote) rather than averaged in — measured need, not a hypothetical: the
#: suite's `_cap_timed` fixtures write a CONSTANT phone timestamp, which produced a "recovered offset" of
#: 5,804,100 s — 67 days — with a clean 0.667 majority behind it. A majority of nonsense is still nonsense,
#: so the bound is on the QUANTITY and is checked before any vote is counted.
_OFFSET_MAX_ABS_SEC = 14 * 3600.0

#: SUPPORT FLOOR. Read the three-step provenance below before changing either number — the point is not
#: the values, it is that a criterion is stated before it is scored and any revision says what it fixes.
#:
#: 1 · ORIGINAL, pre-stated before any corpus was scored: "≥ 3 voters AND a strict majority in the modal
#:     bucket". Rationale as written: three is the smallest population in which a majority can outvote a
#:     single outlier, and the outlier is known to exist — a killed session leaves an mtime hours past its
#:     last row. A plurality would resolve a 2-2 split by tie-break, which invents a zone.
#:     What it refused: any night with two data files, INCLUDING when both voted the same bucket exactly.
#:
#: 2 · REVISION, and the gap it fixes, stated BEFORE the corpus was re-scored: the rationale is about
#:     OUTVOTING AN OUTLIER, and with unanimity there is no outlier to outvote. The original criterion
#:     therefore did not bind the case it was refusing; it conflated "2 voters split 1-1", which is
#:     genuinely undecidable, with "2 voters agreeing", which is two independent measurements concurring.
#:     So: ≥ 2 when the voters are UNANIMOUS, else ≥ 3 with a strict majority. This is a correction of the
#:     criterion's logic, not a threshold moved to fit a result, and it still guarantees a cross-check in
#:     every case — one file's close stamp can never define the night's timeline by itself.
#:
#: 3 · RE-SCORED under the revised rule (see the docstring's CORPUS CONTROL): unchanged, 71 of 71 votable
#:     nights recovering +14,400 s. Expected, because every votable night carries 10–1427 voters and clears
#:     0.80; the revision can only ever reach a thin night. Had any night's verdict moved, that would have
#:     been a finding and not a confirmation.
_OFFSET_MIN_VOTERS = 3

#: The floor when every voter agrees — step 2 above. Two is the smallest population that still CHECKS one
#: file against another, which is the property the floor exists to protect.
_OFFSET_MIN_VOTERS_UNANIMOUS = 2


def file_last_row_floating_s(path: str, strict: bool = False) -> float | None:
    """The file's LAST readable host stamp as FLOATING seconds, or None — one voter for the offset.

    `strict=True` raises the `OSError` of a file that cannot be read, for the caller that keeps the answer:
    a None from a failed read is not a None from a file with no host column.

    ⚠️ IT IS FLOATING, WHICH IS WHY IT CANNOT BE AMBIGUOUS. `file_host_span_sec` reads the same column
    through `_host_ms_at` and must REFUSE a DST fall-back stamp, because it takes a DIFFERENCE of two
    instants and the fold is worth 3600 s of it. Here the components are read as written and never
    resolved through any zone, so there is nothing for a fold to decide: the same characters give the
    same number in every reader's zone, in the fall-back hour and out of it. That is the whole property
    the recovery rests on.

    A zone-carrying stamp is read the same way — `timetuple()` yields its own local components — so its
    floating value is still "the wall clock the writer saw", which is what the vote differences.

    O(1): the header scan is bounded exactly as `file_host_span_sec`'s is, then one tail read. A torn or
    stampless trailing row is walked past; there is no end to shorten here, only a voter to find or not.
    """
    try:
        with open(path, "rb") as fh:
            # NO EMPTY-STRING SEED before this loop: `range(...)` always iterates at least once and every
            # iteration assigns `header`, so a seed is unreachable by construction and only gives a mutant
            # somewhere to hide. The `for/else` covers exhaustion; the empty read covers a truncated file.
            for _ in range(_HOST_SPAN_SCAN_ROWS):
                raw_head = fh.readline()
                if not raw_head:
                    return None
                header = raw_head.decode("utf-8", "replace").strip()
                if header and not header.startswith("#"):
                    break
            else:
                return None
            cols = [c.strip().lower() for c in header.split(";")]
            try:
                idx = cols.index("phone timestamp")
            except ValueError:
                return None  # no host column: this file cannot vote
            size = fh.seek(0, os.SEEK_END)
            fh.seek(max(0, size - (1 << 13)))
            tail = fh.read().decode("utf-8", "replace").split("\n")
    except OSError:
        if strict:
            raise
        # NOTHING IS HIDDEN: a file that cannot be opened or read casts no vote, which is the same
        # answer as a file with no host column, and the night's own refusal reports the shortfall by
        # voter count. Raising here would abort a whole night's QC over one unreadable sidecar.
        return None
    for text in reversed(tail):
        parts = text.split(";")  # the stamp field is stripped below, so the line end needs no strip of its own
        if len(parts) <= idx or not parts[idx].strip():
            continue  # a torn, blank or comment row — walk past it to an earlier one
        try:
            dt = datetime.fromisoformat(parts[idx].strip())
        except ValueError:  # an unparseable stamp is not a wrong one — keep walking back
            # There is no end to SHORTEN here, unlike `file_host_span_sec`: only a voter to find or not
            # find, so walking past a bad row costs nothing and refusing the file would cost a vote.
            continue
        return float(calendar.timegm(dt.timetuple())) + dt.microsecond / 1e6
    return None


def _offset_vote(d: float) -> float | None:
    """One file's bucketed offset vote, or None when `d` is not an offset at all.

    Bounded BEFORE bucketing, so nothing outside ±`_OFFSET_MAX_ABS_SEC` can reach the tally however many
    files agree on it (see that constant for the measured reason). Votes are ROUNDED, never floored —
    `recover_writer_offset` records the measurement that settled that."""
    if not math.isfinite(d) or abs(d) > _OFFSET_MAX_ABS_SEC:
        return None
    return float(round(d / _OFFSET_BUCKET_SEC)) * _OFFSET_BUCKET_SEC


def declared_offset(offset_sec: float) -> dict:
    """A writer offset the CALLER already knows, shaped like `recover_writer_offset`'s result.

    `basis` is `"declared"` and never blended with `"recovered"`, because the two are different kinds of
    claim and a reader must be able to tell them apart: a declared 0.0 is a premise, a recovered 0.0 is a
    measurement with voters behind it. Everything the recovery would have measured is `None` rather than
    0 or an empty tally — §∅, nothing was counted, and "no voters" must not read as "zero agreed"."""
    return {
        "offset_sec": float(offset_sec),
        "basis": "declared",
        "voters": None,
        "voters_by_basis": None,
        "bucket_sec": None,
        "modal_share": None,
        "unanimous": None,
        "outliers": [],
        "reason": None,
    }


def recorded_writer_offset(night_dir: str) -> dict | None:
    """The offset the WRITER recorded in `STARTS.csv`, or None when it recorded none.

    This is the preferred path that `recover_writer_offset`'s docstring was written in anticipation of:
    from 2026-10-05 `writers.append_start` records the host's UTC offset at session open, where it is
    known exactly, instead of leaving every reader to infer it from `mtime` against a last row.

    ⚠️ ADDRESSED BY HEADER NAME, never by position. The column was APPENDED to a five-column file, and
    this repo has already paid for a positional read of a grown row: appending `alarm_raw` to OXYFRAME
    silently moved three writer tests onto different columns, one asserting `flag_raw` and getting `199`
    from `ppg_offset`. A night captured before 2026-10-05 has five columns and no such header, and must
    read as "nothing recorded" rather than as a parse error.

    ∅ THREE OUTCOMES, AND DISAGREEMENT IS NOT ONE VALUE:
      · every row that recorded an offset agrees  → a `declared_offset` for that value, converted from the
        writer's east-of-UTC convention into this module's raise convention (see the return);
      · no row recorded one (an older night, or a blank where the zone could not be determined) → None,
        and the caller's vote-based inference remains the fallback it was built to be;
      · rows DISAGREE → None with the values named. A night whose sessions opened at different offsets
        spans a DST change, and a single `offset_sec` would be wrong for half of it. CLAUDE.md §∅: a
        DISCONTINUITY refuses rather than publishing one side of itself as the whole.
    A blank is never read as 0: 0 is a real offset, reported by a box running UTC."""
    path = os.path.join(night_dir, "STARTS.csv")
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as fh:
            head = (fh.readline() or "").rstrip("\n").split(";")
            if "utc_offset_sec" not in head:
                return None  # a pre-2026-10-05 layout: nothing was recorded, which is not a failure
            col = head.index("utc_offset_sec")
            seen: set[int] = set()
            for line in fh:
                cells = line.rstrip("\n").split(";")
                if len(cells) <= col:
                    continue
                raw = cells[col].strip()
                if not raw:
                    continue  # blank: the writer could not determine the zone (never 0)
                try:
                    seen.add(int(float(raw)))
                except ValueError:
                    continue  # a non-numeric cell contributes NO vote: it is neither an offset nor a zero
    except OSError:
        # NOTHING IS HIDDEN HERE, and that is why this swallow is silent rather than logged. An absent or
        # unreadable `STARTS.csv` is the EXPECTED case for every night captured before 2026-10-05, and
        # `None` is exactly the contract for it: the caller falls through to the mtime-vs-last-row vote
        # that served every night until now. Logging it would print once per old night and teach a
        # reader to ignore the line. A night whose STARTS.csv exists and is unreadable gets the same
        # fallback, which is the safe direction — an inferred offset, never a guessed recorded one.
        return None
    if len(seen) != 1:
        if len(seen) > 1:
            log.debug(
                "STARTS.csv records %d different offsets %s — a DST seam, refusing one value", len(seen), sorted(seen)
            )
        return None
    # ⚠️ THE SIGN FLIPS HERE, AND ONLY HERE. The writer records seconds EAST of UTC
    # (`writers._utc_offset_sec`, EDT = -14400); `offset_sec` everywhere in this module is the number that
    # RAISES a floating stamp into the `mtime` frame, which is MINUS that (`recover_writer_offset`:
    # d = -offset_east + lag, so EDT = +14400). Passed through unflipped, every file was placed 2*|offset|
    # early. Measured on vigil 2026-10-12: a 21:02 Verity start judged at 13:02, a 7.9 h night judged over
    # 21 h, every stream "31 % below rate". Negated as an int, so a UTC box's 0 stays 0.0, never -0.0.
    return declared_offset(float(-next(iter(seen))))


def recover_writer_offset(night_dir: str, files: list[dict]) -> dict:
    """The WRITER's UTC offset for this night, recovered by vote — or a named refusal.

        `{"offset_sec", "basis", "voters", "modal_share", "bucket_sec", "outliers", "reason"}`, where
        `offset_sec` is **the number that raises a floating stamp into the `mtime` frame** and `basis` is
        `"recovered"` or None.

        `files` is the night's DATA files — both callers (`summarize`, `timeline.build`) pass a list already
        filtered of `_SIDECAR_TAGS`, and this does not re-filter. A second guard that no caller can trigger
        reads as protection while protecting nothing, and its mutants cannot be killed by any input the
        program admits; the precondition is stated here instead. A sidecar would in fact be a fair witness of
        the BOX's zone — it is the box talking about itself, which is exactly what is being measured — so if a
        caller ever wants to widen the population, that is a deliberate change here and not an oversight.

        ⚠️ THIS IS AN INFERENCE, BOUNDED AND REFUSABLE — never a recorded fact. The box records no zone
        anywhere: `writers._phone_ts` is documented "local civil time, zone-free", filenames carry bare
        components, and `STARTS.csv` the same. `mtime` is the ONLY absolute instant the night contains, so
        relating a connection-open stamp to a last-write instant REQUIRES the writer's offset and no
        rearrangement of existing fields avoids it. Recording it per session is the durable fix and is a
        WRITER change (residue 2026-09-28-writer-records-no-utc-offset); this reads what is already on disk,
        and prefers a recorded value the day one exists.

        THE MEASUREMENT. A file's mtime and its last row name nearly the same physical moment — the row
        arrived, then the buffer flushed — so with `lag = mtime − last_row_instant ≥ 0`:

            d = mtime − floating(last row) = −offset_east + lag

        Each data file casts one `d`; the vote is bucketed by `_OFFSET_BUCKET_SEC` and the modal bucket wins.
        Measured over the corpus: 42 of 47 files vote +14 400 s exactly (the box is UTC−4), and the 5 that do
        not are files whose mtime sits 5–8 h past their last row — a killed session, exactly the lag term.

        TWO WAYS TO NAME THAT LAST ROW, in preference order, because the tighter one is not always there:
          1. `last-row` — the file's final host stamp (`file_last_row_floating_s`). Tightest: `lag` is one
             flush.
          2. `extent`   — its start stamp plus its OWN RECORDED DURATION (`span_sec`, else `host_span_sec`).
             Available with no extra read and for streams with no host column at all, at the cost of a wider
             `lag`: it also absorbs the connection-setup delay before the first row and any device-clock
             drift across the file. Both are far inside one bucket, which is why one bucket takes both.
        `rows / fs` is deliberately NOT a third basis: that rate is today's configured one, and using it here
        would make the recovered offset depend on a number that goes stale (§A4c).

    ROUND, NOT FLOOR, AND THE REASON IS THE ONE THAT CAUGHT ME OUT. I first floored `last-row`, arguing
        that a flush follows its row so `lag ≥ 0` and the true offset is therefore at or below `d`. That
        argument is sound and its conclusion is still wrong, because of what the quantity IS: every real UTC
        offset is an exact multiple of `_OFFSET_BUCKET_SEC`, so the true value sits exactly ON a bucket
        boundary — the one place where flooring is decided by arbitrarily small jitter of either sign.
        Measured on the real 2026-09-27: two unanimous voters at d = +14,399.999 and +14,389.962 both floored
        to 13,500, recovering an offset 15 minutes from the truth off a ONE-MILLISECOND shortfall. Rounding
        puts both at 14,400.

        Large nights hid it. With 10–1427 voters the majority absorbed the boundary-flipped files and reported
        them as `outliers`, so the defect could only surface once a thin night had no majority to outvote them
        with — the support-floor revision did not introduce this, it revealed it.

        The cost of rounding is the case flooring was meant to catch: a lag over half a bucket (451 s) rounds
        to the next bucket. That is a killed session, which is precisely what an outlier IS and what a majority
        exists to outvote — whereas boundary jitter afflicts every file at once, where no majority can help.
        One quantizer for both bases, for the same reason.

        Every vote is checked against `_OFFSET_MAX_ABS_SEC` BEFORE it is counted.

        PER NIGHT, not per corpus — the offset is a property of the BOX, but a box moves and DST steps it, so
        each night votes its own. A night spanning a DST transition holds files from both offsets, which is
        a genuine two-bucket night: the majority names the offset most of its files were written in and the
        minority is reported in `outliers` rather than averaged away.

        THE REFUSAL. Below the support floor, or without a STRICT majority in the modal bucket, `offset_sec`
        is None with a reason and every consumer publishes UNKNOWN rather than a guessed span. A tie can
        therefore never decide: two buckets tied at n of 2n hold exactly half each, so the tie-break that
        picking a maximum would otherwise perform never reaches the answer. The floor is `_OFFSET_MIN_VOTERS`,
        or `_OFFSET_MIN_VOTERS_UNANIMOUS` when every voter agrees — those constants carry the reasoning and
        the provenance of the revision."""
    votes: list[tuple[float, str]] = []
    by_basis = {"last-row": 0, "extent": 0}
    for f in files:
        if not f.get("rows"):
            continue  # header-only: nothing arrived, so nothing to place
        vote = None
        last = file_last_row_floating_s(os.path.join(night_dir, f["file"]))
        if last is not None:
            vote, how = _offset_vote(f["mtime"] - last), "last-row"
        if vote is None:
            # No host column, no readable trailing stamp, or one that is not a host stamp at all (the
            # bound rejected it) — fall through to what the file says about its own extent.
            st, dur = f.get("session"), f.get("span_sec") or f.get("host_span_sec")
            if st is not None and dur:
                vote, how = _offset_vote(f["mtime"] - (st + float(dur))), "extent"
        if vote is None:
            continue  # nothing in range to difference the mtime against
        by_basis[how] += 1
        votes.append((vote, f["file"]))
    out: dict = {
        "voters": len(votes),
        "voters_by_basis": by_basis,
        "bucket_sec": _OFFSET_BUCKET_SEC,
        "offset_sec": None,
        "basis": None,
        "modal_share": None,
        "outliers": [],
    }
    # Unanimity relaxes the COUNT and nothing else; see `_OFFSET_MIN_VOTERS` for why, and note that a
    # unanimous vote passes the majority test below trivially, so the two rules do not interact.
    unanimous = bool(votes) and len({b for b, _n in votes}) == 1
    floor = _OFFSET_MIN_VOTERS_UNANIMOUS if unanimous else _OFFSET_MIN_VOTERS
    if len(votes) < floor:
        out["unanimous"] = unanimous
        out["reason"] = (
            f"{len(votes)} of {len(files)} files could vote on the writer's UTC offset; "
            f"the floor is {floor}" + (" for a unanimous vote" if unanimous else "")
        )
        return out
    tally: dict[float, int] = {}
    for bucket, _name in votes:
        tally[bucket] = tally.get(bucket, 0) + 1
    bucket, got = max(tally.items(), key=lambda kv: kv[1])
    share = got / len(votes)
    if share <= 0.5:
        out["reason"] = (
            f"no strict majority among {len(votes)} voters on the writer's UTC offset; the largest bucket holds {got}"
        )
        return out
    out.update(
        {
            "offset_sec": bucket,
            "basis": "recovered",
            "modal_share": round(share, 3),
            "unanimous": unanimous,
            "outliers": sorted(name for b, name in votes if b != bucket),
            "reason": None,
        }
    )
    return out


def file_interval(f: dict, offset_sec: float | None = 0.0) -> tuple[float, float, str] | None:
    """`(start, end, basis)` for one scanned file, both ends in ONE frame — §🔒 §1 — or None when the
    file cannot be placed in the frame asked for.

    `offset_sec` is the writer's UTC offset as `recover_writer_offset` measures it: **the number that
    raises a floating stamp into the `mtime` frame.** Two modes, and the caller chooses by what it knows:

      * **a number → the ABSOLUTE frame.** `start = session + offset_sec`, `end = mtime`. This is the
        meaning the module has always had — a file is live from when its connection opened until its
        last write — with the reader's zone no longer standing in for the writer's. `offset_sec=0.0`,
        the default, says "the values handed in are already in one frame", which is true of every
        synthetic file dict and is why this signature is back-compatible.
      * **None → the FLOATING frame**, for a night whose offset could not be recovered. `start` is the
        floating stamp and `end` is that start plus the file's OWN RECORDED DURATION, so the interval is
        viewer-independent (a duration is a difference of two stamps in one frame; the zone cancels).
        The ordering and clustering this frame supports are sound, but **no span taken from it may be
        published as a duration of the night** — `summarize` refuses instead. A file with no start stamp
        has nothing floating to place it by and is None here.

    The basis names where the end came from: `mtime`, or `device-clock` / `host-stamp` / `none` for the
    file's own `span_sec` / `host_span_sec` / neither.

    ⚠️ A STAMPLESS FILE IS ALREADY ABSOLUTE. `_session_of` returns None for it and its mtime is an
    instant, so the absolute frame uses that mtime directly and does NOT raise it by `offset_sec` —
    adding an offset to a value that never carried one is the same frame error in the other direction.
    """
    st, mt = f.get("session"), f["mtime"]
    if offset_sec is None:  # floating frame
        if st is None:
            return None  # unstamped: nothing floating to place it by
        dur = f.get("span_sec") or f.get("host_span_sec")
        if dur:
            return (st, st + float(dur), "device-clock" if f.get("span_sec") else "host-stamp")
        return (st, st, "none")
    if st is None:
        return (mt, mt, "mtime")  # see the warning above: already an instant
    start = st + offset_sec
    return (start, max(start, mt), "mtime")


def merge_sessions(
    files: list[dict],
    gap_sec: float = _SESSION_GAP_SEC,
    starts: list[float] | None = None,
    offset_sec: float | None = 0.0,
) -> list[list]:
    """[[start, end, [files]], …] — the night's capture sessions, by MERGED ACTIVE INTERVAL, oldest first.

    Each file was live from when its connection opened (its start stamp) until its last write (mtime), so
    a device that held ONE long connection streaming for hours is a single wide interval, not an isolated
    point. A file extends the running session when it opens within `gap_sec` of the coverage so far;
    clustering by start-STAMP alone wrongly split such a stream off (a 7-h H10 connection has one 19:46
    stamp, so a stamp-gap looked like silence though it streamed the whole time).

    ⚠️ A DAEMON RESTART IS A CHANGE OF SESSION, and `gap_sec` cannot see one. A restart's gap is
    SECONDS, three orders under the 3600 s threshold, so without `starts` two runs merge and every
    span-derived quantity downstream describes the union: SOLID-NIGHT night 1 (2026-09-24) chained six
    restarts into one "session" and read nine streams at coverage 0.46-0.52 with `missing: []`, plus
    `stopped_early_s 18766` for a device that stopped when its own run did. Shortening the threshold is
    not the fix — the paragraph above is why it is generous. `starts` supplies the evidence instead:
    epoch instants at which the daemon started, from the `STARTS.csv` sidecar that
    `writers.append_daemon_start` has always written and `daemon_starts` already parses. `summarize`'s
    own §A2 comment says these cases are indistinguishable BY FILE-ACTIVITY SIGNATURE — true, and a
    recorded start is not one.

    A file extends the running session only when NO recorded start falls in `(session start, file
    start]`; one that does means this file belongs to a later run. Keyed on the session's START, not its
    end, because a start anywhere after the session opened means the session opened in an earlier run.
    None or `[]` ⇒ behaviour identical to before, which is what keeps a single 7-h connection whole.

    THE OUTPUT STAYS ORDERED AND DISJOINT, which `summarize`'s before/after partition leans on: when a
    seam splits, the earlier session's end is clamped to the seam, so a file still being written across
    a restart is attributed to the run it OPENED in and cannot overlap the next. Sessions may now TOUCH
    or sit closer than `gap_sec`, which they could not before — the invariant that survives is
    disjointness, not separation.

    `offset_sec` selects the frame and is passed straight to `file_interval` — a number (default 0.0)
    for the absolute frame, None for the floating one. It is the LAST parameter and optional because the
    previous signature's meaning is exactly `offset_sec=0.0`: values already in one frame, ends at
    `mtime`. Every synthetic file dict in the suite is that case and reads identically.

    Shared by `summarize` and `timeline.build` so the two cannot disagree about what "the session" is —
    they did: timeline derived its coverage denominator from the LINK sidecar's CALENDAR DAY and rendered
    a flawless zero-loss 4 h night as 16.7 % captured, while this module computed the honest 14 400 s span
    one import away (CAPTURE-HOST-DEEP-AUDIT §A4a)."""
    sessions: list[list] = []
    bounds = sorted(t for t in (starts or []) if t is not None)
    # `starts` must already be in the frame `offset_sec` selects — `daemon_starts` raises them there for
    # the same reason, since a seam compared against a start in the other frame lands an offset away.
    placed = [(iv[0], iv[1], f) for f, iv in ((f, file_interval(f, offset_sec)) for f in files) if iv is not None]
    for st, en, f in sorted(placed, key=lambda iv: iv[0]):
        # The seam, if any, between the running session's OPENING and this file's: a daemon start there
        # means the two belong to different runs however small the gap between them is.
        seam = next((t for t in bounds if sessions and sessions[-1][0] < t <= st), None)
        if sessions and seam is None and st <= sessions[-1][1] + gap_sec:
            sessions[-1][1] = max(sessions[-1][1], en)
            sessions[-1][2].append(f)
        else:
            if sessions and seam is not None:
                sessions[-1][1] = min(sessions[-1][1], seam)  # disjoint by construction
            sessions.append([st, en, [f]])
    return sessions


def judged_session(sessions: list[list]):
    """THE ONE RULE for which of a night's sessions is the night — `None` for an empty list.

    Single-sourced for the same reason `merge_sessions` is: `summarize` and `timeline.build` must not
    disagree about which session they are describing, and for a while they did. `summarize` moved to this
    rule with a measured argument (`tests/test_qc_judged_session.py`): on 2026-08-15 a Verity streaming
    noise in its charger, 10:01->12:12 and 1 716 348 rows, was judged over the actual night 02:42->06:03
    with 2 977 473 rows, because the rule was "the session reaching the latest write" — true while the box
    recorded only at night, false once it recorded continuously. `timeline` kept the old rule and drew its
    coverage window from the charger on exactly those nights. Measured over the 64 nights with a QC
    summary on vigil, from the `sessions` those summaries already record: 56 are multi-session and the two
    rules pick a DIFFERENT session on 27 of them, twice a session carrying ZERO rows (2026-09-14,
    2026-09-18).

    ROWS, not duration: duration is inflated by a session that idles across a doffing gap, while rows
    count what was actually captured. Ties break toward the later session, which preserves the old
    behaviour for the single-session days the old rule was written for — and for a night whose every
    session is empty, where `(0, end)` reduces to latest-ending and the "connected but silent" view
    `timeline` falls back to is unchanged."""
    if not sessions:
        return None
    # A RANKING, never published: an unreadable file contributes no evidence for its session, which is
    # not the same as asserting it holds zero rows (its name is published as `unreadable_files`).
    return max(sessions, key=lambda sess: (known_rows(sess[2]), sess[1]))


def artifact_start_s(path: str) -> float | None:
    """The artifact's OWN start, from the acquisition sidecar beside it, as FLOATING seconds — or None.

    The filename stamp is the capture SESSION's start, taken before the link is up, and a PMD stream
    can open hours later (residue `2026-09-22-filename-stamp-still-wrong-for-other-consumers`: 39 files
    more than 5 min late, 8 of them 13 to 19 h). `capture.py` writes `<file>.meta.json` beside a live
    file, and its `start_time_ms` is the first LANDED row, floating like the stamp (`writers._phone_ms`).
    None when there is no sidecar, it cannot be read, or it carries no start: a resumed or header-only
    file reports none (§∅), and the caller then falls back to the stamp and SAYS so."""
    try:
        with open(path + ".meta.json") as fh:
            ev = json.load(fh).get("acquisition_evidence")
    except (OSError, ValueError, AttributeError):
        return None
    ms = ev.get("start_time_ms") if isinstance(ev, dict) else None
    return ms / 1000.0 if isinstance(ms, (int, float)) and not isinstance(ms, bool) else None


def scan_night(night_dir: str) -> list[dict]:
    """One record per capture file under `night_dir`: {file, stream, rows, bytes}. [] if the dir is
    absent. The QC summary itself and any sidecar are tagged but included, so callers can tell them apart."""
    try:
        names = os.listdir(night_dir)
    except OSError:
        return []
    # ONE resolution for the whole night, because the zone is a fact about the night and the sidecar
    # that states it would otherwise be read once per file.
    _zone, _why = night_zone(night_dir)
    out = []
    for n in sorted(names):
        if n == _SUMMARY_NAME:
            continue
        parsed = parse_capture_name(n)
        if not parsed:
            continue
        path = os.path.join(night_dir, n)
        if not os.path.isfile(path):
            continue
        tag, _ext = parsed
        st = os.stat(path)
        _span = file_span_sec(path)
        out.append(
            {
                "file": n,
                # The folder this file was read from. A night that pools its neighbour holds files of two.
                "dir": night_dir,
                "stream": tag,
                "rows": count_rows(path),
                "bytes": st.st_size,
                "mtime": st.st_mtime,
                "session": _session_of(n),
                # When THIS file's first row landed, from its sidecar; None when no sidecar states it.
                # `session` stays the session's start, which is the right key for grouping a session.
                "first_row_s": artifact_start_s(path),
                # What the file says about its OWN duration; None when it carries no device clock.
                # Callers must treat None as "unknown", never as zero — see file_span_sec.
                "span_sec": _span,
                # The HOST-stamp span, and only for a file whose device clock could not answer —
                # so a file with a device clock costs exactly the I/O it did before. A different
                # quantity from `span_sec` (see file_host_span_sec) and never a substitute for it:
                # it exists so a stream with NO nominal rate and NO device clock can still say
                # whether it was delivering, instead of being reported as zero.
                "host_span_sec": None if _span else file_host_span_sec(path, zone=_zone, zone_reason=_why),
            }
        )
    return out


def daemon_starts(night_dir: str, files: list[dict] | None = None, offset_sec: float | None = 0.0) -> dict:
    """`{"starts": n, "inside_capture": m, "stamps": [...]}` — the night's daemon starts, and how many
    of them landed INSIDE a signal-carrying file's span.

    ⚠️ THE COUNT NEVER TRAVELS ALONE, and that is the finding this function exists to carry rather
    than to re-open. A high restart count was read as evidence of fragmentation until the harm was
    measured: over four nights, 9 restarts fell in capture hours and **0** of them landed inside a
    live capture, because the deploy path gates on idleness. So the pair is the observation — a count
    beside the number of them that could have interrupted anything.

    The predicate is the row's own: a start whose stamp falls within `[filename stamp, mtime]` of a
    data file that carries rows. `files` defaults to a fresh `scan_night`; callers that already have
    it pass it rather than walking the night twice.

    ⚠️ It bounds interruption of CAPTURE, not of WEAR: a restart while a device was worn but its link
    was already down reads as outside, which is benign for this question (there was nothing to
    interrupt) and is not the same statement. Absent sidecar ⇒ `starts: None`, never 0 — a night whose
    daemon predates the sidecar did not restart zero times, it did not say."""
    path = os.path.join(night_dir, writers.STARTS_NAME)
    try:
        with open(path, encoding="utf-8", errors="replace") as fh:
            rows = fh.read().splitlines()[1:]
    except OSError:
        return {"starts": None, "inside_capture": None, "stamps": []}
    stamps = []
    for line in rows:
        p_ = line.split(";")
        if len(p_) < 5:
            continue  # a torn row is skipped, as in every sidecar reader here
        t = _parse_phone_ts(p_[0])
        if t is not None:
            stamps.append(t)
    if files is None:
        files = scan_night(night_dir)
    # ONE FRAME ON BOTH SIDES OF THE COMPARISON. `_parse_phone_ts` reads the sidecar's stamp as FLOATING
    # (it is zone-free civil time, like every other stamp the box writes), so it is raised by the same
    # `offset_sec` the intervals are, and `a <= t <= b` then asks a question about one timeline. Before
    # this, a floating stamp was tested against a window whose end was an absolute instant, so the answer
    # moved with the READER's zone: the same night counted a different number of restarts "inside
    # capture" in New York than in Tokyo.
    shift = 0.0 if offset_sec is None else offset_sec
    # AT THE RESOLUTION OF A FILE STAMP, which is a whole second, cut down. A run that starts at .796 and
    # opens a file in the same second gives that file a stamp BEFORE its own start (board #18976), so a
    # start is cut to its second too, before the shift. A file of that second then belongs to the run
    # that the row starts, and `a < t` states the same rule for a start inside a file.
    stamps = [math.floor(t) + shift for t in stamps]
    spans = [
        iv[:2]
        for iv in (
            file_interval(f, offset_sec) for f in (files or []) if f.get("rows") and not is_sidecar(f.get("stream"))
        )
        if iv is not None
    ]
    inside = sum(1 for t in stamps if any(a < t <= b for a, b in spans))
    return {"starts": len(stamps), "inside_capture": inside, "stamps": sorted(stamps)}


def _parse_phone_ts(raw: str) -> float | None:
    """The sidecar's own stamp format back to FLOATING seconds, or None. Never `now` for an unparseable
    stamp — a start we cannot place is not a start that happened at this instant (§2.6).

    ⚠️ FLOATING, NOT AN INSTANT, and it changed: this used `.timestamp()`, which resolves the naive
    components THROUGH THE READER'S ZONE. `writers._phone_ts` writes "local civil time, zone-free" by its
    own docstring, so the reader's zone is not information about it — and the value was then compared
    against file mtimes, mixing the frames. `daemon_starts` raises the result into whichever frame it was
    asked for. Same rule, same reason, same `timegm`, as `floating_stamp_s`."""
    try:
        dt = datetime.strptime(raw.strip()[:23], "%Y-%m-%dT%H:%M:%S.%f")
    except (ValueError, TypeError):
        return None
    return float(calendar.timegm(dt.timetuple())) + dt.microsecond / 1e6


def data_settled(newest_mtime: float | None, settle_sec: float, now: float) -> bool:
    """Has this night's DATA gone quiet long enough to judge it? PURE — the IO is `newest_data_mtime`.

    🔴 TWO QUESTIONS, ONE PREDICATE, AND THEY ARE NOT THE SAME. `diskguard.active_nights` answers "is
    ANYTHING writing in this folder" and is right to count any file: it is a protect-list for destructive
    work (prune, mirror, archive), where a folder someone is writing to must be left alone. "Has the
    DEVICE DATA stopped" is a different question, and a verdict poller that borrows the first answer for
    the second never judges a night at all — because the poller's OWN output lands in that folder.

    Measured on vigil 2026-10-03 16:5x, with the daemon up since 06:53:40:
      · 2026-10-02's last device file (`…_PPG2W.txt`, `…_RTCLOG.csv`) was written **03:58:25**;
      · its `QC-SUMMARY.json` was rewritten at **16:46:51** — the QC poller re-writing the current
        night every cycle, **12 h 48 m** after the data stopped;
      · so the folder is永 `active`, the loss poller skips every active night, and the night is never
        judged. Wren measured the same shape on 10-01: LOSS written 15:30:38, **10 h 55 m** after doff.
    And the current night cannot advance: 2026-10-03's folder holds `Tepna_*_LINK.csv`,
    `Tepna_*_CLOCK.csv` and `OXYLIFE.csv` — so `newest_data_mtime` is None there and `_current_night`
    keeps returning 10-02. That exclusion USED TO BE A LATENT TRAP and is no longer: LINK and CLOCK were
    excluded by tag, but `OXYLIFE.csv` only by failing to parse, so stamping that writer would have made
    the daemon's own chatter count as device data. `OXYLIFE` is now in `_SIDECAR_TAGS` and the fixed name
    excluded by the tag, not by the underscore (E16, 2026-10-03) — and the bare name never reaches that
    rule only because it cannot parse, which is harmless: a name with no `_` is not a capture file under
    any spelling. A second name-keyed guard was tried here and the mutation gate showed it was dead.

    `None` (the folder holds no capture file) is NOT settled: there is nothing to judge, and saying
    "settled" about a folder with no data would invite a verdict over an empty population (§🧾).
    """
    if newest_mtime is None:
        return False
    return (now - newest_mtime) >= settle_sec


def data_quiet_s(night_dir: str, _now=_time.time) -> float | None:
    """Seconds since this night's last DEVICE sample, or None if it holds no capture file at all.

    🔴 THE SECOND OF TWO QUESTIONS THAT LOOK ALIKE. `diskguard.active_nights` answers *is anything
    writing here* — ANY file younger than the settle window — and is correct as it stands for the
    protect-lists that prune, mirror and archive read it as: for "leave this alone", any activity is the
    conservative test. This answers a different question — *has this night's DEVICE DATA gone quiet* —
    and only capture files count. Borrowing the first for the second is how a night that finished 11
    hours ago reads as still in progress: the daemon appends the live-vitals `OXYLIFE.csv` into the
    session's START-date folder for as long as the run lasts, so on vigil 2026-09-29 `2026-09-28` was
    `active` with its device data quiet 39 702 s and its own FAIL verdict written 8 h earlier. Named
    separately, and beside BOTH its twins, so a reader cannot reach for the wrong one:
    `diskguard.active_nights` answers *is anything writing here*, `data_settled` just above answers
    *has it been quiet long enough* as a BOOL against the caller's window, and this one answers *how
    long* as a DURATION. Three questions that share a folder and are not interchangeable.

    Returns a DURATION, not a boolean: the settle window belongs to the caller's config, and the surface
    that reports a pending night wants the number, not the verdict about it. Never negative — a file
    stamped in the future is quiet for zero seconds, not for a negative span.

    ABSENCE IS NULL: a folder with no capture file has no last sample, and that is `None`, never `0.0`
    (which would read as "a sample just arrived") and never a large number (which would read as settled)."""
    m = newest_data_mtime(night_dir)
    return None if m is None else max(0.0, _now() - m)


def newest_data_mtime(night_dir: str, keep: Callable[[str], bool] | None = None) -> float | None:
    """Newest mtime among this folder's DEVICE-CAPTURE files, or None if it holds none.

    Sidecars are excluded deliberately, and that exclusion is the whole point. LINK/CLOCK roll on the
    WALL CLOCK, so at 00:00 the box creates tomorrow's folder and writes sidecars into it while every
    sensor keeps appending to the session's START-date folder. That decoy folder is `active` (it is
    being written) and lexically newer, so picking the current night by name lands on a folder holding
    no data at all — which is exactly how QC came to report nine missing streams on 2026-07-28 against
    942 MB of healthy tri-device recording. A sidecar is the box talking about itself; only a capture
    file is evidence that a SESSION lives here.

    Cheap: listdir + stat, never a read. Callers scan at most the handful of nights that are active."""
    newest = None
    try:
        names = os.listdir(night_dir)
    except OSError:
        return None
    for n in names:
        if n == _SUMMARY_NAME:
            continue
        parsed = parse_capture_name(n)
        if not parsed or is_sidecar(parsed[0]):
            continue
        if keep is not None and not keep(n):
            continue  # `keep` narrows by NAME: `solid_night_inputs.recording_newest_mtime` passes band membership
        p = os.path.join(night_dir, n)
        try:
            if os.path.isfile(p):
                m = os.path.getmtime(p)
                newest = m if newest is None else max(newest, m)
        except OSError:
            # NOT a partial total — a WRONG ANSWER. Skipping a file makes the night look OLDER than
            # it is, and the caller uses this to decide which night is the active one. Rare enough
            # (per file, not per row) that saying so costs nothing.
            log.warning("night-QC: %s is unreadable, so it cannot age this night", p, exc_info=True)
            continue
    return newest


# The averaging time TDEV is quoted at, in SECONDS, for every stream alike. A fixed tau is the whole
# point: read at each stream's OWN optimal tau the ordering INVERTS — measured on the real corpus,
# H10 3.4 ms vs Verity 0.85 ms per-stream flips to H10 ~2.0 vs Verity ppg ~3.5 at a common tau. A
# per-stream tau yields two numbers that cannot be compared while looking exactly like two that can.
# 300 s sits past the short-tau jitter and is short enough that the corpus streams support it.
# ⚠️ The `ppi` stream is NOT comparable on this axis at any tau — it is a derived interval series
# rather than an arrival series, and reads white-frequency at ~5 s.
_TDEV_TAU_S = 300.0

# Bin width for putting two streams of one device on ONE grid, in seconds. `gcov` requires both series
# sampled at the same instants and refuses unequal lengths; two BLE streams never are, so they are
# averaged into fixed absolute bins first. 1 s is chosen because every stream here delivers at least one
# packet per second, so a bin is a mean rather than an interpolation of an absent sample.
_TRANSPORT_BIN_S = 1.0


def _phase_grid(pairs, bin_s=_TRANSPORT_BIN_S):
    """`arrival - device` averaged into fixed ABSOLUTE bins, keyed by bin index.

    Absolute rather than per-stream-relative: the two streams start at different instants, and a
    relative index would align bin 0 of one with bin 0 of the other — i.e. compare different times
    while producing a perfectly well-formed number.
    """
    acc: dict[int, list[float]] = {}
    for host_ms, phase, *_ in pairs:
        acc.setdefault(int(host_ms / 1000.0 / bin_s), []).append(phase)
    return {k: sum(v) / len(v) for k, v in acc.items()}


def _fisher_ci(r, n_eff, z=1.96):
    """95 % interval for a correlation via the Fisher z transform, or None.

    `r` is bounded [-1, 1] but atanh diverges at the ends, so a degenerate +/-1 yields None rather than
    an infinite bound — that is a pair with no independent information left, not a perfect measurement.
    Needs `n_eff > 3` because the transform's SE is `1/sqrt(n_eff - 3)`.
    """
    if n_eff is None or n_eff <= 3 or not -1.0 < r < 1.0:
        return None
    zr = math.atanh(r)
    se = 1.0 / math.sqrt(n_eff - 3)
    return [math.tanh(zr - z * se), math.tanh(zr + z * se)]


def transport_share(pairs_a, pairs_b, bin_s=_TRANSPORT_BIN_S):
    """How much of one stream's arrival ADEV is SHARED with a sibling stream of the same device.

    ADEV squares a single series, so it reports clock + that stream's own packet-arrival noise and
    cannot separate them. Two streams of one device share the device clock and the host, and carry
    independent per-packet noise, so `allan.gcov` of the pair keeps the shared part and averages the
    rest away. `shared` = gdev/adev is therefore the fraction of the single-stream figure that is NOT
    per-stream noise. Measured on 2026-08-14: H10 ecg-vs-acc **0.71**, Verity ppg-vs-acc **0.33** at
    1 s — i.e. two thirds of the Verity's single-stream ADEV is not clock at all.

    ⚠️ **A FLOOR on the shared part, not a clock measurement.** Both streams ride the SAME BLE
    connection, so arrival jitter common to a connection event is shared and is retained rather than
    rejected — `gcov` cannot tell shared clock from shared measurement noise. Read it as "at least this
    much of the ADEV is per-stream noise", never as "the clock is this stable".

    **`corr` IS A CORRELATION COEFFICIENT, normalised by the GEOMETRIC MEAN of the two ADEVs**, so
    Cauchy-Schwarz bounds it to [-1, 1] by construction and `corr**2` is the shared VARIANCE fraction.

    ⚠️ It replaces a `shared` field that divided by ONE channel's ADEV. That is not a presentation
    change: measured over all 70 device-fragments in the box corpus, the old form ran -1.914 to +2.071
    with **4 of 70 outside [-1, 1]** — values a shared fraction cannot take. The same 70 under this
    normalisation run -0.385 to +0.969, none outside. The impossible readings were the normalisation,
    not small-sample noise, and an n-floor would have hidden them while leaving them reachable at any n.
    The key was RENAMED rather than redefined so no consumer silently receives a different quantity.

    Read it on the VARIANCE scale: the corpus median is `corr` 0.042, i.e. ~96 % of a typical fragment's
    arrival variance is per-stream transport noise. The deviation scale compresses this misleadingly —
    a 5 % shared variance shows as 0.22 — which is why the ratio is no longer published rooted.

    `ci` is the **Fisher z** 95 % interval, or None where the pair cannot support one.

    ⚠️ **`n_eff`, NOT `n`, feeds that interval, and it is deliberately conservative.** Overlapping Allan
    second differences reuse most of the same samples, so the `n` terms are far from independent and a
    Fisher z over `n` would be far too tight — the same effective-degrees-of-freedom problem
    `allan.classify` refuses to hand-roll. `n_eff` counts NON-OVERLAPPING second differences (each spans
    `2m+1` samples), which under-states the information and so errs wide. It is a stand-in for a proper
    EDF treatment, not one; a wide honest interval is publishable, a narrow wrong one is not.
    """
    ga, gb = _phase_grid(pairs_a, bin_s), _phase_grid(pairs_b, bin_s)
    keys = sorted(set(ga) | set(gb))
    # ONE series feeds the covariance AND both denominators: only bins where BOTH streams delivered.
    # Taking each ADEV over its own bins instead makes `shared` a ratio between two different series —
    # measured 2026-08-14 on the Verity, whose acc covers half the ppg's bins, the numerator ran over
    # 20 955 terms against a denominator over 42 468 and inflated `shared` from 0.259 to 0.319. It
    # under-reports transport noise exactly where the gaps are worst, and it reads as a real result.
    xs = [ga[k] for k in keys if k in ga and k in gb]
    ys = [gb[k] for k in keys if k in ga and k in gb]
    solo_a = allan.adev(xs, bin_s)
    solo_b = allan.adev(ys, bin_s)
    both = allan.gcov(xs, ys, bin_s)
    if not solo_a or not solo_b or not both:
        return None
    at = {p["tau"]: p for p in both}
    tau = solo_a[0]["tau"]
    if tau not in at or not solo_a[0]["adev"] or solo_b[0]["tau"] != tau or not solo_b[0]["adev"]:
        return None
    corr = at[tau]["gcov"] / (solo_a[0]["adev"] * solo_b[0]["adev"])
    m = max(1, int(round(tau / bin_s)))
    n_eff = len(xs) // (2 * m + 1)  # non-overlapping second differences; see the docstring
    return {
        "tau": tau,
        "adev_a": solo_a[0]["adev"],
        "adev_b": solo_b[0]["adev"],
        "gcov": at[tau]["gcov"],
        "corr": corr,
        "n": at[tau]["n"],
        "n_eff": n_eff,
        "ci": _fisher_ci(corr, n_eff),
    }


def _tau0_of(pairs) -> float | None:
    """Mean packet interval in SECONDS — ADEV's sample interval. Measured from the HOST stamps, which
    are the axis this phase series is indexed on; taking it from the device would let a stalled counter
    shrink its own tau0 and silently rescale the whole curve.

    FEWER THAN TWO PACKETS MEASURE NO INTERVAL, so this returns None rather than 0.0 (§∅; row
    `2026-11-22-a-zero-extent-host-axis-refuses-as-too-few-taus`). `allan.stability` reads that
    absence and refuses with `no-tau0`; a real 0.0, which a frozen host column computes over any
    number of packets, refuses with `zero-extent-axis` instead."""
    if len(pairs) < 2:
        return None
    return ((pairs[-1][0] - pairs[0][0]) / 1000.0) / (len(pairs) - 1)


# ── TIMING UNCERTAINTY, AS A BUDGET RATHER THAN A FLAG ──────────────────────────────────────────────
# INTERDISCIPLINARY-LITERATURE-DIAGNOSIS §2.3 marks measurement-uncertainty propagation MISSING, and its
# sentence is the whole justification for this: *"a binary `trusted` flag cannot distinguish a 1-ms result
# from a 50-ms result."* Everything below was ALREADY MEASURED per stream — delivery jitter, the stamp
# quantum, the oscillator curve — and never combined, so a consumer asking "how well do I know WHEN this
# sample happened?" had to read four diagnostics and guess.
#
# §2.2 is the reason this is a budget and not a correction: a ONE-WAY BLE arrival stamp cannot separate
# device event time, device offset and transport delay without a delay model, a two-way exchange or an
# independent reference (RFC 5905; IEEE 1588-2019). We have none of the three, so the honest output is an
# uncertainty attached to the timestamp we do have — NOT a better timestamp.
_IQR_TO_SIGMA = 1.349  # IQR -> sigma for a normal; robust, and the jitter tail is not normal
_DIFFERENCE_TO_ONE = math.sqrt(2.0)  # a difference of two INDEPENDENT delays has sqrt(2) times the sigma of one
_STAMP_QUANTUM_MS = 1.0  # sidecar `Phone timestamp` is whole milliseconds
_RING_QUANTUM_MS = 1000.0  # the O2Ring's duration axis is 1 s quantised — see `quantised`
_UNIFORM_DIVISOR = math.sqrt(12.0)  # GUM 4.3.7: a rectangular half-width a has u = a/sqrt(3), full width w = w/sqrt(12)


def timing_uncertainty(jitter, *, quantised=False, stability=None, tau_s=None):
    """Combined standard uncertainty, in ms, for an event time read off a BLE arrival stamp.

    GUM (JCGM 100:2008) in its plainest form: identify the inputs, express each as a standard
    uncertainty, combine independent ones in quadrature. Returns the COMPONENTS as well as the total,
    because a budget whose terms are hidden cannot be argued with — and the dominant term is the only
    one worth acting on.

        u_delivery   IQR/1.349/sqrt(2) of the delivery jitter — measured, and normally dominant
        u_quantum    stamp resolution / sqrt(12), rectangular: 1 ms stamps, or 1 s for the ring's axis
        (the oscillator is NOT here — see `free_run` below and the second warning)

    None when there is no jitter measurement at all: with no delivery term the total would be dominated
    by the quantum and read ~0.3 ms, which is not an honest claim about a link whose real jitter is
    measured in tens of ms. An absent input makes the budget UNKNOWN, not small.

    ⚠️ **THE OSCILLATOR IS DELIBERATELY NOT A TERM HERE, and putting it in was the first draft's error.**
    An arrival-stamped event does not ride the device clock — the HOST stamps it — so nothing free-runs
    and no drift accumulates into that timestamp. The first cut added `adev_min * optimal_tau` and read
    **173 ms for the H10 against a per-event figure of 34 ms** (before the sqrt(2) above): it was answering "how far would the
    device clock drift over 24 minutes?", which is a real question and a different one. It is published
    as `free_run`, with the tau it belongs to, so neither can be mistaken for the other.

    ⚠️ **`iqr_ms` IS THE SPREAD OF A DIFFERENCE BETWEEN TWO DELAYS, and this budget is for ONE event.**
    `host_jitter` differences consecutive delays, so the spread holds the delivery error of two packets.
    The division by sqrt(2) gives the error of one. It needs INDEPENDENT delays. When a late packet makes
    the next one late too, the difference hides the shared part, and this term is too SMALL. When the
    delays alternate, it is too large, by a factor of sqrt(2) at most. Nothing here measures which case
    a night is.

    ⚠️ Delivery and quantum are treated as independent, which they are: one is link scheduling, the other
    is the stamp's own resolution.

    ⚠️ It is a per-EVENT uncertainty about arrival, not about physiology: it says how well the timestamp
    locates the packet, not how well the packet locates a heartbeat.
    """
    if not isinstance(jitter, dict) or jitter.get("iqr_ms") is None:
        return None
    comps = {}
    comps["delivery"] = float(jitter["iqr_ms"]) / _IQR_TO_SIGMA / _DIFFERENCE_TO_ONE
    # ⚠️ THE 1.349 ASSUMES A NORMAL TAIL, and on this hardware it does not hold. IQR/1.349 is the
    # normal-consistency estimator; it is a robust SIGMA only if the distribution is roughly Gaussian.
    # `excess_kurtosis` is published beside it so the assumption can be CHECKED rather than trusted:
    # measured +1901 (H10 acc), +1400 (ecg), +124 (Verity ppg) against 0 for a normal. Where it is far
    # from 0 this budget UNDER-states the delivery term, and no finite sigma describes the tail — read
    # `allan.mtie` for the bound instead, which assumes no distribution at all (ITU-T G.810).
    # Reported, not judged: nothing here gates on `tail_gaussian`, and the raw number travels with it so
    # a reader can disagree with the bound.
    comps["quantum"] = (_RING_QUANTUM_MS if quantised else _STAMP_QUANTUM_MS) / _UNIFORM_DIVISOR
    total = math.sqrt(sum(v * v for v in comps.values()))
    dominant = max(comps, key=lambda k: comps[k])
    free_run = None
    if isinstance(stability, dict) and stability.get("ok") and tau_s:
        adev = stability.get("adev_min")
        if adev:
            # `allan.adev` divides a MILLISECOND phase series by a SECOND tau, so it is already ms/s and
            # adev*tau is milliseconds — no unit conversion. Reported SEPARATELY with its tau, never
            # folded into u_ms: see the docstring.
            free_run = {"drift_ms": round(float(adev) * float(tau_s), 3), "tau_s": round(float(tau_s), 1)}
    kurt = jitter.get("excess_kurtosis")
    return {
        "u_ms": round(total, 3),
        # Does the delivery term's Gaussian premise hold? |excess kurtosis| < 1 is the conventional
        # "close enough to normal" bound. None when it could not be measured — an unknown tail is not a
        # Gaussian one.
        "tail_gaussian": None if kurt is None else bool(abs(kurt) < 1.0),
        "excess_kurtosis": kurt,
        "components_ms": {k: round(v, 3) for k, v in comps.items()},
        "dominant": dominant,
        # A DIFFERENT QUANTITY, published beside rather than inside: how far the DEVICE clock would drift
        # if ridden free for `tau_s`. It is not part of `u_ms` because an arrival-stamped event does not
        # ride the device clock at all — the host stamps it. Folding it in read 173 ms for the H10 where
        # the per-event figure of that draft was 34, i.e. a 5x overstatement of an uncertainty.
        "free_run": free_run,
        # The share the dominant term contributes to the VARIANCE — the number that says whether
        # attacking it is worth anything. 0.99 means nothing else matters; 0.4 means it is not the story.
        # `total` holds the stamp quantum, so it is never 0.
        "dominant_share": round((comps[dominant] ** 2) / (total * total), 3),
    }


def host_jitter(delays: list[float], min_n: int = 100) -> dict | None:
    """HOST-SIDE delivery jitter per packet, in ms. None when there are too few packets to say.

    THE DEVICE CLOCK SUPPLIES THE EXPECTED CADENCE, so this needs no sample rate and is correct at any
    Hz by construction. Each sidecar row carries both clocks, and `delays` is already
    `arrival - device`; differencing consecutive rows cancels the device's own cadence and leaves

        (arrival_i - arrival_i-1) - (device_i - device_i-1)

    which is what the HOST added between two packets the device emitted on schedule — scheduling
    latency, BLE stack delay, radio retries. A rate change moves the packet period and does not touch
    this, which is the property that matters when the same night may run at 55 or 176 Hz.

    ⚠️ It is deliberately NOT folded into any pass/fail. Jitter is one-sided-ish and bursty, and the
    first arrival check shipped with a threshold (`floor_ok < 5 ms`) that fired on every stream of the
    first real night because the premise was unreachable. This reports the distribution and lets a
    reader judge; a bar can be added once there is more than one night of it.

    `iqr` is the everyday spread; `p99` and `worst` are where a wedged stack or a competing radio shows
    up, and those are the ones that move a PAT measurement rather than merely widening it.
    """
    if not delays or len(delays) < min_n:
        return None
    d = [delays[i] - delays[i - 1] for i in range(1, len(delays))]
    s = sorted(d)
    n = len(s)
    q = lambda p: s[min(n - 1, int(p * n))]  # noqa: E731 - a local quantile, not worth a helper
    # EXCESS KURTOSIS, so the Gaussian assumption downstream is CHECKABLE rather than implied.
    # `timing_uncertainty` converts `iqr_ms` to a sigma with IQR/1.349, which is only a standard
    # uncertainty if the tail is normal. Measured on the real corpus it is not, by three orders:
    # +1901 (H10 acc), +1400 (H10 ecg), +124 (Verity ppg) against 0 for a normal. Publishing the
    # number beside the sigma is what lets a reader see that, instead of trusting the conversion.
    mean = sum(s) / n
    var = sum((v - mean) ** 2 for v in s) / n
    kurt = (sum((v - mean) ** 4 for v in s) / n / (var * var) - 3.0) if var > 0 else None
    return {
        "n": n,
        "iqr_ms": round(q(0.75) - q(0.25), 2),
        "p99_ms": round(q(0.99), 2),
        "worst_ms": round(max(abs(s[0]), abs(s[-1])), 2),
        "excess_kurtosis": None if kurt is None else round(kurt, 1),
    }


# BLE negotiates its connection interval in units of 1.25 ms, so a recovered period is checkable
# against that grid rather than merely plausible. Measured: H10 45.00 ms (36 units), Verity 30.00 ms (24).
CK_BLE_UNIT_MS = 1.25
# The period must be small enough that the DATA SPANS several of them. Without this the scan returns its
# own upper bound: if one period covers the whole support every value shares a phase and R is trivially
# ~1. A planted 12.5 ms lattice on +/-50 ms support was "recovered" as 300 ms, the edge of the range.
CK_LATTICE_MIN_CYCLES = 4.0
# The scan is O(grid * n) and a night is ~50 000 packets, so the series is strided to this many points.
CK_LATTICE_MAX_POINTS = 4000


def connection_lattice(delays: list[float], *, device_axis_is_clock: bool = True, min_n: int = 300) -> dict | None:
    """Is the host-added delay QUANTISED, and to what period? The BLE connection interval, from data.

    A packet can only be delivered on a connection event, so the delivery delay is not a continuous
    random variable — it is an integer number of connection intervals plus a small residual. This finds
    that period without being told it, by the circular concentration

        R(s) = | mean( exp(2i*pi*x/s) ) |

    which is 1 for a perfect lattice of spacing `s` and ~1/sqrt(n) for anything continuous. `x` is the
    DIFFERENCED delay, the same series `host_jitter` summarises.

    Measured over the real corpus: **H10 R=0.95 at 44.94 ms, Verity ppg R=0.84 at 30.01 ms** — 36 and 24
    exact BLE units. Adding U(0, 45 ms) to the H10 series collapses R from 0.976 to 0.005, which is the
    control that makes the number mean something.

    ⚠️ **THIS IS NOT A BOUND ON THE JITTER, and reading it as one is the mistake to avoid.** The lattice
    sets the GRANULARITY; the width spans many teeth. The robust sigma is 2.6x one interval on the H10
    and 9.6x on Verity ppg. A packet is late by an integer number of connection events, and that integer
    is not small.

    ⚠️ **SUBMULTIPLES ALSO SCORE HIGH, by construction** — every multiple of 45 is a multiple of 22.5 and
    15. The fundamental is the LARGEST period that scores, and it wins on real data because phase error
    scales as 1/s (H10: 0.982 at 45 ms against 0.943 at 22.5 and 0.906 at 15). Reporting a submultiple
    would understate the granularity by an integer factor, so the scan takes the argmax rather than the
    first peak.

    **MEASURED EVERY SESSION, NEVER ASSUMED — the interval is NEGOTIATED per connection.** It is a
    property of this adapter, this stack and this link, not of the device model: swap the dongle, or let
    the peer renegotiate, and it changes. Nothing here carries a default, and the 45/30 ms figures above
    are corpus OBSERVATIONS quoted for the reader, not constants the code consults. `arrival_quality`
    runs this per stream per file, so the value lands in each night's summary and a change of adapter
    shows up as a changed `period_ms` rather than as unexplained jitter.

    Reported, gated by NOTHING — see `host_jitter` for why an arrival diagnostic does not get a threshold.
    """
    if not delays or len(delays) < min_n:
        return None
    # THE DEVICE AXIS HAS TO BE A CLOCK, or this measures the wrong thing. `delays` is
    # `host - device`, and differencing it removes the device's cadence ONLY if the device supplied
    # one. Where the axis is drawn the subtraction injects that instead: a FROZEN stamp reduces the
    # series to raw host inter-arrival times, and a 1 s quantised counter stamps its own quantum on it.
    # Measured on the O2Ring, which is the whole reason this refusal exists: of 28 streams, 19 have a
    # frozen stamp and 9 a 1 s counter — NOT ONE has a real clock, and the scan was returning 6.30 BLE
    # units, a non-integer, at R 0.52. A refusal is the honest answer; a number there is an artifact.
    if not device_axis_is_clock:
        return {"ok": False, "reason": "device-axis-not-a-clock", "n": len(delays) - 1}
    x = [delays[i] - delays[i - 1] for i in range(1, len(delays))]
    srt = sorted(x)
    pick = lambda p: srt[min(len(srt) - 1, int(p * len(srt)))]  # noqa: E731 - local quantile
    spread = pick(0.95) - pick(0.05)
    hi = spread / CK_LATTICE_MIN_CYCLES
    lo = 2.0
    if not (hi > lo):
        return None  # too narrow to span several periods: see CK_LATTICE_MIN_CYCLES
    step = max(1, len(x) // CK_LATTICE_MAX_POINTS)
    xs = x[::step]
    n = len(xs)
    # `best_s` starts at a REAL candidate rather than None. Every `r` is an `abs()`, so it is >= 0 and
    # never exceeds the initial 0.0 when the vector sum cancels exactly — with None that left the refine
    # loop below multiplying None, and mypy was right to flag it. Seeding `lo` removes the crash without
    # adding a branch nobody can reach to test: a scan that finds nothing returns `R: 0.0`, which is
    # already this function's signal for "no periodicity", rather than a fabricated peak.
    best_r: float = 0.0
    best_s: float = lo
    grid = 1600
    for i in range(grid):
        s = lo * (hi / lo) ** (i / (grid - 1))
        r = abs(sum(cmath.exp(2j * math.pi * v / s) for v in xs) / n)
        if r > best_r:
            best_r, best_s = r, s
    for i in range(400):  # refine +/-1.5 % around the coarse peak
        s = best_s * (0.985 + 0.03 * i / 399)
        r = abs(sum(cmath.exp(2j * math.pi * v / s) for v in xs) / n)
        if r > best_r:
            best_r, best_s = r, s
    return {
        "ok": True,
        "period_ms": round(best_s, 3),
        # Whether the period lands on BLE's own 1.25 ms grid is the check that it is a LINK parameter
        # rather than a number the scan liked. Published as the raw ratio, not rounded to an integer.
        "ble_units": round(best_s / CK_BLE_UNIT_MS, 2),
        "R": round(best_r, 3),
        "n": n,
        # Rayleigh: p = exp(-n R^2). It underflows immediately on real data, so the exponent is reported.
        "neg_log10_p": round(n * best_r * best_r / math.log(10), 1),
    }


def device_epoch_state(
    pairs, *, quantised: bool, stamp_frozen, offset_sec: float | None = None, zone: ZoneInfo | None = None
) -> dict | None:
    """WHICH EPOCH THE DEVICE COUNTER READ, per stream — annotated, never a refusal of the night.

    §∅ owner ruling 2026-09-17: a discontinuity refuses, reduced coverage annotates. A device on the
    wrong epoch is neither — the SIGNAL is continuous and fully covered, the CLOCK is merely wrong — so
    this is a coverage-class annotation and the night keeps its metrics. What it must not do is stay
    silent: measured over the corpus 2026-09-27, the H10 sat on its 2019 firmware default on 7 of 44
    nights (twice switching mid-night) and those nights published an offset of 7.74 YEARS with
    `ok: true`, because nothing named the epoch and nothing range-checked the number. The companion
    half of that fix is `clock_offset`'s `implausible-offset` refusal; this is the half that says WHY.

    States: `plausible` · `firmware-default` (the counter advances but from the wrong origin, e.g. the
    H10's 2019 default) · `unset-base` (it never left the epoch base — the Verity PPI reads exactly
    2000-01-01 on every night) · `duration-not-an-offset` (a `_DURATION_S` pseudo-stream, whose
    "device stamp" is an elapsed count and was never a clock). `None` when there is nothing to judge.

    `switched_at` is the first host instant whose class differs from the first packet's — 2026-08-15 and
    2026-08-23 are real instances, where a resync landed mid-night and the same file carries both.
    """
    if not pairs:
        return None  # nothing measured ⇒ no claim, not "plausible" (§∅)
    bound_ms = clock_offset.CLOCK_IMPLAUSIBLE_S * 1000.0

    def _class(diff_ms: float) -> str:
        if abs(diff_ms) <= bound_ms:
            return "plausible"
        if quantised:
            return "duration-not-an-offset"
        if stamp_frozen:
            return "unset-base"
        return "firmware-default"

    classes = [_class(d) for _h, d, _ns in pairs]
    first = classes[0]
    switched = next((i for i, c in enumerate(classes) if c != first), None)
    dev_first = _POLAR_EPOCH_MS + pairs[0][2] / 1e6
    out = {
        "state": first,
        "device_time_first": datetime.fromtimestamp(dev_first / 1000.0, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "switched_at": None,
        "switched_to": None,
    }
    if switched is not None:
        # The host instant comes back down to the writer's civil minute by the frame that raised it.
        out["switched_at"] = _hhmm(_instant_to_floating(pairs[switched][0] / 1000.0, offset_sec, zone))
        out["switched_to"] = classes[switched]
    return out


def device_stamp_constant(stamps, min_n: int = 200):
    """Did this stream's device timestamp advance AT ALL over the capture?

    `clock_offset.estimate` already REFUSES such a stream — a device stamp frozen at one value makes
    `delay = host - const`, whose slope is exactly 1e6 ppm, far past `MAX_PPM`. But it refuses it as
    `implausible-skew`, which describes a clock running 100 % fast. That is not what happened: the field
    is unpopulated. The remedies differ (a skewed clock is a clock; this one is an absent measurement),
    so the distinction is published rather than left to be inferred from a suspiciously round slope.

    Measured over 470 streams / 5 nights: **22 of the 23 refusals are this**, not skew — every Verity
    `ppi` stream (`last_sensor_ns` literally 0 for all 4864 packets) and every frozen O2Ring
    `OXYLIVE_DURATION_S`. The one real skew reads 193 892.8 ppm.

    ⚠️ This is NOT a "drawn axis" test, and the statistic that looks like one does not work here. A modal
    delta share over these PACKET-level stamps scores 0.61 on a genuinely healthy H10 ECG clock, because
    its packets are uniformly filled: the modal step is 561.409 ms = 73 samples at 130 Hz, i.e. exactly
    one packet. `ppgdex-dsp.js`'s `quantizedShare >= 0.99` measures per-SAMPLE stamps, a different axis;
    porting that threshold here would name packet-fill uniformity as a synthesised timebase.

    `None` below `min_n` — a handful of packets can repeat a stamp by chance.
    """
    xs = [v for v in stamps if v is not None]
    if len(xs) < min_n:
        return None
    first = xs[0]
    return all(v == first for v in xs)


def arrival_quality(night_dir: str, *, only: frozenset[str] | None = None) -> list[dict]:
    """Per-device floor quality from the `*_PMDARRIVAL.csv` sidecars.

    `min(arrival - device)` is the offset estimator only where the distribution has a genuine lower
    EDGE. The measurement that proves it does is the gap between the minimum and a low quantile: on the
    back-timed per-sample stamps this sidecar replaces, that gap ran 27-115 ms — a smear, not a floor.
    A real floor has the two nearly coincident.

    Ring rows are reported but NOT floor-judged: `duration` is quantised to 1 s, and the spread between
    its minimum and a low quantile is then a property of the quantum rather than of the link, so the
    smear verdict does not mean there what it means elsewhere. Judging it by the same rule would
    manufacture a failure every night.

    `offset` carries the actual estimate, from `clock_offset.estimate`, and it runs on EVERY device
    including the ring — counter quantisation and BLE buffering are both one-sided positive, so one
    lower envelope serves both. It is what a consumer should spend. `floor_*` stays as the smear
    diagnostic that showed the per-sample stamps were unusable, and remains ring-exempt.

    ⚠️ The two answer DIFFERENT questions and will not agree on a night with any skew, because
    `floor_ms` has no time model: it returns one number for a quantity that moved across the recording.
    Measured on a real 8 h H10 capture it sat 242 ms from the fitted value, against PAT's 10 ms budget.
    Prefer `offset`; read `floor_ok` as "did this stream have an edge at all".

    ## THE PACKET-FILL TERM, and why the pairing uses `last_sensor_ns` (first real night, 2026-08-11)

    A BLE packet carries many samples and is delivered once, so its arrival stamp follows its LAST
    sample. Pairing against the first therefore adds the packet's fill duration to every delay — and
    that duration belongs to the STREAM, not the link, so two streams of one device disagree by
    exactly the difference in their fill times:

    |            | mean fill | offset via `first` | offset via `last` |
    |------------|-----------|--------------------|-------------------|
    | H10 acc    |  689.9 ms | 460.2              | **-229.4**        |
    | H10 ecg    |  553.8 ms | 325.1              | **-228.7**        |
    | Verity acc | 2155.0 ms | 1887.8 (uncertified)| **691.9**        |
    | Verity ppg |  657.9 ms | 1152.4 (uncertified)| **696.3**        |

    The H10's fill difference is 136.1 ms and its first-based spread was 135.1 ms — the anomaly is the
    fill term, to within a millisecond. Switching to `last` collapses the same-device spread from
    135.1 to **0.7 ms** (H10) and 735.4 to **4.4 ms** (Verity), and takes Verity from certifying on
    NEITHER stream to certifying on BOTH. The two devices are then on one host clock and differ by
    ~923 ms — the per-connection inter-device offset `PAT-PACKET-ARRIVAL` §1 called unmeasurable.

    The ring is unaffected: its writer passes the same `_dur_ns` as both first and last.

    `only` limits the read to those file names, as in `ppg2w_contact_quality`.
    """
    import csv as _csv

    out: list = []
    try:
        names = [
            n for n in sorted(os.listdir(night_dir)) if n.endswith("_PMDARRIVAL.csv") and (only is None or n in only)
        ]
    except OSError:
        return out
    # ONE READ FOR THE WHOLE NIGHT, BEFORE THE FILES. The night can state two things, and the
    # writer's own offset outranks the zone. `recorded_writer_offset` opens one small file and
    # answers for every row under this directory, so reading it per sidecar would re-parse it once
    # per device. `night_zone` names the zone the box wrote in, so a reader resolves the fold the way
    # the box wrote it, in any process zone (brief VIGIL-ZONE-TRAVELS).
    #
    # EITHER MAY BE ABSENT, and the fallback chain is offset, then zone, then ASK. `_off` is `None`
    # when the writer recorded nothing (a night from before 2026-10-05) or its runs disagreed, and
    # the resolver then takes the zone and its three continuity rules. `_night_zone` is `None` both
    # when the night states nothing and when the read REFUSED, and those are different facts, so this
    # reader keeps the REASON beside the zone. A refusal yields no host-axis number at all; a night
    # that merely states nothing still answers, with `absent` travelling beside it.
    _night_zone, _zone_why = night_zone(night_dir)
    _zone_refused = _zone_why in ZONE_REFUSALS
    _rec = recorded_writer_offset(night_dir)
    _off = None if _rec is None else _rec["offset_sec"]
    for name in names:
        path = os.path.join(night_dir, name)
        # (host_ms, host_ms - device_ms, device_ns) per packet — a TRIPLE, not a float. The
        # annotation said `list[float]` while every append has been a 3-tuple, so mypy reported
        # the append AND everything downstream that unpacks it ("float is not iterable", "not
        # indexable") — six errors from one wrong declaration, none of them a real defect.
        per: dict[tuple[str, str], list[tuple[float, float, int]]] = {}
        folds: dict[tuple[str, str], LocalStampResolver] = {}
        try:
            with open(path, newline="", encoding="utf-8", errors="replace") as fh:
                for row in _csv.DictReader(fh, delimiter=";"):
                    # PAIR AGAINST THE **LAST** SAMPLE IN THE PACKET, not the first. The arrival is
                    # stamped when the packet LANDS, which is after every sample in it — so
                    # `arrival - first_sensor_ns` carries the whole packet-FILL duration as spurious
                    # delay, and that duration is a property of the STREAM (its rate and frame size),
                    # not of the link. Measured on the first real night: see the module note below.
                    # `first_sensor_ns` is the fallback only because a row must not be dropped for
                    # lacking a column the ring path happens to write identically to both.
                    ns = row.get("last_sensor_ns") or row.get("first_sensor_ns") or ""
                    ts = row.get("Phone timestamp") or ""
                    meas = row.get("meas", "")
                    if not ns or not ts:
                        continue  # blank is "absent", never a fabricated 0
                    # 🔴 `0` IS ABSENT TOO, AND THE LINE ABOVE USED TO SAY SO WHILE ACCEPTING IT.
                    # `row.get(...)` yields the STRING "0", which is truthy, so `if not ns` let it
                    # through and `host_ms - 0` recorded the whole Unix epoch as an arrival offset.
                    # It is not a rare shape: the docstring above records every Verity `ppi` stream
                    # carrying `last_sensor_ns` literally 0 for all 4864 packets, and the ring writes
                    # zeros too — measured 2026-09-13 on the real 2026-08-11 capture, 132 of its
                    # 24 289 `OXYLIVE_DURATION_S` rows are `0` (the rest carry a real, INCREMENTING
                    # duration, so they are not a frozen stamp and this guard is not what catches them).
                    #
                    # ⚠️ AND THIS COLUMN CARRIES TWO DIFFERENT KINDS OF NUMBER. For a Polar stream it is
                    # a device TIMESTAMP (ns since 2000-01-01); for the ring's `OXYLIVE_DURATION_S` rows
                    # `capture.py:4530` passes a DURATION as both first and last, which has no epoch and
                    # so no arrival offset. Those rows are NOT excluded by `meas` here, and excluding
                    # them was tried first: this module's contract is that ring rows are REPORTED and
                    # merely not floor-judged (see the docstring — `offset` runs "on EVERY device
                    # including the ring"), so dropping them is LESS honest than the refusal the ring
                    # already gets. `quantised` publishes `ok: False` WITH a reason; a dropped row
                    # publishes nothing. Five existing assertions defend that and caught the exclusion.
                    try:
                        # Folded into the SAME try as the stamp parse rather than given its own: both
                        # failures mean "this row is unusable", the handler below already explains why
                        # swallowing that is correct, and a second bare handler would be one more
                        # unexplained swallow — `test_silent_except` caught exactly that when this was
                        # two blocks.
                        dev_ns = int(ns)
                        if dev_ns <= 0:
                            continue
                        # The fall-back hour is decided by host−device continuity, per stream, never
                        # by `fold=0` (residue 2026-09-13-dst-fallback-splits-the-host-axis).
                        # THE WRITER'S OFFSET FIRST, THE NIGHT'S ZONE SECOND. `offset_sec` converts
                        # arithmetically, with no fold to decide and no zone to read. When the writer
                        # recorded nothing, the zone is the night's own, so this reader resolves the
                        # fold the way the box wrote it, in any process zone (brief
                        # VIGIL-ZONE-TRAVELS).
                        host_ms = folds.setdefault(
                            (row.get("device", ""), meas), LocalStampResolver(_night_zone, offset_sec=_off)
                        ).resolve_ms(datetime.fromisoformat(ts), dev_ms=_POLAR_EPOCH_MS + dev_ns / 1e6)
                        # 🔴 SUBTRACT THE DEVICE EPOCH. `host_ms` counts from 1970 and `dev_ns` from
                        # 2000, so differencing them raw added the 946 684 800 000 ms between the two
                        # epochs to every reading — and CERTIFIED it, because nothing downstream
                        # range-checks a number this far out and a constant added to every row leaves
                        # the slope and every spread-based check untouched.
                        #
                        # Measured 2026-09-13 on the real 2026-08-11 H10 capture, 50 192 ECG rows: the
                        # old path's minimum delay read 946 684 799 461.936 ms, where with the epoch
                        # subtracted it is -538.064 ms (median -183.623) — a difference of exactly
                        # 946 684 800 000.0 ms. The corrected median agrees in sign and order with the
                        # docstring table above, which has carried H10 ecg at -228.7 ms since
                        # 2026-08-11: the code and its own documentation had disagreed by thirty years.
                        device_ms = _POLAR_EPOCH_MS + dev_ns / 1e6
                        per.setdefault((row.get("device", ""), meas), []).append((host_ms, host_ms - device_ms, dev_ns))
                    except (ValueError, TypeError):
                        continue  # a torn or half-written row is EXPECTED in a live journal and
                        # is not evidence about arrival quality; `rows` below reports
                        # how many actually survived to be measured
        except OSError:
            # A whole arrival file lost: every stream inside it silently vanishes from the report,
            # and an absent stream reads the same as one that was never recorded.
            log.warning(
                "night-QC: arrival file %s is unreadable, so its streams are absent from "
                "this report rather than judged",
                name,
                exc_info=True,
            )
            continue
        for (device, meas), pairs in sorted(per.items()):
            quantised = meas.endswith("_DURATION_S")
            stamp_frozen = device_stamp_constant([ns for _, _, ns in pairs])
            diffs = [d for _, d, _ in pairs]
            est, spread = (None, None) if quantised else writers.PmdArrivalLogWriter.floor_ms(diffs)
            # t relative to this stream's first packet, in seconds — the estimator quotes its offset at
            # the centroid of t, so the absolute host epoch must not leak into the fit.
            t0 = pairs[0][0]
            offset = clock_offset.estimate([((h - t0) / 1000.0, d) for h, d, _ in pairs])
            # Hoisted so the uncertainty budget below composes them rather than recomputing.
            jit = host_jitter(diffs)
            # §2.2 step 2a: the host instants go in so a BLE hole is CUT, not compacted — measured
            # 2026-09-21 over 34 box nights, max_gap ≤ 4× median held on only 22.8 % of the ECG/PPG
            # legs (H10 ecg median 97×), and a compacted hole inflates every ADEV level by the step's
            # size (8× at a 500σ step, slope untouched). Seconds, the unit `_tau0_of` returns.
            stab = allan.stability(
                diffs, _tau0_of(pairs), _TDEV_TAU_S, sample_times=[(h - pairs[0][0]) / 1000.0 for h, _, _ in pairs]
            )
            # WHICH EPOCH, beside the offset it explains. Named on the refusal too, so a consumer
            # reading only `offset.reason` still learns the cause class rather than just the magnitude.
            epoch_state = device_epoch_state(
                pairs,
                quantised=quantised,
                stamp_frozen=stamp_frozen,
                offset_sec=_off,
                zone=folds[(device, meas)].zone,
            )
            if isinstance(offset, dict) and offset.get("reason") == "implausible-offset" and epoch_state:
                offset = {**offset, "cause": epoch_state["state"]}
            out.append(
                {
                    "file": name,
                    "device": device,
                    "meas": meas,
                    "rows": len(diffs),
                    "quantised": quantised,
                    # The epoch the device counter read — annotation, not a refusal (§∅).
                    "device_epoch": epoch_state,
                    # Explains the refusal above when it is NOT skew: see device_stamp_constant.
                    "device_stamp_constant": stamp_frozen,
                    "offset": offset,
                    "jitter": jit,
                    # THE GRANULARITY BEHIND THAT JITTER: delivery happens on connection events, so
                    # the delay is an integer number of them. See connection_lattice — and note it is
                    # a granularity, NOT a bound; the spread covers many teeth.
                    "lattice": connection_lattice(diffs, device_axis_is_clock=not (quantised or bool(stamp_frozen))),
                    # HOW WELL DO WE KNOW *WHEN*? A GUM budget over terms already measured here, so a
                    # consumer gets one number with its parts rather than four diagnostics to weigh.
                    # `tau` is the stability curve's own optimal averaging time — where `adev_min` was
                    # read — so the oscillator term stays self-consistent with the curve it came from.
                    "u_time": timing_uncertainty(
                        jit, quantised=quantised, stability=stab, tau_s=(stab or {}).get("optimal_tau")
                    ),
                    # CLOCK STABILITY AS A CURVE. `arrival - device` is a phase (time-error) series, ADEV's
                    # native input, and the SLOPE names a mechanism where a ppm cannot: measured 2026-08-11,
                    # all four Polar streams are white/flicker PHASE (slope -0.99 to -1.00) averaging to
                    # 0.023-0.094 ms — the clock sits ~100x inside PAT's 10 ms budget and is not the
                    # bottleneck. The ring is white FREQUENCY at 615 ms, four orders worse.
                    # THAT ADEV LABEL IS TWO ANSWERS, and `phase_noise` now separates them: ADEV maps white
                    # PM and flicker PM both to tau^-1 (26 of 27 corpus streams get the joint label), while
                    # MDEV splits them tau^-3/2 vs tau^-1 and resolves 19, refusing 8. The two halves give
                    # opposite advice about a longer window, so the joint label could not be acted on.
                    # `tdev` is quoted at a FIXED tau for the reason `_TDEV_TAU_S` documents.
                    # Reported, gated by NOTHING: the last two arrival diagnostics that shipped with
                    # thresholds both fired on every stream of the first real night. See
                    # ALLAN-DEVIATION-2026-08-12-BRIEF.
                    "stability": stab,
                    # IS A SINGLE tau0 EVEN A FAIR LABEL FOR THIS SERIES? `_tau0_of` hands `stability` the MEAN packet
                    # interval, and every estimator in `allan.py` then treats the samples as evenly spaced by it. On the
                    # BLE arrival axis they are not: measured over 120 sidecars, mean/median runs 0.87-1.16 on Verity
                    # ppg (79 series) against <=0.7% on the device-counter axis the JS lane uses — same estimator, same
                    # vocabulary, opposite answer. A UNIFORM rescale of tau is a horizontal shift in log-log, so
                    # `classify`'s noise type is IMMUNE; what moves is where a sigma is READ — `optimal_tau`, and
                    # `_TDEV_TAU_S` comparisons. That last one is the cost: a FIXED tau exists so nights are comparable,
                    # and two streams quoted 'at 100 s' are not at the same 100 s when one tau0 is inflated 16% by gaps.
                    # Reported beside the curve, never applied to it — the unbiased unequal-spacing estimator (Sesia &
                    # Tavella 2008, 10.1088/0026-1394/45/6/S19) is the principled fix and should FOLLOW this measurement.
                    "tau0_uniformity": allan.tau0_uniformity([p[0] for p in pairs]),
                    # Filled below where this device has a second stream to compare against; None means
                    # "no sibling stream", never "nothing shared".
                    "transport": None,
                    "floor_spread_ms": None if spread is None else round(spread, 1),
                    # The verdict a reader should branch on. None where it cannot be judged — an unknown is
                    # not a pass, and the earlier attempt's whole failure was reporting a number that had
                    # not earned one.
                    "floor_ok": None if spread is None else bool(spread < 5.0),
                }
            )
            if _zone_refused:
                # NO NUMBER OFF AN UNDECIDABLE HOST AXIS (§∅). Every field named here reads
                # `arrival - device`, and an unresolved fall-back seam is a one-hour STEP inside that
                # series, so it reaches each one. The nulling runs over the record just appended
                # rather than a second literal, because a parallel shape drifts from this one.
                out[-1].update(dict.fromkeys(_ZONE_REFUSED_HOST_FIELDS))
                out[-1]["offset"] = {"ok": False, "reason": f"night-{_zone_why}", "n": len(diffs)}
        # SECOND PASS, per device: how much of each stream's ADEV is its own packet-arrival noise.
        # Needs two streams of one device, so it cannot be computed inside the per-stream loop above.
        # `_DURATION_S` is excluded because the ring's axis is 1 s quantised — pairing against it would
        # measure the quantum rather than the link.
        # A REFUSED ZONE SKIPS THIS PASS ENTIRELY, because `transport` sits in the nulled set above and
        # this loop would write a number back over the null.
        by_device: dict[str, list[tuple[str, list]]] = {}
        for (device, meas), pairs in ({} if _zone_refused else per).items():
            if not meas.endswith("_DURATION_S"):
                by_device.setdefault(device, []).append((meas, pairs))
        for device, streams in by_device.items():
            if len(streams) < 2:
                continue
            # The two densest streams: the pair with the most bins in common, without searching.
            streams.sort(key=lambda s: (-len(s[1]), s[0]))
            (first, pairs_a), (second, pairs_b) = streams[0], streams[1]
            share = transport_share(pairs_a, pairs_b)
            if share is None:
                continue
            for rec in out:
                if rec["file"] == name and rec["device"] == device and rec["meas"] in (first, second):
                    mine = "adev_a" if rec["meas"] == first else "adev_b"
                    rec["transport"] = {
                        "tau": share["tau"],
                        "n": share["n"],
                        "n_eff": share["n_eff"],
                        "gcov": share["gcov"],
                        "partner": second if rec["meas"] == first else first,
                        "adev": share[mine],  # THIS stream's own, for scale
                        # SYMMETRIC by construction: the correlation describes the PAIR, so both records
                        # carry the same value. Only `adev` differs between them.
                        "corr": share["corr"],
                        "ci": share["ci"],
                    }
    return out


# ── RING CONTACT FROM THE RAW 0x05 STREAM (PPG2W) ──────────────────────────────────────────────────
# The O2Ring's `cmd 0x05` two-channel stream (identity still open — O2RING-RAW-DUAL-WAVELENGTH) turns
# out to carry one unambiguous fact whichever hypothesis wins: TISSUE IN THE PATH locks the two
# channels to a ~1:1 ratio, and off-finger they diverge by FOUR ORDERS OF MAGNITUDE (ch0 rails toward
# its ceiling while ch1 collapses to ~10^2 counts). That gives the ring an independent hardware-side
# coupling vote where today the SpO2 CSV judges itself and the motion column is per-source-faulty.
#
# MEASURED vs CHOSEN — every constant is labelled, because a fitted number that later reads as a
# discovered one is this repo's recurring failure:
#   PPG2W_CH1_FLOOR = 15388     MEASURED: the geometric midpoint of the doffed-tail ch1 p99 maximum
#                               (355 counts, n = 3 doffings) and the worn ch1 p1 minimum (667,065,
#                               15 sessions). ~43x margin each side — 3.3 orders of TOTAL separation,
#                               1.64 orders per side (the first version said "3 orders each side",
#                               which contradicted the ~40x bar below by ~23x; a reader sizing a
#                               firmware change against it would break the detector an order early).
#                               It becomes WRONG if a firmware/scale change moves either population
#                               by >~40x.
#   PPG2W_RATIO_LO/HI = 0.5/3   CHOSEN: a ~2x margin around the MEASURED worn band (ratio
#                               0.955-1.444 across the 15 derivation sessions). The margin earned its
#                               keep out-of-sample: one held-out 7-min adjustment session reached
#                               1.929 and stayed correctly inside.
#
# VALIDATION, with the denominators beside the rates (the in-sample caveat is structural):
#   derivation (2026-08-05..09, 15 sessions): separates the 3 mid-stream doffings from the 12 other
#     session tails — but the thresholds were DERIVED on these sessions, so that 3/3 + 0/12 is
#     optimistic by construction.
#   HELD-OUT (2026-08-11..16, 14 sessions, 161,811 one-second epochs, thresholds frozen first): the
#     worn band held on every session; 0.49 % of epochs off-finger, concentrated in 0-1 sustained
#     run per session; 6 session tails flagged = the doffing endings, found out-of-sample.
#   POSITIVE EVENTS TOTAL: n = 3 derivation + 6 held-out tails. Small; the 10^4 separation is what
#     carries the claim, not the event count.
#
# Reported, gated by NOTHING (the arrival-diagnostics precedent): a contact verdict folded into `ok`
# would make a night the wearer ended early read as a capture failure.
PPG2W_CH1_FLOOR = 15388
PPG2W_RATIO_LO = 0.5
PPG2W_RATIO_HI = 3.0
# ⚠️ AN EPOCH IS ONE SECOND OF WALL CLOCK, read from each row's phone stamp — NOT a fixed row count. It was
# `_PPG2W_ROWS_PER_EPOCH = 100` ("a 10 ms grid"), and the stream is not 100 rows/s: measured per file on the box
# (Wren, 2026-09-24) it ran ~101.6 rows/s through 2026-08-21 and ~199 rows/s from 2026-08-23. So every "second"
# was 0.98 s and then 0.5 s, `doff_at = first + (epochs - trailing)` drifted 1.6 % of the file's length in the
# derivation regime (up to ~9 min) and ~2x after it — HOURS late (2026-09-22: 09:59:38 for a finger out at
# 04:22:34), and the 60-epoch minimum and the 10-epoch run were halved in real seconds. The PER-ROW predicate
# and its constants above are rate-independent and unchanged; only time is now read from the clock.
# VALIDATED against an EXTERNAL label on every night (the SpO2 file's last row: the ring stops SpO2 when the
# finger leaves), clock-aligned `doff_at` minus that row, over the 50 sustained off-tails 2026-08-06 → 09-23:
# +5 to +7 s on every tail at ~101.6 rows/s, 0 to +4 s on every tail at ~199 rows/s; two land EARLY — 2026-09-07
# 08:01:28 (-80 s) and 2026-09-11 20:15:24 (-202 s) — where the two-channel signal left the finger before the
# ring stopped writing SpO2. Reported as observed.
_PPG2W_MIN_EPOCHS = 60  # under a minute cannot establish a worn band -> refuse, never report
_PPG2W_RUN_EPOCHS = 10  # a sustained off-run, vs single-epoch flicker; also the bar for
# "ended off-finger" — a tail is a doffing when the trailing off-run
# is itself sustained, not when some window's majority tips (a
# majority-of-last-minute definition sat exactly on a tie in the first
# planted test, which is what a window boundary does)


def ppg2w_contact(ch0, ch1, secs):
    """Worn/off-finger summary from the 0x05 channel pair. PURE — the file walk is in the caller.

    worn(row) := ch1 > PPG2W_CH1_FLOOR and PPG2W_RATIO_LO <= ch0/ch1 <= PPG2W_RATIO_HI.
    An epoch is ONE SECOND of wall clock — every row whose `secs[i]` (its phone stamp to the second) is that
    second, wherever it falls in the file — and is OFF when the MAJORITY of its rows fail that predicate: a single glitch row
    must not flip a second. `tail_start` is the label of the trailing off-run's first second (None when the
    tail is worn): the doff time, read off the clock rather than computed from a count.

    Returns None when fewer than _PPG2W_MIN_EPOCHS epochs exist: a block that cannot be computed is
    ABSENT, never `off_epochs_pct: 0` — zero is the healthy end of that scale, and missing data
    reading as healthy is the exact failure class this file already documents for actigraphy.
    """
    # Rows are BACK-TIMED per frame, so their stamps are not monotonic across a second boundary: grouping
    # CONSECUTIVE equal labels split one second into ~3 epochs (60 478 "epochs" in a 20 859 s file). Group by
    # the label's VALUE and order the seconds by label (an ISO stamp to the second sorts chronologically).
    per: dict = {}
    worn_ratios = []
    for i in range(min(len(ch0), len(ch1), len(secs))):
        cell = per.setdefault(secs[i], [0, 0])
        cell[1] += 1
        c1 = ch1[i]
        if c1 > PPG2W_CH1_FLOOR and PPG2W_RATIO_LO * c1 <= ch0[i] <= PPG2W_RATIO_HI * c1:
            worn_ratios.append(ch0[i] / c1)
        else:
            cell[0] += 1
    labels = sorted(per)
    n_ep = len(labels)
    if n_ep < _PPG2W_MIN_EPOCHS:
        return None
    ep_off = [per[k][0] * 2 > per[k][1] for k in labels]
    runs, cur = [], 0
    for off in ep_off:
        if off:
            cur += 1
        else:
            if cur:
                runs.append(cur)
            cur = 0
    if cur:
        runs.append(cur)
    # trailing off-run, in epochs from the end — the caller turns it into a wall-clock doff time
    trail = 0
    for off in reversed(ep_off):
        if not off:
            break
        trail += 1
    tail_off = trail >= _PPG2W_RUN_EPOCHS
    worn_ratios.sort()
    m = len(worn_ratios)
    out = {
        "epochs": n_ep,
        "off_epochs_pct": round(100.0 * sum(ep_off) / n_ep, 2),
        "off_runs_sustained": sum(1 for r in runs if r >= _PPG2W_RUN_EPOCHS),
        "tail_off": tail_off,
        "trailing_off_epochs": trail,
        "tail_start": labels[n_ep - trail] if tail_off else None,
        # The worn band is reported so drift OUT of it is visible before it becomes misses: these two
        # numbers are the detector auditing itself night by night.
        "worn_ratio_median": round(worn_ratios[m // 2], 3) if m else None,
        "worn_ratio_iqr": round(worn_ratios[(3 * m) // 4] - worn_ratios[m // 4], 3) if m >= 4 else None,
    }
    return out


def ppg2w_contact_quality(night_dir: str, *, only: frozenset[str] | None = None) -> list:
    """One `ppg2w_contact` block per `*_PPG2W.txt` in the night. Empty list when the stream was not
    captured — nothing to report is not the same as everything healthy, and the key stays honest by
    holding sessions, not a verdict.

    `only`, when given, names the files to read and skips every other one. A caller that reads a folder
    for a few sessions (the next day's folder, for a ring that reconnected after midnight) must not pay
    for that whole day's PPG2W rows.

    Rows that do not parse as numbers are SKIPPED, not fatal: a mid-file repeated header is a real
    rotation artifact (seen 20260815100132) and one bad row must not erase a session's verdict.
    """
    out = []
    for name in sorted(os.listdir(night_dir) if os.path.isdir(night_dir) else []):
        if not name.endswith("_PPG2W.txt") or (only is not None and name not in only):
            continue
        # Memory, because this runs inside the daemon over ~4 M rows a night: the channels are machine ints, and
        # every row of one second shares ONE label object (consecutive rows repeat it), so `secs` is pointers
        # into ~20 k strings rather than 4 M of them.
        ch0, ch1, secs = _array("q"), _array("q"), []
        prev = ""
        try:
            with open(os.path.join(night_dir, name), "r", encoding="utf-8", errors="replace") as fh:
                for line in fh:
                    parts = line.rstrip("\n").split(";")
                    if len(parts) < 5:
                        continue
                    try:
                        a, b = int(parts[2]), int(parts[3])
                    except ValueError:
                        continue  # a torn row is expected at a live file's tail; the epoch count
                        # is computed from the rows that parsed, and `_PPG2W_MIN_EPOCHS`
                        # refuses a block built from too few
                    label = parts[0][:19]
                    if label != prev:
                        prev = label
                    secs.append(prev)
                    ch0.append(a)
                    ch1.append(b)
        except OSError:
            log.warning(
                "night-QC: %s is unreadable, so its contact quality is ABSENT rather than "
                "poor — the two must not read alike",
                name,
                exc_info=True,
            )
            continue
        block = ppg2w_contact(ch0, ch1, secs)
        if block is None:
            out.append({"file": name, "usable": False, "reason": f"under {_PPG2W_MIN_EPOCHS} s of rows"})
            continue
        block["file"] = name
        block["usable"] = True
        # Doff wall-clock: the trailing off-run's FIRST SECOND, read off the rows' own stamps — never computed
        # from an epoch count (see the constants). A label that is not a time is not a doff time.
        tail = block.pop("tail_start")
        try:
            block["doff_at"] = datetime.fromisoformat(tail).isoformat(timespec="seconds") if tail else None
        except ValueError:
            block["doff_at"] = None
        out.append(block)
    return out


_CLIP_MIN_RUN = 5  # the shortest plateau REPORTED. It is a sensitivity knob only, and
# measurably not a specificity one: the clean-stream control yields 0
# regions at min_run 5, 6 and 8 alike, because `rail_value` rejects an
# unqualified rail before this is ever consulted. So raising it buys
# nothing and costs real events.
# ⚠️ IT COSTS DAMAGE, and the curve is why it is 5 and not 8. Magpie
# measured the excursion a pin puts into the bandpassed signal against
# the clean signal's own sd (2026-09-06):
#     len  1 →  5.7x     20 → 40.2x (peak)
#     len  5 → 25.4x     40 → 33.1x
#     len 10 → 38.6x     94 → 22.1x
# A 5-sample pin is a 25x-sd excursion — comparable to a 94-sample one
# at 22x — so a "tidy" raise to 8 silently drops 9 spans on 045318 that
# do real damage. Do not raise this without re-measuring that curve.
_PLATEAU_LSB = 1  # a rail plateau flickers by one quantisation step, so the region is
# NEAR-constant, not constant. Measured 2026-09-06 on the ring: exact
# equality split one ceiling population into 118 regions at 200 and 81
# at 199 and would have reported one plateau as two findings.
_RAMP_SAMPLES = 6  # samples either side used to read the approach. One ring beat's rising
# edge at 125 Hz — enough to see monotonicity, short enough not to
# reach the neighbouring beat.
_HELD_NEAR_DELTA = 0.90  # >= this share of runs on two ADJACENT lengths => a zero-order HOLD,
# not a defect. Measured on the ring's `_ACCRAW.txt` (2026-09-06, three
# sessions / two nights): 99.8 % of runs are 6 or 7, ratio 6.387-6.396,
# because a 1.5625 Hz update is emitted into a 10 Hz record stream.


def constant_runs(values, *, min_run: int):
    """Maximal runs of ONE repeated value that reach `min_run`, as `(first_index, n, value)`.

    Keyed on length and never on value membership. A `!= 0` test — or any list of known-bad constants
    — convicts every stream where the constant is real: ECG microvolts cross zero on every beat and an
    ACC axis rests at 0 mG. This function has no opinion about the value; callers decide.
    """
    out = []
    if min_run < 2:
        raise ValueError("min_run must be at least 2 — a single sample is not a run")
    # A `for … in enumerate(…)` scan, never a hand-advanced index: under the diff-scoped mutation
    # gate a mutant on a self-advanced `while` index does not terminate, so mutmut reports UNDECIDED
    # and the gate REFUSES rather than failing (CLAUDE.md §🧪). The loop variable drives the walk and
    # `start` only ever moves to a position the walk already reached.
    start = 0
    for i, value in enumerate(values):
        if value == values[start]:
            continue
        if i - start >= min_run:
            out.append((start, i - start, values[start]))
        start = i
    if len(values) - start >= min_run:
        out.append((start, len(values) - start, values[start]))
    return out


def _count_singletons(values) -> int:
    """Values differing from BOTH neighbours — the runs `constant_runs` cannot return.

    The held test reasons over the whole transition population; dropping singletons would let a stream
    with one long hold and thousands of single samples read as a near-delta.
    """
    n = len(values)
    if n <= 1:
        return n
    c = 0
    for i in range(n):
        prev_same = i > 0 and values[i - 1] == values[i]
        next_same = i + 1 < n and values[i + 1] == values[i]
        if not prev_same and not next_same:
            c += 1
    return c


def held_stream(values, *, near_delta: float = _HELD_NEAR_DELTA):
    """Is this stream a ZERO-ORDER HOLD of a slower measurement, rather than a damaged one?

    A held stream repeats every value by construction, so a run-length rule would flag essentially the
    whole file — 99.8 % of runs on the ring's ACC — and report working behaviour as corruption. The
    discriminator is the SHAPE of the run-length distribution: a hold produces a near-delta at the two
    integers bracketing a fixed ratio (6 and 7 for 6.4), because an integer number of records cannot
    realise a non-integer ratio any other way. Damage is ragged and its short runs do not vanish.

    Computed rather than configured ON PURPOSE. An exclusion list naming `acc` would keep protecting a
    stream that stopped being held and would miss the next held stream nobody added to it.

    FEED IT A RECORD, NOT A COLUMN, for a multi-column stream. Two axes change on the same tick, but
    either alone also repeats across a change by coincidence, splicing neighbouring runs together.
    Measured on the ring's ACC: the triplet gives ratio 6.387 / share 0.998 — reproducing an
    independently measured 6.387 exactly — while X, Y and Z alone read 6.579, 6.613 and 6.603.

    `None` when not held. Otherwise the ratio, which is the number a consumer needs: the record rate
    OVERSTATES the measurement rate by exactly this factor.
    """
    return _held_shape(
        [n for _i, n, _v in constant_runs(values, min_run=2)], _count_singletons(values), near_delta=near_delta
    )


def held_columns(columns, *, near_delta: float = _HELD_NEAR_DELTA):
    """`held_stream` over PER-CHANNEL columns instead of materialised records — the same rule, read
    the other way round.

    A record repeats iff EVERY channel repeats on that tick, which is a property this can test
    column by column without ever building the tuple. That matters because building it is what the
    back-check's memory was: a night's 5.26 M two-channel rows cost 755 MB as tuples of ints and
    84 MB as two `array('q')` (measured on vigil, the 2026-09-21 night).

    ⚠️ THE RULE IS NOT DUPLICATED HERE, deliberately — both paths end in `_held_shape`, and
    `test_held_columns_matches_held_stream_exactly` asserts the two agree on the same data. A second
    copy of the shape logic is how the two would drift into answering differently about one night."""
    n = len(columns[0]) if columns else 0
    if n <= 1:
        return _held_shape([], n, near_delta=near_delta)
    # One pass building the record-level change mask: same[i] is True when record i repeats i-1.
    same = bytearray(n)
    for col in columns:
        if len(col) != n:
            raise ValueError("columns must be the same length — they are one stream's channels")
    for i in range(1, n):
        same[i] = 1 if all(col[i] == col[i - 1] for col in columns) else 0
    runs = []
    singles = 0
    i = 1
    run = 1
    while i <= n:
        if i < n and same[i]:
            run += 1
        else:
            if run >= 2:
                runs.append(run)
            else:
                singles += 1  # `run` starts at 1 and resets to 1, so the only other case IS 1 —
            run = 1  # an `elif run == 1` here reads as a guard and is an unreachable branch
        i += 1
    return _held_shape(runs, singles, near_delta=near_delta)


def _held_shape(runs, singles, *, near_delta: float = _HELD_NEAR_DELTA):
    """THE hold rule, in one place: is the run-length distribution a near-delta at two adjacent
    integers? Called with run lengths and a singleton count, however they were counted."""
    total = len(runs) + singles
    if total < 20:
        return None  # too few transitions to have a shape at all
    best = None
    for a in sorted({n for n in runs}):
        share = (sum(1 for n in runs if n in (a, a + 1)) + (singles if a == 1 else 0)) / total
        if best is None or share > best[1]:
            best = ((a, a + 1), share)
    if best is None or best[1] < near_delta:
        return None
    return {"held": True, "ratio": (sum(runs) + singles) / total, "lengths": best[0], "share": best[1]}


_ANNOTATION_GAP_MAX = 8  # the longest run of consecutive annotation rows a plateau may be
# merged ACROSS. Measured on 20260905045318, consecutive-`156` run
# lengths are 1:5383 · 2:11 · 3:3 · 4:2 · 5:3 · 6:3 — 99.6 % singletons,
# max 6, 5455 marker rows in 5405 runs. Eight clears that max without
# room to spare being the point: unbounded stepping is safe on THIS
# corpus and would silently merge two plateaus across any future
# marker burst, reporting a span that is mostly annotation.


def _ramp(values, first, n, *, toward_high, ramp=_RAMP_SAMPLES, annotations):
    """Approach/departure shape around a plateau: `(monotone_in, monotone_out, projects_beyond)`.

    `projects_beyond` continues the approach slope across the plateau and asks whether it would have
    left the observed range — the question a rail answers YES to and a flat stretch of signal answers
    NO to, with no threshold on the value.

    ⚠️ The projection is LINEAR over a plateau that may be long, so it indicates DIRECTION, not depth.
    Never quote its magnitude as the excursion the device would have recorded.
    """
    skip = frozenset(annotations)
    a, b = [], []
    k = first - 1
    while k >= 0 and len(a) < ramp:
        if values[k] not in skip:
            a.append(values[k])
        k -= 1
    a.reverse()
    k = first + n
    while k < len(values) and len(b) < ramp:
        if values[k] not in skip:
            b.append(values[k])
        k += 1
    mono_in = mono_out = False
    beyond = None
    if len(a) == ramp:
        mono_in = (
            all(a[t + 1] >= a[t] for t in range(ramp - 1))
            if toward_high
            else all(a[t + 1] <= a[t] for t in range(ramp - 1))
        )
        slope = (a[-1] - a[0]) / float(ramp - 1)
        proj = a[-1] + slope * n
        beyond = proj > values[first] if toward_high else proj < values[first]
    if len(b) == ramp:
        mono_out = (
            all(b[t + 1] <= b[t] for t in range(ramp - 1))
            if toward_high
            else all(b[t + 1] >= b[t] for t in range(ramp - 1))
        )
    return mono_in, mono_out, beyond


_RAIL_SCAN_VALUES = 8  # how many OCCUPIED values inward from an edge are considered when
# locating the rail.
_RAIL_GAP_MAX = 4  # a wider gap than this between occupied values means the edge value
# stands alone, so it IS the rail and no spike search is run.
_RAIL_SPIKE_MIN = 5  # a rail must OUT-COUNT its nearest occupied neighbour by this factor.
# Measured 2026-09-06 over eight files: real rails run 9.0-43.0x (ring
# floor 34.3-43.0, ring ceiling 16.4-38.4, Verity ceiling 41.0 and 9.0),
# a clean quantised sine reaches only 2.3-2.4x because a smooth signal
# genuinely lingers at its own turning point, and the Verity's lone
# minimum sample scores 1.0x. Five clears clean signal by ~2x and sits
# ~1.8x under the weakest real rail.


def rail_value(
    values, *, toward_high, scan=_RAIL_SCAN_VALUES, gap_max=_RAIL_GAP_MAX, spike_min: float = _RAIL_SPIKE_MIN
):
    """The rail is the HISTOGRAM SPIKE NEAREST THE EDGE, not the edge.

    🔴 The observed extreme is not the rail, and using it silently drops a whole class. Measured on
    20260905045318, the top of the range is 195:34 · 196:39 · 197:41 · 198:75 · **199:2596** · 200:304 —
    the rail is 199 and the maximum is a rare overshoot one quantum above it. A rule keyed on `max`
    hunts for the ceiling at 200, weighs 304 samples against a 2,596-sample neighbour, and concludes
    the ceiling is not pinned. The failure presents as "the ceiling behaves differently from the floor",
    which is exactly the asymmetry the marker exclusion already had to dissolve once. (Found by Magpie
    building the JS port against real files, 2026-09-06; this implementation had the same bug in a
    milder form — a one-quantum tolerance caught the 199 class by accident while LABELLING it 200.)

    The gap clause keeps this general: if the stream jumps away from the extreme, a spike search across
    that gap would walk into the bulk of the distribution and return a value that is not a rail at all.
    The Verity's 2 096 921 sits alone that way; the ring's 199 does not.
    """
    counts: dict[int, int] = {}
    for v in values:
        counts[v] = counts.get(v, 0) + 1
    if not counts:
        return None
    occupied = sorted(counts, reverse=toward_high)
    if len(occupied) < 2:
        return None
    edge = occupied[0]
    window = [edge]
    for v in occupied[1:scan]:
        if abs(v - window[-1]) > gap_max:
            break
        window.append(v)
    rail = max(window, key=lambda v: counts[v])
    # `occupied` is sorted outward-edge first, so the first survivor is the NEAREST neighbour inward.
    inward = [v for v in occupied if v < rail] if toward_high else [v for v in occupied if v > rail]
    if not inward:
        return None  # the spike sits at the far end of a stream with only a
        # couple of distinct values, so there is nothing inward of it
        # to be a spike ABOVE. That is a flat/binary stream, not a rail.
    neighbour = inward[0]
    if counts[rail] < spike_min * counts[neighbour]:
        return None  # not a spike: a smooth signal lingering at its own turning
        # point, or a lone outlier. This stream has no rail on this
        # side, so it has no clip regions on this side either.
    return rail


def _at_rail(v, rail, toward_high, max_spread):
    """At-or-BEYOND the pin, never short of it.

    The tolerance exists for the OVERSHOOT: the ring's ceiling rail is 199 and it flickers up
    to 200, and admitting that flicker is what merges one plateau reported as 118 + 81 regions
    into one. It was never for the approach. A sample one LSB SHORT of the pin — a 198 under a
    199 ceiling, a 1 above a 0 floor — is a value the encoding could represent and the device
    did report, so a span covering it claims territory where the signal was still measuring.
    Making the tolerance symmetric (an earlier draft here) extended every span by a sample at
    each end and started ceiling spans during the ramp.
    """
    if toward_high:
        return rail <= v <= rail + max_spread
    return rail - max_spread <= v <= rail


def _rail_runs(values, rail, *, toward_high, max_spread, min_run, annotations, annotation_gap_max):
    """Runs of samples AT THE RAIL, grouped from the rail outward — not filtered out of generic
    near-constant regions.

    🔴 THE GENERIC SCAN GETS THE BOUNDARY WRONG, and this function exists because of it. A greedy
    maximal near-constant scan is non-overlapping, so a sample that IS at the rail can be absorbed
    into a shorter preceding region and lost from the plateau. Measured on 20260905045318 at 9294:
    `190, 193, 196, 198, 199, 200, 199, 199 …` — the greedy scan emits `[9297, 9298] = (198, 199)`,
    two samples, dropped by `min_run`, and the real plateau then opens at 9299 on the 200. The span
    start therefore depended on WHAT PRECEDED the plateau rather than on the rail, which is
    indefensible under any tolerance rule. (Found by Magpie diffing span lists, 2026-09-06.)

    Grouping outward from the rail makes the boundary a property of the rail alone. Annotations stay
    transparent up to `annotation_gap_max`, as everywhere else.
    """
    skip = frozenset(annotations)
    n = len(values)
    out = []
    i = 0
    while i < n:
        if values[i] in skip or not _at_rail(values[i], rail, toward_high, max_spread):
            i += 1
            continue
        first = last = i
        j = i + 1
        gap = 0
        while j < n:
            if values[j] in skip:
                gap += 1
                if gap > annotation_gap_max:
                    break
                j += 1
                continue
            if not _at_rail(values[j], rail, toward_high, max_spread):
                break
            gap = 0
            last = j
            j += 1
        if last - first + 1 >= min_run:
            out.append((first, last - first + 1))
        i = max(j, first + 1)
    return out


_NO_SAMPLE = object()  # "the filtered column is empty" — distinct from every value a column can hold


def clip_regions(
    values, *, min_run: int = _CLIP_MIN_RUN, max_spread: int = _PLATEAU_LSB, ramp: int = _RAMP_SAMPLES, annotations=()
):
    """Plateaus PINNED AT AN OBSERVED EXTREME, at BOTH rails, with their approach shape measured.

    Both extremes are read from the data and tested identically, which is what makes the ring's 0 and
    the Verity's 2 096 921 the same rule rather than two entries on a list. There is no declared bound
    to test against — the ring's 200 is not an encoding extreme — so the observed range is the only
    honest reference, and that is why this is a whole-night back-check and not live-computable.

    THE CEILING IS THE POSITIVE CONTROL. On 20260905045318 the ceiling scores 115/118 monotone-in and
    113/118 monotone-out, so the shape test is known to fire on a rail this stream really does hit; the
    floor's numbers are then a measurement against a working instrument rather than a hopeful
    threshold. A rule with no positive control cannot tell "clean" from "blind".

    ⚠️ THE GEOMETRY IS EVIDENCE, NOT THE DISCRIMINATOR. It rides with each region and it does not
    decide which regions are emitted — the pin does. A slow turning point is approached monotonically
    AND projects beyond its own extreme (the approach slope is non-zero), so both flags fire on clean
    signal too; on the real corpus the ceiling projects beyond in only 54-62 % of regions while reading
    94-97 % monotone. Anyone tempted to filter on these flags should read
    `test_clip_clean_night_reports_the_signals_own_turning_points` first — an earlier draft of this
    docstring claimed the separation and the test falsified it.
    """
    if len(values) == 0:
        return []
    skip = frozenset(annotations)

    # A GENERATOR, NOT A COPY. `rail_value` only iterates, and this list was a second full copy of the
    # column — 5.26 M samples of it on the real 2026-09-21 ring file. Rebuilt per rail because an
    # exhausted iterator would silently hand the second call an empty distribution, which reads as
    # "no rail on this side" — a clean verdict from an examination that never happened (§4b).
    def _real():
        return (v for v in values if v not in skip)

    if next(_real(), _NO_SAMPLE) is _NO_SAMPLE:
        return []
    out = []
    for toward_high in (False, True):
        rail = rail_value(_real(), toward_high=toward_high)
        if rail is None:
            continue  # no rail on this side — a clean stream has none on either
        for first, n in _rail_runs(
            values,
            rail,
            toward_high=toward_high,
            max_spread=max_spread,
            min_run=min_run,
            annotations=skip,
            annotation_gap_max=_ANNOTATION_GAP_MAX,
        ):
            mono_in, mono_out, beyond = _ramp(values, first, n, toward_high=toward_high, ramp=ramp, annotations=skip)
            out.append(
                {
                    "first_index": first,
                    "n_samples": n,
                    "rail": rail,
                    "toward_high": toward_high,
                    "monotone_in": mono_in,
                    "monotone_out": mono_out,
                    "projects_beyond": beyond,
                }
            )
    out.sort(key=lambda r: r["first_index"])
    return out


def constant_value(values, *, min_run: int = _CLIP_MIN_RUN, annotations=()):
    """The ONE value that every real sample of a channel holds, or None when the channel is not constant.

    A constant channel is not a rail: a rail needs a distribution that it is the end of, and one value has
    none. `held` cannot name it either, because a held stream repeats a CHANGING record. Before this mark a
    dead input passed the back-check with zero regions.

    `annotations` are not samples, so a marker between the samples does not make a channel live. Fewer than
    `min_run` real samples judge nothing.

    NO COLUMN IS EXEMPT. The Verity `ambient` column is the candidate, and its own noise moves it: a spread of
    34.66 to 35.16 counts inside one minute (`briefs/PPGDEX-ALGORITHM-DEEP-DIVE-2026-07-21-BRIEF.md`).
    The columns that can rest at one value are no waveforms, and `_NON_WAVEFORM_COLUMNS` holds them."""
    skip = frozenset(annotations)
    first = None
    n = 0
    for v in values:
        if v in skip:
            continue
        if first is None:
            first = v
        elif v != first:
            return None
        n += 1
    return first if n >= min_run else None


def class_b_runs(
    records=None,
    *,
    columns=None,
    stream: str,
    min_run: int = _CLIP_MIN_RUN,
    tick_ms: float | None = None,
    annotations=(),
    emit=None,
) -> dict:
    """Class-B (QUALITY) signatures for one stream: `clip` regions, or a `held` mark, never both.
    A channel that holds one value from end to end gets the mark `constant` and no `clip` region.

    Class A is ABSENCE — a value that was not measured, which must reach a consumer as null. Class B is
    a value that WAS measured and is untrustworthy: an input pinned at a rail carries no information
    while looking exactly like data. The rule name is what lets a consumer tell them apart, which is
    why it travels in the row rather than being inferred from the stream's name.

    `records` is one entry per ROW — a tuple for a multi-channel stream, a scalar for one channel. A
    HOLD is a property of the record (every channel freezes on the same tick); a RAIL is a property of
    one channel (an ADC saturates by itself). Measuring either at the other's level is quietly wrong.

    There is deliberately NO `collapse` rule. It was specified, built and then measured away: after
    excluding the beat marker, the population of deviating near-constant regions that are not at a rail
    is 3-17 regions in 843,032 samples (0.006-0.020 %) at any defensible minimum, and the survivors sit
    a few LSB short of the ceiling — the same mechanism not quite reaching the rail, not a second one.
    A detector with no population is a parameter with no evidence.

    `emit` is the seam the sidecar writer fills — `emit(stream, value, first_index, n, dur_ms, closed,
    rule)`. It defaults to collecting the rows, so a test sees the real rows rather than a no-op that
    would pass while writing nothing.

    ⚠️ `columns=` IS THE SAME INPUT READ THE OTHER WAY ROUND — one sequence per channel instead of one
    record per row — and it exists for memory, not for expressiveness. The caller that reads a night
    off disk (`class_b_quality`) fills `array('q')` columns, which cost 8 bytes a sample against the
    ~143 the equivalent tuple-of-ints record cost: measured on vigil's 2026-09-21 night, the ring's
    5.26 M-row two-channel file alone took **755 MB** as records, inside the daemon that holds every
    BLE link. Run against each other on that night the two readers peak at **1116 MB and 245 MB** and
    produce byte-identical blocks. Records stay the documented input and every existing caller works;
    `test_class_b_runs_columns_equals_records` pins that the two produce the identical dict, so the
    cheap path can never quietly become a different rule.
    """
    if (records is None) == (columns is None):
        raise TypeError("class_b_runs takes exactly one of records= or columns=")
    if columns is not None:
        columns = list(columns)
        if not columns:
            raise ValueError("columns= must name at least one channel")
    rows = []
    if emit is None:

        def emit(stream, value, first_index, n, dur_ms, closed, rule):
            rows.append(
                {
                    "stream": stream,
                    "value": value,
                    "first_index": first_index,
                    "n_samples": n,
                    "dur_ms": dur_ms,
                    "closed": closed,
                    "rule": rule,
                }
            )

    n_records = len(columns[0]) if columns is not None else len(records)
    held = held_columns(columns) if columns is not None else held_stream(records)
    if held is not None:
        # Reported ONCE, as what it is. Emitting its runs would bury a real finding under thousands of
        # rows describing the device working as designed.
        emit(stream, None, 0, n_records, None, True, "held ratio=%.2f" % held["ratio"])
        return {"stream": stream, "held": held, "rows": rows, "clips": {}, "constant": {}, "n_records": n_records}
    if columns is not None:
        wide = len(columns) > 1
        channels = columns
    else:
        wide = bool(records) and isinstance(records[0], tuple)
        channels = list(zip(*records)) if wide else [records]
    last = n_records - 1
    clips = {}
    constant = {}
    for c, col in enumerate(channels):
        name = "%s:ch%d" % (stream, c) if wide else stream
        one = constant_value(col, min_run=min_run, annotations=annotations)
        if one is not None:
            clips[name] = 0
            constant[name] = one
            emit(name, one, 0, n_records, None if tick_ms is None else n_records * tick_ms, False, "constant")
            continue
        found = clip_regions(col, min_run=min_run, annotations=annotations)
        clips[name] = len(found)
        for r in found:
            dur_ms = None if tick_ms is None else r["n_samples"] * tick_ms
            closed = (r["first_index"] + r["n_samples"] - 1) != last
            emit(name, r["rail"], r["first_index"], r["n_samples"], dur_ms, closed, "clip")
    return {
        "stream": stream,
        "held": None,
        "rows": rows,
        "clips": clips,
        "constant": constant,
        "n_records": n_records,
    }


# The largest share of one channel that may sit at a rail before a file FAILS the back-check. It is the
# completeness limit of SOLID-NIGHT §3.4 (99 %, stated 2026-09-23), read the other way round, and it was NOT
# derived from clip counts. The limit before it was zero clipped regions, and it failed 103 of 103 nights
# of the archive on 2026-12-22, where the most-clipped file held 107 s of rail. A verdict with one possible
# answer says nothing, so a short clip is now an annotation in `result` and a long one is still a FAIL.
CLIPPED_SHARE_MAX = 0.01


def clip_count(block: dict) -> int:
    """The clipped regions of one class-B block, over its channels. A count that is no whole positive
    number adds nothing."""
    raw = block.get("clips")
    got: dict = raw if isinstance(raw, dict) else {}
    return sum(max(v, 0) for v in got.values() if type(v) is int)  # a bool is an int to isinstance


def constant_channels(block: dict) -> list[str]:
    """The channels of one class-B block that hold one value from end to end, each by its column name.

    `chN` indexes `columns`. A block with no readable `columns` keeps the channel name. A block written
    before the mark existed has no `constant` key and names nothing."""
    raw = block.get("constant")
    marks: dict = raw if isinstance(raw, dict) else {}
    cols = block.get("columns")
    names = cols if isinstance(cols, list) else []
    out = []
    for channel in marks:
        _, _, at = str(channel).rpartition(":ch")
        i = int(at) if at.isdecimal() else 0
        out.append(str(names[i]) if i < len(names) else str(channel))
    return out


def clipped_share(block: dict) -> float | None:
    """The share of the records at a rail, for the channel of one class-B block that has the most.

    A HELD stream is 1.0: no record of it is a measurement. A block with no clipped region is 0.0. A block
    that counts regions and cannot size them is None, never 0.0: a summary written before `n_records`
    has no denominator, and `rows` that disagree with the count are not the rows of that count.
    """
    if block.get("held") is not None:
        return 1.0
    regions = clip_count(block)
    if not regions:
        return 0.0
    total, rows = block.get("n_records"), block.get("rows")
    if type(total) is not int or total < 1 or not isinstance(rows, list):
        return None
    clipped = [r for r in rows if isinstance(r, dict) and r.get("rule") == "clip" and type(r.get("n_samples")) is int]
    if len(clipped) != regions:
        return None
    channels = {r.get("stream") for r in clipped}
    return max(sum(r["n_samples"] for r in clipped if r.get("stream") == ch) for ch in channels) / total


def rtc_drift_summary(path: str | Sequence[str]) -> dict | None:
    """Roll a night's `_RTCLOG.csv` sidecars (RingClockLogWriter) into one ring-clock verdict, or None
    when there is no readback to summarise. The daemon watches the O2Ring's RTC against the host every
    ~10 min and logs each event; STATUS keeps only the latest, so WITHOUT this the night's drift and any
    battery-reset live only in a CSV nobody opens. Fields: `reads` (periodic readbacks), `drift_s`
    (last − first offset — the free-run the 0xC0 push corrects; `None` with `drift_s_reason` when one
    readback leaves the change unmeasured), `span_h`
    (first→last read, `None` with `span_h_reason` when one readback gives it no second endpoint, no
    fold could be decided, or a stamp would not parse), `resets`
    (offset jumped past threshold = a battery event that silently ruins the stored .dat's timebase),
    `pushes` (0xC0 sent), `files` (sidecars pooled). Rows are `Phone timestamp;event;rtc_offset_s;…`;
    PURE-ish (reads paths).

    ⚠️ ONE SIDECAR PER CONNECT SESSION, NOT PER NIGHT — so this takes every sidecar the ring wrote and
    pools their rows in filename order (the capture stamp, chronological). The first real night this
    reached (vigil 2026-09-05, the first after the case fix) had 29 sidecars: the ring reconnected 29
    times, and the caller handed over the FIRST file only. The verdict read `reads 1 · pushes 11 ·
    resets 0 · span_h 0.0` while the 29 files held 15 reads, 63 pushes and TWO reset-suspect events —
    the one finding this field exists to surface, invisible because the night was summarised from its
    first few minutes. A path that cannot be read is skipped, not fatal: on a 29-file night one torn
    sidecar must not null the other 28."""
    paths = [path] if isinstance(path, str) else list(path)
    lines: list[str] = []
    files = 0
    for p_ in paths:
        try:
            body = open(p_, encoding="utf-8", errors="replace").read().splitlines()
        except OSError:  # one torn sidecar of 29 must not null the night — and it is not hidden:
            continue  # `files` counts only what was read, so 28-of-29 lands in the record
        files += 1
        lines.extend(body[1:])  # each file carries its own header row
    if not files:
        return None
    offsets: list[float] = []
    times: list[str] = []
    resets = pushes = 0
    for ln in lines:
        p = ln.split(";")
        if len(p) < 3:
            continue
        event = p[1]
        if event == "push":
            pushes += 1
        elif event == writers.RTC_RESET_EVENT:
            resets += 1
        if event in ("read", writers.RTC_RESET_EVENT):
            try:
                offsets.append(float(p[2]))
                times.append(p[0])
            except ValueError:
                continue  # the returned `reads` IS len(offsets), so a dropped row shows
                # up as a smaller read count rather than as a silently
                # narrower drift estimate
    if not offsets:
        return None
    drift_s = span_h = None
    drift_s_reason = span_h_reason = None
    if len(offsets) < 2:
        # ONE READBACK MEASURES THE OFFSET, NEVER ITS CHANGE. `offsets[-1] - offsets[0]` subtracts one
        # element from itself and reads 0.0 — the same value two agreeing reads give. So the digest
        # printed `RTC +0s` for a night that never measured the free run at all, and a clean ring and
        # an unwatched one read alike. A span needs two endpoints for the same reason. Both refuse and
        # name the cause. `first_offset_s`, `last_offset_s`, `resets` and `pushes` stay: one read
        # measures each of those four.
        drift_s_reason = span_h_reason = "single-read"
    else:
        drift_s = round(offsets[-1] - offsets[0], 1)
        # The sidecars sit IN the night directory, so the writer's recorded offset is reachable
        # from the first path. `paths` is non-empty here: `files` counted a readable one.
        _rtc_dir = os.path.dirname(paths[0])
        _rtc_rec = recorded_writer_offset(_rtc_dir)
        # The night states the zone its stamps were written in, and this reader takes it (brief
        # VIGIL-ZONE-TRAVELS). One read for the series, beside the one that reads the offset.
        _rtc_zone, _rtc_zone_reason = night_zone(_rtc_dir)
        span_h, span_h_reason = _rtc_span_h(
            times,
            offset_sec=None if _rtc_rec is None else _rtc_rec["offset_sec"],
            zone=_rtc_zone,
            zone_reason=_rtc_zone_reason,
        )
    return {
        "reads": len(offsets),
        "first_offset_s": offsets[0],
        "last_offset_s": offsets[-1],
        "drift_s": drift_s,
        # WHY the free run is absent, never a borrowed reason and never an in-range stand-in. `None`
        # here means `drift_s` answered.
        "drift_s_reason": drift_s_reason,
        "span_h": span_h,
        # WHY the span is absent, never a borrowed reason and never an in-range stand-in. `None` here
        # means the span answered.
        "span_h_reason": span_h_reason,
        "resets": resets,
        "pushes": pushes,
        "files": files,
    }


def _rtc_span_h(
    times: Sequence[str],
    *,
    offset_sec: float | None = None,
    zone: ZoneInfo | None = None,
    zone_reason: str | None = None,
) -> tuple[float | None, str | None]:
    """The first→last hours of a readback series, or `(None, reason)` naming what refused it. Split out
    of `rtc_drift_summary` so the single-read guard reads as one branch; PURE.

    `zone` is the zone that WROTE the stamps, and `rtc_drift_summary` reads it from the night the
    sidecars sit in. A zone the night refuses leaves the fall-back hour undecidable, so the span
    refuses under the night's own reason rather than walking the series in the READER's zone."""
    if zone_reason in ZONE_REFUSALS:
        # NAMED FOR WHOSE ZONE REFUSED, never the borrowed `zone-changed` (§∅). The walk below would
        # otherwise read the fold in the reader's process zone, so the same night answered differently
        # on the box and on a rig. `reads`, the offsets and `drift_s` are untouched: they need no fold.
        return None, f"night-{zone_reason}"
    try:
        # The endpoints alone cannot resolve a fall-back seam; walking the series with the
        # monotonicity rule can, so the span is the last resolved stamp minus the first.
        r = LocalStampResolver(zone, offset_sec=offset_sec)
        walked = [r.resolve_ms(datetime.fromisoformat(t)) for t in times]
        t0, t1 = walked[0] / 1000.0, walked[-1] / 1000.0
        span_h = round((t1 - t0) / 3600, 1)
        if r.ambiguous_unresolved:
            # THE WALK GUESSED A FOLD, so this is a DIFFERENCE carrying an hour nobody measured — over
            # 12 % of a night. These reads carry no device stamp, and a gap longer than the repeated
            # hour leaves monotonicity nothing to decide with. A shortened span reads as a gap that
            # never happened, so the span refuses and says why, as `file_host_span_sec` does over the
            # same hour. `reads`, the offsets and `drift_s` are untouched: they need no fold.
            return None, "unresolved-fold"
    except ValueError:
        return None, "unparsable-stamp"
    return span_h, None


# The pairing of a stored `.dat` with a live file (Tern #23997). The name stamp comes from the RING's
# clock, which a battery event resets by any amount, so 12 h makes the short list: the same slop as
# `DAT_STAMP_SLOP_MS` in `trio-batch.mjs`. Four fits bound the cost of one poll.
_DAT_STAMP_SLOP_S = 12 * 3600
_DAT_MAX_FITS = 4
# The tool's own default is 600 s. A ring that goes on 11 min before the host connects then gets no fit.
_DAT_MAXLAG_S = 1800
# The two columns of one true pair differ by up to this much (`AGREE_TOL_S` in the tool), so a smaller
# distance from the readback is inside the error of the fit itself.
_DAT_GAP_WARN_S = 8


def dat_timefit_summary(
    dat_path: str, spo2_path: str, *, node_bin: str = "node", tool_path: str | None = None, timeout_s: float = 30.0
) -> dict | None:
    """Fit the O2Ring's onboard `.dat` against a same-night live `_SPO2.csv` and return the verdict, or
    None when the tool cannot be run.

    FINISHED-WORK-IMPROVEMENTS §B4. `tools/o2ring-dat-timefit.mjs` cross-correlates the two 1 Hz series
    (both record the SAME session — one stored on the ring, one delivered live and host-stamped).

    ⚠️ `lag_s` IS NOT A CLOCK ERROR. It is how many samples the `.dat` started before the live file, and
    the tool never reads the name stamp. The clock error of the ring is `offset_s`: the instant its RTC
    wrote into the name, minus the host instant the fit puts sample 0 at. Positive means the ring runs
    ahead, the sign of the readback in `_RTCLOG.csv`. A name with no whole stamp gives no offset.

    Returns the tool's own `--json` shape, trimmed, or None when Node or the tool is unavailable, runs
    past `timeout_s`, or prints no verdict."""
    if not (dat_path and spo2_path and os.path.exists(dat_path) and os.path.exists(spo2_path)):
        return None
    if tool_path is None:
        # nightqc.py lives at capture-host/nightqc.py; the tool sits at ../tools/o2ring-dat-timefit.mjs
        here = os.path.dirname(os.path.abspath(__file__))
        tool_path = os.path.normpath(os.path.join(here, "..", "tools", "o2ring-dat-timefit.mjs"))
    if not os.path.exists(tool_path):
        return None
    try:
        proc = subprocess.run(
            [node_bin, tool_path, "--dat", dat_path, "--spo2", spo2_path, "--maxlag", str(_DAT_MAXLAG_S), "--json"],
            capture_output=True,
            text=True,
            timeout=timeout_s,
            check=False,
        )
    except (FileNotFoundError, OSError, subprocess.TimeoutExpired):
        return None
    # exit code 0 = fit ok, 1 = tool refused with `ok:false` and a reason on stdout; anything else is a
    # SHAPE failure (tool crashed, Node missing runtime dep). Trust stdout only when it parses.
    if proc.returncode not in (0, 1):
        return None
    try:
        raw = json.loads(proc.stdout or "{}")
    except (ValueError, TypeError):
        return None
    start_ms = raw.get("datStartHostMs")
    ring_s = floating_stamp_s(writers.file_start_stamp(os.path.basename(dat_path)) or "")
    return {
        "ok": bool(raw.get("ok")),
        # `converged` (tool #1657/#1658): ok means A lag was chosen; converged means the two columns
        # CONFIRM each other within the measured 8 s tolerance. An ok-but-unconverged fit is a
        # single-legged estimate — carried through so the digest can refuse to print it as a
        # measurement, which is the tool's own rule applied one level up. None on an older tool.
        "converged": raw.get("converged"),
        "reason": raw.get("reason"),
        "lag_s": raw.get("chosenLagS"),
        "offset_s": None if start_ms is None or ring_s is None else round(ring_s - start_ms / 1000),
        "pulse_err": (raw.get("pulse") or {}).get("meanAbsErr"),
        "agree": raw.get("agree"),
        "dat_sec": raw.get("datSec"),
        "csv_sec": raw.get("csvSec"),
    }


def _dat_live_file(live: Sequence[dict]) -> tuple[str, float] | None:
    """`(path, start)` of the live `_SPO2.csv` to fit, out of the night's judged ones, or None.

    The ring opens one live file for each connect, and the first one of a night can hold a few seconds.
    The `.dat` starts when the ring goes on, so a late file sits outside the lag search. This takes the
    file with the most rows among those that start within that search of the first one. PURE."""
    known = [(t, f) for f in live if (t := floating_stamp_s(writers.file_start_stamp(f["file"]) or "")) is not None]
    if not known:
        return None
    first = min(t for t, _ in known)
    t, f = max((k for k in known if k[0] - first <= _DAT_MAXLAG_S), key=lambda k: (k[1]["rows"], -k[0]))
    return os.path.join(f["dir"], f["file"]), t


def _dat_candidates(stored_dir: str, live_s: float) -> list[str]:
    """The `_STORED.dat` files worth a fit against a live file that starts at `live_s`, nearest first.

    `pull_session.pull_once` writes them all into `stored/` beside the night folders, and the name holds
    the ring's own session stamp and NO device id. That stamp comes from the clock under measurement, so
    it makes the short list and never the choice."""
    try:
        names = os.listdir(stored_dir)
    except OSError:
        return []
    near = []
    for n in names:
        t = floating_stamp_s(writers.file_start_stamp(n) or "") if n.endswith("_STORED.dat") else None
        if t is not None and abs(t - live_s) <= _DAT_STAMP_SLOP_S:
            near.append((abs(t - live_s), n))
    return [os.path.join(stored_dir, n) for _, n in sorted(near)[:_DAT_MAX_FITS]]


def ring_dat_fit(stored_dir: str, live: Sequence[dict]) -> dict:
    """The one `.dat` that the night's live ring file confirms, as `dat_timefit_summary` states it, or
    `{"ok": False, "reason": …}` naming what refused the pair.

    THE FIT SELECTS. Only `converged: true` counts, and the lowest pulse error wins: SpO₂ barely moves
    overnight, so its error does not tell one session from another (`trio-batch.mjs`, the same rule over
    the same files). Two files that fit equally well give no pair."""
    pick = _dat_live_file(live)
    if pick is None:
        return {"ok": False, "reason": "no-live-file"}
    path, live_s = pick
    candidates = _dat_candidates(stored_dir, live_s)
    if not candidates:
        return {"ok": False, "reason": "no-stored-dat-near"}
    fits = [(p, fit) for p in candidates if (fit := dat_timefit_summary(p, path)) is not None]
    if not fits:
        return {"ok": False, "reason": "fit-tool-gave-no-answer"}
    good = [(p, f) for p, f in fits if f["converged"] is True and f["pulse_err"] is not None]
    if not good:
        return {"ok": False, "reason": "no-converged-fit"}
    best = min(f["pulse_err"] for _, f in good)
    won = [(p, f) for p, f in good if f["pulse_err"] == best]
    if len(won) > 1:
        return {"ok": False, "reason": "two-dats-fit-equally"}
    return dict(won[0][1], dat=os.path.basename(won[0][0]), spo2=os.path.basename(path))


def dat_rtc_gap(offset_s: float | None, rtc: dict | None) -> tuple[float | None, str | None]:
    """`(gap, None)`: how far the fitted clock error lies outside the errors the ring reported, 0 inside
    them, or `(None, reason)`.

    The fit states the error at the START of the `.dat` and the readbacks state it through the night, so
    the comparison is with the span from the first to the last one. A reset or a push inside that span
    moved the clock, and then no span joins the two. PURE."""
    if offset_s is None:
        return None, "no-offset"
    if not rtc:
        return None, "no-readback"
    if rtc["resets"] or rtc["pushes"]:
        return None, "clock-set-in-the-night"
    lo, hi = sorted((rtc["first_offset_s"], rtc["last_offset_s"]))
    return round(max(lo - offset_s, offset_s - hi, 0), 1), None


def summarize(night_dir: str, devices: list[dict], wear: dict | None = None, writer_offset: dict | None = None) -> dict:
    """Roll the CURRENT capture session up against the configured devices. The session is scoped by
    file-activity (see _SESSION_GAP_SEC) and unified across midnight (see below), NOT the whole date
    folder — so a box that also ran earlier the same day, or an overnight that crossed midnight, is judged
    on the actual session, not a 19 h folder span. For each device × declared stream, sum the session's
    rows; a stream with zero rows THIS session is `missing`. Each stream's COVERAGE is its delivered rows
    vs the rows its (configured or nominal) rate would produce over the session's span, so a stream that
    merely TRICKLES (the Verity IMU at ~40% of nominal, a stream that died at hour one) shows up `degraded`
    instead of hiding behind a green `ok`. Coverage is an estimate, unknown until _MIN_SPAN_SEC has
    elapsed. `files`/`total_*` describe the night FOLDER on disk.

    THE SESSION SCOPING IS REPORTED, NOT ASSUMED (§A2). `span_sec`, `coverage`, `missing` and
    `silent_sec` describe the CURRENT session only. Any earlier session on this night is listed in
    `sessions` with the hole between them in `prior_gap_sec` and a human-readable line in `gaps`.
    `ok` is true only when every declared stream produced data, none is degraded, AND no session was
    excluded — because `ok` is a claim about the night, and it cannot be made about a night half of
    which was left out of the judgement.

    `writer_offset` is OPTIONAL and is the night's writer UTC offset when the CALLER knows it — a
    `declared_offset(...)` or a previous `recover_writer_offset(...)` result. Omitted, it is recovered from
    the files.

    ⚠️ THIS SEAM IS NOT A TEST HOOK, and reading it as one would get the design backwards. Recovering the
    offset from `mtime` versus a last row is an INFERENCE that exists only because the box records no zone
    anywhere (`writers._phone_ts` is documented "local civil time, zone-free"). The durable fix is for the
    writer to RECORD its offset per session, and when it does, this parameter is where that recorded value
    enters: the recorded value becomes the preferred path and the inference becomes the fallback for nights
    captured before it existed. A caller that knows the frame should say so rather than make this module
    re-derive it — which is also why the fixtures that build stamps and mtimes in one frame declare it.

    `wear` is OPTIONAL and is `{device name: loss_audit.wear_ends(...) result}`. Supplied, it names WHY
    a device stopped early (`stopped_early_reason`) and where its worn interval ended (`worn_end_at`).
    Omitted — the default, and the case for every caller with no loss audit to hand — both read None,
    which means "not determined" and never "worn to the end". It is a parameter rather than a call into
    `loss_audit` because that module reads each wear stream end to end: measured 6.9 s on the 794 MB
    2026-09-23 night (H10 5.0 s, Verity 1.9 s), which is worth paying once beside the caller's own
    audit rather than every time anything summarizes a night."""
    scanned = scan_night(night_dir)
    data = [f for f in scanned if not is_sidecar(f["stream"])]
    # THE WRITER'S UTC OFFSET, recovered once and threaded into everything that turns a floating stamp
    # into an instant (`recover_writer_offset` holds the measurement, the floor and the refusal). Over
    # THIS folder's files only, deliberately: the offset is a property of the BOX, a pooled neighbour is
    # the adjacent calendar day of the same box, and the session being judged lives here — so this
    # folder is the right basis even on the one night a year DST steps between the two, where the
    # neighbour's files legitimately carry the other offset.
    # PRECEDENCE, and it is the point of the residue row this closes
    # (2026-09-28-writer-records-no-utc-offset): a caller that KNOWS the frame wins, then the offset the
    # WRITER RECORDED at session open, then — only for nights captured before the writer recorded it —
    # the mtime-vs-last-row vote. An explicit `is not None` rather than `or`, because a dict is the
    # success value here and a falsy-dict test would be a trap waiting for an empty one.
    _recorded = recorded_writer_offset(night_dir)
    _off = (
        writer_offset
        if writer_offset is not None
        else (_recorded if _recorded is not None else recover_writer_offset(night_dir, data))
    )
    # THE SESSION BOUNDARY EVIDENCE, read once and used twice: `merge_sessions` needs it to keep two
    # daemon runs apart, and the summary reports it below. ∅ `starts: None` is "the sidecar did not
    # say", never "it did not restart" — so `session_basis` distinguishes a night segmented on recorded
    # starts from one segmented on the gap threshold alone, which otherwise look identical.
    _daemon = daemon_starts(night_dir, scanned, offset_sec=_off["offset_sec"])
    _session_basis = "gap-only" if _daemon["starts"] is None else "daemon-starts"
    # CROSS-MIDNIGHT: an overnight begun before midnight is split into TWO date folders, because night_dir
    # rolls each connection into a folder by its START date. So the pre-midnight half of tonight's session
    # lives in yesterday's folder. If THIS folder's earliest session opened just after midnight, pool the
    # previous day's files so the session — and its coverage — is measured whole; without this, each folder
    # sees only its half and a device that streamed cleanly across midnight reads as badly degraded. Gated
    # on the near-midnight start so an ordinary mid-day session never pays to re-read a whole prior day.
    searched = [night_dir]
    prev_data = None
    if data:
        # None is skipped, not defaulted: `_session_of` returns it for a file whose name carries no
        # start stamp, and such a file has no floating start to be the earliest of.
        _stamped = [f["session"] for f in data if f["session"] is not None]
        earliest = min(_stamped) if _stamped else None
        midnight = _midnight_of(night_dir)
        _pool = midnight is not None and earliest is not None and 0 <= earliest - midnight < _SESSION_GAP_SEC
        # HOISTED ABOVE THE PROBE, because it is the SECOND REASON TO ASK and not only a clause inside the
        # answer. Row `2026-11-15-nightqc-prev-probe-window-reaches-noon-only`: with this read only after
        # the clock guard, an afternoon folder never reached the clause below. `_stamped` can be empty
        # here, and `not any(...)` over nothing is True — the gate still refuses on `earliest is None`.
        _no_night_here = not any(in_night_band(t) for t in _stamped)
        if not _pool and earliest is not None and prev_probe_window(earliest, midnight, no_night_here=_no_night_here):
            # THE NEAR-MIDNIGHT PROXY IS NOT THE QUESTION. "Did this folder open just after midnight"
            # only ever stood in for "does last night's session continue into this folder", and the two
            # part company the moment a device takes longer than the gap to reconnect. Real case,
            # 2026-07-28: the H10 dropped at 01:08:10 and came back at 01:08:59 — 4101 s past midnight,
            # 501 s over _SESSION_GAP_SEC — so its 107 MB 01:08→05:03 half landed in tomorrow's folder
            # with pooling switched off. The night was then judged TWICE and wrong both times: the
            # 07-28 folder saw ecg 0.53 with 3.4 h "silent" and ok=false, the 07-29 folder saw ecg 1.0
            # but no Verity or O2Ring at all (coverage {}). A complete 7.7 h tri-device night read as
            # two broken halves, and the alert fired on the half that looked worse.
            #
            # So ASK the neighbour instead of guessing from the clock: pool when its last write actually
            # runs into this folder's earliest session, within the same gap that defines a session
            # everywhere else in this file. Contiguity is the property the proxy was approximating, and
            # unlike the proxy it does not care how long the reconnect took.
            # _prev_day_dir cannot be None here: prev_probe_window already required a parseable
            # midnight, which is the same folder-name parse. No dead guard for an unreachable state.
            prev_data = [f for f in scan_night(_prev_day_dir(night_dir)) if not is_sidecar(f["stream"])]
            if prev_data:
                # No lower bound, deliberately: a NEGATIVE difference means the neighbour was still
                # writing when this folder's earliest session opened — devices overlapping across the
                # boundary, which is STRONGER contiguity evidence than a gap, not weaker. Multi-device
                # wake makes it the normal case (2026-09-01: the O2Ring's 04:20:53 morning fragment
                # opened while the Verity's night file was written until 04:24; a `0 <=` bound read
                # that −190 s as "not contiguous" and the whole 17-file night went unjudged). Third
                # failed assumption in this guard's family — the near-midnight proxy, the long
                # reconnect (2026-07-28), now the simultaneous wake — and the sentence above already
                # states the contract: "runs into" includes overlap.
                # ⚠️ ONE FRAME ON BOTH SIDES. `earliest` is a floating filename stamp and `mtime` is
                # an absolute instant, so this difference mixed frames and the POOLING DECISION moved
                # bodily with the reader's zone — the same night pooled in one zone and not another,
                # which is this unit's defect wearing a different hat. Raised by the recovered offset,
                # the comparison is about one timeline. Without a recovered offset there is no timeline
                # to compare on: the night's span is already UNKNOWN there, and pooling on a guessed
                # zone would extend that unknown across a second folder, so it does not pool and the
                # `writer_offset` block says why.
                # FOURTH FAILED ASSUMPTION IN THIS FAMILY, and the note above names the first three.
                # Contiguity with THIS folder's earliest session assumes that session is night signal, and
                # a daytime sitting is not. Measured 2026-11-15 (board #6552): the night ran 23:24 → 07:23
                # on three devices with 0 gaps, so every file of it is named into yesterday's folder, and
                # this folder's first capture opened at 11:34 — an unrelated daytime sitting. The test
                # below measures 11:34 − 07:23 = 4 h 11 m and refuses, and it is RIGHT that the two are not
                # one session. The night still crossed midnight into this date. QC judged 18:00 → 10:00
                # against a daytime file, found no row, and answered UNKNOWN over a flawless tri-device
                # night, while the neighbour's own LOSS and SOLID verdicts read PASS with 0 lost minutes.
                #
                # So pool the previous day as a FOLDER, which is what the clock test above already does
                # for an in-band start, and ask the crossing DIRECTLY: a neighbour write after this
                # folder's midnight is the evidence that part of the judged window lives next door, and
                # every session test here is only a proxy for it.
                #
                # ⚠️ BOTH HALVES ARE LOAD-BEARING. `in_night_band` is not decoration: pooling on the
                # crossing alone made `timeline.build` pool across a RECORDED DAEMON RESTART (measured
                # 2026-11-15 against its own `test_a_daemon_restart_...keeps_the_probe_from_pooling`),
                # because a folder whose session starts in the band has a session question to answer and
                # the seam-aware merge answers it. This clause is for the folder that holds NO night
                # signal at all, where no session test can say anything about the night.
                #
                # ⚠️ THE COST GUARD NO LONGER CLOSES AT NOON. `_no_night_here` is now also the reason the
                # probe runs at all, so an afternoon folder reaches this clause. That was row
                # `2026-11-15-nightqc-prev-probe-window-reaches-noon-only`, and `prev_probe_window` holds
                # the measurement.
                # ⚠️ A FOLDER TOO THIN TO STATE ITS OWN OFFSET BORROWS ITS NEIGHBOUR'S VOTERS. Measured
                # 2026-11-21 (board #7648): the Muse link dropped at 02:13 and its new file set opened at
                # 02:15 under the 11-21 date, while the ring, H10 and Sense kept writing into 11-20. QC
                # judged 11-21, where one file cast one vote under the floor of 2, so the offset refused
                # and this test could not run. Pooling refused with it, and QC reported 11 streams
                # missing while every one of them recorded next door. The offset is a property of the
                # BOX, so the neighbour's files are fair voters, and a DST night is the two-bucket case
                # the vote already settles by majority. The joint vote is ADOPTED only when it pools: a
                # folder judged alone keeps its own refusal, because the neighbour then says nothing
                # about the night judged here. A caller's offset and a recorded one still win: both carry
                # a number by construction, so only the vote's own refusal reaches this branch.
                _vote = _off
                if _off["offset_sec"] is None:
                    # `_prev_day_dir` strips a trailing slash itself, so the basename needs no strip here.
                    _prev_name = os.path.basename(_prev_day_dir(night_dir))
                    # `recover_writer_offset` opens each file under `night_dir`, so a neighbour file
                    # names its own folder relative to this one. The name also tells an outlier apart.
                    _vote = recover_writer_offset(
                        night_dir,
                        [dict(f, file=os.path.join(os.pardir, _prev_name, f["file"])) for f in prev_data] + data,
                    )
                _prev_last = max(f["mtime"] for f in prev_data)
                _pool = _vote["offset_sec"] is not None and (
                    (_no_night_here and _prev_last > midnight + _vote["offset_sec"])
                    or (earliest + _vote["offset_sec"]) - _prev_last < _SESSION_GAP_SEC
                )
                if _pool and _vote is not _off:
                    # `voted_with` names the folder whose files joined the vote, so a reader can audit it.
                    _off = dict(_vote, voted_with=_prev_name)
                    # The voted offset moves the start stamps onto the file timeline. `_session_basis`
                    # stays as it is, because the sidecar either exists or not, whatever the offset.
                    _daemon = daemon_starts(night_dir, scanned, offset_sec=_off["offset_sec"])
    else:
        # NO CAPTURE FILES HERE AT ALL. The old gate was `if data:`, so this branch could not run — and
        # it is precisely the 2026-07-28 shape: the midnight sidecar rollover creates tomorrow's folder,
        # QC is pointed at it, and the pooling built to measure a cross-midnight session whole is skipped
        # because the folder it was asked about is empty. An empty folder is the STRONGEST reason to look
        # next door, not a reason to stop. (capture._current_night now prefers the folder with the newest
        # DATA write, so QC should rarely land here — this is the second line of that defence, because a
        # single resolver getting it right is a hope and two independent ones agreeing is a property.)
        _pool = True
    if _pool:
        prev = _prev_day_dir(night_dir)
        if prev:
            searched.append(prev)
            if prev_data is None:
                prev_data = [f for f in scan_night(prev) if not is_sidecar(f["stream"])]
            data = prev_data + data
            # POOLED FILES BRING THEIR OWN SEAMS. The pre-midnight half's restarts are recorded in the
            # PREVIOUS folder's sidecar, so segmenting the pooled set on this folder's starts alone would
            # miss every seam before midnight — a silent reversion to gap-only for exactly the half that
            # was pooled in. Union, not replace, and `starts: None` there leaves the basis unchanged.
            _prev_daemon = daemon_starts(prev, prev_data, offset_sec=_off["offset_sec"])
            if _prev_daemon["starts"] is not None:
                # The BASIS follows the evidence, not the folder it came from: a night segmented on the
                # neighbour's recorded seams is segmented on daemon starts, and reporting `gap-only`
                # because THIS folder's sidecar was silent would describe the wrong discriminator.
                _session_basis = "daemon-starts"
            if _prev_daemon["stamps"]:
                _daemon = dict(_daemon, stamps=sorted(set(_daemon["stamps"]) | set(_prev_daemon["stamps"])))
    # Isolate the CURRENT capture session (merge_sessions holds the reasoning). The current session is
    # the merged interval reaching the newest write (~now); `span` is its elapsed time. None (coverage
    # unknown) until a judge-able span has accrued.
    current = data
    span = None
    # Overwritten whenever a session exists; it survives only for a night with NO data, which is the first
    # of the three cases `span_reason` exists to tell apart. It published None there, so an empty night
    # read span-null with no reason (#3266, mutant 130).
    _span_reason: str | None = "no capture data"
    sessions: list[list] = []
    cur = None
    # The judged session's END, captured where `cur` is known to exist so the per-device block below can
    # publish it without indexing a maybe-None. It stays None when nothing could be judged, and the
    # per-device guards test IT rather than `cur` — both arms are reachable, because the device loop runs
    # over the configured devices whether or not this night had a placeable session.
    _cur_end: float | None = None
    prior_gap = None
    # SESSIONS THIS SCOPING DISCARDS, AND THE HOLE THAT MADE THEM (CAPTURE-HOST-DEEP-AUDIT §A2).
    # The scoping is deliberate — it stops a daytime sitting diluting tonight's coverage — but the
    # file-activity signature of "an earlier unrelated session" and "this same night, interrupted for
    # more than _SESSION_GAP_SEC" is IDENTICAL, and nothing here can tell them apart. So a box-wide
    # outage longer than the gap threshold made `summarize` discard the whole pre-outage half of the
    # night and grade the remainder `coverage: 1.0, ok: true` — with no field saying a word about it.
    # (Measured: the 2026-07-24 03:33->04:32 box-wide silence ran 58.6 min, 85 s under the threshold.
    # This has already come within a minute and a half of firing on the real box.)
    #
    # Since the two cases cannot be distinguished BY FILE-ACTIVITY SIGNATURE, they are not guessed
    # between: everything is reported. A benign daytime sitting shows up in `gaps` as exactly what it
    # is. Silently keeping the green was the defect.
    #
    # ⚠️ THEY ARE, HOWEVER, DISTINGUISHABLE BY WALL-CLOCK PLACEMENT — and that is a different question
    # from the one the paragraph above answers. Nothing about WHEN a session sits helps decide whether
    # it is "this night, interrupted" or "an unrelated earlier run"; but it does decide whether the
    # excluded time is part of the night being judged at all. An excluded session that overlaps the
    # night band is a HOLE IN THIS NIGHT and must red. One lying wholly outside it is a daytime
    # sitting: real, reportable, and not a defect of the night.
    #
    # This is what made `ok` uninformative. Its own comment above records it false on 20 of the last
    # 20 nights; the session-judging fix removed the spurious `missing`, and this removes the other
    # half — every day carrying any daytime capture still produced a gap, so the alarm stayed on.
    #
    # FAILS CLOSED, deliberately: a session that STRADDLES the band edge counts as in-night, and a
    # night with no judgeable band keeps every gap. The rule may only ever turn a red into a labelled
    # green when it can positively show the excluded time was outside the night — never by absence.
    gaps: list[str] = []
    gaps_in_night: list[str] = []
    # THE HOLES INSIDE THE JUDGED NIGHT, which are a different thing from the exclusions beside it.
    # `gaps_in_night` says a session inside the night was LEFT OUT; these say it was taken IN and the
    # hole before it is published rather than charged to a device (owner ruling 2026-10-12).
    joined_gaps: list[str] = []
    # ...and these say a session was taken in and recorded NOTHING, so its own minutes are a hole in
    # the night rather than capture time. Kept apart from `joined_gaps` because the two are different
    # news: a hole between sessions is time nobody was recording in, an empty session is time somebody
    # WAS recording in and no row arrived.
    empty_joined: list[str] = []
    # ...and these say a session sat INSIDE the judged window and was not taken in at all. Only a
    # session of zero length can land there, so it is news of its own: the night read none of its rows
    # and charged none of its minutes, because it has none.
    excluded_inside: list[str] = []
    _join_gap_spans: list[tuple[float, float]] = []
    _joined_gap_sec = 0.0
    _sessions_judged = 0
    # ∅ A NIGHT CAN HOLD FILES AND STILL HAVE NO PLACEABLE SESSION, which is new and is why this gates
    # on `sessions` rather than on `data`. In the floating frame a file with no start stamp cannot be
    # placed at all (`file_interval` returns None for it), so a night of only stampless files yields rows
    # but no session — and `judged_session` then answers None, as its contract says it must. Reading
    # `cur[2]` off that was a crash, caught by the QC poller's own tests: `qc poll failed: TypeError`,
    # which is a night silently losing its whole summary rather than reporting what it could not judge.
    sessions = merge_sessions(data, starts=_daemon["stamps"], offset_sec=_off["offset_sec"]) if data else []
    if sessions:
        # ⚠️ JUDGE THE SUBSTANTIVE SESSION, NOT THE MOST RECENT ONE.
        #
        # This used to be `max(sessions, key=lambda s: s[1])` — the session reaching the latest write —
        # on the reasoning that QC runs in the morning, so the newest session IS the night. That was true
        # while the box recorded only at night. It stopped being true when it began recording
        # continuously, and nothing noticed because the failure is silent: a later DAYTIME session simply
        # becomes "current" and the whole night is reported as an excluded gap.
        #
        # Measured 2026-08-15 — the day a Verity sat streaming noise in its charger all morning:
        #     02:42->06:03   2 977 473 rows   <- the night
        #     10:01->12:12   1 716 348 rows   <- JUDGED, and it was the charger
        # H10 and O2Ring were absent from the morning session, so QC reported them `missing` and returned
        # ok=false. It judged the garbage and called the night a hole.
        #
        # That is why `ok` has been false on 20 of the last 20 nights: every day with any daytime capture
        # produces a spurious gap plus a spurious `missing`, and an alarm that is always on carries no
        # information — it could not have told you about the charger, because it says the same thing every
        # other night.
        #
        # ROWS, not duration: duration is inflated by a session that idles across a doffing gap, while
        # rows count what was actually captured. Ties break toward the later session, preserving the old
        # behaviour for the single-session days it was written for.
        cur = judged_session(sessions)
        # ⚠️ AN IN-NIGHT SESSION JOINS THE JUDGEMENT (owner ruling 2026-10-12).
        #
        # Judging ONE session and excluding every other made a split night a SHORTFALL: the headline
        # held, and the verdict said a session inside the night window was left out. Measured on the box
        # once the band rows landed: 10-10 takes in one session over a 73 min hole, 10-11 takes in two
        # over 117 min, and both nights were reported against their own capture. The owner ruled that
        # every such session joins the night's coverage and that the verdict carries the gap minutes
        # beside the number.
        #
        # 🔴 THE HOLE IS NOT CHARGED TO A DEVICE, and that is the whole of the care here. Residue
        # `2026-09-25-coverage-spans-two-capture-sessions` (fixed #3131) measured what a UNION span does:
        # nine streams that recorded perfectly through one session read 0.46-0.52 against the union and
        # the verdict read FAIL. So the judged window is the envelope MINUS the holes between the joined
        # sessions, each hole is published in `joined_gaps` and totalled in `night_gap_min`, and coverage
        # keeps answering the question it states — did we receive the packets the device was SENDING.
        #
        # JOINS ON POSITIVE EVIDENCE ONLY. `_gap_class` fails closed: a night with no usable band reads
        # in-night, which there means KEEP THE GAP, never grant a green. A join is the opposite power, so
        # it tests the band itself first, and an unusable band keeps the old exclusion and its SHORTFALL.
        b0, b1 = _band_in_frame((cur[0] + cur[1]) / 2.0, _off["offset_sec"])

        # Every gap line below names its minutes in the WRITER's civil time, the frame its stamps were
        # written in (§🔒 §5), never the reader's zone. The session frame comes down here, once.
        def _hm(t: float) -> str:
            return _hhmm_in_frame(t, _off["offset_sec"])

        others = [s for s in sessions if s is not cur]
        # ⚠️ `_overlaps_band`, NOT `_gap_class`: a join acts on measured overlap only. `_gap_class`
        # places a POINT session by containment, which is right for keeping a red and wrong for
        # absorbing a session and its hole into the night (residue
        # 2026-10-12-a-zero-length-session-inside-the-band-reads-outside-band).
        #
        # THE SEPARATE `b1 > b0` GUARD THAT USED TO STAND HERE IS NOW DEAD WEIGHT, and measured so.
        # It was load-bearing while the join asked `_gap_class`, which FAILS CLOSED and answers
        # `in-night` for an unusable band — so without the guard a zero-width band would have joined
        # every session. `_overlaps_band` reads `_overlap(...) > 0`, and `_overlap` of a band of zero
        # or negative width is 0.0 for every session, so the refusal now lives in the predicate the
        # join actually reads. Keeping both left a line no input could distinguish: a mutant
        # weakening it to `b1 >= b0` passed all 431 tests of this module's three suites
        # (nightqc.x_summarize__mutmut_173). `test_a_ZERO_WIDTH_BAND_JOINS_NOTHING_…` pins the
        # behaviour that makes one guard enough.
        _joined = [s for s in others if _overlaps_band(s[0], s[1], b0, b1)]
        _judged = sorted([cur, *_joined], key=lambda s: s[0])
        _sessions_judged = len(_judged)
        current = [f for s in _judged for f in s[2]]
        _cur_end = max(s[1] for s in _judged)
        _judged_start = _judged[0][0]
        # Merged sessions are disjoint and ordered, so each consecutive pair names one hole.
        #
        # 🔴 THE HOLE STARTS AT THE LAST WRITE, NOT AT THE RUN'S CLAMPED END. `merge_sessions` ends a run
        # at the daemon seam inside it, so a file still being written across that seam leaves its run
        # ending while the device kept recording. The stretch from the seam to the next run is then
        # charged as a hole over time the device demonstrably filled, and `_gap_sec_inside` subtracts it
        # from the very denominator those rows are counted against — so coverage rises ABOVE 1, which is
        # a received-over-expected ratio refuting itself on the surface it is read from (§∅, and the same
        # self-refutation the `ppi` 1.07 comment above records). MEASURED 2026-11-08 on a one-device
        # night: a 3600 s file opening 200 s before a seam, with a second run opening after it closed,
        # published `coverage 7.82` over `span_sec 499` for 3900 rows, a 58 min hole of which 1 min was
        # silent, and a night span of 500 s for a night holding 3900 s of rows. Residue
        # `2026-11-06-a-file-across-a-restart-seam-gives-coverage-above-one`, seen first on the box's
        # night of 2026-11-05 at 1.03 and 1.04.
        #
        # THE REMEDY CORRECTS THE DENOMINATOR AND KEEPS EVERY ROW. Dropping the post-seam rows is the
        # other direction and it is the wrong one: those rows WERE received, and `dev_span`'s own comment
        # records why a shortened span inflates coverage rather than reporting an absence. `timeline.build`
        # already took this shape for its window, where the same clamp made a 111 s file report a 40 s
        # night (`test_a_file_STILL_BEING_WRITTEN_at_a_daemon_restart_keeps_the_window_it_filled`).
        #
        # INERT WHERE NOTHING WAS CLAMPED: `merge_sessions` ends an unclamped run at `max(file end)`, so
        # `_a_end` equals `_a[1]` and every quantity here is the value it was. Only a clamped run moves.
        for _a, _b in zip(_judged, _judged[1:]):
            _a_ivs = [iv for iv in (file_interval(f, _off["offset_sec"]) for f in _a[2]) if iv is not None]
            _a_end = max([_a[1], *(iv[1] for iv in _a_ivs)])
            # A file that wrote PAST the next run's own start leaves no hole at all, so this floors at
            # zero: a negative width would read back as a negative `night_gap_min`, and the span itself
            # is built from the floored width rather than from `_b[0]` for the same reason.
            _hole = max(0.0, _b[0] - _a_end)
            _join_gap_spans.append((_a_end, _a_end + _hole))
            _joined_gap_sec += _hole
            _line = (
                f"{_hm(_a_end)}->{_hm(_b[0])} {round(_hole / 60)}min gap; "
                f"{known_rows(_b[2])} rows joined into the night's coverage [in-night joined]"
            )
            gaps.append(_line)
            joined_gaps.append(_line)
        # 🔴 A JOINED SESSION THAT RECORDED NOTHING IS A HOLE, NOT A SESSION.
        #
        # The comment above subtracts the holes BETWEEN joined sessions, which is what residue
        # `2026-09-25-coverage-spans-two-capture-sessions` (fixed #3131) measured: a union span read nine
        # clean streams at 0.46-0.52. An empty session is the same defect through the door that fix left
        # open. It is not a hole between two sessions, so nothing subtracted it, and its whole duration
        # stayed in the denominator while it contributed no rows to the numerator.
        #
        # MEASURED 2026-11-03, read-only, over the box's own 102 `QC-SUMMARY.json` files. 23 carry
        # `sessions_judged` and so can be replayed; of the 21 multi-session nights among them, 18 are
        # inflated. 2026-10-17 and 2026-10-18 published a span over TWICE the time their devices
        # recorded (48 314 s against 23 771 s, 48 667 s against 24 124 s), and the night of 2026-11-02
        # read 33 991 s against 23 597 s with every device at 65 to 74 % while each held about 97.5 % of
        # its own recording. An evening of daemon restarts before anyone puts a sensor on is the shape
        # that produces it.
        #
        # THE REMEDY IS A HOLE, NOT AN EXCLUSION, and the difference is load-bearing. The row proposed
        # that such a session not join at all — but `excluded` in-night writes `gaps_in_night`, and `ok`
        # reads that, so not joining would turn every restart-before-donning night red. Charging its
        # minutes to `_join_gap_spans` instead corrects the denominator while the session stays part of
        # the night, which also hands the per-device span and the stopped-early figure below the same
        # correction through the `_gap_sec_inside` they already read.
        _empty_joined = [s for s in _judged if recorded_nothing(s[2])]
        for _s in _empty_joined:
            _join_gap_spans.append((_s[0], _s[1]))
            _joined_gap_sec += _s[1] - _s[0]
            _line = (
                f"{_hm(_s[0])}->{_hm(_s[1])} {round((_s[1] - _s[0]) / 60)}min empty session; "
                f"{len(_s[2])} file(s), 0 rows, not charged to the night's coverage [in-night empty]"
            )
            gaps.append(_line)
            empty_joined.append(_line)
        # ⚠️ NO RECOVERED OFFSET, NO SPAN — and the refusal is the point of the floor, not a shortfall
        # of it. In the floating frame a session's end is its own last stamp plus its own recorded
        # duration, so `end − start` IS that duration: publishing it as the session's ELAPSED time would
        # make every coverage figure a ratio of a quantity to itself, tending to 1 by construction, and
        # the died-early alert would go quiet on exactly the nights least able to support a verdict. A
        # remedy that removes a check is worse than a number that moves. Owner ruling 2026-09-17: a
        # DISCONTINUITY refuses; reduced COVERAGE annotates — an unknown frame is the former.
        if _off["offset_sec"] is None:
            span = None
            _span_reason = _off["reason"]
        elif recorded_nothing(current):
            # ∅ AND A WINDOW THAT RECORDED NOTHING OWES ITS OWN REASON. The predicate is asked of
            # the judged window's own files rather than of a count of empty sessions: the two are the
            # same statement — a session with rows puts rows in `current`, an unreadable file makes it
            # refuse — and `len(_empty_joined) == _sessions_judged` carries an EQUIVALENT mutant
            # (`>=` can never differ, since the empty sessions are a subset of the judged ones) that no
            # input could kill. Every judged session is a hole here, so the arithmetic below lands on
            # exactly 0 and the floor would report it as
            # "under the minimum judgeable span" — a borrowed reason, and a wrong one: the window is
            # not short, it is empty. CLAUDE.md ∅ wants the named cause, so this branch states it
            # rather than letting a true statement about the floor stand in for the fact.
            span = None
            _span_reason = "no joined session recorded a readable row"
        else:
            span = (_cur_end - _judged_start) - _joined_gap_sec
            span = span if span >= _MIN_SPAN_SEC else None
            _span_reason = None if span else "under the minimum judgeable span"
        # ⚠️ EXCLUDED IS EXCLUDED, WHICHEVER SIDE IT SITS ON.
        #
        # This used to look only BEFORE the judged session (`s[1] <= cur[0]`), which was safe while the
        # judged session was always the newest — nothing could come after it. Judging by rows breaks that
        # invariant: a night split by a box-wide outage now judges the BIGGER half, and if that is the
        # earlier one the discarded half sits AFTER it and became invisible. The night would then grade
        # green having thrown away part of itself — exactly the §A2 regression, re-entered through a door
        # the one-sided test could not see. (Reachability is not hypothetical: the measured 2026-07-24
        # box-wide silence ran 58.6 min, 85 s under the split threshold.)
        _joined_ids = {id(s) for s in _joined}
        excluded = [s for s in others if id(s) not in _joined_ids]
        if excluded:
            before = [s for s in excluded if s[1] <= _judged_start]
            after = [s for s in excluded if s[0] >= _cur_end]
            # `prior_gap_sec` keeps naming the gap to the nearest EARLIER session, which is what its
            # consumers read; the nearest later one is reported in the message rather than renamed. It
            # names an EXCLUDED neighbour only — a joined session's hole is inside the judged window and
            # travels in `joined_gaps`, so the two never describe the same minutes.
            if before:
                prev = max(before, key=lambda s: s[1])
                prior_gap = _judged_start - prev[1]
                cls = _gap_class(before, b0, b1)
                line = (
                    f"{_hm(prev[1])}->{_hm(_judged_start)} {round(prior_gap / 60)}min gap; "
                    f"{len(before)} earlier session(s), "
                    f"{known_rows([f for s in before for f in s[2]])} rows, excluded from coverage"
                    f" [{cls}]"
                )
                gaps.append(line)
                if cls == "in-night":
                    gaps_in_night.append(line)
            if after:
                nxt = min(after, key=lambda s: s[0])
                cls = _gap_class(after, b0, b1)
                line = (
                    f"{_hm(_cur_end)}->{_hm(nxt[0])} {round((nxt[0] - _cur_end) / 60)}min gap; "
                    f"{len(after)} later session(s), "
                    f"{known_rows([f for s in after for f in s[2]])} rows, excluded from coverage"
                    f" [{cls}]"
                )
                gaps.append(line)
                if cls == "in-night":
                    gaps_in_night.append(line)
            # ⚠️ AND THE TWO TESTS ABOVE ARE A PAIR, NOT A PARTITION. `before` reads
            # `s[1] <= _judged_start` and `after` reads `s[0] >= _cur_end`, so an excluded session
            # strictly INSIDE the judged envelope satisfies neither. It used to be reported nowhere:
            # no line in `gaps`, no label, no bearing on `ok`.
            #
            # Only a session of ZERO LENGTH can sit there, and the geometry proves it. A join needs
            # positive overlap with the band, and an excluded session between two joined ones lies
            # between two sessions that each overlap the band — so it overlaps the band too, and it
            # would have joined. That is the same point session residue
            # `2026-10-12-a-zero-length-session-inside-the-band-reads-outside-band` fixed in
            # `_gap_class`, and the fix never reached a point INSIDE a judged window, because neither
            # list ever selected one to classify.
            #
            # MEASURED 2026-11-03, read-only, over the box's own 102 `QC-SUMMARY.json` files. Of the 20
            # replayable multi-session nights, 2026-11-01 holds two such points. One carries 39 353
            # rows, and that night published `ok: true` with `gaps_in_night: []`.
            #
            # The set is completed by DIFFERENCE over the two lists above, never by a third pair of
            # comparisons. So it cannot drift from them, and no boundary mutant hides in it.
            _placed = {id(s) for s in before} | {id(s) for s in after}
            for _s in (s for s in excluded if id(s) not in _placed):
                cls = _gap_class([_s], b0, b1)
                line = (
                    f"{_hm(_s[0])} point session inside the judged window; "
                    f"{len(_s[2])} file(s), {known_rows(_s[2])} rows, not read by the judgement"
                    f" [{cls}]"
                )
                gaps.append(line)
                excluded_inside.append(line)
                # ∅ ROWS ARE THE ONLY LOSS A POINT CAN CARRY, so rows are what reds the night here.
                # A `before` or `after` exclusion always takes real MINUTES out of the night, and that
                # is a loss whatever its row count, which is why those two branches red on the label
                # alone. A zero-length session takes no time at all. With every file readable and no
                # row in any of them, the judgement left nothing unread, and a red would rest on
                # nothing. `recorded_nothing` is not `known_rows(...) == 0`: an unreadable file leaves
                # the question open and reds, which is the direction this gate fails in.
                if not recorded_nothing(_s[2]):
                    gaps_in_night.append(line)
    per_device = []
    newest = max((f["mtime"] for f in current), default=None)
    missing: list[str] = []
    unreadable: list[str] = []
    degraded = []
    optional_absent: list[str] = []
    not_served: list[str] = []
    _sdk_devices = sdk_mode_witnessed(searched)
    # EVERY READER BELOW COVERS EVERY FOLDER THE JUDGED NIGHT SPANS. The streams pool the previous
    # folder, but the rates, the arrival floors and the ring contact came from `night_dir` alone. On a
    # night that began before midnight that is the folder with the morning's last files, or with none.
    # This folder gives each of its files (`only=None`, as before). A pooled neighbour gives only the
    # files that share a device and a start stamp with a judged file: its other files are another night's.
    _judged_keys = {(writers.file_device_id(f["file"]), writers.file_stamp(f["file"])) for f in current}
    _scopes: list[tuple[str, frozenset[str] | None]] = [(night_dir, None)]
    for _dir in searched[1:]:
        _names = os.listdir(_dir) if os.path.isdir(_dir) else []
        _judged_names = (n for n in _names if (writers.file_device_id(n), writers.file_stamp(n)) in _judged_keys)
        _scopes.append((_dir, frozenset(_judged_names)))
    # Read every stream's ACTUAL rate once, up front: the coverage loop below divides by it, and the
    # same rows are reported as `rates` so a mismatch against the config is visible on its own terms.
    # KEYED BY FOLDER TOO. A device can agree to one rate before midnight and another after it, and one
    # rate for the pair would divide half of the rows by a rate no sample of them was taken at.
    _rate_rows: list[dict] = []
    _measured_hz_of: dict[tuple[str, str, str], float] = {}
    for _dir, _only in _scopes:
        for _row in rate_reality(_dir, devices, only=_only):
            _rate_rows.append(_row)
            if _row["measured_hz"]:
                _measured_hz_of[(_dir, _row["device"], _row["stream"])] = _row["measured_hz"]
    _n_rings = sum(_recognised_model(d) == "O2Ring" for d in devices)
    for d in devices:
        did = d.get("device_id")
        # Every id this device's files may carry — the current one plus any corrected-away
        # predecessors. Matching on the current id ALONE is what reported the Verity at 0 %
        # on 2026-07-26 after its id was fixed at 06:51; see writers.device_ids.
        dids = writers.device_ids(d)
        name = d.get("name") or did
        opt = bool(d.get("optional"))  # a known-but-not-expected backup — its absence is not a fault
        # ── THE DENOMINATOR IS THIS DEVICE'S OWN SPAN, not the session's (2026-09-24) ──────────────
        # Coverage asks, in its own words below, "did we receive the packets the device was SENDING".
        # Dividing by the SESSION span — the union across devices — answers a different question: it
        # charges one device for the time another kept recording. Measured on 2026-09-23, one session
        # 23:13:18 → 04:49:58 (span 20,200 s), against each device's own extent:
        #
        #   H10 ecg     own 20,089 s   own/session = 0.9945   reported 0.99   stopped  1.9 min early
        #   Verity ppg  own 18,499 s   own/session = 0.9158   reported 0.92   stopped 28.4 min early
        #   Ring ppg    own 18,699 s   own/session = 0.9257   reported 0.92   stopped 25.0 min early
        #
        # Every published number is that ratio to 2 dp, and QC's own `gaps` was EMPTY for the night —
        # so the "missing 8 %" was two devices stopping half an hour before the third, not absence.
        #
        # 🔴 THE REASON IT MATTERED: against the session span, "stopped early" and "dropped packets
        # while recording" produce the SAME number, and they are opposite findings — one is correct
        # behaviour and one is the loss this metric exists to catch. The early stop is now its own
        # published quantity (`stopped_early_s`) and the denominator is the device's own span, so a
        # genuine in-recording loss is the only thing that can move coverage off 1.00.
        #
        # Per DEVICE and not per stream, deliberately: the streams of one device stop together when its
        # link drops, which is what 09-23 shows (Verity acc and ppg both 0.92). Per-stream is the finer
        # grain and the data is here if a stream is ever seen stopping alone.
        _dev_files = [f for f in current if writers.file_device_id(f["file"]) in dids]
        _dev_end = max((f["mtime"] for f in _dev_files), default=None)
        dev_span = None
        # EVERY file must carry its own span, or the START cannot be bounded. Dropping the ones that do
        # not would move the start LATER, shorten the span and INFLATE coverage — the wrong direction for
        # a missing measurement — so an incomplete set falls back to the session span and says so, the
        # same shape `coverage_basis` already uses for the rate (§∅: absence is not a smaller number).
        if _dev_files and all(f.get("span_sec") for f in _dev_files):
            _dev_start = min(f["mtime"] - f["span_sec"] for f in _dev_files)
            # The same last write as `_dev_end`, re-taken without the `default=None` the empty case needs:
            # inside this branch the set is non-empty, so there is a float here and the hole arithmetic
            # below says so rather than carrying an Optional it cannot reach.
            _dev_stop = max(f["mtime"] for f in _dev_files)
            # A joined night's envelope spans the hole between its sessions, and the device was not
            # recording across it. Charging that time here is the union-span defect of #3131, measured
            # at 0.46-0.52 on streams that lost nothing, so the hole comes off the denominator and is
            # published in `joined_gaps` instead.
            dev_span = (_dev_stop - _dev_start) - _gap_sec_inside(_dev_start, _dev_stop, _join_gap_spans)
            if dev_span < _MIN_SPAN_SEC:
                dev_span = None
        # Session end − this device's last write. Published so a reader sees 28.4 min on the Verity
        # rather than "8 % of nothing"; the session end it is measured against is named beside it.
        # The hole between joined sessions comes off this too: the question is how long the box kept
        # recording after this device stopped, and an unsubtracted hole answered it with the 5.2 h the
        # #3131 row measured on an H10 that had not stopped early at all.
        stopped_early_s = (
            round(_cur_end - _dev_end - _gap_sec_inside(_dev_end, _cur_end, _join_gap_spans))
            if (_cur_end is not None and _dev_end is not None and span is not None)
            else None
        )
        streams: dict[str, int | None] = {}
        coverage: dict[str, float] = {}
        #: Per stream: "device" when the denominator was this device's own recording extent, "session"
        #: when it fell back because some file carried no measurable span. The rate's provenance is in
        #: `coverage_basis`; this is the OTHER factor of the same denominator, and publishing only one
        #: of the two is how the number came to mean two things at once.
        span_basis: dict[str, str] = {}
        #: THE OLD NUMBER, KEPT AND NAMED. `coverage` now answers what its definition says — did we
        #: receive what this device sent — which means an early stop reads 1.00, and until something
        #: consumes `stopped_early_s` that would silently retire the alert a died-at-hour-one stream used
        #: to raise. So the session-span ratio stays, as its own field, and `degraded` keeps keying on it:
        #: nothing that was flagged before stops being flagged, and no threshold had to be invented to
        #: keep it. When the early stop has a REASON (`stopped_early_reason`), `degraded` moves to
        #: coverage plus an unexplained early stop, and this stays as the reader's cross-check.
        session_coverage: dict[str, float] = {}
        #: Per stream: why the session figure is refused (`_above_100`).
        session_coverage_absent: dict[str, str] = {}
        #: Per stream: "counter" when the packet counter of the device gave the expected packets
        #: (`packet_signal_s`), "measured" when its rate was observed off the file, "expected" when the
        #: configured rate was substituted because none could be measured. The coverage number is
        #: worth exactly what its rate is worth, and before this the two were indistinguishable.
        coverage_basis: dict[str, str] = {}
        #: Per stream: why this stream has NO coverage number, so an absent key never has to stand for
        #: "not reached" (§∅). Two arms land here: an EVENT stream (one row per event, so a row count is
        #: not a coverage) and a stream that produced ROWS with no rate to divide by — neither measured
        #: off the file nor a reference rate for this device. Every stream that produced rows and has a
        #: measurable span is therefore in exactly one of `coverage_basis` and this map.
        coverage_absent: dict[str, str] = {}
        for s in d.get("streams") or []:
            tags = stream_file_tags(s)
            # Everything is the CURRENT SESSION (the `current` set, unified across midnight) — so a stream
            # is `missing` only if it produced nothing THIS session, and its row count + coverage reflect
            # the session, never an earlier daytime or previous-night one.
            # `_mine` carries two shapes in this function — file rows above, mtimes below —
            # so it is annotated at the wide join, not inferred from the first assignment.
            _mine: list[Any] = [f for f in current if writers.file_device_id(f["file"]) in dids and f["stream"] in tags]
            # ∅ A STREAM WITH AN UNREADABLE FILE HAS NO ROW COUNT. It is neither `missing` (the device may
            # have delivered everything) nor covered (the rows cannot be counted), so it gets its own
            # list, `ok` is False, and no coverage is computed over a numerator nobody measured.
            _unread = sorted(f["file"] for f in _mine if f["rows"] is None)
            if _unread:
                streams[s] = None
                unreadable.append(f"{name}:{s} ({', '.join(_unread)})")
                continue
            rows = known_rows(_mine)
            streams[s] = rows
            if rows == 0 and s in _SDK_ONLY_ABSENT_STREAMS and name in _sdk_devices:
                # A stream the device does not serve in SDK mode is not a gap. It stays out of
                # `missing` and is surfaced in `not_served` with the witness that decided it.
                not_served.append(f"{name}:{s} (SDK mode: PPG started above {VERITY_NORMAL_PPG_MAX_HZ} Hz)")
                continue
            if rows == 0:
                # An OPTIONAL backup device that did not join is EXPECTED, not a gap — it stays out of
                # `missing` and does not make `ok` False (VIGIL: known-but-not-expected). Surfaced in
                # `optional_absent` so the box still records that it exists.
                (optional_absent if opt else missing).append(f"{name}:{s}")
                continue
            # 🔴 AN EVENT STREAM GETS NO COVERAGE, AND SAYS WHY. Before this, `ppi` carried a nominal
            # 1 Hz and published 1.07 — a received-over-expected ratio cannot exceed 1, so the number
            # refuted itself on the surface it was read from. The reason travels in `coverage_absent`
            # beside the map rather than as a missing key, because an absent key is indistinguishable
            # from a stream this reader never reached (∅).
            if s in _EVENT_STREAMS:
                coverage_absent[s] = _EVENT_STREAMS[s]
                continue
            # THE MEASURED RATE WINS. Coverage asks "did we receive the packets the device was
            # SENDING"; whether it was sending at the rate we asked is a different question, answered
            # separately by `rates` below. Dividing by a configured value conflates the two and names
            # the wrong fault: a Verity that recorded 55 Hz under a 176 Hz config delivers 31 % of the
            # configured expectation and reports `degraded`, which reads as dropped packets and sends
            # you after the radio. Against the rate it actually ran at, delivery is ~100 % and the
            # rate mismatch is reported as a rate mismatch.
            #
            # NOT tautological: `measured_hz` reads a contiguous head of the file (median inter-sample
            # delta over ~4000 rows), while coverage counts EVERY row against the whole session span —
            # so a stream that dies at hour one still reports low coverage at its own correct rate.
            # 🔴 THE BASIS IS PUBLISHED, BECAUSE THE NUMBER ALONE CANNOT BE TRUSTED OR DISCARDED.
            # This read `measured or expected`, so a stream whose rate was never measured borrowed the
            # EXPECTED one and its coverage was indistinguishable from one computed against an actual
            # observation — reaching `degraded`, the `ok` verdict and the alerts identically.
            #
            # ⚠️ DELETING THE FALLBACK IS THE OBVIOUS FIX AND IT IS THE WRONG ONE. Measured on the
            # 2026-09-12 night: of 9 rate rows, 4 carry a measured rate and 5 do not. Null-propagating
            # would therefore have deleted coverage for five of nine streams — and coverage is how a
            # stream that DIED becomes visible, so that trades a fabricated number for a blind spot.
            # §∅ requires that an unmeasured quantity not masquerade as a measured one, not that it be
            # thrown away. So the number stays and `coverage_basis` says where its rate came from.
            # `or` is still gone — it swallowed a genuine 0.0 — and `measured` wins whenever it exists.
            # EACH FILE'S ROWS AGAINST THE RATE OF ITS OWN FOLDER, summed as seconds of signal. The basis
            # is "measured" only when each folder that gave rows has a measured rate.
            basis = "measured"
            _signal_s: float | None = None
            _sum_s = 0.0
            for _f in (f for f in _mine if f["rows"]):
                _got_s = packet_signal_s(os.path.join(_f["dir"], _f["file"]))
                if _got_s is not None:
                    basis = "counter" if basis == "measured" else basis
                else:
                    hz = _measured_hz_of.get((_f["dir"], _rate_key(d), s))
                    if hz is None:
                        hz, basis = _expected_hz(d, s), "expected"
                    if hz is None:
                        break
                    _got_s = _f["rows"] / hz
                _sum_s += _got_s
            else:
                _signal_s = _sum_s
            # 🔴 ROWS AND NO RATE IS NOT A SILENT OMISSION. `_expected_hz` answers None for a stream
            # whose device configures no rate when `_recognised_model` finds no marker, so this arm
            # covers every UNRECOGNISED model and not one device. Both writes below sat under
            # `if hz and _span`, so such a stream landed in NEITHER map and the reader met an absent
            # key — which §∅ reads as a stream this reader never reached, not as one with no rate.
            #
            # The configurable case is the Muse. `config.example.yaml` ships an active `streams: [eeg]`
            # block with no `rates:`, `_MODEL_MARKERS` holds no Muse marker, and the Athena writes its
            # rows under `_RAW.txt`. That config also records the Muse as unexercised on the production
            # box, so the arm is reachable by configuration and no night has run through it.
            #
            # The reason names BOTH halves, because either one alone sends the reader to the wrong
            # repair: a rate measured off the file settles it, and so does a reference rate for this
            # device. The arm sits AFTER `_EVENT_STREAMS`, which has its own reason and its own cause.
            if _signal_s is None:
                # The DEVICE is structured beside this string in both consumers — the per-device entry
                # carries `name` and the verdict object keys `<name>:<stream>` — so the reason names the
                # defect alone. Interpolating the name here would also put an unnamed device's SERIAL
                # (`name = d.get("name") or did`) into free text, where a mask cannot find it.
                coverage_absent[s] = (
                    "no rate could be measured off the file and no reference rate exists for this device"
                )
                continue
            _span, _sbasis = (dev_span, "device") if dev_span else (span, "session")
            # MORE SIGNAL THAN TIME IS NOT A COVERAGE. The rate or the span is wrong, and the figure cannot say
            # which, so it is refused by name. A capped 1.00 would hide a loss. EACH FIGURE IS JUDGED ON ITS OWN
            # SPAN: a session span that is too short says nothing about the device figure, nor the other way.
            if _span:
                cov = round(_signal_s / _span, 2)
                if cov > 1:
                    coverage_absent[s] = _above_100(cov)
                else:
                    coverage[s] = cov
                    coverage_basis[s] = basis
                    span_basis[s] = _sbasis
            # The session-span ratio is computed whenever the session span exists, INDEPENDENTLY of
            # whether the device's own span could be bounded — so the alert does not quietly depend on a
            # file carrying a device clock. `degraded` keys on this one, unchanged.
            if span:
                scov = round(_signal_s / span, 2)
                if scov > 1:
                    session_coverage_absent[s] = _above_100(scov)
                else:
                    session_coverage[s] = scov
                if scov < _DEGRADED_BELOW:
                    degraded.append(
                        # `:.0%`, not `int(scov * 100)`: the float product TRUNCATES, so 0.29 printed as 28 %.
                        f"{name}:{s} {scov:.0%}" + (" (rate assumed)" if basis == "expected" else "")
                    )
        # SECONDS SINCE THIS DEVICE LAST WROTE, measured against the night's NEWEST write rather
        # than wall-clock now(). Two reasons: reading an old night back must not report every
        # device as frozen, and the question that matters is always "silent while the others were
        # still recording". None when the device wrote nothing at all — that is `missing`, which
        # has its own alert.
        _mine = [f["mtime"] for f in current if writers.file_device_id(f["file"]) in dids]
        silent = round(newest - max(_mine)) if _mine and newest else None
        # RING-CLOCK DRIFT — the O2Ring's `_rtclog.csv` rolled into one verdict (None for non-ring devices
        # and rings on firmware before the readback). Discovered by listing rather than the stream scan,
        # so it does not depend on the scan tagging a sidecar it was written before.
        rtc = None
        # FINISHED-WORK-IMPROVEMENTS §B4 — the independent measurement of the same ring-RTC error, from
        # the OTHER end. If a `_STORED.dat` (onboard pull, ring's own clock) and a `_SPO2.csv` (live BLE,
        # host-stamped) hold one session, the JS tool cross-correlates them and `ring_dat_fit` reads the
        # ring's clock error off the pair. The `.dat` is NOT in the night folder and its name holds no
        # device id: until 2026-12-24 this loop asked for both, so `datfit` was None on every real night.
        # With two rings in the config nothing says whose `.dat` it is, so none is taken.
        # None means that the device is no ring. A ring with no pair says why in `reason`.
        datfit: dict[str, Any] | None = None
        if _recognised_model(d) == "O2Ring":
            if _n_rings > 1:
                datfit = {"ok": False, "reason": "more-than-one-ring"}
            else:
                _live = [
                    f for f in current if f["file"].endswith("_SPO2.csv") and writers.file_device_id(f["file"]) in dids
                ]
                datfit = ring_dat_fit(os.path.join(os.path.dirname(os.path.abspath(night_dir)), "stored"), _live)
        rtc_paths: list[str] = []
        # ⚠️ UPPERCASE. `capture_filename` upper-cases every stream tag, so the writer emits
        # `..._RTCLOG.csv` — this matched `_rtclog.csv` and therefore matched NOTHING. Measured on
        # vigil 2026-09-05: 29 RTCLOG files on disk that day and `rtc: null` for every device,
        # including the ring that wrote them. The ring-clock verdict this function exists to
        # produce — drift_s, resets, pushes — has never been computed from a real night.
        # Same class as the ACCRAW mismatch above: the reader's filename expectation did not
        # match the writer's output, and nothing compared the two.
        # ⚠️ EVERY sidecar, not the first. The ring writes one `_RTCLOG.csv` per CONNECT SESSION,
        # and `and rtc is None` here summarised the night from its earliest one. Measured on vigil
        # 2026-09-05, the first night the case fix above reached: 29 sidecars, verdict
        # `reads 1 · pushes 11 · resets 0 · span_h 0.0` against 15 reads, 63 pushes and TWO
        # reset-suspect events on disk. The pooled roll-up is `rtc_drift_summary`'s job; this
        # loop only collects.
        # ⚠️ THE SIDECARS OF THE JUDGED SESSION, IN EVERY FOLDER IT SPANS. This loop listed `night_dir`
        # alone, while the streams above pool the previous folder. Measured on vigil 2026-12-12: the night
        # ran 21:03 → 05:49 with every file named into 12-11, and QC judged 12-12. Its ring verdict came
        # from the one read the 05:49 file set took after wake: `reads 1 · single-read`, over 54 reads on
        # disk next door. A ring writes one `_RTCLOG.csv` per connect, stamped like the file set it
        # belongs to, so a neighbour sidecar belongs to the night when a judged file carries its stamp.
        # The same key keeps the neighbour's own morning tail (the night before) out of the roll-up.
        _rtc_stamps = {writers.file_stamp(f["file"]) for f in current if writers.file_device_id(f["file"]) in dids}
        for _dir in searched:
            for fn in sorted(os.listdir(_dir)) if os.path.isdir(_dir) else []:
                # This folder keeps every sidecar (`test_summarize_pools_EVERY_rtclog_sidecar_...`). A pooled
                # neighbour gives only the ones a judged file shares a stamp with.
                _rtc_here = _dir == night_dir or writers.file_stamp(fn) in _rtc_stamps
                if fn.endswith("_RTCLOG.csv") and writers.file_device_id(fn) in dids and _rtc_here:
                    rtc_paths.append(os.path.join(_dir, fn))
        if rtc_paths:
            # The START STAMP, not the basename: the basename sorts by the id field first, so on a night
            # with a `device_id_aliases` entry it put the later id's reads ahead of the earlier id's.
            rtc_paths.sort(key=lambda p: str(writers.file_stamp(os.path.basename(p))))
            rtc = rtc_drift_summary(rtc_paths)
        if datfit is not None:
            _gap, _gap_reason = dat_rtc_gap(datfit.get("offset_s"), rtc)
            datfit = dict(datfit, rtc_gap_s=_gap, rtc_gap_reason=_gap_reason)
        per_device.append(
            {
                "name": name,
                "streams": streams,
                "coverage": coverage,
                "coverage_basis": coverage_basis,
                "coverage_absent": coverage_absent,
                "span_basis": span_basis,
                "session_coverage": session_coverage,
                "session_coverage_absent": session_coverage_absent,
                "span_sec": round(dev_span) if dev_span else None,
                "stopped_early_s": stopped_early_s,
                "session_end": (round(_cur_end) if (_cur_end is not None and span is not None) else None),
                # THIS device's own last write, where `session_end` is the whole session's. Published
                # because `stopped_early_s` is their DIFFERENCE, and a difference cannot be read back
                # into its two terms: a reader holding only the pair cannot place the device's own end
                # on the clock. `off_body_tail_s` below is measured against this field.
                "device_end": (round(_dev_end) if _dev_end is not None else None),
                # WHY it stopped, from `loss_audit.wear_ends`'s `worn_end.reason` — NEVER
                # inferred here, and `None` still means "not determined" rather than "no
                # reason". Three things this deliberately does not do:
                #   · it does not GUESS when no wear block was supplied (`wear=None`, the
                #     default, and every caller that has no loss audit to hand);
                #   · it does not name a reason for a device that did NOT stop early. A
                #     reason for a 0-second early stop would read as a fault where there is
                #     none — the H10 that defines the session end is the normal case;
                #   · it does not MAP the vocabulary. `quiet-end-unclassified` travels
                #     verbatim: it is the wear unit's way of saying it could not tell, and
                #     translating it into anything shorter would manufacture a verdict.
                "stopped_early_reason": None,
                # The wear boundary itself, whether or not the device stopped early — so the
                # off-body tail is READABLE rather than inferred. The H10 on 2026-09-23 has
                # `stopped_early_s = 0` because it defines the session end, and still came off
                # 28 min before its file did; that window held 2,766 of the night's 2,767
                # "PVCs" (#3001). Without this field a reader has to join two files to see it.
                "worn_end_at": None,
                # The off-body tail as its own MEASURED quantity: `device_end` − the doff, floored at
                # zero. The span is not cut at the doff, and `_off_body_tail`'s docstring carries the
                # measurement that rejected the cut (coverage 1.0919, board #4724). `None` here is
                # always paired with a reason in the next field, never with a 0 (§∅).
                "off_body_tail_s": None,
                "off_body_tail_reason": None,
                "silent_sec": silent,
                "rtc": rtc,
                "datfit": datfit,
            }
        )
    # The class-B files of the JUDGED NIGHT, from each pooled folder (`current` holds its sessions).
    _class_b_files = sorted(f["file"] for f in current if f["stream"] in _CLASS_B_TAGS)
    return attach_wear(
        {
            "night": os.path.basename(night_dir.rstrip("/")),
            # Reported beside the capture verdict, never folded into it — see the note on system_file_drift.
            "system_files": system_file_drift(),
            "devices": per_device,
            "missing": missing,
            # Streams whose row count is UNKNOWN because a file could not be read — see count_rows.
            "unreadable": unreadable,
            "degraded": degraded,
            "gaps": gaps,
            # THE SUBSET THAT ACTUALLY BEARS ON THE NIGHT, and the only one `ok` reads. `gaps` stays
            # complete so nothing is hidden — a daytime sitting is still reported, still labelled, and a
            # consumer that wants every exclusion reads `gaps` exactly as before.
            "gaps_in_night": gaps_in_night,
            # THE BOUND THIS MEASURE CARRIES, published because the monitor shows it beside a DIFFERENT
            # gap measure and the two read as contradicting each other without their bounds: the nights
            # list's `fragments` counts row-to-row holes wider than its own `gap_s` INSIDE ONE FILE,
            # while these lines name a capture session left out of the judged night. On 09-28 the pair
            # read `gaps_in_night: []` and `2 fragments` for one stream, and both were correct
            # (residue 2026-09-29-two-gap-measures-one-surface).
            # ⚠️ THE GAP BOUND, NEVER THE WHOLE ACCOUNT OF WHAT SPLITS A SESSION: a RECORDED DAEMON
            # START splits one regardless of the gap, and carries no threshold to publish.
            "gaps_bound_s": _SESSION_GAP_SEC,
            # THE HOLES INSIDE THE JUDGED NIGHT, one line each, and the minutes they total. A night
            # split by a daemon restart or a box-wide outage now reads as ONE night with a stated hole,
            # and these are the fields that state it. `night_gap_min` is 0 on a single-session night.
            "joined_gaps": joined_gaps,
            # The joined sessions that recorded nothing, so a reader can tell a span narrowed by an
            # empty session from one narrowed by packet loss. The row this closes names exactly that
            # confusion: the digest marked the figure `~session` and nothing said which it was.
            "empty_joined": empty_joined,
            # The excluded sessions that sat INSIDE the judged window, which the night read nothing
            # from. A point session holding rows is capture the judgement never saw, so it also reds
            # `ok` through `gaps_in_night`; one holding no row is published here and nowhere else.
            "excluded_inside": excluded_inside,
            "night_gap_min": round(_joined_gap_sec / 60),
            # How many capture sessions the figures above rest on, so a reader never has to infer it
            # from the length of a gap list.
            "sessions_judged": _sessions_judged,
            "optional_absent": optional_absent,
            "not_served": not_served,
            # Every session on this night, oldest first — so `span_sec`/`coverage`/`missing`/`silent_sec`
            # being CURRENT-session-scoped is visible rather than implied.
            "sessions": [{"start": round(s[0]), "end": round(s[1]), "rows": known_rows(s[2])} for s in sessions],
            "prior_gap_sec": round(prior_gap) if prior_gap is not None else None,
            "span_sec": round(span) if span else None,
            # ∅ WHY there is no span, when there is none — the three cases are different and a bare None
            # cannot tell them apart: no data at all, a session under the judgeable minimum, or a writer
            # offset that could not be recovered so no instant exists to measure between.
            "span_reason": _span_reason,
            # THE INFERENCE THIS NIGHT'S INSTANTS REST ON, published so a reader can audit it rather than
            # take it. `basis: "recovered"` with its voter count and modal share, or `null` with a reason —
            # see `recover_writer_offset`. `frame` names which timeline `sessions` and `judged_session` are
            # expressed in, because in the refusing case they are floating civil values and not instants.
            "writer_offset": dict(_off, frame="floating" if _off["offset_sec"] is None else "absolute"),
            "files": len(scanned),
            "total_rows": known_rows(scanned),
            # The files whose rows are NOT in any row count above, because they could not be read.
            "unreadable_files": sorted(f["file"] for f in scanned if f["rows"] is None),
            "total_bytes": sum(f["bytes"] for f in scanned),
            "sidecars": sorted({f["stream"] for f in scanned if f["stream"] in _SIDECAR_TAGS}),
            # THE SCOPE THIS VERDICT RESTS ON, REPORTED RATHER THAN IMPLIED. On 2026-07-28 the summary
            # already carried the tell — `files: 2`, both sidecars — and nothing said what that meant, so a
            # scope failure read as nine simultaneous device failures. A verdict that cannot be audited
            # against the ground it was computed from is a claim, not a measurement.
            "judged_dir": os.path.basename(night_dir.rstrip("/")),
            # WHICH session the verdict rests on, on the same principle as `judged_dir`/`searched_dirs`
            # below: a verdict that cannot be audited against the ground it was computed from is a claim.
            "judged_session": {"start": round(cur[0]), "end": round(cur[1]), "rows": known_rows(cur[2])}
            if cur
            else None,
            # WHAT OF THAT SESSION WAS ACTUALLY NIGHT. Published beside the session rather than replacing
            # it: under continuous recording the judged session runs 16-31 h, so `judged_session.rows` is
            # not a claim about a night. Reported, gated by NOTHING — see night_view's docstring.
            "night_window": night_view(cur, cur[2], _off["offset_sec"]) if cur else None,
            "searched_dirs": [os.path.basename(p.rstrip("/")) for p in searched],
            "data_files": len(data),
            # NINE INDEPENDENT STREAMS ACROSS THREE VENDORS DO NOT FAIL IN THE SAME SECOND. When the scope
            # we searched holds no capture file at all, "every stream is missing" is a statement about where
            # we looked, not about the hardware — and must never be dressed up as the latter. `missing` is
            # still populated (it is honestly what this scope contains); this flag says do not read it as a
            # device fault, and it is what any consumer — human or automated — must branch on first.
            "scope_suspect": bool(devices) and not data,
            # A hole in the night is a reason to look, exactly like a missing or degraded stream. `ok` is a
            # claim about THE NIGHT; if half of it was excluded from the judgement, the claim is unsupported.
            "ok": not missing and not unreadable and not degraded and not gaps_in_night,
            # THE ARRIVAL SIDECAR IS ONLY WORTH WRITING IF ITS EDGE IS AN EDGE (PAT-PACKET-ARRIVAL §3).
            # It exists so `min(arrival - device)` recovers the per-connection BLE offset, which works only
            # because buffering is one-sided. If a night's distribution comes back SMEARED anyway — a wedged
            # stack, a clock step, a device that batches differently — the number is unusable, and without
            # this check that would surface weeks later in an analysis rather than the morning after.
            # Reported, never folded into `ok`: a smeared floor is a defect of the OFFSET measurement, not of
            # the night's physiology, and conflating the two would make a perfectly good recording read as a
            # capture failure.
            "arrival": [r for _dir, _only in _scopes for r in arrival_quality(_dir, only=_only)],
            # RING CONTACT from the raw 0x05 pair — the independent coupling vote (constants + validation
            # documented at ppg2w_contact). A session list, not a verdict; empty when never captured.
            "ppg2w_contact": [r for _dir, _only in _scopes for r in ppg2w_contact_quality(_dir, only=_only)],
            # CLASS-B QUALITY — `clip` spans pinned at each stream's own observed rails, and a computed
            # `held` mark. Whole-night because the rail is not knowable until the night is complete.
            # Reported, never folded into `ok`: a clipped stretch is a defect of the SIGNAL, not of the
            # capture, and conflating them would make a good recording read as a capture failure — the
            # same separation `arrival` above is kept out of `ok` for.
            # THE POPULATION OF THE BACK-CHECK, published because its verdict lands in another folder: the
            # reports go to the evening's folder, and `night_dir` is the folder with the newest data.
            "class_b_files": _class_b_files,
            "class_b": class_b_quality(*searched, only=_class_b_files),
            # OBSERVABILITY (residue 2026-09-10-daemon-restarts-are-idle-gated): the night's daemon
            # starts and how many fell inside a capture — `scanned` is passed so the night is not walked
            # a second time for it.
            "daemon": _daemon,
            # WHICH DISCRIMINATOR SEGMENTED THIS NIGHT — `daemon-starts` when the sidecar spoke,
            # `gap-only` when it did not. A night scoped without the evidence must not read as one scoped
            # with it (§∅: the absence of a record is not a record of absence).
            "session_basis": _session_basis,
            # What rate the files ACTUALLY carry, against what was asked for. Coverage notices a rate swap
            # only as `degraded`, which names it a link fault; this names it a rate fault.
            "rates": _rate_rows,
        },
        wear,
    )


# ── VERDICTS — one `tepna.verdict/1` object per gate per night (VERDICT-CONTRACT §3b, wave 1) ──────────
# Both criteria are PRE-STATED here as constants, written from what the code decided BEFORE the objects
# existed (2026-09-21): a tool that computes its threshold from the data it judges cannot emit a PASS.
_QC_GATE = "night-qc"
_QC_CRITERION = {"name": "stream_coverage", "threshold": _DEGRADED_BELOW, "unit": "fraction", "direction": "gte"}
_QC_VERDICT_NAME = "QC-VERDICT.json"
_BACKCHECK_GATE = "night-backcheck"
_BACKCHECK_CRITERION = {
    "name": "largest_share_of_one_file_clipped_or_held",
    "threshold": CLIPPED_SHARE_MAX,
    "unit": "share of records",
    "direction": "lte",
}
_BACKCHECK_VERDICT_NAME = "BACKCHECK-VERDICT.json"
_TOOL = "capture-host/nightqc.py"


def qc_verdict(summary: dict, devices: list[dict], *, night_dir: str = "") -> dict:
    """The `night-qc` verdict from a `summarize()` result. The rule is summarize's own `ok`, split into
    the states a machine must not confuse:

      PASS          every declared stream on every non-optional device delivered rows this session at
                    coverage ≥ 0.5 of rate × span, and every session inside the night window joined the
                    judgement — the holes between them are published, in `joined_gaps` line by line and
                    in `night_gap_min` as minutes (owner ruling 2026-10-12: count it in, annotate it)
      FAIL          a RECORDING device has a missing or degraded stream (reason names each, with %)
      SHORTFALL     the headline held but a session inside the night stayed OUT of the judgement
                    (`gaps_in_night`) — met on the whole, not on a stated sub-population. Since the
                    join landed this is the no-usable-band case: `_gap_class` fails closed to in-night,
                    and a join may rest only on positive evidence that the session belongs to the night
      UNDERPOWERED  span < _MIN_SPAN_SEC: coverage is unknown there, not low
      UNKNOWN       every expected device produced NOTHING, so no sibling witnesses the radio: nobody
                    wore the kit and a dead adapter are indistinguishable from here
      NOT_RUN       no device is configured — nothing was declared, so nothing was examined

    `coverage` carries ONLY the streams whose denominator was the device's own extent
    (`span_basis: "device"`). A session-basis coverage travels in `coverage_session_basis` and an
    unlabelled one in `coverage_basis_unknown`, because those answer a different question and folding
    them together is how one number came to mean two things.

    Population = declared streams, as an EQUALITY. `checked` are the streams of devices that RECORDED;
    `excluded` are `optional` backups plus every stream of a device that produced nothing (declared,
    not judged — see the block below); eligible = all declared. A crash → UNKNOWN naming it.
    ⚠️ An ABSENT device is excluded rather than failed, and that is the whole point: "never started"
    and "recorded badly" are opposite findings, and only the second is this gate's business.
    """
    import verdict as _v

    ev = [_TOOL, os.path.join(night_dir, _SUMMARY_NAME) if night_dir else _SUMMARY_NAME]
    try:
        # ── A SESSION-BASIS COVERAGE IS NOT THIS DEVICE'S COVERAGE (2026-09-25) ────────────────────
        # `summarize` divides by the device's OWN recording extent where it can bound one, and falls back
        # to the SESSION span — the union across every device — where it cannot, saying so per stream in
        # `span_basis`. That label was published and no consumer read it, so this verdict presented both
        # kinds in one `coverage` map as though they answered the same question. They do not: one is "did
        # we receive what this device sent", the other is "what fraction of the whole session's elapsed
        # time did this device's rows cover", and on a night whose directory holds TWO capture sessions
        # the second reads ~0.47 for a device that recorded perfectly through one of them. Measured at
        # 21:33 on SOLID-NIGHT night 1: nine streams, every one `span_basis: "session"`, `span_sec: None`.
        #
        # ⚠️ The fallback itself is DELIBERATE and stays — `test_a_clockless_file_falls_back_to_the_
        # session_span_and_SAYS_SO` pins it, and its reason holds: dropping a clockless file would move
        # the start later, shorten the span and INFLATE coverage. Nothing here deletes a number. The
        # verdict simply stops conflating two denominators, and `degraded` (which keys on
        # `session_coverage`) is untouched, so no alarm changes.
        cov: dict[str, float] = {}
        cov_session: dict[str, float] = {}
        cov_unknown: dict[str, float] = {}
        cov_none: dict[str, str] = {}
        session_none: dict[str, str] = {}
        for _d in summary.get("devices") or []:
            _sb = _d.get("span_basis") or {}
            for _s, _c in (_d.get("coverage") or {}).items():
                _key = f"{_d['name']}:{_s}"
                # A MISSING basis is its own bucket, never folded into either: absence of the label is
                # not evidence of which denominator was used (§∅), and an old summary read back by a
                # newer reader is exactly where that guess would land.
                # `_sb.get(_s)` is None when the basis label is absent, and that falls to
                # `cov_unknown` BY DESIGN (the note above). The cast says so; the behaviour is unchanged.
                _basis: str = _sb.get(_s) or ""
                {"device": cov, "session": cov_session}.get(_basis, cov_unknown)[_key] = _c
            # AND THE STREAMS THAT HAVE NO COVERAGE AT ALL, with the reason, because a reader of the
            # verdict object alone must not have to infer an absence from a key that is not there (∅).
            for _s, _why in (_d.get("coverage_absent") or {}).items():
                cov_none[f"{_d['name']}:{_s}"] = _why
            for _s, _why in (_d.get("session_coverage_absent") or {}).items():
                session_none[f"{_d['name']}:{_s}"] = _why
        # Heterogeneous by construction (lists, dicts and counts under one roof), so the value type
        # is annotated once HERE rather than narrowed at each of its readers. Without it mypy infers
        # a union carrying None and every `set(result["missing"])` downstream reads as a possible
        # crash — noise that hid a REAL one four lines up for a day.
        result: dict[str, Any] = {
            "coverage": cov,
            "coverage_session_basis": cov_session,
            "coverage_basis_unknown": cov_unknown,
            "coverage_absent": cov_none,
            "session_coverage_absent": session_none,
            "missing": list(summary.get("missing") or []),
            "degraded": list(summary.get("degraded") or []),
            "gaps_in_night": list(summary.get("gaps_in_night") or []),
            # The bound beside the count, so the verdict alone says WHICH gap measure it reports.
            "gaps_bound_s": summary.get("gaps_bound_s"),
            # THE GAP MINUTES BESIDE THE NUMBER. A joined night is one night with a hole in it, and a
            # reader of the verdict alone must see the hole without opening the summary.
            "joined_gaps": list(summary.get("joined_gaps") or []),
            "night_gap_min": summary.get("night_gap_min"),
            "sessions_judged": summary.get("sessions_judged"),
            "span_sec": summary.get("span_sec"),
            # THE TIMELINE THAT SPAN LIVES IN (Shrike report 857 S1). Across a DST seam the writer
            # offset refuses one value, `frame` reads "floating", and the span above is a floating
            # civil difference. The summary carried that; the decision object dropped it, so a reader
            # of the verdict alone could not tell. The scope and the session basis travel with it.
            "writer_offset": summary.get("writer_offset"),
            "session_basis": summary.get("session_basis"),
            "scope_suspect": summary.get("scope_suspect"),
        }
        span = summary.get("span_sec")
        # ── A DEVICE THAT NEVER STARTED IS NOT A DEVICE THAT RECORDED BADLY (2026-09-25) ───────────
        # Measured on SOLID-NIGHT night 1: with the kit on its dock the verdict read FAIL, because every
        # zero-row stream lands in `missing` and ANY `missing` entry was a FAIL. Those are opposite
        # findings and the band says so — a night nobody wore is NOT_APPLICABLE, never FAIL, and the
        # consecutive counter SKIPS it (solid_night.py §3.1). A FAIL there convicts the box of a fault
        # that belongs to nobody, and it is the verdict WORD that is wrong, not a number.
        #
        # THE WITNESS IS A SIBLING THAT PRODUCED ROWS, and it is read here rather than borrowed:
        #   · some devices recorded, others did not  → the recording siblings PROVE the radio worked, so
        #     each absent device is declared-but-not-judged. Its streams move to `excluded`, and the
        #     verdict comes from the devices that did record.
        #   · EVERY expected device is absent        → nothing witnesses the radio, and no-wear is then
        #     INDISTINGUISHABLE from a dead adapter, so the answer is UNKNOWN and says which two states
        #     it cannot separate. Never NOT_APPLICABLE on absence alone — that is the band's own rule,
        #     and upgrading it needs the per-radio ADAPTERHCI witness, which is a DIFFERENT producer's
        #     fact. `absent` is published so the SOLID-NIGHT composer can apply it; this verdict does
        #     not reach across and guess.
        # A device with SOME streams missing is NOT absent — that is a partial failure and stays FAIL.
        # ── A DEVICE WITH NO IDENTITY IS EXCLUDED AND NAMED, NEVER KEYED `None` (2026-09-25) ──────
        # `d.get("name") or d.get("device_id")` is None when a configured device carries NEITHER, and
        # that None became a dict KEY here. `sorted()` two lines down then compares it against the
        # str keys beside it and RAISES:
        #     TypeError: '<' not supported between instances of 'NoneType' and 'str'
        # — reproduced, not inferred. `', '.join(absent)` raises the same way on the None member. That
        # takes down the whole QC verdict path, which is the thing that decides whether a night is
        # judged at all, so a malformed entry convicts every OTHER device of nothing being reported.
        #
        # ⚠️ IT IS REACHABLE: #3040 hardened the qc ALERT path against exactly this input ("refuses a
        # malformed devices list, naming what arrived"). A malformed `devices` list is a known event
        # on this box; that path was guarded and this one was not.
        #
        # The remedy is NOT an annotation. A device with no identity cannot be judged — it cannot even
        # be addressed in `missing`, whose entries are `f"{name}:{stream}"` — so it is EXCLUDED, and
        # the population equality (checked + excluded == eligible) carries it rather than dropping it.
        # It is NAMED by what it actually carried, because there is no name to name it by; that is the
        # same "name what arrived" shape #3040 used for the alert path.
        _unidentified = [d for d in devices if not d.get("optional") and not (d.get("name") or d.get("device_id"))]
        _declared = {
            _k: list(d.get("streams") or [])
            for d in devices
            if not d.get("optional")
            for _k in [d.get("name") or d.get("device_id")]
            if _k
        }
        _miss = set(result["missing"])
        absent = sorted(n for n, ss in _declared.items() if ss and all(f"{n}:{s}" in _miss for s in ss))
        recorded = sorted(n for n, ss in _declared.items() if n not in absent)
        if _unidentified:
            # Published so a reader can FIND the malformed entry: it has no name, so it is named by the
            # streams it declared. Absent the key, a silent drop would shrink `eligible` and the
            # equality would still balance — which is exactly how this would hide.
            result["unidentified_devices"] = [sorted(d.get("streams") or []) for d in _unidentified]
        result["absent"] = absent
        result["absent_witnessed_by"] = recorded if absent else []
        # The population is an EQUALITY and an absent device was declared, so it is EXCLUDED and never
        # simply dropped: checked + excluded == eligible, and a PASS over `checked: 0` is invalid by
        # schema rather than by convention.
        checked = sum(len(ss) for n, ss in _declared.items() if n in recorded)
        excluded = (
            sum(len(d.get("streams") or []) for d in devices if d.get("optional"))
            + sum(len(ss) for n, ss in _declared.items() if n in absent)
            + sum(len(d.get("streams") or []) for d in _unidentified)
        )
        eligible = sum(len(d.get("streams") or []) for d in devices)
        pop = {"checked": checked, "eligible": eligible, "excluded": excluded}
        if eligible == 0:
            return _v.make(
                gate=_QC_GATE,
                status="NOT_RUN",
                population=pop,
                criterion=_QC_CRITERION,
                result=None,
                evidence=ev,
                reason="no device is configured — nothing was declared to judge",
                tool=_TOOL,
            )
        if absent and not recorded:
            return _v.make(
                gate=_QC_GATE,
                status="UNKNOWN",
                population=pop,
                criterion=_QC_CRITERION,
                result=result,
                evidence=ev,
                tool=_TOOL,
                reason="no expected device produced a row, and no sibling recorded to witness the "
                "radio — nobody wore the devices and a dead adapter are indistinguishable "
                f"from here: {', '.join(absent)}",
            )
        if checked == 0:
            # Streams ARE declared here (`eligible` is not 0), so "no device is configured" was untrue.
            return _v.make(
                gate=_QC_GATE,
                status="NOT_RUN",
                population=pop,
                criterion=_QC_CRITERION,
                result=None,
                evidence=ev,
                reason="each configured stream belongs to an optional device or to one with no name — "
                "nothing was required, so nothing was judged",
                tool=_TOOL,
            )
        # Only the RECORDING devices' faults are judged; an absent device's streams are excluded above,
        # so its `missing` entries must not also convict it here.
        # The ENTRIES an absent device contributed, matched whole. `m.split(":", 1)[0]` recovered the device
        # from "name:stream" and so cut a name that itself carries a colon at its FIRST colon — the absent
        # device's streams then stayed in `missing` and its sibling's verdict became a FAIL.
        _absent_keys = {f"{n}:{s}" for n in absent for s in _declared[n]}
        result["missing"] = [m for m in result["missing"] if m not in _absent_keys]
        if result["missing"] or result["degraded"]:
            parts = ([f"missing: {', '.join(result['missing'])}"] if result["missing"] else []) + (
                [f"degraded (< {_DEGRADED_BELOW * 100:g} %): {', '.join(result['degraded'])}"]
                if result["degraded"]
                else []
            )
            return _v.make(
                gate=_QC_GATE,
                status="FAIL",
                population=pop,
                criterion=_QC_CRITERION,
                result=result,
                evidence=ev,
                reason="; ".join(parts),
                tool=_TOOL,
            )
        # An unreadable stream is not judged either way: a FAIL elsewhere (above) is a positive finding
        # and stands, but nothing here may PASS over a row count nobody could take (count_rows).
        if summary.get("unreadable"):
            return _v.make(
                gate=_QC_GATE,
                status="UNKNOWN",
                population=pop,
                criterion=_QC_CRITERION,
                result=result,
                evidence=ev,
                tool=_TOOL,
                reason="a capture file could not be read, so its stream has no row count — neither "
                "delivered nor missing: " + "; ".join(summary["unreadable"]),
            )
        if span is None or span < _MIN_SPAN_SEC:
            return _v.make(
                gate=_QC_GATE,
                status="UNDERPOWERED",
                population=pop,
                criterion=_QC_CRITERION,
                result=result,
                evidence=ev,
                tool=_TOOL,
                reason=f"span {span if span is not None else 'unknown'} s is under the {int(_MIN_SPAN_SEC)} s "
                "minimum — coverage is unknown, not low",
            )
        if result["gaps_in_night"]:
            return _v.make(
                gate=_QC_GATE,
                status="SHORTFALL",
                population=pop,
                criterion=_QC_CRITERION,
                result=result,
                evidence=ev,
                tool=_TOOL,
                reason="every stream met coverage, but a capture session inside the night window was "
                f"excluded from the judgement (a session splits at a gap over {int(_SESSION_GAP_SEC)} s, "
                "or at a recorded daemon start): " + "; ".join(result["gaps_in_night"]),
            )
        return _v.make(
            gate=_QC_GATE,
            status="PASS",
            population=pop,
            criterion=_QC_CRITERION,
            result=result,
            evidence=ev,
            reason=None,
            tool=_TOOL,
        )
    except Exception as exc:  # noqa: BLE001 — a crash is not a verdict; it is UNKNOWN with the exception named
        return _v.unknown(gate=_QC_GATE, criterion=_QC_CRITERION, evidence=ev, tool=_TOOL, exc=exc)


def _backcheck_fault(row: dict) -> str:
    """What fails one file of the back-check, in words. A file can hold a dead channel AND a long clip, so
    each fault is named."""
    if row["held"]:
        return "held"
    said = []
    if row["constant_channels"]:
        said.append(f"one value from end to end in {', '.join(row['constant_channels'])}")
    if (row["clipped_share"] or 0) > CLIPPED_SHARE_MAX:
        said.append(f"{row['clipped_share']:.2%} in {row['clip_regions']} clip region(s)")
    return ", ".join(said)


def backcheck_verdict(night_dir: str, summary: dict) -> dict:
    """The `night-backcheck` verdict: no class-B file is held, none is clipped over `CLIPPED_SHARE_MAX`, and
    no channel holds one value from end to end (`constant_value`).

    A clipped region under the limit does not fail the night. The result counts it and gives its share, for
    each file. A file with clipped regions and no readable share makes the verdict UNKNOWN, unless
    another file fails it: a count with no denominator is not a small one.

    ⚠️ THE POPULATION IS THE NEW INFORMATION. `class_b_quality` SKIPS a file it cannot judge — unreadable,
    no waveform column in its header, under the minimum run — with `continue`, so a night in which every
    PPG file was skipped produced an empty list, which `night_report.back_check` read as "0 spans, ok".
    Here eligible = every PPG/PPG2W/ECG capture of the judged night, checked = those with a block, and
    excluded = the difference — so a clean verdict about files nobody examined cannot be written:
    eligible > 0 with checked == 0 is UNKNOWN, and a night with no class-B file at all is NOT_RUN.

    🔴 THE SUMMARY NAMES THE FILES, NOT `night_dir`. The verdict goes to the evening's folder, and the summary
    can describe the files of the folder after it. Measured 2026-12-19 over the archive: the two sets
    had no file in common on 45 nights running, so each verdict read UNKNOWN over a night that the scan
    had examined. A summary written before `class_b_files` still reads the directory.
    """
    import verdict as _v

    ev = [_TOOL, os.path.join(night_dir, _SUMMARY_NAME)]
    try:
        named = summary.get("class_b_files")
        if not isinstance(named, list):
            names = sorted(os.listdir(night_dir)) if os.path.isdir(night_dir) else []
            named = [n for n in names if (parse_capture_name(n) or ("", ""))[0] in _CLASS_B_TAGS]
        eligible_files = named
        blocks = [b for b in (summary.get("class_b") or []) if isinstance(b, dict)]
        checked = sum(1 for b in blocks if b.get("file") in eligible_files)
        pop = {"checked": checked, "eligible": len(eligible_files), "excluded": len(eligible_files) - checked}
        per_file: dict[str, dict[str, Any]] = {}
        clips = held = constant = 0
        for b in blocks:
            c = clip_count(b)
            h = b.get("held") is not None
            k = constant_channels(b)
            per_file[str(b.get("file"))] = {
                "clip_regions": c,
                "held": h,
                "clipped_share": clipped_share(b),
                "constant_channels": k,
            }
            clips += c
            held += 1 if h else 0
            constant += len(k)
        result = {"clip_regions": clips, "held_streams": held, "constant_channels": constant, "files": per_file}
        if not eligible_files:
            return _v.make(
                gate=_BACKCHECK_GATE,
                status="NOT_RUN",
                population=pop,
                criterion=_BACKCHECK_CRITERION,
                result=None,
                evidence=ev,
                tool=_TOOL,
                reason="the night holds no PPG/PPG2W/ECG capture — nothing to back-check",
            )
        if checked == 0:
            return _v.make(
                gate=_BACKCHECK_GATE,
                status="UNKNOWN",
                population=pop,
                criterion=_BACKCHECK_CRITERION,
                result=result,
                evidence=ev,
                tool=_TOOL,
                reason=f"all {len(eligible_files)} class-B file(s) were skipped by the check "
                "(unreadable, no waveform column, or under the minimum run) — nothing was examined",
            )
        over = {
            f: v for f, v in per_file.items() if v["constant_channels"] or (v["clipped_share"] or 0) > CLIPPED_SHARE_MAX
        }
        unsized = {f: v for f, v in per_file.items() if v["clipped_share"] is None}
        if over:
            return _v.make(
                gate=_BACKCHECK_GATE,
                status="FAIL",
                population=pop,
                criterion=_BACKCHECK_CRITERION,
                result=result,
                evidence=ev,
                tool=_TOOL,
                reason=f"{len(over)} of {checked} file(s) held, constant, or clipped over {CLIPPED_SHARE_MAX:.0%}: "
                + "; ".join(f"{f}: {_backcheck_fault(v)}" for f, v in over.items()),
            )
        if unsized:
            return _v.make(
                gate=_BACKCHECK_GATE,
                status="UNKNOWN",
                population=pop,
                criterion=_BACKCHECK_CRITERION,
                result=result,
                evidence=ev,
                tool=_TOOL,
                reason="clipped regions with no readable share of the file: "
                + "; ".join(f"{f}: {v['clip_regions']} clip region(s)" for f, v in unsized.items()),
            )
        return _v.make(
            gate=_BACKCHECK_GATE,
            status="PASS",
            population=pop,
            criterion=_BACKCHECK_CRITERION,
            result=result,
            evidence=ev,
            reason=None,
            tool=_TOOL,
        )
    except Exception as exc:  # noqa: BLE001 — a crash is not a verdict
        return _v.unknown(gate=_BACKCHECK_GATE, criterion=_BACKCHECK_CRITERION, evidence=ev, tool=_TOOL, exc=exc)


def adapter_hci_verdict(night_dir: str, summary: dict, sniffer_timer=None) -> dict:
    """The `adapter-hci` verdict (adapter_hci.py — the pre-stated rule lives there) over the rows of
    `<root>/ADAPTERHCI.csv` that fall inside the night's session window. The root is the night dir's
    grandparent (`<root>/captures/<night>`); a night with no session window has no rows to read and
    is NOT_RUN by the builder's own rule.

    The sniffer timer is read HERE, on the box, and injected into the pure rule — the verdict carries the
    sniffer's state so a reader of a PASS night learns that no radio sniffs and that this is D2's recorded
    decision (residue `2026-09-25-adapterhci-cannot-express-inert-sniffer`). An unread timer reads as
    `unknown`, never as inert.

    🔴 A FLOATING WINDOW READS NO ROW. The rows carry instants. When the night recovered no writer offset, the
    session bounds are civil time, and a window built from them lies hours from the night. It then found
    no row and said that the watchdog did not run, or it judged the rows of other hours. A summary with no
    `writer_offset` key is older than that field, and its bounds are read as they were."""
    import adapter_hci

    root = os.path.dirname(os.path.dirname(os.path.abspath(night_dir)))
    night = os.path.basename(night_dir.rstrip("/"))
    sessions = [s for s in (summary.get("sessions") or []) if isinstance(s, dict)]
    offset = summary.get("writer_offset")
    try:
        if sessions and isinstance(offset, dict) and offset.get("offset_sec") is None:
            import verdict as _v

            return _v.make(
                gate=adapter_hci.GATE,
                status="UNKNOWN",
                population={"checked": 0, "eligible": 0, "excluded": 0},
                criterion=adapter_hci.CRITERION,
                result=None,
                evidence=[adapter_hci.TOOL, os.path.join(root, adapter_hci.FILE_NAME)],
                tool=adapter_hci.TOOL,
                reason="the night recovered no writer offset, so its window is civil time and selects no "
                f"radio probe: {offset.get('reason') or 'no reason given'}",
            )
        if not sessions:
            rows: list[dict] = []
        else:
            start = min(int(s["start"]) for s in sessions) * 1000
            end = max(int(s["end"]) for s in sessions) * 1000
            rows = adapter_hci.read_rows(root, start, end)
        # Read the timer only when there ARE rows: a night with no rows is NOT_RUN with no `result`, so
        # asking the box would buy nothing and cost two subprocess calls per night.
        sniff = (sniffer_timer or adapter_hci.sniffer_timer)() if rows else (None, None)
        return adapter_hci.verdict_object(rows, night=night, root=root, sniff_enabled=sniff[0], sniff_active=sniff[1])
    except Exception as exc:  # noqa: BLE001 — a crash is not a verdict
        import verdict as _v

        return _v.unknown(
            gate=adapter_hci.GATE,
            criterion=adapter_hci.CRITERION,
            evidence=[adapter_hci.TOOL, os.path.join(root, adapter_hci.FILE_NAME)],
            tool=adapter_hci.TOOL,
            exc=exc,
        )


def attach_wear(summary: dict, wear: dict | None) -> dict:
    """Fill each device's `stopped_early_reason` / `worn_end_at` from a `loss_audit.wear_by_device`
    mapping. PURE, returns the same object, and is the ONE place wear reaches a QC summary.

    It is a separate function rather than an argument threaded through the scan because of WHERE the two
    halves run. `capture.qc_poller` offloads the scan to a spawned child (`_qc_offload`) so QC never
    costs the recording; the wear scan runs on a THREAD beside it — the precedent is `write_night` in the
    same file, which already runs `wear_ends` for every device through `asyncio.to_thread` — and the two
    results are joined here by pure arithmetic over dicts.

    ⚠️ NEITHER THIS NOR THE WEAR SCAN MAY BECOME AN OFFLOAD TARGET, and that is a measured trap rather
    than a style note. `_importable_by_reference` decides child-versus-thread by whether the target's
    module still binds that name to that object, and several poller tests patch `nightqc.summarize` with
    a LAMBDA precisely so that check fails and the poll runs on a thread — a frozen `time.monotonic` and
    a spawned child cannot coexist, because `multiprocessing` reads it for its deadlines and the child's
    result never arrives. Offloading any OTHER module-level name steps out from under those patches.
    Measured twice: `check.sh` wedged at 98 % with all 24 xdist workers idle and the controller in
    `futex_do_wait`, and a single test hung with a `multiprocessing` queue feeder alive beside it.

    Absent, the fields stay None, which means "not determined" and never "worn to the end"."""
    for dev in summary.get("devices") or []:
        if not isinstance(dev, dict):
            continue
        name = dev.get("name")
        # A reason belongs only to a device that DID stop early — naming one for a 0-second early stop
        # reads as a fault where there is none, and the device defining the session end is the normal
        # case. The boundary is published either way, so an off-body tail stays readable.
        if dev.get("stopped_early_s"):
            dev["stopped_early_reason"] = _worn_end_reason(wear, name)
        dev["worn_end_at"] = _worn_end_at(wear, name)
        _end = dev.get("device_end")
        # The offset comes off the summary itself, so the join stays PURE and `attach_wear` stays the
        # one place wear reaches a summary. `night_window` reads the same field the same way.
        _off = (summary.get("writer_offset") or {}).get("offset_sec")
        dev["off_body_tail_s"], dev["off_body_tail_reason"] = _off_body_tail(wear, name, _end, _off)
    return summary


def write_verdicts(night_dir: str, summary: dict, devices: list[dict]) -> None:
    """The three objects beside QC-SUMMARY.json. Never raises: a verdict that cannot be written is
    logged, and the summary write it accompanies must not be lost to it."""
    import adapter_hci
    import verdict as _v

    for name, obj in (
        (_QC_VERDICT_NAME, qc_verdict(summary, devices, night_dir=night_dir)),
        (_BACKCHECK_VERDICT_NAME, backcheck_verdict(night_dir, summary)),
        (adapter_hci.VERDICT_NAME, adapter_hci_verdict(night_dir, summary)),
    ):
        try:
            _v.write(os.path.join(night_dir, name), obj)
        except (OSError, ValueError):
            log.warning("night-QC: could not write %s beside the summary", name, exc_info=True)


_STREAM_ANNOTATIONS = {
    # Values that are NOT SAMPLES, by capture FORMAT rather than by defect. Keyed on the file tag.
    # ⚠️ This is a value list, and the detectors refuse to be value lists — the difference is that
    # this declares a property of the format, knowable in advance, rather than a property of the data.
    # The O2Ring writes its beat marker into the sample column of its PPG streams; the Verity and the
    # H10 write no such thing, so their entries are deliberately absent rather than empty-by-oversight.
    "PPG": (156,),
    "PPG2W": (156,),
}
_CLASS_B_TAGS = ("PPG", "PPG2W", "ECG")
# Columns that are NOT WAVEFORMS, by capture FORMAT — the third term the detector needs beside
# sample and annotation. A status or orientation column travels in the same row as the samples
# and is not one: PPG2W's `motion` is the ring's u8 stillness byte, whose CORRECT reading — `0`,
# still — is a rail by every distributional test, and ECG's `timestamp [ms]` is a device axis.
# Both were being scanned because the reader took every column after the two stamps by POSITION;
# measured 2026-09-07 on the 2026-09-06 night, `ppg2w:ch2` carried 156 spans and a 700,409-sample
# run on a file whose two real channels were clean, and the H10's ECG was labelled `ecg:ch1`
# behind its own timestamp. Declared by header NAME, never by position, so a format that gains a
# column cannot silently become a waveform. Like `_STREAM_ANNOTATIONS` this is a property of the
# format knowable in advance, not a value list; and it is a DENYLIST on purpose — a forgotten
# status column over-flags, whereas a forgotten waveform in an allowlist would go unscanned.
_NON_WAVEFORM_COLUMNS = frozenset(
    {
        "Phone timestamp",
        "sensor timestamp [ns]",
        "timestamp [ms]",
        "motion",
        "beat",
    }
)


def _waveform_columns(header: str) -> tuple:
    """`((index, name), …)` of the columns a class-B scan reads, from the file's own header row."""
    names = [h.strip() for h in header.rstrip("\n").split(";")]
    return tuple((i, n) for i, n in enumerate(names) if n and n not in _NON_WAVEFORM_COLUMNS)


def class_b_quality(*night_dirs: str, only=None, emit=None) -> list:
    """One class-B block per PPG/ECG capture in the night — the END-OF-NIGHT back-check.

    A night that crosses midnight has files in two folders, so this takes each folder `summarize` pooled.
    `only` names the files of the judged night; without it, each class-B file of the folders counts.
    Until 2026-12-19 the scan read one folder. The night's main files stand in the evening's folder and
    the scan read the morning's, so it saw the fragments of the morning alone.

    Empty list when nothing was captured: nothing to report is not the same as everything healthy, so
    the key holds sessions rather than a verdict, exactly as `ppg2w_contact_quality` does.

    Whole-night by necessity, not by preference. `clip` is pinned at the stream's OWN observed rails
    and there is no declared bound to test against — the ring's ceiling is 199 with a thin overshoot to
    200, which is not an encoding extreme — so the rail cannot be known until the night is complete.
    That is precisely the half the live writer cannot do.

    Rows that do not parse are SKIPPED, not fatal: a mid-file repeated header is a real rotation
    artifact and one torn row must not erase a session's verdict.

    The columns scanned are chosen from the file's OWN header by name (`_NON_WAVEFORM_COLUMNS`), and
    the block records them as `columns` so a `<stream>:chN` row is resolvable to a column name: `chN`
    indexes `columns`, not the file. A file whose header names no waveform column is skipped with a
    warning — absent, not clean.
    """
    out = []
    found = sorted((name, d) for d in night_dirs if os.path.isdir(d) for name in os.listdir(d))
    for name, night_dir in found:
        parsed = parse_capture_name(name)
        if parsed is None or parsed[0] not in _CLASS_B_TAGS or (only is not None and name not in only):
            continue
        tag = parsed[0]
        # ONE ARRAY PER CHANNEL, NOT ONE TUPLE PER ROW. `array('q')` holds a sample in 8 bytes; the
        # tuple-of-ints record it replaces cost ~143 (measured: 755 MB for the 5.26 M-row two-channel
        # PPG2W of vigil's 2026-09-21 night, inside the daemon that holds every BLE link). The rows
        # are the same rows and `class_b_runs(columns=…)` computes the same verdict from them — see
        # its note, and `test_class_b_runs_columns_equals_records`.
        columns: tuple = ()
        width = 0
        try:
            with open(os.path.join(night_dir, name), "r", encoding="utf-8", errors="replace") as fh:
                for line in fh:
                    if not line.startswith("#"):  # `# timebase=…` precedes the header on box files
                        columns = _waveform_columns(line)
                        width = len(line.split(";"))
                        break
                chans = [_array("q") for _ in columns]
                for line in fh:
                    parts = line.split(";")  # `float` takes the line end of a last column
                    if len(parts) != width:
                        continue
                    try:
                        cols = [int(float(parts[i])) for i, _ in columns]
                    except (ValueError, OverflowError):  # `inf` parses as a float and is no int
                        continue  # a torn row is expected at a live file's tail and a repeated
                        # mid-file header is a real rotation artifact; the spans are
                        # built from the rows that parsed, and `_CLIP_MIN_RUN` plus the
                        # rail qualification refuse a verdict built from too few
                    for ch, v in zip(chans, cols):
                        ch.append(v)
        except OSError:
            log.warning(
                "night-QC: %s is unreadable, so its class-B quality is ABSENT rather than "
                "clean — the two must not read alike",
                name,
                exc_info=True,
            )
            continue
        if width and not columns:
            log.warning(
                "night-QC: %s names no waveform column in its header, so its class-B quality "
                "is ABSENT rather than clean",
                name,
            )
            continue
        if not chans or len(chans[0]) < _CLIP_MIN_RUN:
            continue  # includes a file with no header yet — a 0-byte open capture (seen on
            # the box: a Verity session file 30 s old), which is too few rows, not
            # a malformed header, and is not worth a warning per scan
        block = class_b_runs(columns=chans, stream=tag.lower(), annotations=_STREAM_ANNOTATIONS.get(tag, ()), emit=emit)
        block["file"] = name
        block["columns"] = [n for _, n in columns]
        out.append(block)
    return out


def digest_night(summ) -> str | None:
    """PURE: the night a QC summary's numbers describe — the evening date of the noon-to-noon band that
    holds the judged night window, or None when the summary carries no window to read.

    🔴 THE FOLDER NAME IS NOT THE NIGHT. The writer names a folder by the calendar date its file set
    started, and the poller judges the folder whose data is newest. On 2026-11-03 the ring opened a file
    set at 04:18 in a new 11-03 folder while both Polars kept writing to 11-02. The poller judged 11-03,
    searched 11-02 beside it, and the digest said "night 2026-11-03" over the 11-02 night (residue
    2026-11-03-qc-digest-names-the-newest-folder-not-the-night). The writer rule stays; the label moves.

    `night_window.begin` is in the frame `writer_offset.frame` names — an instant when the offset was
    recovered, floating otherwise (`_band_in_frame`). Bring it down to floating before keying it.
    """
    if not isinstance(summ, dict):
        return None
    win = summ.get("night_window")
    begin = win.get("begin") if isinstance(win, dict) else None
    if isinstance(begin, bool) or not isinstance(begin, (int, float)):
        return None
    off = (summ.get("writer_offset") or {}).get("offset_sec")
    floating = begin if isinstance(off, bool) or not isinstance(off, (int, float)) else begin - off
    b0, _ = night_key_band(floating)
    return datetime.fromtimestamp(b0, timezone.utc).date().isoformat()


def night_label(summ) -> str:
    """PURE: the night name an alert shows — the band's night, and the folder beside it when they differ.

    The folder named is the one that HOLDS the reports: `report_night`, which the poller stamps after
    `report_night()` chose it, else the judged `night` for a summary written before that field. Measured
    on the capture box 2026-11-12: the digest said "night 2026-11-11 (folder 2026-11-12)", and the
    summary was in 2026-11-11. Since #3178 the poller writes into the band folder whenever it exists,
    so the judged folder named a place that held none of the night's reports, every morning since 11-08.
    """
    if not isinstance(summ, dict):
        summ = {}
    rep = summ.get("report_night")
    folder = rep if isinstance(rep, str) and rep else summ.get("night")
    band = digest_night(summ)
    if band is None:
        return folder or "?"
    return band if band == folder or not folder else f"{band} (folder {folder})"


def report_night(night: str, summ, exists) -> str:
    """PURE but for `exists`: the folder a night's OWN reports belong in — the one the band names,
    rather than the one the poller judged. `exists(name)` says whether that folder is on disk.

    `night_label` moved the NAME an alert shows (#4324). This moves the DESTINATION, and the two are
    halves of one finding. On 2026-11-03 the ring opened a file set at 04:18 in a fresh 11-03 folder
    while both Polars kept writing to 11-02, so the poller judged 11-03 over the 11-02 band and wrote
    QC-SUMMARY.json and the verdicts there. The night's own folder kept the 04:15 copy, which is the one
    `night_report 2026-11-02` reads, and the following night overwrote the newer one. Measured on the box
    that day: the 11-02 copy stood at 23 236 s and 8.26 M rows, the 11-03 copy at 23 597 s and 8.39 M
    rows, over one night (residue `2026-11-03-a-nights-last-qc-summary-lands-in-the-next-date-folder`,
    decision #3178).

    🔴 THE BAND FOLDER HAS TO EXIST ALREADY. A night whose whole file set opened after midnight has no
    evening folder, and creating one would make a night out of a date on which nothing recorded. The
    judged folder is then the only folder that night has, so no second summary can disagree with it, and
    `night_label` still prints the band beside the folder. This never creates a folder; `exists` is the
    whole guard."""
    band = digest_night(summ)
    if band is None or band == night:
        return night
    return band if exists(band) else night


def qc_digest(summ) -> str | None:
    """One line of night QC for the webhook — the unconditional 'how did tonight go', as opposed to the
    missing-stream alert that fires only when something is wrong (VIGIL-OVERNIGHT-FINDINGS §P2.4: the
    coverage number 'is computed but not surfaced … it is the number that matters').

    Returns None when there is nothing measured to say — a digest of an empty night would train the
    reader that the message is noise, and an unconditional sender with no content check is the vacuous
    twin of the alert it complements. Devices with an empty coverage dict (configured but absent all
    night) are named rather than averaged in as zeros.
    """
    if not isinstance(summ, dict):
        return None
    devs = summ.get("devices") or []
    parts: list[str] = []
    absent: list[str] = []
    unmeasured: list[str] = []
    for d in devs:
        if not isinstance(d, dict):
            continue
        name = str(d.get("name") or "?")
        cov = d.get("coverage") or {}
        vals = [v for v in cov.values() if isinstance(v, (int, float))]
        if not vals:
            # ROWS WITH NO COVERAGE ARE NOT AN ABSENT DEVICE. A stream with no usable span has a coverage of
            # None, and "no data" told the reader that the device never recorded. A row count of None is a
            # file that nobody could read, which is not a zero either.
            rows = d.get("streams")
            some = isinstance(rows, dict) and any(n != 0 for n in rows.values())
            (unmeasured if some else absent).append(name)
            continue
        lo = min(vals)
        hi = max(vals)
        # one number when the streams agree, a range when they do not — a device whose acc and ppg
        # diverge 41 %/95 % must not be summarised as 68 %.
        pct = f"{lo * 100:.0f}%" if (hi - lo) < 0.05 else f"{lo * 100:.0f}–{hi * 100:.0f}%"
        # ── SAY WHICH DENOMINATOR THE PERCENTAGE CAME FROM (2026-09-25) ────────────────────────────
        # The verdict object stopped conflating the two bases (#3067); this line is the HUMAN-facing
        # twin of the same conflation and it still printed a bare percentage. `summarize` divides by the
        # device's own extent where it can bound one and by the SESSION span — the union across every
        # device — where it cannot, and on a night whose directory holds two capture sessions the second
        # reads ~52 % for a device that recorded perfectly through one of them. An operator reading
        # "H10 52%" cannot tell that from packet loss, which is the decision this digest exists to
        # inform. `span_basis` is uniform per device (one `dev_span` per device), so one suffix is
        # honest for the whole segment; a `~` marks the union-span figure and an absent label is marked
        # too, because not knowing the denominator is not the same as knowing it was the device's.
        _bases = {(d.get("span_basis") or {}).get(k) for k in cov if isinstance(cov.get(k), (int, float))}
        if _bases and _bases != {"device"}:
            pct += "~session" if _bases == {"session"} else "~basis?"
        seg_dev = f"{name} {pct}"
        # ring-clock drift, appended to the device that has it — the number that says whether the 6-hourly
        # 0xC0 push is holding and whether a battery reset silently corrupted the night's stored .dat.
        rtc = d.get("rtc")
        if isinstance(rtc, dict) and rtc.get("reads"):
            if rtc.get("drift_s") is None:
                # NO NUMBER WHERE NOTHING MEASURED THE FREE RUN. A single readback used to print
                # `RTC +0s`, which an operator reads as a ring holding perfect time. The reason takes
                # the number's place rather than the segment's: an omitted segment reads as a ring
                # that logged no readback at all, and the `⚠reset` beside it is the one finding this
                # field exists to surface — a battery event can arrive on the first read.
                extra = "RTC " + str(rtc.get("drift_s_reason") or "unmeasured")
            else:
                extra = f"RTC {rtc['drift_s']:+g}s"
            if rtc.get("resets"):
                extra += f"/{rtc['resets']}⚠reset"
            seg_dev += f" ({extra})"
        # FINISHED-WORK-IMPROVEMENTS §B4 — the ring's clock error as its stored `.dat` shows it, after the
        # RTC readback. `offset_s`, never `lag_s`: a lag says which file started first (Tern #23997).
        # A fit whose two columns did not confirm each other is not a measurement (the tool's own #1657
        # rule), so the digest omits it. A gap over the fit's own tolerance means that the ring does not
        # keep the time it reports.
        fit = d.get("datfit")
        if isinstance(fit, dict) and fit.get("converged") is True and fit.get("offset_s") is not None:
            seg_dev += f" (.dat {fit['offset_s']:+g}s"
            gap = fit.get("rtc_gap_s")
            if gap is not None:
                seg_dev += f", {'⚠' if gap > _DAT_GAP_WARN_S else ''}{gap:g}s off RTC"
            seg_dev += ")"
        parts.append(seg_dev)
    if not parts and not absent and not unmeasured:
        return None
    seg = [", ".join(parts)] if parts else []
    if unmeasured:
        seg.append("coverage unknown: " + ", ".join(unmeasured))
    if absent:
        seg.append("no data: " + ", ".join(absent))
    missing = summ.get("missing") or []
    if missing:
        seg.append("missing: " + ", ".join(str(m) for m in missing[:4]))
    return f"night {night_label(summ)} — " + " · ".join(seg)
