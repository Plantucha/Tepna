# tepna-capture — night_report.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# THE MORNING REPORT — one file per night, and one line an operator reads on a phone.
#
# WHY A SEPARATE UNIT. The daemon is not touched: it is holding BLE links all night and a reporting
# bug must not be able to cost a recording. This runs on its own timer after the night closes, reads
# what the night left behind, and writes. Nothing here can block, restart or slow capture.
#
# WHAT IT IS FOR. A night either happened or it did not, and today the only way to know is to open the
# box and read four artifacts. The single line answers that question at breakfast; the file beside it
# holds the numbers the line compresses.
#
# 🔴 EVERY MISSING INPUT IS `unknown`, NEVER A NUMBER. This is the whole discipline of the file.
# An absent QC summary, an absent back-check, an absent sniffer verdict — each renders as the word
# `unknown`, and NOT as 0, `--`, `n/a`, or a silently omitted field. A zero in this report would be a
# measurement nobody took, and the report exists precisely so that a night nobody watched cannot read
# like a night that went well. `unknown` is the owner-ratified vocabulary (2026-09-06).
#
# ⚠️ THE WEBHOOK URL IS A SECRET AND IS NEVER PRINTED. It carries a token. This module builds the
# TEXT; delivery is `alerts.Notifier`'s job, which already validates the URL and never logs it. No
# function here accepts, stores, formats or returns the URL, so no future edit can leak it through the
# report file — the file is written from the same text the line carries.

from __future__ import annotations

import datetime as _dt
import json
import os
import re
import sys as _sys
from pathlib import Path

import as11_version
import nightqc
import writers

#: The one word every absent input renders as. Not a sentinel to be tested against with `==` by
#: consumers — read the structured dict if you need to branch; this is what a HUMAN reads.
UNKNOWN = "unknown"

#: The ring's SpO2 stream is exactly one row per second, so its row count IS its measured seconds and
#: 3600 rows are one hour. That is why hours come from this stream and not from the night's wall-clock
#: span: the span includes time the ring was on the charger, and reporting that as "ring hours" would
#: overstate every night.
#:
#: Expressed as rows-per-hour rather than as a rate the arithmetic then divides by. An earlier version
#: carried `_SPO2_HZ = 1.0` and wrote `rows / _SPO2_HZ / 3600.0`, where dividing by one is a no-op the
#: reader has to check — and mutation testing found it the way it finds every no-op: as a mutant
#: (`/ _SPO2_HZ` → `* _SPO2_HZ`) that no input can distinguish, and which would therefore have had to
#: be excused forever in `mutate-equivalence.json`. Removing the redundancy is better than excusing it.
_SPO2_ROWS_PER_HOUR = 3600.0


def _hours_from_spo2(devices) -> float | None:
    """Ring hours from the SpO2 row count, or None when the ring is not in the summary at all.

    None, not 0.0 — a night with no ring entry is a night nobody can speak for, and 0.0 would claim the
    ring was present and measured nothing.
    """
    for dev in devices or []:
        if "O2Ring" in str((dev or {}).get("name")):
            rows = ((dev or {}).get("streams") or {}).get("spo2")
            if isinstance(rows, (int, float)) and rows >= 0:
                return float(rows) / _SPO2_ROWS_PER_HOUR
            return None
    return None


def back_check_from_verdict(obj) -> tuple[str, int | None, int | None] | None:
    """(verdict, clip_regions, held_streams) read off a `tepna.verdict/1` BACKCHECK-VERDICT.json — the
    first CONSUMER of a verdict object on the box (VERDICT-CONTRACT §3b). None when the object is absent
    or not the shape, so the caller falls back to re-reading `class_b`; never a fabricated `ok`.

    PASS → ok; FAIL → fail; anything else (NOT_RUN, UNKNOWN, …) → unknown, because those are the states
    the contract exists to keep apart from a clean night."""
    if not isinstance(obj, dict) or obj.get("schema") != "tepna.verdict/1" or obj.get("gate") != "night-backcheck":
        return None
    st = obj.get("status")
    raw = obj.get("result")
    res: dict = raw if isinstance(raw, dict) else {}
    clips = res.get("clip_regions") if isinstance(res.get("clip_regions"), int) else None
    held = res.get("held_streams") if isinstance(res.get("held_streams"), int) else None
    if st == "PASS":
        return "ok", clips, held
    if st == "FAIL":
        return "fail", clips, held
    return UNKNOWN, clips, held


def constant_count(summary: dict | None) -> int:
    """The channels that hold one value from end to end, over the class-B blocks of the summary."""
    blocks = summary.get("class_b") if isinstance(summary, dict) else None
    rows = blocks if isinstance(blocks, list) else []
    return sum(len(nightqc.constant_channels(b)) for b in rows if isinstance(b, dict))


def back_check(summary: dict | None) -> tuple[str, int | None, int | None]:
    """(verdict, clip_regions, held_streams) for the end-of-night class-B back-check.

    Three outcomes, and the third is the one that must not be flattened into the second:
      * `ok`      — the back-check ran, no stream is held, no channel holds one value from end to end,
                    and no file is clipped over `nightqc.CLIPPED_SHARE_MAX`. The clipped regions under
                    it are still counted.
      * `fail`    — it ran and found at least one of the three.
      * `unknown` — it did NOT run: the key is absent, which is what a summary written by a daemon
                    predating the back-check looks like (measured on the 2026-09-06 night, whose
                    QC-SUMMARY.json carries no `class_b` key at all). It is also the word for clipped
                    regions that the summary counts and cannot size (`nightqc.clipped_share` is None).

    An EMPTY list is `ok` with zero of each — the back-check looked and found nothing. An ABSENT key
    is `unknown` with no counts. Those are different facts and the report says so.

    🔴 THE SHAPE IS `nightqc.class_b_runs`'s, AND AN EARLIER VERSION OF THIS FUNCTION INVENTED ONE.
    It read `b["clip"]` — singular, and expected a LIST of spans. The real block is
    `{"stream", "held", "rows", "clips", "file", "columns"}` where **`clips` is a DICT** of
    `{channel: number_of_clip_regions}`. Both the key and the type were wrong, so the sum was
    unconditionally zero and every night reported **"0 spans, back-check ok"** — a fabricated clean
    verdict, which is the one statement this module exists to make impossible. Caught 2026-09-08 by
    reading a real summary off the box: the 2026-09-08 night carries `clips: {"ppg": 25}` and was
    being reported as clean. The tests could not see it because they invented the same shape the code
    did — the fixture and the bug were written from the same misreading.

    ⚠️ `held` IS A SECOND, DIFFERENT FINDING AND WAS BEING IGNORED ENTIRELY. `class_b_runs` reports a
    held stream INSTEAD of clip regions, never both (`clips` is then `{}`), because a stream frozen at
    one value for its whole length is one fact and not thousands. A night where the ring's optical
    stream was held throughout therefore had zero clips — and would have read `ok`. It is counted
    separately here rather than folded in, because "25 clipped regions" and "the sensor was pinned all
    night" call for different actions.
    """
    if not isinstance(summary, dict) or "class_b" not in summary:
        return UNKNOWN, None, None
    blocks = summary.get("class_b")
    if not isinstance(blocks, list):
        return UNKNOWN, None, None
    clips = held = 0
    shares = []
    for b in blocks:
        if not isinstance(b, dict):
            continue
        clips += nightqc.clip_count(b)
        shares.append(nightqc.clipped_share(b))
        if b.get("held") is not None:
            held += 1
    # §∅: AN EMPTY POPULATION IS NOT A CLEAN NIGHT. `class_b_quality` SKIPS a file it cannot judge —
    # unreadable, no waveform column, under the minimum run — with `continue`, so a night in which
    # every PPG file was skipped arrives here as `class_b: []`. The loop then runs zero times and this
    # returned ("ok", 0, 0): "0 spans, back-check ok", indistinguishable from a night that was watched
    # and was clean, and contradicting `render`'s own footer four screens down — "A missing input is
    # never a 0 — a night nobody watched must not read like a night that went well." The producer
    # states the opposite meaning for the same empty list (`nightqc.backcheck_verdict`: "a clean
    # verdict about files nobody examined cannot be written").
    #
    # ⚠️ THIS PATH CANNOT TELL `UNKNOWN` FROM `NOT_RUN`, AND MUST NOT PRETEND TO. `backcheck_verdict`
    # separates them because it lists the DIRECTORY: eligible = every class-B capture on disk, so
    # `eligible > 0, checked == 0` is UNKNOWN while no class-B file at all is NOT_RUN. `back_check`
    # receives only the summary and cannot see the files, so both collapse to UNKNOWN here — which is
    # honest rather than coarse: neither is `ok`, and claiming the finer distinction would be a fact
    # this function does not hold. It is also why `back_check_from_verdict` is tried FIRST in `build`;
    # this remains only for nights written before the verdict objects existed.
    if not shares:  # one entry for each block examined
        return UNKNOWN, None, None
    # The one rule of `nightqc.backcheck_verdict`: a file over the limit fails, and a file that nobody can
    # size is unknown.
    if constant_count(summary) or any((x or 0) > nightqc.CLIPPED_SHARE_MAX for x in shares):
        return "fail", clips, held
    return (UNKNOWN if None in shares else "ok"), clips, held


def sniffer_verdict(verdict_text: str | None) -> tuple[str, str]:
    """(pass_fail, coverage) read out of a `*.verdict.txt` written by tepna-sniff.sh.

    `unknown` for both when there is no verdict to read — which is the state on this box today,
    because the nightly sniffer timer is not installed. An absent air audit must never render as a
    clean one: that is the same failure the audit itself exists to prevent, one layer out.
    """
    if not verdict_text:
        return UNKNOWN, UNKNOWN
    verdict = UNKNOWN
    coverage = UNKNOWN
    for line in verdict_text.splitlines():
        st = line.strip()
        if st.startswith("AIR AUDIT:"):
            # `partition` is deliberate: it means "at the FIRST occurrence" without a maxsplit number
            # that can be wrong, and the six-character window is what stops a longer phrase leaking a
            # false pass — "AIR AUDIT: NOT OK" must not read as OK, and a wider window finds it.
            verdict = UNKNOWN
            tail = st.partition("AIR AUDIT:")[2]
            if "OK" in tail[:6]:
                verdict = "pass"
            elif "FAILED" in st:
                verdict = "fail"
        elif st.startswith("coverage"):
            # An absent separator yields an empty tail, so a malformed line needs no guard of its own.
            after = st.partition(":")[2].strip()
            coverage = after.split()[0] if after else UNKNOWN
    return verdict, coverage


def clock_lines(summary: dict | None) -> list[str]:
    """One human-readable line per arrival stream that carries a stability block — ALLAN-STABILITY-GAPS
    §2.4, in the report file and not in the one-line digest. Format, per stream:
      clock <dev>/<meas>: <noise|refused(<candidates>)> · σ_y(τ_opt=<τ> s)=<x> ppm · n=<n> · max_gap=<g>×median
    σ_y is the ADEV minimum: phase in ms over τ in s is ms/s, so ×1000 is ppm. A field the record does
    not carry reads `unknown`, never a number — the same rule as every other field in this file."""
    rows = (summary or {}).get("arrival") if isinstance(summary, dict) else None
    out: list[str] = []
    for r in rows or []:
        if not isinstance(r, dict):
            continue
        st = r.get("stability")
        if not isinstance(st, dict) or not st.get("ok"):
            continue
        words = str(r.get("device") or "").split()
        dev = words[1] if len(words) > 1 else (words[0] if words else UNKNOWN)
        cls: dict = st["classification"] if isinstance(st.get("classification"), dict) else {}
        noise = cls.get("noise")
        cands = cls.get("candidates")
        label = (
            noise
            if noise
            else (
                "refused(%s)" % "/".join(str(c) for c in cands)
                if cands
                else "refused(%s)" % (cls.get("meaning") or UNKNOWN)[:40]
            )
        )
        adev = st.get("adev_min")
        sig = UNKNOWN if not isinstance(adev, (int, float)) else "%.2f" % (adev * 1000.0)
        tau = st.get("optimal_tau")
        tau_s = UNKNOWN if not isinstance(tau, (int, float)) else "%g" % tau
        n = st.get("n")
        uni: dict = r["tau0_uniformity"] if isinstance(r.get("tau0_uniformity"), dict) else {}
        gap = uni.get("max_gap")
        out.append(
            "clock %s/%s: %s · σ_y(τ_opt=%s s)=%s ppm · n=%s · max_gap=%s×median"
            % (
                dev,
                r.get("meas") or UNKNOWN,
                label,
                tau_s,
                sig,
                UNKNOWN if not isinstance(n, int) else n,
                UNKNOWN if not isinstance(gap, (int, float)) else "%g" % gap,
            )
        )
    return out


def clamp_line(texts: list[str]) -> str:
    """How many samples the live CPAP EDFs of one night hold at the rail of their range. `texts` are the
    `_CLAMP.txt` sidecars (`cpap_edf_writer.EdfSink`). The writer makes one only for a session that clamped,
    so no file means that no session recorded a clamp, and the line says that rather than a 0."""
    if not texts:
        return "cpap edf rail: no clamp file"
    total = {"flow": 0, "pressure": 0}
    try:
        for text in texts:
            for row in text.splitlines()[1:]:
                channel, clamped, _samples = row.split(";")
                total[channel] += int(clamped)
    except (KeyError, ValueError):
        return "cpap edf rail: unknown"
    return "cpap edf rail: %d flow and %d pressure sample(s) clamped" % (total["flow"], total["pressure"])


def skipped_line(texts: list[str]) -> str:
    """What the live CPAP EDFs of one night leave out: whole batches, and holes in the device stamps.
    `texts` are the `_SKIPPED.txt` sidecars (`cpap_edf_writer.EdfSink`). Every sample behind a batch or a
    hole stands too early in its file, and behind an overlap too late. The writer makes a sidecar only for a
    session that has such a row, so no file is not a count of 0. A row of four fields is from before the
    kinds, and it is a batch."""
    if not texts:
        return "cpap edf skips: no skip file"
    batches = flow = pressure = 0
    lengths: dict[str, list[int]] = {"hole": [], "overlap": []}
    try:
        for text in texts:
            for row in text.splitlines()[1:]:
                _place, _start, f, p, *rest = row.split(";")
                kind, length = rest or ("unpaired", "")
                if kind == "unpaired":
                    batches, flow, pressure = batches + 1, flow + int(f), pressure + int(p)
                else:
                    lengths[kind].append(int(length))
    except (KeyError, ValueError):
        return "cpap edf skips: unknown"
    if not (batches or any(lengths.values())):
        return "cpap edf skips: unknown"
    line = "cpap edf skips: %d batch(es) left out, with %d flow and %d pressure sample(s)" % (batches, flow, pressure)
    for kind, ms in lengths.items():
        if ms:
            line += "; %d %s(s), %.1f s in total" % (len(ms), kind, sum(ms) / 1000)
    return line


def build(
    night: str,
    summary: dict | None,
    verdict_text: str | None,
    backcheck_obj=None,
    cpap_versions: str | None = None,
    cpap_clamps: list[str] | None = None,
    cpap_skips: list[str] | None = None,
) -> dict:
    """Everything the report says, as data. `line` is what the operator reads; `detail` is the file.
    `backcheck_obj` is the night's BACKCHECK-VERDICT.json when it exists: the object is read first and
    the class_b re-parse is only the fallback for nights written before the verdicts existed.
    `cpap_versions` is the text of `as11_version.FILENAME`, `cpap_clamps` goes to `clamp_line`, and
    `cpap_skips` goes to `skipped_line`."""
    hours = _hours_from_spo2(summary.get("devices") if isinstance(summary, dict) else None)
    from_obj = back_check_from_verdict(backcheck_obj)
    check, spans, held = from_obj if from_obj is not None else back_check(summary)
    sniff, coverage = sniffer_verdict(verdict_text)
    # A HELD stream is named in the line rather than folded into the clip count: "25 clipped regions"
    # and "a stream was pinned all night" are different findings and call for different actions. It is
    # shown only when there is one, so a clean night's line does not grow a permanent "(0 held)".
    # A CONSTANT channel is named for the same reason: "0 spans, back-check fail" gives no cause.
    flat = constant_count(summary)
    held_note = ("" if not held else " (%d held)" % held) + ("" if not flat else " (%d constant)" % flat)
    # §2.4's discipline: this goes in the FILE, not in `line` — the one-line digest stays what it is.
    # A count with no harm term beside it is exactly what sent a reader after fragmentation that was
    # not there, so the pair is rendered as one field or not at all.
    # Each half is rendered on its own: an absent harm term is `unknown`, never the word None, and a start
    # count that is not an int (bool excluded) is `unknown` rather than a TypeError out of `build`.
    _d = summary.get("daemon") if isinstance(summary, dict) else None
    _d = _d if isinstance(_d, dict) else {}
    _starts, _ins = _d.get("starts"), _d.get("inside_capture")
    _ins_s = _ins if isinstance(_ins, int) and not isinstance(_ins, bool) else UNKNOWN
    restarts = (
        "%d (%s inside a capture)" % (_starts, _ins_s)
        if isinstance(_starts, int) and not isinstance(_starts, bool)
        else UNKNOWN
    )
    return {
        "night": night,
        "restarts": restarts,
        "ring_hours": hours,
        "spans": spans,
        "held": held,
        "back_check": check,
        "sniffer": sniff,
        "coverage": coverage,
        # §2.4: the per-stream clock lines live in the FILE (rendered below), never in `line` — the
        # one-line digest stays what it is.
        "clock": clock_lines(summary),
        # In the FILE for the same reason. A changed version is a finding to read, never a failed night.
        "cpap_firmware": as11_version.report_line(as11_version.for_night(cpap_versions, night)),
        "cpap_clamp": clamp_line(cpap_clamps or []),
        "cpap_skipped": skipped_line(cpap_skips or []),
        "line": "%s: ring %s h, %s spans%s, back-check %s, sniffer coverage %s %s"
        % (
            night,
            UNKNOWN if hours is None else f"{hours:.1f}",
            UNKNOWN if spans is None else spans,
            held_note,
            check,
            coverage,
            "?" if sniff == UNKNOWN else ("✓" if sniff == "pass" else "✗"),
        ),
    }


def render(report: dict) -> str:
    """The file beside the night: the line, then the numbers it compressed, one per row."""
    out = [report["line"], ""]
    for k in ("night", "restarts", "ring_hours", "spans", "held", "back_check", "sniffer", "coverage"):
        v = report.get(k)
        out.append("%-12s %s" % (k, UNKNOWN if v is None else v))
    for c in report.get("clock") or []:
        out.append(c)
    out.append(report["cpap_firmware"])
    out.append(report["cpap_clamp"])
    out.append(report["cpap_skipped"])
    out.append("")
    out.append("Every field above is a reading or the word `unknown`. A missing input is never a 0 —")
    out.append("a night nobody watched must not read like a night that went well.")
    return "\n".join(out) + "\n"


def _read_backcheck(path: Path):
    """The parsed verdict object, or None when the file is absent or is not JSON."""
    try:
        return json.loads(path.read_bytes())
    except (OSError, ValueError):
        return None


def _read_versions(path: Path) -> str | None:
    """The text of the version log, or None when it cannot be read. A broken byte costs its row only."""
    try:
        return path.read_bytes().decode(errors="replace")
    except OSError:
        return None


def _read_sidecars(folder: Path, ending: str) -> list[str]:
    """The text of each sidecar of the night whose name has this ending. A file that cannot be read gives a
    text that `clamp_line` and `skipped_line` cannot count, so the line says `unknown` and never drops it."""
    out = []
    for p in sorted(folder.glob("*" + ending)):
        try:
            out.append(p.read_bytes().decode(errors="replace"))
        except OSError:
            out.append("\nunreadable")
    return out


#: The verdict file of one air audit (`tepna-sniff.sh`), and the local civil minute at which it started.
_AUDIT = re.compile(r"nightly-(\d{8}-\d{4})\.(?:.*\.)?verdict\.txt")


def _first_recording(folder: str, night: str) -> _dt.datetime | None:
    """The start of the night that the folder of `night` names, local civil time, or None: the first
    sensor file at or after 12:00, and with none the first sensor file of the folder.

    A folder can hold two nights. A strap that connects again at 00:10 puts a file in the folder of the
    new date, and the next evening puts its files there too. `as11_version` counts a night from noon to
    noon for the same reason.

    A `Tepna_…` file does not count: the daemon opens its own logs at midnight, worn or not. A stamp of
    another date does not count either, because `writers.night_dir` names the folder by the start date."""
    starts = []
    for name in os.listdir(folder):
        stamp = None if name.startswith("Tepna_") else writers.file_start_stamp(name)
        if stamp is None or not stamp.startswith(night.replace("-", "")):
            continue
        try:
            starts.append(_dt.datetime.strptime(stamp, "%Y%m%d%H%M%S"))  # noqa: DTZ007 - local civil on both sides
        except ValueError:  # an impossible hour: no stamp, so no start
            continue
    evening = [at for at in starts if at.hour >= 12]
    return min(evening or starts, default=None)


_NIGHT_DIR = re.compile(r"2\d{3}-[01]\d-[0-3]\d")


def newest_night(captures_root: str) -> str | None:
    """The night that the report names when nobody states one. None: no dated folder.

    The newest dated folder is the answer. The daemon opens the folder of the new date at midnight for its
    own logs, so after a night that starts at 22:30 with no new sensor file that folder holds `Tepna_`
    files only. The answer is then the folder of ONE CALENDAR DAY BEFORE, if its first recording starts at
    or after 12:00. No older folder can answer: a report on it, under the title "last night", would hide a
    night that recorded nothing."""
    try:
        names = [n for n in os.listdir(captures_root) if _NIGHT_DIR.fullmatch(n)]
    except OSError:
        return None
    newest = max((n for n in names if os.path.isdir(os.path.join(captures_root, n))), default=None)
    if newest is None or _start_of(captures_root, newest) is not None:
        return newest
    try:
        before = (_dt.date.fromisoformat(newest) - _dt.timedelta(days=1)).isoformat()
    except ValueError:  # a folder name that is no calendar day has no day before it
        return newest
    start = _start_of(captures_root, before)
    return before if start is not None and start.hour >= 12 else newest


def _start_of(captures_root: str, night: str) -> _dt.datetime | None:
    """`_first_recording` of one dated folder. A folder that nobody can list shows no recording."""
    try:
        return _first_recording(os.path.join(captures_root, night), night)
    except OSError:
        return None


def _audit_of(first: _dt.datetime | None, names) -> str | None:
    """The verdict file of THE AIR AUDIT OF THIS NIGHT: the first audit that starts at or after `first`
    and before the noon that ends the night. PURE. `_first_recording` counts a night from noon to noon, and
    a limit of 24 h would give a night that starts at 03:30 the audit of the next night.

    The newest verdict in the folder can be the air of another night. The audit with the date of the
    folder can be too: a night that starts at 22:30 is audited at 03:00 of the NEXT date, and the audit
    of its own date ran 19 h before it. With no audit in the night the answer is None, so the report says
    `unknown`: the clean air of another night is not the clean air of this one.

    An audit that starts before `first` is not the answer, also when the night starts while it runs. That
    audit judged a window with no sensor in its first part, and its verdict does not say which part of the
    window the night shares. The answer `unknown` is thus correct there (RESIDUE
    `2026-12-23-two-limits-of-the-capture-notes`).

    A name with `.absent.` says that no instrument looked. It is the answer only when no audit of the
    night did look. A failed audit is a look, so it stays in front of a later good one."""
    if first is None:
        return None
    noon = first.replace(hour=12, minute=0, second=0, microsecond=0)
    end = noon if first < noon else noon + _dt.timedelta(days=1)
    found = []
    for name in names:
        m = _AUDIT.fullmatch(name)
        if m is None:
            continue
        try:
            at = _dt.datetime.strptime(m.group(1), "%Y%m%d-%H%M")  # noqa: DTZ007 - local civil on both sides
        except ValueError:  # a minute that no clock has: the name states no start, so it is no audit
            continue
        if first <= at < end:
            found.append((".absent." in name, at, name))
    return min(found)[2] if found else None


def read_night(captures_root: str, night: str, sniffer_dir: str | None = None) -> dict:
    """Gather one night's inputs off disk. Anything unreadable is simply absent → `unknown`."""
    try:
        with open(os.path.join(captures_root, night, "QC-SUMMARY.json"), encoding="utf-8") as fh:
            summary = json.load(fh)
    except (OSError, ValueError):
        summary = None
    verdict = None
    if sniffer_dir:
        try:
            name = _audit_of(_first_recording(os.path.join(captures_root, night), night), os.listdir(sniffer_dir))
            if name:
                # `replace`, like each other reader here: one bad byte must not cost the whole report
                with open(os.path.join(sniffer_dir, name), encoding="utf-8", errors="replace") as fh:
                    verdict = fh.read()
        except OSError:
            verdict = None
    root = Path(captures_root)
    cpap_edfs = root / "cpap-ble" / "DATALOG" / night.replace("-", "")
    return build(
        night,
        summary,
        verdict,
        _read_backcheck(root / night / "BACKCHECK-VERDICT.json"),
        _read_versions(root / as11_version.FILENAME),
        _read_sidecars(cpap_edfs, "_CLAMP.txt"),
        _read_sidecars(cpap_edfs, "_SKIPPED.txt"),
    )


#: `main` printed the line and could not write the file. Not 1 or 2: python gives those for a crash and for
#: a script that it cannot open, and `tepna-report.sh` must tell the three apart.
UNSAVED = 3


def main(argv: list[str]) -> int:
    """`night_report.py <captures_root> <night> [sniffer_dir]` — write the file, print the LINE.

    `night_report.py --newest <captures_root>` prints `newest_night` and writes nothing.

    Prints the line and nothing else on stdout, so the caller can hand it straight to the notifier
    without this module ever seeing a webhook URL. Writes `<captures_root>/<night>/NIGHT-REPORT.txt`.
    Exit 0 whatever the night contained: a report that fails on a bad night reports nothing, and a
    bad night is exactly when it is read.
    Exit `UNSAVED` when the file could not be written: the line still goes out, and it says so. A log line
    alone left the operator with a normal message and a night folder with no report in it.
    """
    if len(argv) == 2 and argv[0] == "--newest":
        print(newest_night(argv[1]) or "")
        return 0
    if not 2 <= len(argv) <= 3:
        print(
            "usage: night_report.py <captures_root> <night> [sniffer_dir] | --newest <captures_root>", file=_sys.stderr
        )
        return 2
    root, night = argv[0], argv[1]
    report = read_night(root, night, argv[2] if len(argv) > 2 else None)
    line, code = report["line"], 0
    try:
        with open(os.path.join(root, night, "NIGHT-REPORT.txt"), "w", encoding="utf-8") as fh:
            fh.write(render(report))
    except OSError as exc:  # a night dir that is gone or read-only
        print("night_report: could not write the report file: %r" % (exc,), file=_sys.stderr)
        line, code = line + " — the report file was not written", UNSAVED
    print(line)
    return code


if __name__ == "__main__":  # pragma: no cover - exercised via main(argv)
    _sys.exit(main(_sys.argv[1:]))
